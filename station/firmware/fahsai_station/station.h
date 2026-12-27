// station.h: the board-independent behaviour of a Fah Sai station.
// Pure C++, no Arduino dependency: the sketch feeds it bytes and the clock, it emits lines.
// The same code runs in the host tests (test/test_station.cpp).
//
// Honesty rules implemented here:
//   - a reading line is emitted for every checksum-valid frame, with its raw bytes, and for
//     nothing else; the values are never judged or dropped here (the laptop flags them);
//   - nothing is ever invented, repeated or interpolated;
//   - the screen model (View) never presents a value as current once it is older than 6 s,
//     and never presents host data marked "fixture" as a measurement.
#ifndef FAHSAI_STATION_H
#define FAHSAI_STATION_H

#include <stddef.h>
#include <stdint.h>

#include "m702.h"
#include "proto.h"

namespace fahsai {

const uint32_t TIMEOUT_MS = 6000;        // no valid frame for this long: `e timeout`, repeated
const uint32_t STALE_MS = 6000;          // a value older than this is not current
const uint32_t LINK_TIMEOUT_MS = 6000;   // no valid D line for this long: no link
const uint32_t HELLO_PERIOD_MS = 30000;
const uint32_t ROLE_REVERT_MS = 30000;   // a display board that stopped getting frames reverts
// Warm-up of the VOC element (eCO2, eCH2O, TVOC only). 120 s is the figure on the page that
// quotes the module specification; it is an assumption, not a datasheet value we hold.
const uint32_t WARMUP_MS = 120000;

enum Role { ROLE_SENSOR = 0, ROLE_DISPLAY = 1 };

struct Config {
  const char* fw;       // "fahsai-station 0.1.0"
  const char* board;    // "wio_terminal" | "uno_r4" | "esp32s3"
  const char* sensor;   // "M702-UART"
  bool has_display;     // has a screen and accepts D lines
  // true: always role sensor (UNO R4, ESP32-S3).
  // false: starts as display, becomes sensor while valid frames arrive (Wio Terminal).
  bool fixed_sensor;
};

// Where a line goes. A board without Wi-Fi only ever sees LINK_USB set.
const uint8_t LINK_USB = 1;
const uint8_t LINK_WIFI = 2;
const uint8_t LINK_ALL = LINK_USB | LINK_WIFI;

// Every line is offered once with the links it is meant for. `hello` on a wireless board is
// offered twice, once per link, because its "link" key names the channel it travels on.
typedef void (*EmitFn)(void* ctx, uint8_t links, const char* line, size_t len);

// Wireless boards only: writes the extra hello keys for one link (proto::build_hello_extra).
typedef size_t (*HelloExtraFn)(void* ctx, uint8_t link, char* out, size_t cap);

// What the screen should show right now.
struct View {
  enum Kind { NO_LINK = 0, NO_SENSOR_DATA, LIVE, STALE };
  enum Source { SRC_NONE = 0, SRC_LOCAL, SRC_HOST };
  Kind kind;
  Source source;
  bool simulated;       // host data marked fixture: never a measurement
  bool has_pm25, has_pm10, has_tc, has_rh;
  int32_t pm25, pm10;   // ug/m3
  int32_t tc_x10, rh_x10;
  bool age_known;
  uint32_t age_ms;      // age of the values (LIVE, STALE) or of the last local frame
  // Sensor on our own header only (no laptop judges those values): the measured channel is
  // outside the module's stated range. The number is still shown, greyed.
  bool oor_pm25, oor_pm10, oor_tc, oor_rh;
  bool voc_warming;     // VOC element warming up; PM, temperature, humidity are unaffected
  bool quality_bad;     // bridge flagged the record `range` or `stuck`
  bool rh_high;         // bridge flagged `rh_high`
  bool has_seq;
  uint32_t seq;
  char src[16];         // host data: board name of the sensor source
};

struct HostCounters {
  uint32_t lines;       // complete lines received
  uint32_t queries;     // "?"
  uint32_t d_ok;        // D lines accepted
  uint32_t d_bad;       // D lines rejected by the parser
  uint32_t d_ignored;   // D lines on a board without a screen
  uint32_t unknown;     // anything else
  uint32_t overflow;    // lines longer than the buffer, dropped whole
};

class Station {
 public:
  Station();

  // Sends the first hello.
  void begin(const Config& cfg, uint32_t boot_id, uint32_t now_ms, EmitFn emit, void* ctx);

  // Wireless boards: hello gains the keys of interface section 10. Call before begin().
  void set_hello_extra(HelloExtraFn fn, void* ctx) {
    hello_extra_ = fn;
    hello_extra_ctx_ = ctx;
  }
  // Sends hello now (a "?" arrived on a link this class does not read itself).
  void announce(uint32_t now_ms) { send_hello(now_ms); }
  // The board could not read the sensor from block_start_ms to now_ms (a blocking network
  // call) and has thrown the piled-up bytes away. Drops a half-read frame and counts it.
  // That silence says nothing about the sensor: it starts no timeout and no new warm-up.
  void note_blind(uint32_t block_start_ms, uint32_t now_ms);
  uint32_t blind_count() const { return blind_count_; }

  void sensor_byte(uint8_t b, uint32_t now_ms);  // one byte from the M702
  void host_byte(uint8_t b, uint32_t now_ms);    // one byte from the laptop
  void tick(uint32_t now_ms);                    // call every loop pass

  void view(uint32_t now_ms, View* out) const;

  Role role() const { return role_; }
  uint32_t boot_id() const { return boot_; }
  uint32_t seq() const { return seq_; }
  bool warm() const { return warm_active_; }
  const Config& config() const { return cfg_; }
  const m702::Counters& sensor_counters() const { return parser_.counters(); }
  const HostCounters& host_counters() const { return host_; }

  // Last valid local frame. `fresh` is false once it is older than STALE_MS.
  bool has_local() const { return have_valid_; }
  bool local_fresh() const { return local_fresh_; }
  uint32_t local_age_ms(uint32_t now_ms) const;  // saturates once not fresh for long
  const m702::Reading& local_reading() const { return reading_; }
  const uint8_t* local_raw() const { return raw_; }

  // Last accepted D line.
  bool has_host() const { return have_d_; }
  bool host_fresh() const { return host_fresh_; }
  uint32_t host_rx_age_ms(uint32_t now_ms) const;
  const proto::DisplayUpdate& host_update() const { return d_; }

 private:
  void send_hello(uint32_t now_ms);
  void send_error(uint32_t now_ms, const char* code, const uint8_t* raw);
  void on_reading(uint32_t now_ms);
  void on_host_line(uint32_t now_ms);
  void emit(uint8_t links, const char* line, size_t len);

  Config cfg_;
  EmitFn emit_;
  void* emit_ctx_;
  HelloExtraFn hello_extra_;
  void* hello_extra_ctx_;
  char obuf_[proto::OUT_LINE_CAP];  // one line is built at a time; kept off the stack
  uint32_t boot_;
  Role role_;
  uint32_t seq_;

  m702::Parser parser_;
  bool have_valid_;
  bool local_fresh_;
  bool local_age_saturated_;
  uint32_t last_valid_ms_;
  m702::Reading reading_;
  uint8_t raw_[m702::FRAME_LEN];

  uint32_t timeout_ref_ms_;
  uint32_t gap_ref_ms_;   // last moment the sensor was known alive, for the warm-up rule
  bool gap_stale_;
  uint32_t blind_count_;
  uint32_t hello_ms_;
  bool warm_active_;
  uint32_t warm_start_ms_;

  char hbuf_[proto::HOST_LINE_MAX + 1];
  size_t hlen_;
  bool hoverflow_;
  HostCounters host_;

  bool have_d_;
  bool host_fresh_;
  uint32_t d_rx_ms_;
  proto::DisplayUpdate d_;
};

}  // namespace fahsai

#endif
