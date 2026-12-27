// net_r4wifi.cpp: wireless link of the UNO R4 WiFi (interface section 10).
//
// The board serves the same lines over TCP port 8788 that it sends over USB. The decisions
// (which network, when to retry, when to open our own, when to announce) live in
// netstate.cpp and are host-tested; this file only carries them out through the core's
// bundled WiFiS3 library.
//
// Facts read in the installed core (arduino:renesas_uno 1.5.0), NOT yet seen on a board:
//   - every WiFiS3 call is an AT exchange with the Wi-Fi module over a UART, timeout 10 s;
//   - WiFi.begin() blocks until joined or until WiFi.setTimeout() expires;
//   - WiFiServer::accept(), WiFiClient and WiFiUDP each carry a 1 to 1.5 kB buffer, and
//     accept() builds a fresh one on every call. To keep the heap quiet the same AT commands
//     are sent here directly through the library's public `modem` object.
//   - the network name and password travel as "AT+BEGINSTA=<name>,<password>": a comma or a
//     line break in either cannot be carried. That is checked at compile time below.
//
// THE PASSWORD is handed to WiFi.begin() / WiFi.beginAP() and to nothing else. It is never
// printed, logged or put into any line. modem.debug() must never be switched on, because
// the library's debug output would print the join command.
#include "board_config.h"

#if FAHSAI_HAS_NET

#include <Arduino.h>
#include <WiFiS3.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>

#include "net_r4wifi.h"
#include "netstate.h"

#if __has_include("arduino_secrets.h")
#include "arduino_secrets.h"
#endif

#ifndef FAHSAI_LED_MATRIX
#define FAHSAI_LED_MATRIX 1  // set to 0 to leave the LED matrix (and its timer) alone
#endif
#if FAHSAI_LED_MATRIX
#include "Arduino_LED_Matrix.h"
#endif

namespace {

// ---- compile-time checks of arduino_secrets.h. The messages name the macro, never its value.
constexpr bool at_ok(const char* s) {
  return *s == 0 ? true : ((*s == ',' || *s == '\r' || *s == '\n') ? false : at_ok(s + 1));
}
constexpr unsigned slen(const char* s) { return *s == 0 ? 0u : 1u + slen(s + 1); }
#define FAHSAI_CHECK_NAME(m) \
  static_assert(at_ok(m) && slen(m) <= 32, #m ": at most 32 characters, no comma, no line break")
#define FAHSAI_CHECK_PASS(m) \
  static_assert(at_ok(m) && slen(m) <= 63, #m ": at most 63 characters, no comma, no line break")

#if defined(FAHSAI_WIFI_1_SSID) && defined(FAHSAI_WIFI_1_PASS)
FAHSAI_CHECK_NAME(FAHSAI_WIFI_1_SSID);
FAHSAI_CHECK_PASS(FAHSAI_WIFI_1_PASS);
#endif
#if defined(FAHSAI_WIFI_2_SSID) && defined(FAHSAI_WIFI_2_PASS)
FAHSAI_CHECK_NAME(FAHSAI_WIFI_2_SSID);
FAHSAI_CHECK_PASS(FAHSAI_WIFI_2_PASS);
#endif
#if defined(FAHSAI_WIFI_3_SSID) && defined(FAHSAI_WIFI_3_PASS)
FAHSAI_CHECK_NAME(FAHSAI_WIFI_3_SSID);
FAHSAI_CHECK_PASS(FAHSAI_WIFI_3_PASS);
#endif
#if defined(FAHSAI_AP_SSID) && defined(FAHSAI_AP_PASS)
#define FAHSAI_AP_CONFIGURED 1
FAHSAI_CHECK_NAME(FAHSAI_AP_SSID);
FAHSAI_CHECK_PASS(FAHSAI_AP_PASS);
static_assert(slen(FAHSAI_AP_SSID) >= 1, "FAHSAI_AP_SSID: must not be empty");
static_assert(slen(FAHSAI_AP_PASS) >= 8, "FAHSAI_AP_PASS: at least 8 characters, or the network will not start");
#else
#define FAHSAI_AP_CONFIGURED 0
#endif

struct Network {
  const char* ssid;
  const char* pass;
};

// Tried in this order: 1 is the primary network, 2 the secondary, 3 optional.
// Without arduino_secrets.h the list is empty and Wi-Fi stays "off".
const Network NETWORKS[] = {
#if defined(FAHSAI_WIFI_1_SSID) && defined(FAHSAI_WIFI_1_PASS)
    {FAHSAI_WIFI_1_SSID, FAHSAI_WIFI_1_PASS},
#endif
#if defined(FAHSAI_WIFI_2_SSID) && defined(FAHSAI_WIFI_2_PASS)
    {FAHSAI_WIFI_2_SSID, FAHSAI_WIFI_2_PASS},
#endif
#if defined(FAHSAI_WIFI_3_SSID) && defined(FAHSAI_WIFI_3_PASS)
    {FAHSAI_WIFI_3_SSID, FAHSAI_WIFI_3_PASS},
#endif
    {nullptr, nullptr}};

const int AP_FORCE_PIN = 7;              // D7 tied to GND at start: our own network, for good
const uint32_t JOIN_WAIT_MS = 10000;     // upper bound for one WiFi.begin()
const uint32_t STATUS_EVERY_MS = 2000;
const uint32_t RSSI_EVERY_MS = 10000;
const uint32_t ACCEPT_EVERY_MS = 250;
const uint32_t RX_EVERY_MS = 200;
const uint32_t CONNECTED_EVERY_MS = 2000;
const uint32_t MODEM_RETRY_MIN_MS = 5000;   // a start attempt costs up to 1.5 s of sensor
const uint32_t MODEM_RETRY_MAX_MS = 60000;  // time, so a silent module is asked less and less
const uint32_t MODEM_STALL_MS = 9000;    // an exchange this slow means the module timed out
const uint32_t MATRIX_EVERY_MS = 100;

fahsai::NetState g_net;
fahsai::QueryScanner g_scan;
fahsai::Station* g_station = nullptr;
fahsai::EmitFn g_emit = nullptr;

uint8_t g_idx[3];          // indexes into NETWORKS of the entries with a non-empty name
unsigned g_count = 0;
bool g_modem_ok = false;
uint32_t g_modem_try_ms = 0;
uint32_t g_modem_wait_ms = MODEM_RETRY_MIN_MS;
unsigned g_strikes = 0;    // module time-outs in a row
int g_srv = -1;            // listening socket inside the module
int g_cli = -1;            // client socket inside the module
int g_udp = -1;            // beacon socket inside the module
char g_bcast[16] = "";     // broadcast address of the current network
bool g_accept_ok = true;   // the module firmware knows +SERVERACCEPT
bool g_accept_checked = false;
bool g_accept_seen_ok = false;  // the server has answered a poll since it was started
unsigned g_accept_errors = 0;   // polls refused in a row after that
char g_modem_fw[12] = "";
bool g_info_due = true;
bool g_announce_due = false;  // a hello is owed (set where sending one at once would nest)

uint32_t g_status_ms = 0, g_rssi_ms = 0, g_accept_ms = 0, g_rx_ms = 0, g_conn_ms = 0;

bool g_blind = false;
uint32_t g_blind_start = 0, g_blind_end = 0;

char g_line[proto::OUT_LINE_CAP];  // net, info and beacon lines (the station has its own)

#if FAHSAI_LED_MATRIX
ArduinoLEDMatrix g_matrix;
bool g_matrix_ok = false;
uint32_t g_matrix_ms = 0;
uint8_t g_frame[fahsai::MATRIX_ROWS][fahsai::MATRIX_COLS];
uint8_t g_frame_shown[fahsai::MATRIX_ROWS][fahsai::MATRIX_COLS];
#endif

// Remembers a stretch in which the board could not read the sensor.
void busy_since(uint32_t t0) {
  const uint32_t t1 = millis();
  if ((uint32_t)(t1 - t0) <= fahsai::NET_BLIND_MS) return;
  if (!g_blind) {
    g_blind = true;
    g_blind_start = t0;
  }
  g_blind_end = t1;
}

bool parse_int(const std::string& s, int* out) {
  if (s.empty()) return false;
  char* end = nullptr;
  const long v = strtol(s.c_str(), &end, 10);
  if (end == s.c_str()) return false;
  *out = (int)v;
  return true;
}

bool due(uint32_t* last_ms, uint32_t now_ms, uint32_t every_ms) {
  if ((uint32_t)(now_ms - *last_ms) < every_ms) return false;
  *last_ms = now_ms;
  return true;
}

void emit_line(size_t n) {
  if (n && g_emit) g_emit(nullptr, fahsai::LINK_ALL, g_line, n);
}

void emit_net_if_due(uint32_t now_ms) {
  if (!g_station || !g_net.net_line_due(now_ms, true)) return;
  emit_line(proto::build_net(g_line, sizeof(g_line), g_station->boot_id(), now_ms, g_net.info()));
}

// Not in section 10 (the bridge ignores line types it does not know). It puts on record
// what this build can do and which firmware the Wi-Fi module runs. No names, no passwords.
void emit_info(uint32_t now_ms) {
  if (!g_station) return;
  char fw[40];
  proto::json_escape(g_modem_fw, fw, sizeof(fw));
  int n = snprintf(g_line, sizeof(g_line),
                   "{\"t\":\"info\",\"v\":%d,\"boot\":\"%08lx\",\"up_ms\":%lu,\"networks\":%u,"
                   "\"ap\":%s,\"ap_forced\":%s",
                   proto::VERSION, (unsigned long)g_station->boot_id(), (unsigned long)now_ms,
                   g_count, FAHSAI_AP_CONFIGURED ? "true" : "false",
                   g_net.ap_forced() ? "true" : "false");
  if (n <= 0 || (size_t)n >= sizeof(g_line)) return;
  size_t pos = (size_t)n;
  if (fw[0]) {
    n = snprintf(g_line + pos, sizeof(g_line) - pos, ",\"modem_fw\":\"%s\"", fw);
    if (n <= 0 || (size_t)n >= sizeof(g_line) - pos) return;
    pos += (size_t)n;
  }
  if (g_accept_checked) {
    n = snprintf(g_line + pos, sizeof(g_line) - pos, ",\"accept\":%s",
                 g_accept_ok ? "true" : "false");
    if (n <= 0 || (size_t)n >= sizeof(g_line) - pos) return;
    pos += (size_t)n;
  }
  n = snprintf(g_line + pos, sizeof(g_line) - pos, "}\n");
  if (n <= 0 || (size_t)n >= sizeof(g_line) - pos) return;
  emit_line(pos + (size_t)n);
}

// Starts the module and reads the station MAC address, which becomes the device id.
bool ensure_modem() {
  if (g_modem_ok) return true;
  modem.begin();  // up to 1.5 s if the module is not answering yet
  if (!modem.beginned) {
    g_modem_wait_ms = g_modem_wait_ms >= MODEM_RETRY_MAX_MS / 2 ? MODEM_RETRY_MAX_MS
                                                                 : g_modem_wait_ms * 2;
    return false;
  }
  g_modem_wait_ms = MODEM_RETRY_MIN_MS;
  std::string res;
  modem.write(std::string(PROMPT(_MODE)), res, "%s%d\r\n", CMD_WRITE(_MODE), 1);
  uint8_t mac[6] = {0, 0, 0, 0, 0, 0};
  WiFi.macAddress(mac);
  if (mac[0] | mac[1] | mac[2] | mac[3] | mac[4] | mac[5]) g_net.set_dev(mac);
  const char* fw = WiFi.firmwareVersion();
  snprintf(g_modem_fw, sizeof(g_modem_fw), "%s", fw ? fw : "");
  g_modem_ok = true;
  g_info_due = true;
  return true;
}

// The module timed out twice in a row: forget everything it held and start it again later.
void modem_reset() {
  g_strikes = 0;
  g_cli = -1;
  g_srv = -1;
  g_udp = -1;
  g_modem_ok = false;
  modem.beginned = false;
  g_scan.reset();
  g_modem_try_ms = millis();
  g_net.module_lost(millis());
  g_announce_due = true;
}

void client_drop() {
  if (g_cli >= 0) {
    std::string res;
    modem.write(std::string(PROMPT(_CLIENTCLOSE)), res, "%s%d\r\n", CMD_WRITE(_CLIENTCLOSE), g_cli);
    g_cli = -1;
  }
  g_scan.reset();
  g_net.set_clients(0, millis());
}

bool server_start() {
  std::string res;
  client_drop();
  if (g_udp >= 0) {
    modem.write(std::string(PROMPT(_UDPSTOP)), res, "%s%d\r\n", CMD_WRITE(_UDPSTOP), g_udp);
    g_udp = -1;
  }
  if (g_srv >= 0) {
    modem.write(std::string(PROMPT(_SERVEREND)), res, "%s%d\r\n", CMD_WRITE(_SERVEREND), g_srv);
    g_srv = -1;
  }
  int s = -1;
  if (modem.write(std::string(PROMPT(_BEGINSERVER)), res, "%s%d\r\n", CMD_WRITE(_BEGINSERVER),
                  (int)fahsai::NET_TCP_PORT) &&
      parse_int(res, &s) && s >= 0) {
    g_srv = s;
  }
  g_accept_seen_ok = false;
  g_accept_errors = 0;
  return g_srv >= 0;
}

bool read_ip(char* out, size_t cap, bool soft_ap, IPAddress* raw) {
  for (int tries = 0; tries < 10; tries++) {
    const IPAddress ip = soft_ap ? WiFi.softAPIP() : WiFi.localIP();
    if (ip[0] | ip[1] | ip[2] | ip[3]) {
      snprintf(out, cap, "%u.%u.%u.%u", (unsigned)ip[0], (unsigned)ip[1], (unsigned)ip[2],
               (unsigned)ip[3]);
      *raw = ip;
      return true;
    }
    delay(100);
  }
  out[0] = 0;
  return false;
}

void set_broadcast(const IPAddress& ip, const IPAddress& mask) {
  if (mask[0] | mask[1] | mask[2] | mask[3]) {
    snprintf(g_bcast, sizeof(g_bcast), "%u.%u.%u.%u", (unsigned)(ip[0] | (uint8_t)~mask[0]),
             (unsigned)(ip[1] | (uint8_t)~mask[1]), (unsigned)(ip[2] | (uint8_t)~mask[2]),
             (unsigned)(ip[3] | (uint8_t)~mask[3]));
  } else {
    snprintf(g_bcast, sizeof(g_bcast), "255.255.255.255");
  }
}

void after_link_up(uint32_t now_ms) {
  g_status_ms = g_rssi_ms = g_accept_ms = g_rx_ms = g_conn_ms = now_ms;
  if (g_station) g_station->announce(now_ms);  // hello with the address, on USB
}

// The module says it is connected: learn the address, start the server, announce.
bool finish_join(uint32_t now_ms) {
  char ip[16];
  IPAddress raw;
  if (!read_ip(ip, sizeof(ip), false, &raw)) return false;
  if (!server_start()) return false;
  set_broadcast(raw, WiFi.subnetMask());
  const char* ssid = WiFi.SSID();
  if (ssid && ssid[0]) g_net.join_started(ssid);
  const int rssi = (int)WiFi.RSSI();
  g_net.join_ok(ip, rssi != 0, rssi, now_ms);
  after_link_up(now_ms);
  return true;
}

void try_join() {
  if (g_count == 0) {
    g_net.join_failed(millis());
    return;
  }
  const Network& nw = NETWORKS[g_idx[g_net.join_index() % g_count]];
  g_net.join_started(nw.ssid);
  emit_net_if_due(millis());  // "joining" and the network name, before the board goes quiet
  WiFi.setTimeout(JOIN_WAIT_MS);
  const int st = WiFi.begin(nw.ssid, nw.pass);
  if (st != WL_CONNECTED || !finish_join(millis())) g_net.join_failed(millis());
}

void try_ap() {
#if FAHSAI_AP_CONFIGURED
  g_net.join_started(FAHSAI_AP_SSID);
  emit_net_if_due(millis());
  client_drop();
  const uint8_t st = WiFi.beginAP(FAHSAI_AP_SSID, FAHSAI_AP_PASS);
  char ip[16];
  IPAddress raw;
  if (st == WL_AP_LISTENING && read_ip(ip, sizeof(ip), true, &raw) && server_start()) {
    set_broadcast(raw, IPAddress(255, 255, 255, 0));
    g_net.ap_started(FAHSAI_AP_SSID, ip, millis());
    after_link_up(millis());
    return;
  }
#endif
  g_net.ap_failed(millis());
}

void poll_accept(uint32_t now_ms) {
  std::string res;
  bool ok = false;
  if (g_accept_ok) {
    if (!g_accept_checked) modem.timeout(1500);
    ok = modem.write(std::string(PROMPT(_SERVERACCEPT)), res, "%s%d\r\n", CMD_WRITE(_SERVERACCEPT),
                     g_srv);
    if (!g_accept_checked) {
      modem.timeout(MODEM_TIMEOUT);
      g_accept_checked = true;
      if (!ok) g_accept_ok = false;  // older module firmware: fall back to +SERVERAVAILABLE
      g_info_due = true;
    }
  }
  if (!g_accept_ok) {
    ok = modem.write(std::string(PROMPT(_SERVERAVAILABLE)), res, "%s%d\r\n",
                     CMD_WRITE(_SERVERAVAILABLE), g_srv);
  }
  if (!ok) {
    // The server answered before and now refuses every poll: the module has lost it (for
    // example it restarted on its own). Start over. Never done if it has not answered yet,
    // so a module that cannot serve at all does not cause endless restarts.
    if (g_accept_seen_ok && ++g_accept_errors >= 8) {
      g_accept_errors = 0;
      modem_reset();
    }
    return;
  }
  g_accept_seen_ok = true;
  g_accept_errors = 0;
  int c = -1;
  if (!parse_int(res, &c) || c < 0 || c == g_cli) return;

  // A new client replaces the old one, alive or not.
  if (g_cli >= 0) {
    std::string r2;
    modem.write(std::string(PROMPT(_CLIENTCLOSE)), r2, "%s%d\r\n", CMD_WRITE(_CLIENTCLOSE), g_cli);
  }
  g_cli = c;
  g_scan.reset();
  g_net.set_clients(1, now_ms);
  g_rx_ms = g_conn_ms = now_ms;
  if (g_station) g_station->announce(now_ms);  // the client gets hello first
}

void poll_rx(uint32_t now_ms) {
  std::string res;
  int n = 0;
  if (!modem.write(std::string(PROMPT(_AVAILABLE)), res, "%s%d\r\n", CMD_WRITE(_AVAILABLE), g_cli)) {
    client_drop();
    return;
  }
  if (!parse_int(res, &n) || n <= 0) return;
  modem.avoid_trim_results();
  if (!modem.write(std::string(PROMPT(_CLIENTRECEIVE)), res, "%s%d,%d\r\n",
                   CMD_WRITE(_CLIENTRECEIVE), g_cli, 64)) {
    return;
  }
  bool query = false;
  for (size_t i = 0; i < res.size(); i++) {
    if (g_scan.feed((uint8_t)res[i])) query = true;
  }
  if (query && g_station) g_station->announce(now_ms);
}

void poll_connected() {
  std::string res;
  int v = 0;
  if (!modem.write(std::string(PROMPT(_CLIENTCONNECTED)), res, "%s%d\r\n",
                   CMD_WRITE(_CLIENTCONNECTED), g_cli) ||
      !parse_int(res, &v) || v == 0) {
    client_drop();
  }
}

// Best effort: a datagram to the broadcast address so the laptop can find the station
// after its address changed. Failures are ignored.
void send_beacon() {
  if (!g_station || !g_bcast[0]) return;
  std::string res;
  if (g_udp < 0) {
    int s = -1;
    if (!modem.write(std::string(PROMPT(_UDPBEGIN)), res, "%s%d\r\n", CMD_WRITE(_UDPBEGIN),
                     (int)fahsai::NET_BEACON_PORT) ||
        !parse_int(res, &s) || s < 0) {
      return;
    }
    g_udp = s;
  }
  const size_t n = proto::build_beacon(g_line, sizeof(g_line), g_net.info(), g_station->boot_id(),
                                       FAHSAI_FW);
  if (!n) return;
  if (!modem.write(std::string(PROMPT(_UDPBEGINPACKETIP)), res, "%s%d,%d,%s\r\n",
                   CMD_WRITE(_UDPBEGINPACKETIP), g_udp, (int)fahsai::NET_BEACON_PORT, g_bcast)) {
    return;
  }
  modem.write_nowait(std::string(PROMPT(_UDPWRITE)), res, "%s%d,%d\r\n", CMD_WRITE(_UDPWRITE),
                     g_udp, (int)n);
  if (!modem.passthrough((const uint8_t*)g_line, n)) return;
  modem.write(std::string(PROMPT(_UDPENDPACKET)), res, "%s%d\r\n", CMD_WRITE(_UDPENDPACKET), g_udp);
}

void matrix_update(uint32_t now_ms) {
#if FAHSAI_LED_MATRIX
  if (!g_matrix_ok || !due(&g_matrix_ms, now_ms, MATRIX_EVERY_MS)) return;
  const bool beat = g_station && (g_station->seq() & 1);
  fahsai::matrix_render(g_net.info(), beat, now_ms, g_frame);
  if (memcmp(g_frame, g_frame_shown, sizeof(g_frame)) == 0) return;
  memcpy(g_frame_shown, g_frame, sizeof(g_frame));
  g_matrix.loadPixels(&g_frame[0][0], sizeof(g_frame));
#else
  (void)now_ms;
#endif
}

size_t hello_extra(void*, uint8_t link, char* out, size_t cap) {
  return proto::build_hello_extra(out, cap, g_net.info(),
                                  link == fahsai::LINK_WIFI ? "wifi" : "usb");
}

}  // namespace

void r4net_begin(fahsai::Station& station, fahsai::EmitFn emit, uint32_t now_ms) {
  g_station = &station;
  g_emit = emit;
  station.set_hello_extra(hello_extra, nullptr);

  g_count = 0;
  for (unsigned i = 0; NETWORKS[i].ssid != nullptr && g_count < 3; i++) {
    if (NETWORKS[i].ssid[0] && NETWORKS[i].pass) g_idx[g_count++] = (uint8_t)i;
  }

  bool forced = false;
#if FAHSAI_AP_CONFIGURED
  pinMode(AP_FORCE_PIN, INPUT_PULLUP);
  delay(5);
  forced = digitalRead(AP_FORCE_PIN) == LOW;
#endif
  g_net.begin(g_count, FAHSAI_AP_CONFIGURED != 0, forced, now_ms);
  if (g_net.info().wifi == proto::WIFI_OFF) return;  // nothing configured: USB only

#if FAHSAI_LED_MATRIX
  g_matrix_ok = g_matrix.begin() != 0;
  memset(g_frame_shown, 0xFF, sizeof(g_frame_shown));
#endif

  // One try now so the first hello carries the device id. If the module is still starting
  // (cold start on a charger), r4net_tick() tries again after 5 s, then 10, 20, 40, 60 s.
  const uint32_t t0 = millis();
  ensure_modem();
  g_modem_wait_ms = MODEM_RETRY_MIN_MS;  // the first retry is always after 5 s
  g_modem_try_ms = millis();
  busy_since(t0);
}

void r4net_tick(fahsai::Station& station, uint32_t now_ms) {
  (void)station;
  if (g_net.info().wifi == proto::WIFI_OFF) {
    emit_net_if_due(now_ms);
    return;
  }

  if (g_info_due) {  // also before the first join, so the build's options are on record
    g_info_due = false;
    emit_info(now_ms);
  }
  if (g_announce_due) {
    g_announce_due = false;
    station.announce(now_ms);
  }

  const uint32_t t0 = millis();
  bool long_op = false;  // a join or a mode change: slow by nature, not a module fault
  bool talked = false;

  if (!g_modem_ok && due(&g_modem_try_ms, now_ms, g_modem_wait_ms)) {
    ensure_modem();
    long_op = true;
  }

  if (g_modem_ok) {
    // Between tries the module keeps trying on its own: notice when it is back.
    if (g_net.waiting_to_join() && due(&g_status_ms, now_ms, STATUS_EVERY_MS)) {
      talked = true;
      if (WiFi.status() == WL_CONNECTED) finish_join(millis());
    }

    const fahsai::NetAction act = g_net.poll(millis());
    if (act == fahsai::NET_JOIN) {
      try_join();
      long_op = true;
    } else if (act == fahsai::NET_START_AP) {
      try_ap();
      long_op = true;
    } else {
      const proto::WifiState w = g_net.info().wifi;
      if (w == proto::WIFI_UP) {
        if (due(&g_status_ms, now_ms, STATUS_EVERY_MS)) {
          talked = true;
          if (WiFi.status() != WL_CONNECTED) {
            client_drop();
            g_net.link_lost(millis());
            station.announce(millis());  // hello on USB now says "joining"
          }
        } else if (due(&g_rssi_ms, now_ms, RSSI_EVERY_MS)) {
          talked = true;
          const int rssi = (int)WiFi.RSSI();
          g_net.set_rssi(rssi != 0, rssi);
        }
      }
      const proto::WifiState w2 = g_net.info().wifi;
      if ((w2 == proto::WIFI_UP || w2 == proto::WIFI_AP) && g_srv >= 0) {
        if (due(&g_accept_ms, now_ms, ACCEPT_EVERY_MS)) {
          talked = true;
          poll_accept(now_ms);
        }
        if (g_cli >= 0 && due(&g_rx_ms, now_ms, RX_EVERY_MS)) {
          talked = true;
          poll_rx(now_ms);
        }
        if (g_cli >= 0 && due(&g_conn_ms, now_ms, CONNECTED_EVERY_MS)) {
          talked = true;
          poll_connected();
        }
        if (g_net.beacon_due(now_ms, true)) {
          talked = true;
          send_beacon();
        }
      }
    }
  }

  // A hung module would stall every exchange for 10 s. Two in a row: stop talking to it
  // and start it again later, so the sensor and USB keep running.
  if (!long_op && talked) {
    if ((uint32_t)(millis() - t0) >= MODEM_STALL_MS) {
      if (++g_strikes >= 2) modem_reset();
    } else {
      g_strikes = 0;
    }
  }
  busy_since(t0);

  const uint32_t t1 = millis();
  if (g_info_due) {
    g_info_due = false;
    emit_info(t1);
  }
  emit_net_if_due(t1);
  matrix_update(t1);
}

void r4net_send(const char* line, size_t len) {
  if (g_cli < 0 || !len || !g_modem_ok) return;
  const uint32_t t0 = millis();
  std::string res;
  modem.write_nowait(std::string(PROMPT(_CLIENTSEND)), res, "%s%d,%d\r\n", CMD_WRITE(_CLIENTSEND),
                     g_cli, (int)len);
  const bool ok = modem.passthrough((const uint8_t*)line, len);
  const bool stalled = (uint32_t)(millis() - t0) >= MODEM_STALL_MS;
  if (!ok) {
    if (stalled && ++g_strikes >= 2) {
      modem_reset();
    } else {
      client_drop();  // a short or failed write: this client is gone
    }
  }
  busy_since(t0);
}

bool r4net_take_blind(uint32_t* start_ms, uint32_t* end_ms) {
  if (!g_blind) return false;
  g_blind = false;
  *start_ms = g_blind_start;
  *end_ms = g_blind_end;
  return true;
}

#endif  // FAHSAI_HAS_NET
