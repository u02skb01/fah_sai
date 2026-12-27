// proto.h: the serial line protocol between a station board and the laptop bridge.
// Pure C++, no Arduino dependency. Contract: planning/05_SHARED_INTERFACES.md, sections 1 and 9.
//
// Device -> host: one JSON object per line (hello, r, e), built with snprintf.
// Host -> device: "?" (answer with hello) and "D <json>" (display update).
#ifndef FAHSAI_PROTO_H
#define FAHSAI_PROTO_H

#include <stddef.h>
#include <stdint.h>

#include "m702.h"

namespace proto {

const int VERSION = 1;
// Longest line we build is the wireless `hello` (about 330 bytes with a 32-character SSID
// that needs escaping); the `r` line is about 215 bytes with every field at its maximum.
const size_t OUT_LINE_CAP = 512;

// ---- wireless (interface section 10; UNO R4 WiFi only) ----
enum WifiState { WIFI_OFF = 0, WIFI_JOINING, WIFI_UP, WIFI_AP };
const char* wifi_state_name(WifiState s);  // "off" | "joining" | "up" | "ap"

struct NetInfo {
  WifiState wifi;
  char dev[13];     // 12 hex digits of the Wi-Fi MAC address, "" while unknown
  char ssid[33];    // network joined, being tried, or our own in "ap"; "" if none
  char ip[16];      // dotted address, "" while there is none
  uint16_t port;    // TCP port of the line server, 0 while Wi-Fi is off
  bool has_rssi;
  int rssi;         // dBm, only meaningful with has_rssi
  unsigned clients; // TCP clients connected (0 or 1)
  uint32_t rejoins; // times the link was lost since start
};

// JSON string escaping for the SSID. Writes at most cap-1 characters plus NUL; a character
// that would not fit whole is left out. Returns the length written.
size_t json_escape(const char* in, char* out, size_t cap);

// The extra hello keys, as a fragment that starts with a comma:
//   ,"dev":"..","link":"usb","wifi":"up","ssid":"..","ip":"..","port":8788,"rssi":-58
// A key with nothing to report is left out (dev unknown, no ssid, no ip, no port, no rssi):
// nothing is invented. The password is not part of NetInfo and can never appear.
size_t build_hello_extra(char* out, size_t cap, const NetInfo& n, const char* link);

// {"t":"net","v":1,"boot":"..","up_ms":..,"wifi":"up","ssid":"..","ip":"..","port":8788,
//  "rssi":-58,"clients":1,"rejoins":0}   Same rule for keys with nothing to report.
size_t build_net(char* out, size_t cap, uint32_t boot, uint32_t up_ms, const NetInfo& n);

// {"t":"beacon","v":1,"dev":"..","boot":"..","ip":"..","port":8788,"fw":".."}
size_t build_beacon(char* out, size_t cap, const NetInfo& n, uint32_t boot, const char* fw);
// Host lines up to 256 bytes must be tolerated; the buffer leaves room beyond that.
const size_t HOST_LINE_MAX = 384;

// Lower-case hex. Needs 2*n+1 bytes. Returns the number of characters written.
size_t hex_encode(const uint8_t* in, size_t n, char* out, size_t cap);

// Each builder writes one complete line including the trailing '\n' and a NUL.
// Returns the line length (without the NUL), or 0 if it did not fit.
// frac_gt9: valid frames so far in which a fraction byte was above 9 (see m702.h).
// extra: "" or a fragment from build_hello_extra(), placed before the closing brace.
size_t build_hello(char* out, size_t cap, const char* fw, const char* board, const char* role,
                   bool display, const char* sensor, uint32_t boot, unsigned warmup_s,
                   uint32_t frac_gt9, const char* extra);
size_t build_reading(char* out, size_t cap, uint32_t boot, uint32_t seq, uint32_t up_ms,
                     const uint8_t* raw17, const m702::Reading& r, bool warm);
// raw17 may be null (code "timeout" has no frame): the "raw" key is then left out.
// Codes this firmware sends: "checksum", "cksum_off80", "timeout". The contract also names
// "range": reserved, not used by this firmware (plausibility is judged on the laptop).
size_t build_error(char* out, size_t cap, uint32_t boot, uint32_t up_ms, const char* code,
                   const uint8_t* raw17);

// ---- host -> device ----

enum HostLine { HOST_EMPTY = 0, HOST_QUERY, HOST_DISPLAY, HOST_UNKNOWN };

// Classifies one line (no terminator). For HOST_DISPLAY, *json and *json_len give the payload.
HostLine classify_host_line(const char* line, size_t len, const char** json, size_t* json_len);

enum DisplayState { D_LIVE = 0, D_STALE, D_NO_DATA };

// Quality flags the bridge may attach (interface section 2). Unknown flags are ignored.
const uint8_t F_WARMUP = 1 << 0;
const uint8_t F_RANGE = 1 << 1;
const uint8_t F_STUCK = 1 << 2;
const uint8_t F_RH_HIGH = 1 << 3;
const uint8_t F_GAP_BEFORE = 1 << 4;
const uint8_t F_MOVED = 1 << 5;

struct DisplayUpdate {
  DisplayState state;
  bool fixture;      // true: simulator or replay. Never to be shown as a measurement.
  bool has_age;
  uint32_t age_ms;
  bool has_pm25, has_pm10, has_tc, has_rh, has_seq;
  int32_t pm25_x10, pm10_x10, tc_x10, rh_x10;  // tenths, as sent (rounded to one decimal)
  uint32_t seq;
  uint8_t flags;     // F_* bits
  char src[16];      // board name of the sensor source, "" if absent
};

// Parses the JSON object of a D line with a small key scanner. Unknown keys of any shape
// are skipped. Returns false (and the line must be ignored) when the text is not one
// well-formed object, when "state" is missing or unknown, or when a known key has a value
// of the wrong kind. A "fixture" value that is anything but false or null counts as true.
bool parse_display(const char* json, size_t len, DisplayUpdate* out);

}  // namespace proto

#endif
