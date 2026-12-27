// fahsai_station: firmware of the Fah Sai air station (YYS M702-UART seven-in-one module).
//
// One sketch, four targets (see board_config.h). The behaviour lives in station.cpp, which
// has no Arduino dependency and is covered by the host tests in test/. This file only
// connects it to the board: serial ports, the boot id, the frame LED and the Wio screen.
//
// Line protocol: planning/05_SHARED_INTERFACES.md, sections 1 and 9.
//   device -> host   hello / r / e, one JSON object per line, 115200 baud
//   host -> device   "?" (answer with hello), "D <json>" (display update, Wio only)
//
// Nothing here ever invents a reading. Every frame with a correct checksum becomes one
// reading line carrying its 17 raw bytes, whatever its values: plausibility is judged on
// the laptop, never by dropping a frame here.
#include "board_config.h"
#include "station.h"

#if FAHSAI_BOARD_WIO
#include "display_wio.h"
#endif
#if FAHSAI_HAS_NET
#include "net_r4wifi.h"
#endif
#if FAHSAI_BOARD_ESP32S3
#include <esp_random.h>
#endif
#if defined(ARDUINO_UNOR4_MINIMA)
// TinyUSB device state (the core's own USB stack). Read-only status calls.
extern "C" bool tud_mounted(void);
extern "C" bool tud_suspended(void);
#endif

static fahsai::Station g_station;
static uint32_t g_tx_dropped = 0;  // lines the USB side could not take (host not reading)

// Sends one complete line, or drops it whole. Never waits for the host for long: the port
// may be closed, opened and closed again at any time. A line that cannot go out now is
// dropped rather than kept, so that an old reading is not delivered later as if new.
// (What each core does with the port closed was read in its source, not seen on a board.)
static void usb_write(const char* line, size_t len) {
#if FAHSAI_BOARD_ESP32S3
  // Hardware CDC (USB mode "Hardware CDC and JTAG", the default), 256-byte buffer.
  // With no host reading, the core keeps only the newest bytes and returns at once.
  // With a host that stopped taking data: flush() waits at most the TX timeout (20 ms, set
  // in setup); if nothing moves, the core marks the host as gone and empties its buffer.
  if (Serial && (size_t)Serial.availableForWrite() < len) {
    Serial.flush();
    if (Serial && (size_t)Serial.availableForWrite() < len) {
      g_tx_dropped++;
      return;
    }
  }
#elif FAHSAI_TX_NEEDS_ROOM
  // UNO R4 Minima (native USB, TinyUSB). Queue nothing while no host is configured or the
  // bus is suspended (laptop asleep). The core's write() would spin while its 256-byte
  // buffer is full, so write only a line that fits whole; flush() here does not wait.
  if (!tud_mounted() || tud_suspended()) {
    g_tx_dropped++;
    return;
  }
  if ((size_t)Serial.availableForWrite() < len) {
    Serial.flush();
    g_tx_dropped++;
    return;
  }
#endif
  // The cast is for the UNO R4 WiFi UART class, whose write() takes a non-const pointer.
  uint8_t* bytes = const_cast<uint8_t*>(reinterpret_cast<const uint8_t*>(line));
  if (Serial.write(bytes, len) != len) g_tx_dropped++;
}

// The one place where a line leaves the board. Every line goes to USB; on the UNO R4 WiFi
// it is mirrored to the TCP client as well. Neither link waits for the other, and having
// no USB host and no TCP client is harmless.
static void host_write(void*, uint8_t links, const char* line, size_t len) {
  if (links & fahsai::LINK_USB) usb_write(line, len);
#if FAHSAI_HAS_NET
  if (links & fahsai::LINK_WIFI) r4net_send(line, len);
#endif
}

#if !FAHSAI_BOARD_ESP32S3
static uint32_t mix32(uint32_t h) {
  h ^= h >> 16;
  h *= 0x7feb352dUL;
  h ^= h >> 15;
  h *= 0x846ca68bUL;
  h ^= h >> 16;
  return h;
}
#endif

// A random 32-bit id per start, so the laptop can tell a restart from a continuation.
static uint32_t make_boot_id() {
#if FAHSAI_BOARD_WIO
  // SAMD51 true random number generator.
  MCLK->APBCMASK.bit.TRNG_ = 1;
  TRNG->CTRLA.bit.ENABLE = 1;
  uint32_t value = 0;
  bool got = false;
  const uint32_t t0 = micros();
  while ((uint32_t)(micros() - t0) < 5000) {
    if (TRNG->INTFLAG.bit.DATARDY) {
      value = TRNG->DATA.reg;
      got = true;
      break;
    }
  }
  TRNG->CTRLA.bit.ENABLE = 0;
  return got ? value : mix32(micros() ^ 0x9E3779B9UL);
#elif FAHSAI_BOARD_ESP32S3
  return esp_random();
#else
  // UNO R4: the core offers no hardware random number call, so hash the noise of three
  // unconnected analogue inputs (A1-A3; A0 is left alone, the probe wiring uses it).
  static const uint8_t pins[3] = {A1, A2, A3};
  analogReadResolution(14);
  uint32_t h = 0x9E3779B9UL;
  for (int i = 0; i < 96; i++) {
    h = mix32(h ^ (uint32_t)analogRead(pins[i % 3]) ^ ((uint32_t)micros() << 14));
  }
  analogReadResolution(10);
  return h;
#endif
}

#if FAHSAI_BOARD_WIO
// Nothing is wired to the Wio in the relay topology, so its Serial1 RX pin would float.
// A weak pull-up keeps the line at its idle level. Harmless when a sensor is attached.
static void wio_sensor_rx_pullup() {
  const PinDescription& pd = g_APinDescription[PIN_SERIAL1_RX];
  PORT->Group[pd.ulPort].OUTSET.reg = (1ul << pd.ulPin);
  PORT->Group[pd.ulPort].PINCFG[pd.ulPin].bit.PULLEN = 1;
}
#endif

void setup() {
#if FAHSAI_BOARD_ESP32S3 && ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(20);  // upper bound for the one wait in host_write()
#endif
  Serial.begin(FAHSAI_HOST_BAUD);  // never wait for the host here
  FAHSAI_SENSOR_BEGIN();
#if FAHSAI_BOARD_WIO
  wio_sensor_rx_pullup();
  wio_display_begin();
#endif
#ifdef FAHSAI_FRAME_LED
  pinMode(FAHSAI_FRAME_LED, OUTPUT);
  digitalWrite(FAHSAI_FRAME_LED, LOW);
#endif

  static const fahsai::Config cfg = {FAHSAI_FW, FAHSAI_BOARD_NAME, FAHSAI_SENSOR_NAME,
                                     FAHSAI_HAS_DISPLAY != 0, FAHSAI_FIXED_SENSOR != 0};
  const uint32_t boot_id = make_boot_id();
#if FAHSAI_HAS_NET
  r4net_begin(g_station, host_write, millis());  // before begin(): the first hello has the keys
#endif
  g_station.begin(cfg, boot_id, millis(), host_write, 0);
}

void loop() {
#if FAHSAI_HAS_NET
  // A network call kept the board busy for more than a second: the sensor bytes that piled
  // up meanwhile are old. Throw them away so that a late frame is never reported as fresh.
  uint32_t blind_start, blind_end;
  if (r4net_take_blind(&blind_start, &blind_end)) {
    for (int i = 0; i < 2048 && FAHSAI_SENSOR_SERIAL.available() > 0; i++) {
      FAHSAI_SENSOR_SERIAL.read();
    }
    g_station.note_blind(blind_start, millis());
  }
#endif
  const uint32_t now = millis();

  // Bounded batches, so one busy port cannot starve the other.
  for (int i = 0; i < 96 && FAHSAI_SENSOR_SERIAL.available() > 0; i++) {
    g_station.sensor_byte((uint8_t)FAHSAI_SENSOR_SERIAL.read(), now);
  }
  for (int i = 0; i < 512 && Serial.available() > 0; i++) {
    g_station.host_byte((uint8_t)Serial.read(), now);
  }
  g_station.tick(now);
#if FAHSAI_HAS_NET
  r4net_tick(g_station, now);
#endif

#ifdef FAHSAI_FRAME_LED
  static uint32_t led_seq = 0;
  if (g_station.seq() != led_seq) {
    led_seq = g_station.seq();
    digitalWrite(FAHSAI_FRAME_LED, (led_seq & 1) ? HIGH : LOW);
  }
#endif
#if FAHSAI_BOARD_WIO
  wio_display_tick(g_station, now, g_tx_dropped);
#endif
#if FAHSAI_BOARD_ESP32S3
  delay(1);  // let the RTOS idle task run
#endif
}
