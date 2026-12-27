// netstate.cpp: see netstate.h. Pure C++, no Arduino dependency.
#include "netstate.h"

#include <stdio.h>
#include <string.h>

namespace fahsai {

uint32_t rejoin_pause_ms(unsigned failures_in_a_row) {
  switch (failures_in_a_row) {
    case 0: return 0;
    case 1: return 5000;
    case 2: return 10000;
    case 3: return 20000;
    default: return 30000;
  }
}

static void copy_str(char* dst, size_t cap, const char* src) {
  if (!cap) return;
  size_t n = src ? strlen(src) : 0;
  if (n >= cap) n = cap - 1;
  if (n) memcpy(dst, src, n);
  dst[n] = 0;
}

NetState::NetState()
    : mode_(M_OFF),
      networks_(0),
      ap_configured_(false),
      ap_forced_(false),
      index_(0),
      failures_(0),
      probe_left_(0),
      next_join_ms_(0),
      down_since_ms_(0),
      next_ap_try_ms_(0),
      ap_idle_since_ms_(0),
      dirty_(true),
      net_sent_(false),
      net_line_ms_(0),
      beacon_sent_(false),
      beacon_ms_(0) {
  memset(&info_, 0, sizeof(info_));
  info_.wifi = proto::WIFI_OFF;
}

void NetState::clear_link() {
  info_.ip[0] = 0;
  info_.has_rssi = false;
  info_.clients = 0;
}

void NetState::enter_joining(uint32_t now_ms, unsigned failures) {
  mode_ = M_JOINING;
  info_.wifi = proto::WIFI_JOINING;
  clear_link();
  index_ = 0;  // network 1 is always tried first
  failures_ = failures;
  next_join_ms_ = now_ms + rejoin_pause_ms(failures);
  down_since_ms_ = now_ms;
  changed();
}

void NetState::enter_ap_starting(uint32_t when_ms) {
  mode_ = M_AP_STARTING;
  info_.wifi = proto::WIFI_JOINING;  // not reachable yet
  clear_link();
  next_ap_try_ms_ = when_ms;
  changed();
}

void NetState::begin(unsigned networks, bool ap_configured, bool ap_forced, uint32_t now_ms) {
  networks_ = networks;
  ap_configured_ = ap_configured;
  ap_forced_ = ap_forced && ap_configured;
  index_ = 0;
  failures_ = 0;
  probe_left_ = 0;
  info_.ssid[0] = 0;
  info_.rejoins = 0;
  clear_link();
  if (networks == 0 && !ap_configured) {
    mode_ = M_OFF;
    info_.wifi = proto::WIFI_OFF;
    info_.port = 0;
    changed();
    return;
  }
  info_.port = NET_TCP_PORT;
  if (ap_forced_ || networks == 0) {
    enter_ap_starting(now_ms);  // forced by D7, or our own network is all there is
  } else {
    enter_joining(now_ms, 0);
  }
}

void NetState::set_dev(const uint8_t mac[6]) {
  snprintf(info_.dev, sizeof(info_.dev), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2],
           mac[3], mac[4], mac[5]);
}

NetAction NetState::poll(uint32_t now_ms) {
  switch (mode_) {
    case M_JOINING:
      if (ap_configured_ && (uint32_t)(now_ms - down_since_ms_) >= AP_FALLBACK_AFTER_MS) {
        enter_ap_starting(now_ms);
        return NET_START_AP;
      }
      if (networks_ && (int32_t)(now_ms - next_join_ms_) >= 0) return NET_JOIN;
      return NET_NONE;
    case M_AP_STARTING:
      return (int32_t)(now_ms - next_ap_try_ms_) >= 0 ? NET_START_AP : NET_NONE;
    case M_AP:
      // Nobody is using our own network: go and see whether a configured one is back.
      if (!ap_forced_ && networks_ && info_.clients == 0 &&
          (uint32_t)(now_ms - ap_idle_since_ms_) >= AP_RETRY_STA_EVERY_MS) {
        mode_ = M_AP_PROBING;
        info_.wifi = proto::WIFI_JOINING;
        clear_link();
        index_ = 0;
        probe_left_ = networks_;
        changed();
        return NET_JOIN;
      }
      return NET_NONE;
    case M_AP_PROBING:
      return NET_JOIN;  // one try per network, straight after each other
    default:
      return NET_NONE;
  }
}

void NetState::join_started(const char* ssid) {
  if (strncmp(info_.ssid, ssid ? ssid : "", sizeof(info_.ssid) - 1) != 0) changed();
  copy_str(info_.ssid, sizeof(info_.ssid), ssid);
}

void NetState::join_ok(const char* ip, bool has_rssi, int rssi, uint32_t now_ms) {
  (void)now_ms;
  mode_ = M_UP;
  info_.wifi = proto::WIFI_UP;
  copy_str(info_.ip, sizeof(info_.ip), ip);
  info_.has_rssi = has_rssi;
  info_.rssi = rssi;
  info_.clients = 0;
  failures_ = 0;
  probe_left_ = 0;
  changed();
}

void NetState::join_failed(uint32_t now_ms) {
  if (mode_ == M_AP_PROBING) {
    if (probe_left_) probe_left_--;
    if (probe_left_ == 0) {
      enter_ap_starting(now_ms);  // none joined: back to our own network at once
    } else {
      index_ = (index_ + 1) % networks_;
      changed();
    }
    return;
  }
  if (mode_ != M_JOINING) return;
  failures_++;
  if (networks_) index_ = (index_ + 1) % networks_;  // 1, 2, 1, 2, ...
  next_join_ms_ = now_ms + rejoin_pause_ms(failures_);
  clear_link();
  changed();
}

void NetState::link_lost(uint32_t now_ms) {
  if (mode_ != M_UP) return;
  info_.rejoins++;
  enter_joining(now_ms, 1);  // first retry after 5 s, on network 1
}

void NetState::ap_started(const char* ssid, const char* ip, uint32_t now_ms) {
  mode_ = M_AP;
  info_.wifi = proto::WIFI_AP;
  copy_str(info_.ssid, sizeof(info_.ssid), ssid);
  copy_str(info_.ip, sizeof(info_.ip), ip);
  info_.has_rssi = false;
  info_.clients = 0;
  ap_idle_since_ms_ = now_ms;
  changed();
}

void NetState::ap_failed(uint32_t now_ms) {
  if (mode_ != M_AP_STARTING) return;
  if (!ap_forced_ && networks_) {
    enter_joining(now_ms, 0);  // our own network will not start: keep looking for the others
  } else {
    next_ap_try_ms_ = now_ms + AP_START_RETRY_MS;
    changed();
  }
}

void NetState::module_lost(uint32_t now_ms) {
  if (mode_ == M_OFF) return;
  if (mode_ == M_UP) info_.rejoins++;
  if (ap_forced_ || networks_ == 0) {
    enter_ap_starting(now_ms + AP_START_RETRY_MS);
  } else {
    const uint32_t down = down_since_ms_;
    const bool was_joining = (mode_ == M_JOINING);
    enter_joining(now_ms, 1);
    if (was_joining) down_since_ms_ = down;  // the clock towards our own network keeps running
  }
}

void NetState::set_rssi(bool has, int rssi) {
  info_.has_rssi = has;
  info_.rssi = rssi;  // a changing signal level alone does not force a `net` line
}

void NetState::set_clients(unsigned n, uint32_t now_ms) {
  if (info_.clients != n) {
    changed();
    if (n == 0) ap_idle_since_ms_ = now_ms;  // the client left: give it time to come back
  }
  info_.clients = n;
}

bool NetState::net_line_due(uint32_t now_ms, bool mark) {
  const bool due = dirty_ || !net_sent_ || (uint32_t)(now_ms - net_line_ms_) >= NET_LINE_PERIOD_MS;
  if (due && mark) {
    dirty_ = false;
    net_sent_ = true;
    net_line_ms_ = now_ms;
  }
  return due;
}

bool NetState::beacon_due(uint32_t now_ms, bool mark) {
  // Only with an address and a known device id: a beacon never carries invented fields.
  if (mode_ != M_UP && mode_ != M_AP) return false;
  if (!info_.ip[0] || !info_.dev[0]) return false;
  const bool due = !beacon_sent_ || (uint32_t)(now_ms - beacon_ms_) >= NET_BEACON_PERIOD_MS;
  if (due && mark) {
    beacon_sent_ = true;
    beacon_ms_ = now_ms;
  }
  return due;
}

// 3x5 glyphs, one row per entry, bit 2 = left column.
static const uint8_t GLYPH_DIGIT[10][5] = {
    {7, 5, 5, 5, 7}, {2, 6, 2, 2, 7}, {7, 1, 7, 4, 7}, {7, 1, 7, 1, 7}, {5, 5, 7, 1, 1},
    {7, 4, 7, 1, 7}, {7, 4, 7, 5, 7}, {7, 1, 1, 1, 1}, {7, 5, 7, 5, 7}, {7, 5, 7, 1, 7}};
static const uint8_t GLYPH_A[5] = {7, 5, 7, 5, 5};
static const uint8_t GLYPH_P[5] = {7, 5, 7, 4, 4};

static void put_glyph(uint8_t out[MATRIX_ROWS][MATRIX_COLS], const uint8_t g[5], int col) {
  for (int r = 0; r < 5; r++) {
    for (int c = 0; c < 3; c++) {
      if (g[r] & (4 >> c)) out[1 + r][col + c] = 1;
    }
  }
}

void matrix_render(const proto::NetInfo& n, bool beat, uint32_t now_ms,
                   uint8_t out[MATRIX_ROWS][MATRIX_COLS]) {
  memset(out, 0, MATRIX_ROWS * MATRIX_COLS);
  if (n.wifi == proto::WIFI_UP && n.ip[0]) {
    // the last number of the dotted address
    const char* last = strrchr(n.ip, '.');
    unsigned v = 0;
    bool ok = last != 0 && last[1] != 0;
    for (const char* p = ok ? last + 1 : ""; *p; p++) {
      if (*p < '0' || *p > '9') {
        ok = false;
        break;
      }
      v = v * 10 + (unsigned)(*p - '0');
    }
    if (ok && v <= 255) {
      if (v >= 100) put_glyph(out, GLYPH_DIGIT[v / 100], 0);
      if (v >= 10) put_glyph(out, GLYPH_DIGIT[(v / 10) % 10], 4);
      put_glyph(out, GLYPH_DIGIT[v % 10], 8);
    }
  } else if (n.wifi == proto::WIFI_AP) {
    put_glyph(out, GLYPH_A, 2);
    put_glyph(out, GLYPH_P, 6);
  } else if (n.wifi == proto::WIFI_JOINING) {
    out[3][1 + 3 * ((now_ms / 500) % 4)] = 1;
  }
  if (beat) out[MATRIX_ROWS - 1][0] = 1;
  if (n.clients) out[MATRIX_ROWS - 1][MATRIX_COLS - 1] = 1;
}

bool QueryScanner::feed(uint8_t b) {
  if (b == '\n' || b == '\r') {
    const bool hit = (len_ == 1 && !other_);
    reset();
    return hit;
  }
  if (b == '?') {
    if (len_ < 2) len_++;
  } else if (b != ' ' && b != '\t') {
    other_ = true;
  }
  return false;
}

}  // namespace fahsai
