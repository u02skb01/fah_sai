/*
  m702_probe.ino - bring-up probe for the YYS M702-UART seven-in-one air sensor.

  Board: Arduino UNO R4 Minima or UNO R4 WiFi only (5 V tolerant pins).
         Serial  = USB to the laptop, 115200.
         Serial1 = D0 (RX) / D1 (TX). D1 stays unconnected.

  Wiring:
    sensor 5V        -> UNO 5V
    sensor GND       -> UNO GND
    sensor data-out  -> one breadboard row -> UNO D0 and UNO A0 (both at once)

  What is NOT verified for the M702 (no datasheet): connector pin order, supply
  current, UART logic-high voltage, warm-up time, ranges, sensor types.

  Frame layout used here is a HYPOTHESIS until this probe shows repeated frames
  with a valid checksum on this unit (it matches ESPHome's SM300D2 layout and a
  second report for the M702): 9600 8N1, one 17-byte frame about every 2 s,
  big-endian fields, zero-indexed:
     0-1 header 3C 02 | 2-3 eCO2 | 4-5 eCH2O | 6-7 TVOC | 8-9 PM2.5 | 10-11 PM10
     12 temp integer (bit 7 = negative flag) | 13 temp tenths
     14 RH integer | 15 RH tenths | 16 checksum = low 8 bits of sum(bytes 0..15)
  A checksum that is off by exactly 0x80 is counted separately and is NOT valid.
  eCO2 and eCH2O are very likely estimates, not measured gas concentrations.

  Voltmeter: A0, 14-bit, scaled as if the UNO 5V rail were exactly 5.00 V.
  It is approximate (about +-5 %). On USB power the rail is often a little under
  5.00 V, which makes readings a few percent HIGH. To cross-check, press v and
  move the A0 wire to the UNO's own 3.3V pin: true volts = reading * 3.3 / that.

  Output: one fact per line, each line starts with a fixed tag and then
  key=value pairs:  INFO HELP MODE BAUD VOLT LEVEL RAW FRAME STAT HINT

  Timing note: t_ms / gap_ms / hdr_ms are the times this sketch READ the bytes.
  They are good to a few ms, and can be off by up to about 30 ms when a line is
  being printed at the same moment (USB printing blocks on the UNO R4 WiFi).
  Serial1 reception itself is interrupt driven (512-byte buffer in core 1.5.0),
  the loop never blocks for long, and the ADC is sampled in bursts of 8.
*/

#include <Arduino.h>
#include <stdarg.h>
#include <string.h>

#if !defined(ARDUINO_UNOR4_MINIMA) && !defined(ARDUINO_UNOR4_WIFI)
#error "m702_probe is for the Arduino UNO R4 (5 V tolerant pins). Do not build it for a 3.3 V board."
#endif

// ---------------------------------------------------------------- settings
static const uint32_t USB_BAUD = 115200;
static const uint32_t BAUDS[] = {9600, 4800, 19200, 115200};
static const uint8_t N_BAUDS = sizeof(BAUDS) / sizeof(BAUDS[0]);

static const uint8_t VOLT_PIN = A0;
static const uint32_t VOLT_WINDOW_MS = 500;
static const uint16_t VOLT_TARGET_N = 2000;   // samples per window
static const uint8_t ADC_BURST = 8;           // samples per loop pass, at most
static const uint32_t VREF_MV = 5000;         // nominal, not measured
static const uint16_t ADC_MAX = 16383;        // 14 bit
static const uint16_t HIST_BINS = 1024;       // raw >> 4, about 5 mV per bin

static const uint32_t RAW_GAP_MS = 50;        // silence that ends a RAW line
static const uint8_t RAW_LINE_MAX = 32;       // bytes per RAW line before a forced split
static const uint32_t HINT_EVERY_MS = 10000;

static const uint8_t FRAME_LEN = 17;
static const uint8_t Q_MAX = 4;

// ---------------------------------------------------------------- types
enum Mode : uint8_t { MODE_ALL, MODE_VOLT, MODE_RAW, MODE_FRAMES };
enum FStatus : uint8_t { FS_OK, FS_CKSUM, FS_OFF80, FS_SHORT };

struct FrameOut {
  uint8_t b[FRAME_LEN];
  uint8_t len;
  uint8_t status;
  uint8_t calc;
  uint32_t seq;
  uint32_t tMs;       // when the header byte was read
  int32_t hdrBytes;   // bytes since the previous header, -1 = no previous header
  int32_t hdrMs;      // ms since the previous header, -1 = no previous header
};

// ---------------------------------------------------------------- state
static Mode mode = MODE_ALL;
static uint8_t baudIdx = 0;

// line builder (integers only: no float printf needed)
static char line[384];
static uint16_t lp = 0;

// voltmeter
static uint16_t hist[HIST_BINS];
static uint16_t vN = 0, vMinRaw = 0xFFFF, vMaxRaw = 0;
static uint32_t vWinStart = 0;
static bool lastVoltValid = false;
static uint32_t lastVoltAt = 0, lastMedMv = 0, lastMinMv = 0, lastMaxMv = 0;
static uint16_t lastLowN = 0;

// raw dump
static uint8_t rawBuf[RAW_LINE_MAX];
static uint8_t rawLen = 0;
static int32_t rawGap = -1;
static uint32_t rawT0 = 0;
static bool haveLast = false;
static uint32_t lastByteMs = 0, listenStartMs = 0, lastHintMs = 0;

// frame check
static uint8_t fb[FRAME_LEN];
static uint8_t fIdx = 0;
static uint32_t byteCount = 0;
static uint32_t candByte = 0, candMs = 0;           // position/time of a candidate 0x3C
static bool havePrevHdr = false;
static uint32_t prevHdrByte = 0, prevHdrMs = 0;
static uint32_t curHdrMs = 0;
static int32_t curHdrDistBytes = -1, curHdrDistMs = -1;
static FrameOut q[Q_MAX];
static uint8_t qN = 0;

// counters. frames = valid + cksumErr + cksumOff80 (each complete frame is in exactly one)
static uint32_t cHeaders = 0, cFrames = 0, cValid = 0, cCkErr = 0, cOff80 = 0, cShort = 0, cJunk = 0;
static uint32_t frameSeq = 0;
static uint32_t iN = 0, iMin = 0, iMax = 0, iSum = 0;   // header-to-header interval, ms

// usb
static bool usbWas = false;
static uint32_t usbPollAt = 0;

// ---------------------------------------------------------------- helpers
static inline bool showVolt()  { return mode == MODE_ALL || mode == MODE_VOLT; }
static inline bool showRaw()   { return mode != MODE_VOLT; }
static inline bool showFrame() { return mode == MODE_ALL || mode == MODE_FRAMES; }
static inline bool showHint()  { return mode != MODE_VOLT; }

static void lb() { lp = 0; line[0] = 0; }

static void la(const char *fmt, ...) {
  if (lp >= sizeof(line) - 1) return;
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(line + lp, sizeof(line) - lp, fmt, ap);
  va_end(ap);
  if (n > 0) {
    lp += (uint16_t)n;
    if (lp > sizeof(line) - 1) lp = sizeof(line) - 1;
  }
}

static void le() { Serial.println(line); }

// append millivolts as volts with two decimals, e.g. 4.98
static void laV(uint32_t mv) {
  uint32_t cv = (mv + 5) / 10;
  la("%lu.%02lu", (unsigned long)(cv / 100), (unsigned long)(cv % 100));
}

static uint32_t rawToMv(uint32_t raw) { return (raw * VREF_MV + ADC_MAX / 2) / ADC_MAX; }

static const char *modeName() {
  switch (mode) {
    case MODE_VOLT:   return "volt";
    case MODE_RAW:    return "raw";
    case MODE_FRAMES: return "frames";
    default:          return "all";
  }
}

static const char *boardName() {
#if defined(ARDUINO_UNOR4_WIFI)
  return "UNO_R4_WIFI";
#else
  return "UNO_R4_MINIMA";
#endif
}

static bool burstActive() { return haveLast && (uint32_t)(millis() - lastByteMs) < RAW_GAP_MS; }

// ---------------------------------------------------------------- banner / help
static void printBanner() {
  lb();
  la("INFO m702_probe v1 board=%s usb_baud=%lu sensor_baud=%lu mode=%s",
     boardName(), (unsigned long)USB_BAUD, (unsigned long)BAUDS[baudIdx], modeName());
  le();
  Serial.println(F("INFO frame layout is a HYPOTHESIS until frames with a valid checksum repeat on this unit (17 bytes, header 3C 02)"));
  Serial.println(F("INFO voltmeter is approximate, about +-5%: it assumes the UNO 5V rail is exactly 5.00 V"));
  Serial.println(F("INFO eco2 and ech2o are probably estimates, not measured gas concentrations"));
}

static void printHelp() {
  Serial.println(F("HELP keys: v=voltmeter only  r=raw bytes only  f=raw+frames, no voltmeter  a=all (default)  b=next baud (9600,4800,19200,115200)  s=STAT now  ?=help"));
  Serial.println(F("HELP wiring: sensor 5V->UNO 5V, sensor GND->UNO GND, sensor data-out->one breadboard row->UNO D0 and A0. D1 unconnected."));
  Serial.println(F("HELP v mode: A0 is a 0-5 V voltmeter for any pin (Wio header 5V and 3.3V pins, divider node). Never above 5 V."));
  Serial.println(F("HELP tags: INFO HELP MODE BAUD VOLT LEVEL RAW FRAME STAT HINT"));
}

// ---------------------------------------------------------------- stats
static void printStat() {
  lb();
  la("STAT up_s=%lu baud=%lu bytes=%lu headers=%lu frames=%lu valid=%lu cksum_err=%lu cksum_off80=%lu short=%lu junk=%lu int_n=%lu",
     (unsigned long)(millis() / 1000), (unsigned long)BAUDS[baudIdx], (unsigned long)byteCount,
     (unsigned long)cHeaders, (unsigned long)cFrames, (unsigned long)cValid, (unsigned long)cCkErr,
     (unsigned long)cOff80, (unsigned long)cShort, (unsigned long)cJunk, (unsigned long)iN);
  if (iN > 0) {
    la(" int_ms_min=%lu int_ms_mean=%lu int_ms_max=%lu",
       (unsigned long)iMin, (unsigned long)((iSum + iN / 2) / iN), (unsigned long)iMax);
  } else {
    la(" int_ms_min=-1 int_ms_mean=-1 int_ms_max=-1");
  }
  le();
}

// ---------------------------------------------------------------- frame output
static void printFrame(const FrameOut &f) {
  static const char *const NAMES[] = {"OK", "CKSUM", "OFF80", "SHORT"};
  lb();
  la("FRAME seq=%lu t_ms=%lu status=%s len=%u", (unsigned long)f.seq, (unsigned long)f.tMs,
     NAMES[f.status], (unsigned)f.len);
  if (f.len == FRAME_LEN) la(" calc=%02X recv=%02X", (unsigned)f.calc, (unsigned)f.b[16]);
  la(" hdr_bytes=%ld hdr_ms=%ld", (long)f.hdrBytes, (long)f.hdrMs);
  if (f.len == FRAME_LEN) {
    const uint8_t *b = f.b;
    unsigned eco2 = ((unsigned)b[2] << 8) | b[3];
    unsigned ech2o = ((unsigned)b[4] << 8) | b[5];
    unsigned tvoc = ((unsigned)b[6] << 8) | b[7];
    unsigned pm25 = ((unsigned)b[8] << 8) | b[9];
    unsigned pm10 = ((unsigned)b[10] << 8) | b[11];
    bool neg = (b[12] & 0x80) != 0;
    unsigned tInt = b[12] & 0x7F;
    // loose sanity check only: tenths are single digits, RH <= 100, |temp| <= 85
    unsigned plaus = (b[13] <= 9 && b[15] <= 9 && b[14] <= 100 && tInt <= 85) ? 1 : 0;
    la(" eco2=%u ech2o=%u tvoc=%u pm25=%u pm10=%u temp_c=%s%u.%u rh=%u.%u plaus=%u",
       eco2, ech2o, tvoc, pm25, pm10, neg ? "-" : "", tInt, (unsigned)b[13],
       (unsigned)b[14], (unsigned)b[15], plaus);
  }
  la(" hex=");
  for (uint8_t i = 0; i < f.len; i++) la("%02X", (unsigned)f.b[i]);
  le();
}

// Print the pending RAW line, then the frames found in it, then the counters.
// cont = true when the line was cut for length, not by 50 ms of silence.
static void flushLines(bool cont) {
  if (rawLen > 0 && showRaw()) {
    lb();
    la("RAW t_ms=%lu gap_ms=%ld n=%u cont=%u bytes=", (unsigned long)rawT0, (long)rawGap,
       (unsigned)rawLen, cont ? 1u : 0u);
    for (uint8_t i = 0; i < rawLen; i++) la(i ? " %02X" : "%02X", (unsigned)rawBuf[i]);
    le();
  }
  rawLen = 0;
  bool any = qN > 0;
  if (showFrame()) {
    for (uint8_t i = 0; i < qN; i++) printFrame(q[i]);
  }
  qN = 0;
  if (any && showFrame()) printStat();
}

static void queueFrame(uint8_t len, uint8_t status, uint8_t calc) {
  if (qN >= Q_MAX) flushLines(true);
  FrameOut &f = q[qN++];
  memcpy(f.b, fb, len);
  f.len = len;
  f.status = status;
  f.calc = calc;
  f.seq = ++frameSeq;
  f.tMs = curHdrMs;
  f.hdrBytes = curHdrDistBytes;
  f.hdrMs = curHdrDistMs;
}

// ---------------------------------------------------------------- frame check
static void onHeader(uint32_t pos, uint32_t t) {
  cHeaders++;
  curHdrMs = t;
  if (havePrevHdr) {
    uint32_t d = t - prevHdrMs;
    curHdrDistBytes = (int32_t)(pos - prevHdrByte);
    curHdrDistMs = (int32_t)d;
    if (iN == 0 || d < iMin) iMin = d;
    if (iN == 0 || d > iMax) iMax = d;
    iSum += d;
    iN++;
  } else {
    curHdrDistBytes = -1;
    curHdrDistMs = -1;
  }
  havePrevHdr = true;
  prevHdrByte = pos;
  prevHdrMs = t;
}

static void frameFeed(uint8_t b, uint32_t t) {
  uint32_t pos = byteCount++;
  if (fIdx == 0) {
    if (b == 0x3C) { fb[0] = b; fIdx = 1; candByte = pos; candMs = t; }
    else cJunk++;
    return;
  }
  if (fIdx == 1) {
    if (b == 0x02) { fb[1] = b; fIdx = 2; onHeader(candByte, candMs); }
    else if (b == 0x3C) { cJunk++; candByte = pos; candMs = t; }
    else { cJunk += 2; fIdx = 0; }
    return;
  }
  fb[fIdx++] = b;
  if (fIdx == FRAME_LEN) {
    uint8_t sum = 0;
    for (uint8_t i = 0; i < FRAME_LEN - 1; i++) sum = (uint8_t)(sum + fb[i]);
    uint8_t st;
    cFrames++;
    if (sum == fb[FRAME_LEN - 1]) { st = FS_OK; cValid++; }
    else if ((uint8_t)(sum ^ fb[FRAME_LEN - 1]) == 0x80) { st = FS_OFF80; cOff80++; }
    else { st = FS_CKSUM; cCkErr++; }
    queueFrame(FRAME_LEN, st, sum);
    fIdx = 0;
  }
}

// 50 ms of silence: a frame that has started but not finished is reported SHORT.
static void frameSilence() {
  if (fIdx >= 2) { cShort++; queueFrame(fIdx, FS_SHORT, 0); }
  else if (fIdx == 1) cJunk++;
  fIdx = 0;
}

static void onByte(uint8_t b, uint32_t t) {
  if (rawLen == 0) {
    rawGap = haveLast ? (int32_t)(t - lastByteMs) : -1;
    rawT0 = t;
  }
  rawBuf[rawLen++] = b;
  haveLast = true;
  lastByteMs = t;
  frameFeed(b, t);
  if (rawLen >= RAW_LINE_MAX) flushLines(true);
}

static void drainSensor() {
  uint8_t budget = 64;
  while (budget-- && Serial1.available() > 0) {
    int c = Serial1.read();
    if (c < 0) break;
    onByte((uint8_t)c, millis());
  }
}

static void resetListen() {
  uint32_t now = millis();
  rawLen = 0; qN = 0; fIdx = 0;
  haveLast = false; rawGap = -1;
  listenStartMs = now; lastHintMs = now;
  byteCount = 0; havePrevHdr = false;
  curHdrDistBytes = -1; curHdrDistMs = -1;
  cHeaders = cFrames = cValid = cCkErr = cOff80 = cShort = cJunk = 0;
  frameSeq = 0;
  iN = iMin = iMax = iSum = 0;
}

// ---------------------------------------------------------------- voltmeter
static void voltReset() {
  memset(hist, 0, sizeof(hist));
  vN = 0; vMinRaw = 0xFFFF; vMaxRaw = 0;
  vWinStart = millis();
}

// Spread about 2,000 samples evenly over the window, at most ADC_BURST per pass.
static void voltSample() {
  if (!showVolt()) return;
  uint32_t el = millis() - vWinStart;
  uint32_t due = (el >= VOLT_WINDOW_MS) ? VOLT_TARGET_N : ((el + 1) * VOLT_TARGET_N) / VOLT_WINDOW_MS;
  if (due > VOLT_TARGET_N) due = VOLT_TARGET_N;
  for (uint8_t k = 0; k < ADC_BURST && vN < due; k++) {
    int r = analogRead(VOLT_PIN);
    if (r < 0) r = 0;
    if (r > ADC_MAX) r = ADC_MAX;
    hist[r >> 4]++;
    if (r < vMinRaw) vMinRaw = (uint16_t)r;
    if (r > vMaxRaw) vMaxRaw = (uint16_t)r;
    vN++;
  }
}

static void voltReport() {
  if (!showVolt()) return;
  uint32_t el = millis() - vWinStart;
  if (el < VOLT_WINDOW_MS) return;
  // do not print in the middle of a sensor burst (keeps byte timing clean)
  if (burstActive() && el < VOLT_WINDOW_MS + 100) return;
  if (vN == 0) { voltReset(); return; }

  uint32_t half = (vN + 1u) / 2u, cum = 0;
  uint16_t medBin = 0;
  for (uint16_t i = 0; i < HIST_BINS; i++) {
    cum += hist[i];
    if (cum >= half) { medBin = i; break; }
  }
  uint32_t medRaw = (uint32_t)medBin * 16u + 8u;
  if (medRaw < vMinRaw) medRaw = vMinRaw;
  if (medRaw > vMaxRaw) medRaw = vMaxRaw;
  uint16_t lowN = 0;                       // samples below half the median: data bits pulling the line low
  for (uint16_t i = 0; i < medBin / 2; i++) lowN += hist[i];

  uint32_t medMv = rawToMv(medRaw), minMv = rawToMv(vMinRaw), maxMv = rawToMv(vMaxRaw);

  lb();
  la("VOLT pin=A0 n=%u win_ms=%lu min=", (unsigned)vN, (unsigned long)el);
  laV(minMv); la(" med="); laV(medMv); la(" max="); laV(maxMv);
  la(" low_n=%u ref=5.00V_nominal acc=approx_5pct", (unsigned)lowN);
  le();

  lb();
  if (medMv >= 2800 && medMv <= 3600) {
    la("LEVEL 3V3 med="); laV(medMv);
    la(" msg=high level is in the 3.3 V band (2.8-3.6 V)");
  } else if (medMv >= 4300 && medMv <= 5300) {
    la("LEVEL 5V med="); laV(medMv);
    la(" msg=high level is in the 5 V band (4.3-5.3 V): a 3.3 V board needs the 3-resistor divider, never this line directly");
  } else {
    la("LEVEL UNEXPECTED med="); laV(medMv);
    if (medMv < 300) {
      la(" zone=NEAR_0V msg=STOP. Do not connect any 3.3 V board (Wio Terminal, ESP32) to this line. Line is near 0 V: no power, loose wire, or not the data-out pin.");
    } else if (medMv < 2800) {
      la(" zone=0V3_TO_2V8 msg=STOP. Do not connect any 3.3 V board (Wio Terminal, ESP32) to this line. Level is between 0.3 and 2.8 V: floating wire or not a logic output.");
    } else if (medMv < 4300) {
      la(" zone=3V6_TO_4V3 msg=STOP. Do not connect any 3.3 V board (Wio Terminal, ESP32) to this line. May be 3.3 V logic read high because the UNO 5V rail is under 5.00 V: press v, move the A0 wire to the UNO 3.3V pin, true volts = reading x 3.3 / that reading.");
    } else {
      la(" zone=ABOVE_5V3 msg=STOP. Do not connect any 3.3 V board (Wio Terminal, ESP32) to this line. Above 5.3 V.");
    }
  }
  le();

  lastVoltValid = true;
  lastVoltAt = millis();
  lastMedMv = medMv; lastMinMv = minMv; lastMaxMv = maxMv; lastLowN = lowN;
  voltReset();
}

// ---------------------------------------------------------------- hints
static void hintA0() {
  lb();
  if (!lastVoltValid || (uint32_t)(millis() - lastVoltAt) > 2000) {
    la("HINT a0 not measured in this mode: press a to see the line voltage");
  } else if (lastMedMv < 300) {
    la("HINT a0="); laV(lastMedMv);
    la(" line sits near 0 V. A UART output idles high, so this is not a live data-out: no sensor power, loose wire, or wrong pin.");
  } else if (lastMaxMv - lastMinMv < 300 && lastLowN == 0) {
    la("HINT a0="); laV(lastMedMv);
    la(" steady, never dips: nothing is transmitting on this wire. Wrong pin (supply or unconnected pin) or the sensor has not started.");
  } else {
    la("HINT a0 moves min="); laV(lastMinMv); la(" med="); laV(lastMedMv); la(" max="); laV(lastMaxMv);
    la(" but D0 decoded no bytes: if the high level is about 3.3 V, the 5 V UNO R4 input may not register it as high (that alone explains silence; the LEVEL verdict still stands). Otherwise a floating wire or the RS485 variant.");
  }
  le();
}

static void hintCheck() {
  if (!showHint()) return;
  uint32_t now = millis();
  if ((uint32_t)(now - lastHintMs) < HINT_EVERY_MS) return;
  uint32_t lastActivity = haveLast ? lastByteMs : listenStartMs;
  uint32_t silent = now - lastActivity;
  if ((int32_t)silent < 0) silent = 0;

  if (silent >= HINT_EVERY_MS) {
    lb();
    la("HINT code=NO_BYTES silent_s=%lu baud=%lu bytes_so_far=%lu", (unsigned long)(silent / 1000),
       (unsigned long)BAUDS[baudIdx], (unsigned long)byteCount);
    le();
    Serial.println(F("HINT 1 wrong data pin: the 4-pin connector is reported as 5V, GND, not-connected, TXD (order NOT verified on this unit). Move the D0/A0 wire to the other candidate pin. Probing a pin with D0/A0 is safe on the UNO R4."));
    Serial.println(F("HINT 2 no power: check sensor 5V -> UNO 5V and sensor GND -> UNO GND, wires fully seated. A0 near 0 V points here."));
    Serial.println(F("HINT 3 wrong baud: press b to try 4800, 19200, 115200 (expected 9600)."));
    Serial.println(F("HINT 4 RS485 variant: if the module is the RS485 version (A/B pins) a UART pin cannot read it; check the label on the module."));
    Serial.println(F("HINT 5 just powered: allow 30 s once for the first frame."));
    hintA0();
    lastHintMs = now;
  } else if (cHeaders == 0 && byteCount >= 34 && (uint32_t)(now - listenStartMs) >= HINT_EVERY_MS) {
    lb();
    la("HINT code=NO_HEADER bytes=%lu baud=%lu bytes arrive but no 3C 02 header: wrong baud (press b) or a different protocol. Paste the RAW lines.",
       (unsigned long)byteCount, (unsigned long)BAUDS[baudIdx]);
    le();
    lastHintMs = now;
  } else if (cFrames >= 3 && cValid == 0) {
    lb();
    la("HINT code=NO_VALID_CHECKSUM frames=%lu header found but the checksum never matches: the layout hypothesis is wrong for this unit or the line is noisy. Paste the RAW and FRAME lines.",
       (unsigned long)cFrames);
    le();
    lastHintMs = now;
  }
}

// ---------------------------------------------------------------- keys
static void setMode(Mode m) {
  mode = m;
  lb(); la("MODE %s", modeName()); le();
  lastVoltValid = false;
  voltReset();
}

static void pollKeys() {
  uint8_t budget = 8;
  while (budget-- && Serial.available() > 0) {
    int c = Serial.read();
    switch (c) {
      case 'v': case 'V': setMode(MODE_VOLT); break;
      case 'r': case 'R': setMode(MODE_RAW); break;
      case 'f': case 'F': setMode(MODE_FRAMES); break;
      case 'a': case 'A': setMode(MODE_ALL); break;
      case 's': case 'S': printStat(); break;
      case 'b': case 'B':
        baudIdx = (uint8_t)((baudIdx + 1) % N_BAUDS);
        Serial1.end();
        Serial1.begin(BAUDS[baudIdx], SERIAL_8N1);
        resetListen();
        lb(); la("BAUD baud=%lu counters=reset", (unsigned long)BAUDS[baudIdx]); le();
        break;
      case '?': case 'h': case 'H': printBanner(); printHelp(); break;
      default: break;   // ignore newlines and anything else
    }
  }
}

// ---------------------------------------------------------------- arduino
void setup() {
  Serial.begin(USB_BAUD);
  uint32_t t0 = millis();
  while (!Serial && (uint32_t)(millis() - t0) < 2500) { }
  analogReadResolution(14);
  Serial1.begin(BAUDS[baudIdx], SERIAL_8N1);
  resetListen();
  voltReset();
}

void loop() {
  drainSensor();

  // banner once the USB port is open (again if the monitor is reopened on a Minima)
  uint32_t now = millis();
  if ((uint32_t)(now - usbPollAt) >= 250) {
    usbPollAt = now;
    bool up = (bool)Serial;
    if (up && !usbWas) { printBanner(); printHelp(); }
    usbWas = up;
  }

  pollKeys();
  voltSample();
  drainSensor();

  // 50 ms of silence ends the RAW line and any unfinished frame
  if (haveLast && (rawLen > 0 || fIdx > 0 || qN > 0) &&
      (uint32_t)(millis() - lastByteMs) >= RAW_GAP_MS) {
    frameSilence();
    flushLines(false);
  }

  voltReport();
  hintCheck();
}
