// display_wio.cpp: the Wio Terminal screen. Compiled only for the Wio Terminal.
//
// The screen draws what Station::view() says and nothing else. Rules it keeps:
//   - a value is drawn in full white only when it is live, real and not flagged;
//   - with the sensor on the Wio's own header the values are shown as they are; a measured
//     channel outside the module's stated range is greyed and the status says OUT OF RANGE;
//   - stale values are grey and carry their age; with no data there are dashes;
//   - host data marked "fixture" gets the word SIMULATED across the screen;
//   - no air-quality colours, no health wording, no eCO2/eCH2O on the main page;
//   - during VOC warm-up the particle, temperature and humidity values are NOT greyed
//     (warm-up concerns eCO2, eCH2O and TVOC only); a small note says "VOC warming up".
//
// Library: TFT_eSPI.h as bundled with the Seeed core (Seeed_Arduino_LCD 1.6.0). The whole
// screen is drawn into an 8-bit sprite (76.8 kB) and pushed in one go, so nothing flickers.
#include "board_config.h"

#if FAHSAI_BOARD_WIO

#include <Arduino.h>
#include <TFT_eSPI.h>
#include <stdio.h>
#include <string.h>

#include "display_wio.h"

using fahsai::View;

namespace {

TFT_eSPI tft;
TFT_eSprite spr = TFT_eSprite(&tft);

const int16_t W = 320;
const int16_t H = 240;
const uint32_t REDRAW_MS = 250;
const uint32_t DEBOUNCE_MS = 30;

bool g_sprite_ok = false;
bool g_diag = false;
bool g_force = true;
uint32_t g_last_draw_ms = 0;
bool g_btn_raw = false;
bool g_btn_stable = false;
uint32_t g_btn_change_ms = 0;

// Neutral palette. The values sit on exact RGB332 levels, which is what the 8-bit sprite
// stores. RGB332 has no neutral mid grey (the nearest two are slightly olive and slightly
// lilac), and a tinted number on an air display could be read as an air-quality colour.
// So the grey used for stale, simulated and flagged values is a one-pixel checkerboard of
// those two, which averages to a neutral grey: see neutral_grey().
uint16_t C_BG, C_FG, C_DIM, C_LABEL, C_RULE, C_TITLE;
uint8_t* g_buf = nullptr;      // the sprite's 8-bit frame buffer, row by row
const uint8_t DIM_A8 = 0x6D;   // RGB332 (3,3,1): what C_DIM is stored as
const uint8_t DIM_B8 = 0x92;   // RGB332 (4,4,2)

void neutral_grey() {
  uint8_t* p = g_buf;
  for (int16_t y = 0; y < H; y++) {
    for (int16_t x = 0; x < W; x++, p++) {
      if (*p == DIM_A8 && ((x ^ y) & 1)) *p = DIM_B8;
    }
  }
}

int16_t text(const char* s, int16_t x, int16_t y, uint8_t font, uint16_t color,
             uint8_t datum = TL_DATUM) {
  spr.setTextDatum(datum);
  spr.setTextColor(color);  // foreground only: the sprite is cleared for every frame
  return spr.drawString(s, x, y, font);
}

// Small print must never lose its tail silently (a clipped number reads as another
// number): if a string is too wide from x, it is shortened and ends in "..".
void fit(char* s, int16_t x, uint8_t font) {
  size_t n = strlen(s);
  if (x + spr.textWidth(s, font) < W - 2) return;
  while (n > 2 && x + spr.textWidth(s, font) + spr.textWidth("..", font) >= W - 2) s[--n] = 0;
  if (n + 2 < 96) {
    s[n] = '.';
    s[n + 1] = '.';
    s[n + 2] = 0;
  }
}

void fmt_int(char* out, size_t cap, bool has, int32_t v) {
  if (has) snprintf(out, cap, "%ld", (long)v);
  else snprintf(out, cap, "--");
}

void fmt_x10(char* out, size_t cap, bool has, int32_t v) {
  if (!has) {
    snprintf(out, cap, "--");
    return;
  }
  const bool neg = v < 0;
  const long a = neg ? -(long)v : (long)v;
  snprintf(out, cap, "%s%ld.%ld", neg ? "-" : "", a / 10, a % 10);
}

// "12 s", "5 min", "3 h": for "... ago".
void fmt_age(char* out, size_t cap, uint32_t ms) {
  const unsigned long s = ms / 1000;
  if (ms == 0xFFFFFFFFul) snprintf(out, cap, "very long");
  else if (s < 120) snprintf(out, cap, "%lu s", s);
  else if (s < 7200) snprintf(out, cap, "%lu min", s / 60);
  else snprintf(out, cap, "%lu h", s / 3600);
}

// The fonts are ASCII only, so the unit is assembled: "ug/m", a tail on the u to make it
// a micro sign, and a small raised 3. Returns the width.
int16_t ugm3_width(uint8_t font) {
  return spr.textWidth("ug/m", font) + 1 + spr.textWidth("3", font == 4 ? 2 : 1);
}

int16_t draw_ugm3(int16_t x, int16_t y, uint8_t font, uint16_t color) {
  int16_t w = text("ug/m", x, y, font, color);
  if (font == 4) {
    spr.fillRect(x + 2, y + 17, 2, 7, color);
    w += 1 + text("3", x + w + 1, y - 2, 2, color);
  } else {
    spr.drawFastVLine(x, y + 11, 4, color);
    w += 1 + text("3", x + w + 1, y + 1, 1, color);
  }
  return w;
}

// One of the three lower values: big digits, a smaller font if they would not fit.
void draw_value(const char* s, int16_t cx, uint16_t color) {
  if (spr.textWidth(s, 6) <= 102) text(s, cx, 153, 6, color, TC_DATUM);
  else text(s, cx, 161, 4, color, TC_DATUM);
}

void draw_main(const View& v, const fahsai::Station& st) {
  // Full white only for a value that is live, real and not flagged by the bridge.
  const bool current = v.kind == View::LIVE && !v.simulated && !v.quality_bad;
  const uint16_t c_pm25 = (current && !v.oor_pm25) ? C_FG : C_DIM;
  const uint16_t c_pm10 = (current && !v.oor_pm10) ? C_FG : C_DIM;
  const uint16_t c_tc = (current && !v.oor_tc) ? C_FG : C_DIM;
  const uint16_t c_rh = (current && !v.oor_rh) ? C_FG : C_DIM;
  const bool any_oor = v.oor_pm25 || v.oor_pm10 || v.oor_tc || v.oor_rh;
  char buf[96];
  char age[16];

  spr.fillSprite(C_BG);
  spr.setTextSize(1);

  // Title bar, with where the data comes from.
  text("Fah Sai air station", 4, 0, 4, C_TITLE);
  const char* marker = v.source == View::SRC_HOST    ? "via laptop"
                       : v.source == View::SRC_LOCAL ? "sensor attached"
                                                     : "";
  text(marker, 314, 6, 2, C_LABEL, TR_DATUM);
  spr.drawFastHLine(0, 27, W, C_RULE);

  // PM2.5, very large.
  text("PM2.5", 6, 30, 4, C_LABEL);
  draw_ugm3(314 - ugm3_width(4), 30, 4, C_LABEL);
  fmt_int(buf, sizeof(buf), v.has_pm25, v.pm25);
  text(buf, W / 2, 56, 8, c_pm25, TC_DATUM);
  spr.drawFastHLine(0, 133, W, C_RULE);

  // PM10 | temperature | humidity.
  static const int16_t cx[3] = {53, 160, 267};
  {
    const int16_t lw = spr.textWidth("PM10 ", 2) + ugm3_width(2);
    int16_t x = cx[0] - lw / 2;
    x += text("PM10 ", x, 136, 2, C_LABEL);
    draw_ugm3(x, 136, 2, C_LABEL);
  }
  {
    const int16_t wt = spr.textWidth("Temp ", 2);
    const int16_t wc = spr.textWidth("C", 2);
    const int16_t x = cx[1] - (wt + 6 + wc) / 2;
    text("Temp ", x, 136, 2, C_LABEL);
    spr.drawCircle(x + wt + 2, 136 + 5, 2, C_LABEL);  // degree sign
    text("C", x + wt + 6, 136, 2, C_LABEL);
  }
  text("Humidity %", cx[2], 136, 2, C_LABEL, TC_DATUM);
  spr.drawFastVLine(106, 138, 50, C_RULE);
  spr.drawFastVLine(213, 138, 50, C_RULE);

  fmt_int(buf, sizeof(buf), v.has_pm10, v.pm10);
  draw_value(buf, cx[0], c_pm10);
  fmt_x10(buf, sizeof(buf), v.has_tc, v.tc_x10);
  draw_value(buf, cx[1], c_tc);
  fmt_x10(buf, sizeof(buf), v.has_rh, v.rh_x10);
  draw_value(buf, cx[2], c_rh);

  // Status line: one keyword, and a short note when it fits.
  const char* kw = "NO LINK";
  bool inverse = true;
  char note[48];
  note[0] = 0;
  if (v.simulated) {
    kw = "SIMULATED";
    snprintf(note, sizeof(note), "%s",
             v.kind == View::STALE            ? "not a measurement, stale"
             : v.kind == View::NO_SENSOR_DATA ? "no data"
                                              : "not a measurement");
  } else if (v.kind == View::LIVE) {
    if (v.quality_bad) {
      kw = "QUALITY FLAG";
      snprintf(note, sizeof(note), "range or stuck");
    } else {
      if (any_oor) {
        kw = "OUT OF RANGE";  // a grey number is outside the module's stated range
      } else {
        kw = "OK";
        inverse = false;
      }
      snprintf(note, sizeof(note), "%s%s%s", v.voc_warming ? "VOC warming up" : "",
               (v.voc_warming && v.rh_high) ? ", " : "", v.rh_high ? "humidity high" : "");
    }
  } else if (v.kind == View::STALE) {
    kw = "STALE";
    if (v.age_known) {
      fmt_age(age, sizeof(age), v.age_ms);
      snprintf(note, sizeof(note), "last reading %s ago", age);
    } else {
      snprintf(note, sizeof(note), "age unknown");
    }
  } else if (v.kind == View::NO_SENSOR_DATA) {
    kw = "NO SENSOR DATA";
  }
  const int16_t kw_w = spr.textWidth(kw, 4);
  int16_t note_x;
  if (inverse) {
    spr.fillRect(0, 193, kw_w + 12, 26, C_FG);
    text(kw, 6, 194, 4, C_BG);
    note_x = kw_w + 20;
  } else {
    text(kw, 6, 194, 4, C_FG);
    note_x = 6 + kw_w + 10;
  }
  if (note[0] && note_x + spr.textWidth(note, 2) <= W - 4) text(note, note_x, 199, 2, C_LABEL);

  // Small print: frame count and age.
  buf[0] = 0;
  if (v.kind == View::LIVE) {
    snprintf(age, sizeof(age), "%lu.%lu s", (unsigned long)(v.age_ms / 1000),
             (unsigned long)((v.age_ms % 1000) / 100));
    if (v.source == View::SRC_LOCAL) {
      const m702::Counters& c = st.sensor_counters();
      const unsigned long errs = (unsigned long)(c.err_checksum + c.err_cksum_off80);
      if (errs) {
        snprintf(buf, sizeof(buf), "frames %lu   age %s   rejected %lu", (unsigned long)v.seq,
                 age, errs);
      } else {
        snprintf(buf, sizeof(buf), "frames %lu   age %s", (unsigned long)v.seq, age);
      }
    } else if (v.has_seq) {
      snprintf(buf, sizeof(buf), "seq %lu   age %s   src %s", (unsigned long)v.seq, age,
               v.src[0] ? v.src : "?");
    } else {
      snprintf(buf, sizeof(buf), "age %s   src %s", age, v.src[0] ? v.src : "?");
    }
  } else if (v.kind == View::STALE) {
    snprintf(buf, sizeof(buf), "seq %lu   src %s", (unsigned long)v.seq, v.src[0] ? v.src : "?");
  } else if (v.kind == View::NO_SENSOR_DATA) {
    if (v.source == View::SRC_LOCAL) {
      fmt_age(age, sizeof(age), v.age_ms);
      snprintf(buf, sizeof(buf), "last valid frame %s ago   frames %lu", age,
               (unsigned long)v.seq);
    } else {
      snprintf(buf, sizeof(buf), "the laptop has no reading");
    }
  } else {
    snprintf(buf, sizeof(buf), "no data from laptop, no sensor on header");
  }
  fit(buf, 6, 2);
  text(buf, 6, 223, 2, C_LABEL);

  // Simulated data never looks like a measurement.
  if (v.simulated) {
    spr.setTextSize(2);
    text("SIMULATED", W / 2, 93, 4, C_FG, MC_DATUM);
    spr.setTextSize(1);
  }
}

void draw_diag(const View& v, const fahsai::Station& st, uint32_t now_ms, uint32_t tx_dropped) {
  static const char* const KIND[] = {"NO LINK", "NO SENSOR DATA", "LIVE", "STALE"};
  static const char* const SOURCE[] = {"no source", "sensor on header", "via laptop"};
  static const char* const DSTATE[] = {"live", "stale", "no_data"};
  const m702::Counters& sc = st.sensor_counters();
  const fahsai::HostCounters& hc = st.host_counters();
  char b[96];
  char age[16];
  int16_t y = 29;

  spr.fillSprite(C_BG);
  spr.setTextSize(1);
  text("Diagnostics", 4, 0, 4, C_TITLE);
  text("key A: back", 314, 6, 2, C_LABEL, TR_DATUM);
  spr.drawFastHLine(0, 27, W, C_RULE);

  auto line = [&](uint16_t color) {
    fit(b, 4, 2);
    text(b, 4, y, 2, color);
    y += 15;
  };

  snprintf(b, sizeof(b), "%s   boot %08lx", st.config().fw, (unsigned long)st.boot_id());
  line(C_FG);
  snprintf(b, sizeof(b), "board %s   role %s   up %lu s", st.config().board,
           st.role() == fahsai::ROLE_SENSOR ? "sensor" : "display",
           (unsigned long)(now_ms / 1000));
  line(C_FG);
  snprintf(b, sizeof(b), "screen: %s, %s%s", KIND[v.kind], SOURCE[v.source],
           v.simulated ? ", SIMULATED" : "");
  line(C_FG);

  snprintf(b, sizeof(b), "Sensor on header pin 10 (Serial1 RX)");
  line(C_TITLE);
  snprintf(b, sizeof(b), "bytes %lu  valid %lu  skipped %lu", (unsigned long)sc.bytes,
           (unsigned long)sc.ok, (unsigned long)sc.discarded);
  line(C_FG);
  snprintf(b, sizeof(b), "bad: checksum %lu  off80 %lu   fraction>9 %lu",
           (unsigned long)sc.err_checksum, (unsigned long)sc.err_cksum_off80,
           (unsigned long)sc.frac_clamped);
  line(C_FG);

  // Anything from an old frame is grey and says how old it is.
  const bool fresh = st.local_fresh();
  const uint16_t c_local = fresh ? C_FG : C_DIM;
  if (st.has_local()) {
    fmt_age(age, sizeof(age), st.local_age_ms(now_ms));
    snprintf(b, sizeof(b), "last valid frame %s ago%s", age, fresh ? "" : "  (old)");
    line(c_local);
    char hex[2 * m702::FRAME_LEN + 1];
    proto::hex_encode(st.local_raw(), m702::FRAME_LEN, hex, sizeof(hex));
    snprintf(b, sizeof(b), "raw %s", hex);
    line(c_local);
    const m702::Reading& r = st.local_reading();
    snprintf(b, sizeof(b), "%sestimate eCO2 %u ppm, eCH2O %u ug/m3", fresh ? "" : "old ",
             (unsigned)r.eco2_ppm, (unsigned)r.ech2o_ugm3);
    line(c_local);
    snprintf(b, sizeof(b), "%sTVOC %u ug/m3 (indicative), warm-up %s", fresh ? "" : "old ",
             (unsigned)r.tvoc_ugm3, st.warm() ? "yes" : "no");
    line(c_local);
  } else {
    snprintf(b, sizeof(b), "last valid frame: none since start");
    line(C_DIM);
    snprintf(b, sizeof(b), "raw -");
    line(C_DIM);
    snprintf(b, sizeof(b), "estimates (eCO2, eCH2O): none");
    line(C_DIM);
    snprintf(b, sizeof(b), "TVOC: none");
    line(C_DIM);
  }

  snprintf(b, sizeof(b), "Laptop link");
  line(C_TITLE);
  snprintf(b, sizeof(b), "D ok %lu  bad %lu  ? %lu  other %lu", (unsigned long)hc.d_ok,
           (unsigned long)hc.d_bad, (unsigned long)hc.queries, (unsigned long)hc.unknown);
  line(C_FG);
  if (st.has_host()) {
    const proto::DisplayUpdate& d = st.host_update();
    if (st.host_fresh()) {
      const uint32_t a = st.host_rx_age_ms(now_ms);
      snprintf(b, sizeof(b), "last D %lu.%lu s ago: %s %s%s", (unsigned long)(a / 1000),
               (unsigned long)((a % 1000) / 100), DSTATE[d.state], d.src[0] ? d.src : "-",
               d.fixture ? " FIXTURE" : "");
      line(C_FG);
    } else {
      snprintf(b, sizeof(b), "last D more than 6 s ago: link down");
      line(C_DIM);
    }
  } else {
    snprintf(b, sizeof(b), "last D: none since start");
    line(C_DIM);
  }
  snprintf(b, sizeof(b), "not sent %lu   too long %lu", (unsigned long)tx_dropped,
           (unsigned long)hc.overflow);
  line(C_FG);
}

}  // namespace

void wio_display_begin() {
  pinMode(WIO_KEY_A, INPUT_PULLUP);

  tft.begin();
  tft.setRotation(3);
  tft.fillScreen(TFT_BLACK);
  pinMode(LCD_BACKLIGHT, OUTPUT);
  digitalWrite(LCD_BACKLIGHT, HIGH);

  C_BG = TFT_BLACK;
  C_FG = TFT_WHITE;
  C_DIM = tft.color565(109, 109, 85);  // stored as DIM_A8, then dithered to neutral
  C_LABEL = tft.color565(182, 182, 170);
  C_RULE = tft.color565(73, 73, 85);
  C_TITLE = tft.color565(109, 219, 255);

  spr.setColorDepth(8);
  g_buf = (uint8_t*)spr.createSprite(W, H);
  g_sprite_ok = g_buf != nullptr;
  if (!g_sprite_ok) {
    // Should not happen (76.8 kB of 192 kB). Say so instead of showing a blank screen.
    tft.setTextColor(TFT_WHITE, TFT_BLACK);
    tft.drawString("Fah Sai air station", 4, 4, 4);
    tft.drawString("screen buffer could not be allocated", 4, 44, 2);
    tft.drawString("serial output is not affected", 4, 64, 2);
  }
  g_force = true;
}

void wio_display_tick(const fahsai::Station& station, uint32_t now_ms, uint32_t tx_dropped) {
  // Button A (active low), debounced: toggles the diagnostics page.
  const bool raw = digitalRead(WIO_KEY_A) == LOW;
  if (raw != g_btn_raw) {
    g_btn_raw = raw;
    g_btn_change_ms = now_ms;
  } else if (raw != g_btn_stable && (uint32_t)(now_ms - g_btn_change_ms) >= DEBOUNCE_MS) {
    g_btn_stable = raw;
    if (raw) {
      g_diag = !g_diag;
      g_force = true;
    }
  }

  if (!g_sprite_ok) return;
  if (!g_force && (uint32_t)(now_ms - g_last_draw_ms) < REDRAW_MS) return;
  g_force = false;
  g_last_draw_ms = now_ms;

  View v;
  station.view(now_ms, &v);
  if (g_diag) draw_diag(v, station, now_ms, tx_dropped);
  else draw_main(v, station);
  neutral_grey();
  spr.pushSprite(0, 0);
}

#endif  // FAHSAI_BOARD_WIO
