# Station firmware

Two sketches:

- `m702_probe/`: bring-up probe for the UNO R4 (voltmeter, raw dump, frame check). Separate owner.
- `fahsai_station/`: the station firmware described here.

Status and open points: `STATUS.md`. Nothing in `fahsai_station` has run on hardware yet.

## What `fahsai_station` does

It reads a YYS M702-UART module (17-byte frame, 9600 8N1, about every 2 s) and sends each valid frame to the laptop as one JSON line over USB (115200), with the 17 raw bytes. On a Wio Terminal it also drives the screen. It never invents, repeats or interpolates a reading.

One source tree, target chosen by the board selected at compile time (`board_config.h`):

| Board | FQBN | `hello` board | Role | Sensor data pin |
|---|---|---|---|---|
| UNO R4 Minima | `arduino:renesas_uno:minima` | `uno_r4` | sensor | D0 (`Serial1` RX) |
| UNO R4 WiFi | `arduino:renesas_uno:unor4wifi` | `uno_r4` | sensor | D0 (`Serial1` RX) |
| Wio Terminal | `Seeeduino:samd:seeed_wio_terminal` | `wio_terminal` | display; sensor while frames arrive | header pin 10 (`Serial1` RX, BCM15) |
| ESP32-S3 N16R8 | `esp32:esp32:esp32s3:CDCOnBoot=cdc` | `esp32s3` | sensor | GPIO4 (`Serial1` RX) |

Default topology (relay): M702 → UNO R4 → USB → laptop bridge → USB → Wio Terminal. Nothing is wired to the Wio. The same Wio binary also works with the sensor on its header (direct).

## Arduino IDE settings

- UNO R4: nothing special.
- Wio Terminal: Tools > Role > **Master** (the default). The build stops with an error on "Slave", because that moves `Serial1` RX to header pin 8.
- ESP32-S3: board "ESP32S3 Dev Module", Tools > USB CDC On Boot > **Enabled**, cable in the socket marked **USB**. The build stops with an error if it is disabled.

## First light

What the firmware is written to do right after flashing. None of this has been seen on a board yet.

**UNO R4 (Minima or WiFi)**
1. Select the board, no other settings, upload.
2. Open the port at 115200 and send `?`: one `hello` line with `"board":"uno_r4","role":"sensor"`.
3. No sensor on D0: an `e` line with code `timeout` every 6 s; the L LED stays off.
4. Sensor TXD on D0: one `r` line about every 2 s; the L LED changes state on every valid frame.
5. Read `frac_gt9` in `hello`: above 0 means a fraction byte above 9 was seen. Report it.

**Wio Terminal**
1. Board "Seeeduino Wio Terminal", Tools > Role > Master (the default), upload.
2. Nothing attached and no bridge: title, dashes, `NO LINK`.
3. Send `?` at 115200: `hello` with `"board":"wio_terminal","role":"display","display":true`.
4. Bridge running with a sensor node: numbers and the marker "via laptop". Button A shows the diagnostics page.
5. Sensor on header pin 10 (only after its TXD level is measured): marker "sensor attached" and a new `hello` with `"role":"sensor"`.

**ESP32-S3 N16R8**
1. Board "ESP32S3 Dev Module", Tools > USB CDC On Boot > Enabled, cable in the socket marked USB, upload.
2. Send `?` at 115200: `hello` with `"board":"esp32s3","role":"sensor"`.
3. No sensor on GPIO4: an `e` line with code `timeout` every 6 s.
4. Sensor TXD on GPIO4 (a 3.3 V pin: only after its level is measured): one `r` line about every 2 s.
5. This board has never run our firmware. If `hello` does not arrive, stop there and report.

## Wiring

Module connector (4-pin XH 2.54, per the quoted specification; read the names off the module itself): 5V, GND, not connected, TXD. Supply 5.0 ± 0.2 V, at most 80 mA. The module has no receive pin.

**The logic-high voltage of TXD is not stated anywhere.** Only the UNO R4's pins tolerate 5 V. Do not connect TXD to a Wio Terminal or ESP32-S3 pin before the probe has measured it (gate A) and, if it is above 3.6 V, a divider brings it down (`planning/03_WIRING_AND_BRINGUP.md`).

| Board | 5V | GND | TXD to |
|---|---|---|---|
| UNO R4 | 5V | GND | D0 |
| Wio Terminal (direct only) | header pin 2 | header pin 6 | header pin 10, through the divider if needed |
| ESP32-S3 | 5V pin if the probe shows it carries USB power, else from the UNO R4 with grounds joined | GND | GPIO4, through the divider if needed |

## Lines on USB (contract: `planning/05_SHARED_INTERFACES.md`, sections 1 and 9)

```
{"t":"hello","v":1,"fw":"fahsai-station 0.1.0","board":"uno_r4","role":"sensor","display":false,"sensor":"M702-UART","boot":"a1b2c3d4","warmup_s":120,"frac_gt9":0}
{"t":"r","v":1,"boot":"a1b2c3d4","seq":17,"up_ms":40213,"raw":"<34 hex>","pm25":12,"pm10":15,"tc":27.4,"rh":51.2,"tvoc":103,"eco2":412,"ech2o":8,"warm":false}
{"t":"e","v":1,"boot":"a1b2c3d4","up_ms":40990,"code":"checksum","raw":"<34 hex>"}
{"t":"e","v":1,"boot":"a1b2c3d4","up_ms":46990,"code":"timeout"}
```

- `hello`: at start, when the host sends `?`, and at least every 30 s. `frac_gt9` is the number of valid frames since start in which a fraction byte was above 9 (see the assumptions below). A Wio Terminal says `"role":"display","display":true`; when valid frames arrive on its header it sends a new `hello` with `"role":"sensor"` before its first `r` line, and goes back to `display` after 30 s without a valid frame.
- `r`: one for **every** frame with a correct checksum, whatever its values. `seq` counts them from 1. The device never drops a frame because of its values; whether they are plausible is decided on the laptop, where it becomes a quality flag.
- `e`: `checksum` and `cksum_off80` (wrong by exactly 0x80: rejected, counted apart), each with the raw bytes; `timeout` (no valid frame for 6 s, repeated every 6 s, only in role `sensor`) has no `raw`. The contract's code `range` is reserved and **not used by this firmware**.
- `boot`: random 32-bit id per start (Wio: hardware random generator; ESP32-S3: `esp_random()`; UNO R4: hash of analogue input noise on A1 to A3).
- Host to device: `?` and, on the Wio, `D <json>`. Lines up to 384 bytes are read; a longer line is dropped whole.
- Writes do not wait for the host (bounded: about 17 ms per line on the UNO R4 WiFi's UART, at most 20 ms once on the ESP32-S3 and 70 ms once on the Wio when a host stops reading). A line that cannot go out now is dropped whole instead of being kept for later, so an old reading is not delivered as new. How each core behaves with the port closed was read in its source, not yet seen on a board.

## Assumptions, stated plainly

- **Frame layout, units and ranges** come from a project page quoting the module's specification and from ESPHome's documentation of the sibling SM300D2. We hold no datasheet. They become fact for this unit only when the probe shows valid frames.
- **Fraction bytes are read as tenths.** The quoted specification mentions both 0.1 and 0.01 resolution without stating the scale. A fraction byte above 9 is clamped to 9 and counted (`frac_gt9` in `hello`, "fraction>9" on the diagnostics page). If that count rises on real frames, the byte is probably hundredths and the decode needs a one-line change on both sides. The raw frame always travels with the reading, so it can be re-read later.
- **`warm` is true for 120 s after the first valid frame**, and again for 120 s after the first valid frame that follows 6 s or more of silence (the module may have lost power). 120 s is the figure on the quoted page, not a datasheet value. It concerns eCO2, eCH2O and TVOC only; PM, temperature and humidity are not affected.
- **No range check on the wire.** The stated ranges are used in one place only: the Wio Terminal screen with the sensor on its own header, where no laptop judges the values. There a measured number outside its stated range (PM2.5 above 999, PM10 above 1000, humidity above 100 %, temperature magnitude above 100 °C) is still shown, greyed, with `OUT OF RANGE` in the status line. TVOC, eCO2 and eCH2O are not judged on the device at all. Constants at the top of `m702.h`.
- **eCO2 and eCH2O are estimates** derived from TVOC (per the quoted specification). They appear only on the diagnostics page, labelled "estimate".
- A negative temperature sets bit 7 of the integer byte (0x9B is −27). The sibling module is reported to send a checksum that is off by 0x80 in that case; such frames are rejected here.

## Wio Terminal screen

Title, PM2.5 very large, PM10, temperature, humidity, one status line, small print (frame count, age). Marker top right: "via laptop" or "sensor attached".

| Situation | Screen |
|---|---|
| Fresh values (younger than 6 s) | white numbers, `OK`; "VOC warming up" as a small note |
| Bridge says `stale`, or a live value has aged past 6 s | grey numbers, `STALE`, "last reading N s ago" |
| Bridge says `no_data`, or the header sensor went quiet | dashes, `NO SENSOR DATA` |
| No valid `D` line for 6 s and no frames on the header | dashes, `NO LINK` |
| `D` line with `fixture` true | `SIMULATED` across the screen, grey numbers |
| Bridge flag `range` or `stuck` | grey numbers, `QUALITY FLAG` |
| Sensor on the header, a measured value outside its stated range | that number grey, `OUT OF RANGE` |

No air-quality colours and no health wording. Button A toggles a diagnostics page (counters, last raw frame, estimates, link state).

## Wireless (UNO R4 WiFi only)

Contract: `planning/05_SHARED_INTERFACES.md`, section 10. Nothing in this section has been seen on a board yet. The sensor wiring, the decoding and the USB lines are the same as without Wi-Fi; the board does not need a USB host and behaves the same on a wall charger.

**The radio is 2.4 GHz only.** A network that is 5 GHz only cannot be joined.

### How it connects

1. Networks from `arduino_secrets.h` are tried in order: `FAHSAI_WIFI_1` (primary), then `FAHSAI_WIFI_2` (secondary), then `_3` if defined, round and round, with pauses of 5, 10, 20, then 30 s between tries. Whichever joins is used. After a drop, network 1 is tried first again.
2. If no network has been joined for 180 s, the station opens its own network (`FAHSAI_AP_SSID`) and serves the same port at its own address (normally 192.168.4.1). `wifi` is then `"ap"`.
3. On its own network with no TCP client connected, it leaves every 120 s for one try on each configured network and comes back if none joins. While a TCP client is connected, it stays.
4. Pin **D7 tied to GND at start** forces its own network at once and keeps it.

The timings are named constants at the top of `netstate.h`. One join try keeps the board busy for up to about 10 s; the sensor frames that arrive in that time are thrown away (never reported late), so a few readings are skipped while the station is looking for a network.

### What it serves

- **TCP port 8788**: the same lines as USB. A client gets `hello` first, then every `r`, `e`, `net` and `info` line. It may send `?` for a `hello`. One client; a new connection replaces the old one. Try it: `nc <address> 8788`.
- `hello` gains `dev` (12 hex digits of the Wi-Fi MAC address), `link` (`"usb"` or `"wifi"`: the channel that copy travels on), `wifi` (`"off"`, `"joining"`, `"up"`, `"ap"`), `ssid`, `ip`, `port`, `rssi`. A `hello` is sent on every change of the Wi-Fi state.
- `{"t":"net","v":1,"boot":"…","up_ms":…,"wifi":"up","ssid":"…","ip":"…","port":8788,"rssi":-58,"clients":1,"rejoins":0}` on every change and every 30 s. `rejoins` counts the times the link was lost.
- `{"t":"info","v":1,"boot":"…","up_ms":…,"networks":2,"ap":true,"ap_forced":false,"modem_fw":"…","accept":true}` at start, when the Wi-Fi module (re)starts and once its server has been checked: how many networks this build knows, whether it has its own network, and the Wi-Fi module's firmware version. Not in section 10; no names, no passwords.
- **UDP port 8789**: a `beacon` line to the network's broadcast address every 5 s (`dev`, `boot`, `ip`, `port`, `fw`), so the laptop can find the station after its address changed. Best effort.
- A key with nothing to report is left out, never filled in: no `ip` or `rssi` unless connected, no `dev` until the Wi-Fi module has answered. The password is never in any line, on any link.

### The LED matrix

So that the address can be read off a board on a wall charger: the **last number of the IP address** when joined, **AP** on its own network, a **walking dot** while not connected. Bottom row: the left dot changes with every valid sensor frame, the right dot is lit while a TCP client is connected. The bottom row also shows which way up to read it. `#define FAHSAI_LED_MATRIX 0` leaves the matrix alone.

### Credentials, and adding a network

1. Copy `fahsai_station/arduino_secrets.example.h` to `arduino_secrets.h` (gitignored) and fill it in. Never commit, print or share that file. The compiled binary and its build folder contain the credentials too.
2. To add a second network, define `FAHSAI_WIFI_2_SSID` and `FAHSAI_WIFI_2_PASS` there, rebuild and flash again:
   ```
   "$CLI" --config-file ~/.arduinoIDE/arduino-cli.yaml compile --fqbn arduino:renesas_uno:unor4wifi --build-path <dir> station/firmware/fahsai_station
   ```
3. After flashing, the `info` line confirms what the build contains: `"networks":2,"ap":true`.

Without `arduino_secrets.h` the firmware builds and runs over USB only, with `"wifi":"off"`.

**Characters to avoid in names and passwords.** The core sends them to the Wi-Fi module as one text command, `AT+BEGINSTA=<name>,<password>` (and `AT+BEGINSOFTAP=<name>,<password>,<channel>` for its own network):

- A **comma** or a line break cannot be carried. The build refuses them, naming the macro (never the value). It also refuses a name over 32 characters, a password over 63, and an own-network password under 8.
- **Double quote, backslash, characters outside plain ASCII, and a space at the start or end**: how the module's command parser treats them was not verified. Avoid them. An iPhone's default name contains a curly apostrophe ("…’s iPhone"), which is not plain ASCII: rename the phone (Settings > General > About > Name) to plain letters and digits before using its hotspot.

**iPhone hotspot.** Switch on "Maximise Compatibility" (it makes the hotspot 2.4 GHz), and keep the Personal Hotspot screen open while the station joins.

### Known limits

- A client that vanishes without closing (laptop asleep) is only noticed when a write to it fails, which can take about a minute and can stall the board once for up to 10 s. A new connection replaces it at once.
- If the Wi-Fi module stops answering, the board stops talking to it after two timeouts (about 20 s), keeps the sensor and USB running, and starts the module again later.
- An older Wi-Fi module firmware without `accept` (`"accept":false` in the `info` line) only shows a client after it has sent something: the bridge must send `?` first.

## Build and test

```
CLI="/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli"
"$CLI" --config-file ~/.arduinoIDE/arduino-cli.yaml compile --fqbn <fqbn> --build-path <dir> station/firmware/fahsai_station
station/firmware/fahsai_station/test/run-tests.sh
```

`m702.*`, `proto.*`, `station.*` and `netstate.*` have no Arduino dependency and are compiled into the host tests (`clang++ -std=c++17`, with address and undefined-behaviour sanitizers). Every frame in the tests is a synthetic vector built by hand, not a measurement.
