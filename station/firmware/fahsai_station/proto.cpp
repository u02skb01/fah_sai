// proto.cpp: see proto.h. Pure C++, no Arduino dependency.
#include "proto.h"

#include <stdio.h>
#include <string.h>

namespace proto {

// ---------------------------------------------------------------- device -> host

size_t hex_encode(const uint8_t* in, size_t n, char* out, size_t cap) {
  static const char digits[] = "0123456789abcdef";
  if (cap < 2 * n + 1) {
    if (cap) out[0] = 0;
    return 0;
  }
  for (size_t i = 0; i < n; i++) {
    out[2 * i] = digits[in[i] >> 4];
    out[2 * i + 1] = digits[in[i] & 0x0F];
  }
  out[2 * n] = 0;
  return 2 * n;
}

static size_t finish(char* out, size_t cap, int n) {
  if (n > 0 && (size_t)n < cap) return (size_t)n;
  if (cap) out[0] = 0;
  return 0;
}

size_t build_hello(char* out, size_t cap, const char* fw, const char* board, const char* role,
                   bool display, const char* sensor, uint32_t boot, unsigned warmup_s,
                   uint32_t frac_gt9, const char* extra) {
  int n = snprintf(out, cap,
                   "{\"t\":\"hello\",\"v\":%d,\"fw\":\"%s\",\"board\":\"%s\",\"role\":\"%s\","
                   "\"display\":%s,\"sensor\":\"%s\",\"boot\":\"%08lx\",\"warmup_s\":%u,"
                   "\"frac_gt9\":%lu%s}\n",
                   VERSION, fw, board, role, display ? "true" : "false", sensor,
                   (unsigned long)boot, warmup_s, (unsigned long)frac_gt9, extra ? extra : "");
  return finish(out, cap, n);
}

// ---------------------------------------------------------------- wireless lines

const char* wifi_state_name(WifiState s) {
  switch (s) {
    case WIFI_JOINING: return "joining";
    case WIFI_UP: return "up";
    case WIFI_AP: return "ap";
    default: return "off";
  }
}

size_t json_escape(const char* in, char* out, size_t cap) {
  size_t n = 0;
  if (!cap) return 0;
  for (; *in; in++) {
    const unsigned char ch = (unsigned char)*in;
    char tmp[7];
    size_t len;
    if (ch == '"' || ch == '\\') {
      tmp[0] = '\\';
      tmp[1] = (char)ch;
      len = 2;
    } else if (ch < 0x20 || ch == 0x7F) {
      len = (size_t)snprintf(tmp, sizeof(tmp), "\\u%04x", (unsigned)ch);
    } else {
      tmp[0] = (char)ch;  // bytes above 0x7F pass through (UTF-8)
      len = 1;
    }
    if (n + len >= cap) break;
    memcpy(out + n, tmp, len);
    n += len;
  }
  out[n] = 0;
  return n;
}

// Appends the keys both `hello` and `net` carry. Returns false if it did not fit.
static bool append_net_keys(char* out, size_t cap, size_t* pos, const NetInfo& n) {
  char ssid[6 * 32 + 1];
  int w = snprintf(out + *pos, cap - *pos, "\"wifi\":\"%s\"", wifi_state_name(n.wifi));
  if (w < 0 || (size_t)w >= cap - *pos) return false;
  *pos += (size_t)w;
  if (n.ssid[0]) {
    json_escape(n.ssid, ssid, sizeof(ssid));
    w = snprintf(out + *pos, cap - *pos, ",\"ssid\":\"%s\"", ssid);
    if (w < 0 || (size_t)w >= cap - *pos) return false;
    *pos += (size_t)w;
  }
  if (n.ip[0]) {
    w = snprintf(out + *pos, cap - *pos, ",\"ip\":\"%s\"", n.ip);
    if (w < 0 || (size_t)w >= cap - *pos) return false;
    *pos += (size_t)w;
  }
  if (n.port) {
    w = snprintf(out + *pos, cap - *pos, ",\"port\":%u", (unsigned)n.port);
    if (w < 0 || (size_t)w >= cap - *pos) return false;
    *pos += (size_t)w;
  }
  if (n.has_rssi) {
    w = snprintf(out + *pos, cap - *pos, ",\"rssi\":%d", n.rssi);
    if (w < 0 || (size_t)w >= cap - *pos) return false;
    *pos += (size_t)w;
  }
  return true;
}

size_t build_hello_extra(char* out, size_t cap, const NetInfo& n, const char* link) {
  size_t pos = 0;
  int w;
  if (!cap) return 0;
  out[0] = 0;
  if (n.dev[0]) {
    w = snprintf(out, cap, ",\"dev\":\"%s\"", n.dev);
    if (w < 0 || (size_t)w >= cap) return finish(out, cap, 0);
    pos = (size_t)w;
  }
  w = snprintf(out + pos, cap - pos, ",\"link\":\"%s\",", link);
  if (w < 0 || (size_t)w >= cap - pos) return finish(out, cap, 0);
  pos += (size_t)w;
  if (!append_net_keys(out, cap, &pos, n)) return finish(out, cap, 0);
  return pos;
}

size_t build_net(char* out, size_t cap, uint32_t boot, uint32_t up_ms, const NetInfo& n) {
  int w = snprintf(out, cap, "{\"t\":\"net\",\"v\":%d,\"boot\":\"%08lx\",\"up_ms\":%lu,", VERSION,
                   (unsigned long)boot, (unsigned long)up_ms);
  if (w < 0 || (size_t)w >= cap) return finish(out, cap, 0);
  size_t pos = (size_t)w;
  if (!append_net_keys(out, cap, &pos, n)) return finish(out, cap, 0);
  w = snprintf(out + pos, cap - pos, ",\"clients\":%u,\"rejoins\":%lu}\n", n.clients,
               (unsigned long)n.rejoins);
  if (w < 0 || (size_t)w >= cap - pos) return finish(out, cap, 0);
  return pos + (size_t)w;
}

size_t build_beacon(char* out, size_t cap, const NetInfo& n, uint32_t boot, const char* fw) {
  int w = snprintf(out, cap,
                   "{\"t\":\"beacon\",\"v\":%d,\"dev\":\"%s\",\"boot\":\"%08lx\",\"ip\":\"%s\","
                   "\"port\":%u,\"fw\":\"%s\"}\n",
                   VERSION, n.dev, (unsigned long)boot, n.ip, (unsigned)n.port, fw);
  return finish(out, cap, w);
}

size_t build_reading(char* out, size_t cap, uint32_t boot, uint32_t seq, uint32_t up_ms,
                     const uint8_t* raw17, const m702::Reading& r, bool warm) {
  char hex[2 * m702::FRAME_LEN + 1];
  hex_encode(raw17, m702::FRAME_LEN, hex, sizeof(hex));
  // Integer arithmetic only: several of the target C libraries have no %f.
  const bool neg = r.temp_x10 < 0;
  const unsigned t = (unsigned)(neg ? -r.temp_x10 : r.temp_x10);
  int n = snprintf(out, cap,
                   "{\"t\":\"r\",\"v\":%d,\"boot\":\"%08lx\",\"seq\":%lu,\"up_ms\":%lu,"
                   "\"raw\":\"%s\",\"pm25\":%u,\"pm10\":%u,\"tc\":%s%u.%u,\"rh\":%u.%u,"
                   "\"tvoc\":%u,\"eco2\":%u,\"ech2o\":%u,\"warm\":%s}\n",
                   VERSION, (unsigned long)boot, (unsigned long)seq, (unsigned long)up_ms, hex,
                   (unsigned)r.pm25_ugm3, (unsigned)r.pm10_ugm3, neg ? "-" : "", t / 10, t % 10,
                   (unsigned)(r.rh_x10 / 10), (unsigned)(r.rh_x10 % 10), (unsigned)r.tvoc_ugm3,
                   (unsigned)r.eco2_ppm, (unsigned)r.ech2o_ugm3, warm ? "true" : "false");
  return finish(out, cap, n);
}

size_t build_error(char* out, size_t cap, uint32_t boot, uint32_t up_ms, const char* code,
                   const uint8_t* raw17) {
  int n;
  if (raw17) {
    char hex[2 * m702::FRAME_LEN + 1];
    hex_encode(raw17, m702::FRAME_LEN, hex, sizeof(hex));
    n = snprintf(out, cap,
                 "{\"t\":\"e\",\"v\":%d,\"boot\":\"%08lx\",\"up_ms\":%lu,\"code\":\"%s\","
                 "\"raw\":\"%s\"}\n",
                 VERSION, (unsigned long)boot, (unsigned long)up_ms, code, hex);
  } else {
    n = snprintf(out, cap, "{\"t\":\"e\",\"v\":%d,\"boot\":\"%08lx\",\"up_ms\":%lu,\"code\":\"%s\"}\n",
                 VERSION, (unsigned long)boot, (unsigned long)up_ms, code);
  }
  return finish(out, cap, n);
}

// ---------------------------------------------------------------- host -> device

static bool is_ws(char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; }

HostLine classify_host_line(const char* line, size_t len, const char** json, size_t* json_len) {
  const char* p = line;
  const char* end = line + len;
  while (p < end && is_ws(*p)) p++;
  while (end > p && is_ws(end[-1])) end--;
  if (p == end) return HOST_EMPTY;
  if (end - p == 1 && *p == '?') return HOST_QUERY;
  if (*p == 'D' && end - p >= 2 && (is_ws(p[1]) || p[1] == '{')) {
    p++;
    while (p < end && is_ws(*p)) p++;
    if (json) *json = p;
    if (json_len) *json_len = (size_t)(end - p);
    return HOST_DISPLAY;
  }
  return HOST_UNKNOWN;
}

namespace {

struct Cur {
  const char* p;
  const char* end;
};

void skip_ws(Cur& c) {
  while (c.p < c.end && is_ws(*c.p)) c.p++;
}

// JSON string at c.p. Copies at most cap-1 characters to out (out may be null).
// Escapes other than \" \\ \/ are replaced by '?': none of our keys or values use them.
bool scan_string(Cur& c, char* out, size_t cap, bool* truncated) {
  if (c.p >= c.end || *c.p != '"') return false;
  c.p++;
  size_t n = 0;
  bool trunc = false;
  while (c.p < c.end) {
    char ch = *c.p++;
    if (ch == '"') {
      if (out && cap) out[n] = 0;
      if (truncated) *truncated = trunc;
      return true;
    }
    if ((unsigned char)ch < 0x20) return false;
    if (ch == '\\') {
      if (c.p >= c.end) return false;
      const char e = *c.p++;
      if (e == 'u') {
        if (c.end - c.p < 4) return false;
        c.p += 4;
        ch = '?';
      } else if (e == '"' || e == '\\' || e == '/') {
        ch = e;
      } else {
        ch = '?';
      }
    }
    if (out && cap) {
      if (n + 1 < cap) out[n++] = ch;
      else trunc = true;
    }
  }
  return false;  // unterminated
}

bool scan_literal(Cur& c, const char* word) {
  const size_t n = strlen(word);
  if ((size_t)(c.end - c.p) < n || memcmp(c.p, word, n) != 0) return false;
  c.p += n;
  return true;
}

bool is_digit(char ch) { return ch >= '0' && ch <= '9'; }

// JSON number -> tenths, rounded half away from zero. Exponents are rejected, not guessed.
bool scan_x10(Cur& c, int32_t* out) {
  bool neg = false;
  if (c.p < c.end && *c.p == '-') {
    neg = true;
    c.p++;
  }
  if (c.p >= c.end || !is_digit(*c.p)) return false;
  int32_t v = 0;
  while (c.p < c.end && is_digit(*c.p)) {
    if (v > 10000000) return false;
    v = v * 10 + (*c.p - '0');
    c.p++;
  }
  int f1 = 0, f2 = 0;
  if (c.p < c.end && *c.p == '.') {
    c.p++;
    if (c.p >= c.end || !is_digit(*c.p)) return false;
    f1 = *c.p++ - '0';
    if (c.p < c.end && is_digit(*c.p)) f2 = *c.p++ - '0';
    while (c.p < c.end && is_digit(*c.p)) c.p++;
  }
  if (c.p < c.end && (*c.p == 'e' || *c.p == 'E')) return false;
  int32_t t = v * 10 + f1 + (f2 >= 5 ? 1 : 0);
  *out = neg ? -t : t;
  return true;
}

// Non-negative JSON number -> uint32, fraction dropped, saturating.
bool scan_u32(Cur& c, uint32_t* out) {
  if (c.p >= c.end || !is_digit(*c.p)) return false;
  uint32_t v = 0;
  bool sat = false;
  while (c.p < c.end && is_digit(*c.p)) {
    const uint32_t d = (uint32_t)(*c.p - '0');
    if (v > (0xFFFFFFFFul - d) / 10) sat = true;
    else v = v * 10 + d;
    c.p++;
  }
  if (c.p < c.end && *c.p == '.') {
    c.p++;
    if (c.p >= c.end || !is_digit(*c.p)) return false;
    while (c.p < c.end && is_digit(*c.p)) c.p++;
  }
  if (c.p < c.end && (*c.p == 'e' || *c.p == 'E')) return false;
  *out = sat ? 0xFFFFFFFFul : v;
  return true;
}

// Skips one value of any kind (string, number, literal, array, object).
bool skip_value(Cur& c) {
  if (c.p >= c.end) return false;
  char ch = *c.p;
  if (ch == '"') return scan_string(c, 0, 0, 0);
  if (ch == '{' || ch == '[') {
    int depth = 0;
    while (c.p < c.end) {
      ch = *c.p;
      if (ch == '"') {
        if (!scan_string(c, 0, 0, 0)) return false;
        continue;
      }
      c.p++;
      if (ch == '{' || ch == '[') depth++;
      else if (ch == '}' || ch == ']') {
        if (--depth == 0) return true;
      }
    }
    return false;
  }
  const char* start = c.p;
  while (c.p < c.end && *c.p != ',' && *c.p != '}' && *c.p != ']' && !is_ws(*c.p)) c.p++;
  return c.p > start;
}

uint8_t flag_bit(const char* name) {
  if (!strcmp(name, "warmup")) return F_WARMUP;
  if (!strcmp(name, "range")) return F_RANGE;
  if (!strcmp(name, "stuck")) return F_STUCK;
  if (!strcmp(name, "rh_high")) return F_RH_HIGH;
  if (!strcmp(name, "gap_before")) return F_GAP_BEFORE;
  if (!strcmp(name, "moved")) return F_MOVED;
  return 0;
}

bool scan_flags(Cur& c, uint8_t* flags) {
  if (c.p >= c.end || *c.p != '[') return false;
  c.p++;
  skip_ws(c);
  if (c.p < c.end && *c.p == ']') {
    c.p++;
    return true;
  }
  for (;;) {
    skip_ws(c);
    if (c.p < c.end && *c.p == '"') {
      char name[16];
      bool trunc = false;
      if (!scan_string(c, name, sizeof(name), &trunc)) return false;
      if (!trunc) *flags |= flag_bit(name);
    } else if (!skip_value(c)) {
      return false;
    }
    skip_ws(c);
    if (c.p >= c.end) return false;
    if (*c.p == ',') {
      c.p++;
      continue;
    }
    if (*c.p == ']') {
      c.p++;
      return true;
    }
    return false;
  }
}

// A numeric value key: a number sets it, null leaves it absent, anything else is an error.
bool scan_value_x10(Cur& c, bool* has, int32_t* v) {
  if (scan_literal(c, "null")) {
    *has = false;
    return true;
  }
  if (!scan_x10(c, v)) return false;
  *has = true;
  return true;
}

bool scan_value_u32(Cur& c, bool* has, uint32_t* v) {
  if (scan_literal(c, "null")) {
    *has = false;
    return true;
  }
  if (!scan_u32(c, v)) return false;
  *has = true;
  return true;
}

}  // namespace

bool parse_display(const char* json, size_t len, DisplayUpdate* out) {
  DisplayUpdate d;
  memset(&d, 0, sizeof(d));
  bool has_state = false;

  Cur c = {json, json + len};
  skip_ws(c);
  if (c.p >= c.end || *c.p != '{') return false;
  c.p++;
  skip_ws(c);
  if (c.p < c.end && *c.p == '}') {
    c.p++;
  } else {
    for (;;) {
      skip_ws(c);
      char key[12];
      bool key_trunc = false;
      if (!scan_string(c, key, sizeof(key), &key_trunc)) return false;
      skip_ws(c);
      if (c.p >= c.end || *c.p != ':') return false;
      c.p++;
      skip_ws(c);
      if (c.p >= c.end) return false;

      if (key_trunc) {
        if (!skip_value(c)) return false;
      } else if (!strcmp(key, "state")) {
        char v[12];
        bool trunc = false;
        if (!scan_string(c, v, sizeof(v), &trunc) || trunc) return false;
        if (!strcmp(v, "live")) d.state = D_LIVE;
        else if (!strcmp(v, "stale")) d.state = D_STALE;
        else if (!strcmp(v, "no_data")) d.state = D_NO_DATA;
        else return false;
        has_state = true;
      } else if (!strcmp(key, "fixture")) {
        // Only an explicit false or null leaves it off. When in doubt it is a fixture.
        if (!scan_literal(c, "false") && !scan_literal(c, "null")) {
          d.fixture = true;
          if (!scan_literal(c, "true") && !skip_value(c)) return false;
        }
      } else if (!strcmp(key, "age_ms")) {
        if (!scan_value_u32(c, &d.has_age, &d.age_ms)) return false;
      } else if (!strcmp(key, "pm25")) {
        if (!scan_value_x10(c, &d.has_pm25, &d.pm25_x10)) return false;
      } else if (!strcmp(key, "pm10")) {
        if (!scan_value_x10(c, &d.has_pm10, &d.pm10_x10)) return false;
      } else if (!strcmp(key, "tc")) {
        if (!scan_value_x10(c, &d.has_tc, &d.tc_x10)) return false;
      } else if (!strcmp(key, "rh")) {
        if (!scan_value_x10(c, &d.has_rh, &d.rh_x10)) return false;
      } else if (!strcmp(key, "seq")) {
        if (!scan_value_u32(c, &d.has_seq, &d.seq)) return false;
      } else if (!strcmp(key, "flags")) {
        if (!scan_literal(c, "null") && !scan_flags(c, &d.flags)) return false;
      } else if (!strcmp(key, "src")) {
        if (scan_literal(c, "null")) d.src[0] = 0;
        else if (!scan_string(c, d.src, sizeof(d.src), 0)) return false;
      } else {
        if (!skip_value(c)) return false;
      }

      skip_ws(c);
      if (c.p >= c.end) return false;
      if (*c.p == ',') {
        c.p++;
        continue;
      }
      if (*c.p == '}') {
        c.p++;
        break;
      }
      return false;
    }
  }
  skip_ws(c);
  if (c.p != c.end) return false;
  if (!has_state) return false;

  if (d.state == D_NO_DATA) {
    // The contract says the value keys are absent. If any came anyway they are not values.
    d.has_pm25 = d.has_pm10 = d.has_tc = d.has_rh = false;
    d.has_age = false;
  }
  *out = d;
  return true;
}

}  // namespace proto
