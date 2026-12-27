// netstate.h: the Arduino-free part of the wireless station (interface section 10).
// It decides WHAT to do next (join a network, open our own, wait) and WHEN to announce;
// the board file net_r4wifi.cpp does it with the Wi-Fi module. Covered by the host tests.
//
// Network policy (builder's decision, 26 Dec):
//   1. Configured networks are tried in order (1, then 2, ...), repeating, with pauses of
//      5, 10, 20, 30 s between tries. Whichever joins is used. After a drop, 1 is first again.
//   2. If none has been joined for AP_FALLBACK_AFTER_MS, the station opens its own network
//      (access point) and serves the same TCP port there.
//   3. In access-point mode with no TCP client, every AP_RETRY_STA_EVERY_MS it leaves for one
//      try on each configured network and comes back if none joins. With a client, it stays.
//   4. Pin D7 tied to GND at start forces access-point mode at once and keeps it.
#ifndef FAHSAI_NETSTATE_H
#define FAHSAI_NETSTATE_H

#include <stddef.h>
#include <stdint.h>

#include "proto.h"

namespace fahsai {

const uint16_t NET_TCP_PORT = 8788;
const uint16_t NET_BEACON_PORT = 8789;
const uint32_t NET_LINE_PERIOD_MS = 30000;      // a `net` line at least this often
const uint32_t NET_BEACON_PERIOD_MS = 5000;
const uint32_t AP_FALLBACK_AFTER_MS = 180000;   // no network joined for this long: own network
const uint32_t AP_RETRY_STA_EVERY_MS = 120000;  // own network, no client: look for home again
const uint32_t AP_START_RETRY_MS = 10000;       // own network did not start: try again
// After a network call that kept the board busy for longer than this, the sensor bytes
// that piled up meanwhile are thrown away, so a late frame is never reported as fresh.
const uint32_t NET_BLIND_MS = 1000;

// Pause before the next join attempt, by the number of failures in a row: 5, 10, 20, 30 s.
uint32_t rejoin_pause_ms(unsigned failures_in_a_row);

enum NetAction { NET_NONE = 0, NET_JOIN, NET_START_AP };

class NetState {
 public:
  NetState();

  // networks: how many are configured. ap_configured: our own network has a name and a
  // password. ap_forced: D7 was tied to GND at start. With nothing configured: "off".
  void begin(unsigned networks, bool ap_configured, bool ap_forced, uint32_t now_ms);
  void set_dev(const uint8_t mac[6]);

  // What the board should do now. NET_JOIN: try network join_index() (this blocks).
  // NET_START_AP: open our own network.
  NetAction poll(uint32_t now_ms);
  unsigned join_index() const { return index_; }
  // Between tries on the configured networks: the module may come back by itself.
  bool waiting_to_join() const { return mode_ == M_JOINING; }

  void join_started(const char* ssid);
  void join_ok(const char* ip, bool has_rssi, int rssi, uint32_t now_ms);
  void join_failed(uint32_t now_ms);
  void link_lost(uint32_t now_ms);  // it was up, now the module says it is not

  void ap_started(const char* ssid, const char* ip, uint32_t now_ms);
  void ap_failed(uint32_t now_ms);

  // The Wi-Fi module stopped answering: whatever link there was is gone.
  void module_lost(uint32_t now_ms);

  void set_rssi(bool has, int rssi);
  void set_clients(unsigned n, uint32_t now_ms);

  // True when a `net` line is due: something changed, or 30 s passed. With `mark` true the
  // line counts as sent now.
  bool net_line_due(uint32_t now_ms, bool mark);
  bool beacon_due(uint32_t now_ms, bool mark);

  const proto::NetInfo& info() const { return info_; }
  unsigned failures() const { return failures_; }
  bool ap_forced() const { return ap_forced_; }

 private:
  enum Mode { M_OFF = 0, M_JOINING, M_UP, M_AP_STARTING, M_AP, M_AP_PROBING };
  void changed() { dirty_ = true; }
  void enter_joining(uint32_t now_ms, unsigned failures);
  void enter_ap_starting(uint32_t when_ms);
  void clear_link();

  proto::NetInfo info_;
  Mode mode_;
  unsigned networks_;
  bool ap_configured_;
  bool ap_forced_;
  unsigned index_;
  unsigned failures_;
  unsigned probe_left_;
  uint32_t next_join_ms_;
  uint32_t down_since_ms_;
  uint32_t next_ap_try_ms_;
  uint32_t ap_idle_since_ms_;
  bool dirty_;
  bool net_sent_;
  uint32_t net_line_ms_;
  bool beacon_sent_;
  uint32_t beacon_ms_;
};

// The UNO R4 WiFi's 12x8 LED matrix, so the address can be read off a board that is on a
// wall charger. out[row][col], 1 = lit, row 0 = top.
//   joined:        the last number of the IP address (0-255), in 3x5 digits
//   own network:   the letters AP
//   not connected: one dot walking along the middle row
//   bottom row:    left dot changes with every valid sensor frame (`beat`),
//                  right dot is lit while a TCP client is connected
// The bottom row also tells which way up to read the matrix.
const int MATRIX_ROWS = 8;
const int MATRIX_COLS = 12;
void matrix_render(const proto::NetInfo& n, bool beat, uint32_t now_ms,
                   uint8_t out[MATRIX_ROWS][MATRIX_COLS]);

// Finds "?" lines in what a TCP client sends. Anything else is ignored.
class QueryScanner {
 public:
  QueryScanner() : len_(0), other_(false) {}
  void reset() {
    len_ = 0;
    other_ = false;
  }
  // Feed one byte; true when a line that is just "?" (spaces allowed) has ended.
  bool feed(uint8_t b);

 private:
  unsigned len_;  // number of '?' seen on this line
  bool other_;    // the line holds something else
};

}  // namespace fahsai

#endif
