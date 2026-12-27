// QA harness around the firmware's Arduino-free parser (station/firmware/fahsai_station/m702.cpp).
// Reads lines "F <hex>" (one 17-byte frame, fresh parser) or "S <hex> [chunks]" (a byte stream,
// fresh parser) and prints one line of events per input line:
//   ok <raw> eco2 ech2o tvoc pm25 pm10 tc10 rh10 <fraction byte above 9: 0|1> ;
//   checksum <raw> ; cksum_off80 <raw>          ("-" when there was no event)
// The firmware has no "range" event any more: every checksum-valid frame is a reading.
// Written against the public API in m702.h only.
#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

#include "m702.h"

static int hexval(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static std::string hex(const uint8_t* p, size_t n) {
  static const char* d = "0123456789abcdef";
  std::string s;
  for (size_t i = 0; i < n; i++) {
    s += d[p[i] >> 4];
    s += d[p[i] & 15];
  }
  return s;
}

int main() {
  std::string line;
  while (std::getline(std::cin, line)) {
    if (line.size() < 2) {
      std::cout << "-\n";
      continue;
    }
    size_t sp = line.find(' ', 2);
    std::string h = line.substr(2, sp == std::string::npos ? std::string::npos : sp - 2);
    std::vector<uint8_t> bytes;
    for (size_t i = 0; i + 1 < h.size(); i += 2) bytes.push_back((uint8_t)(hexval(h[i]) * 16 + hexval(h[i + 1])));

    m702::Parser p;
    std::string out;
    uint32_t sum_events = 0;
    uint32_t clamped_events = 0;
    for (size_t i = 0; i < bytes.size(); i++) {
      m702::Event ev = p.feed(bytes[i]);
      if (ev == m702::EV_NONE) continue;
      sum_events++;
      if (!out.empty()) out += ";";
      std::string raw = hex(p.frame(), m702::FRAME_LEN);
      if (ev == m702::EV_READING) {
        const m702::Reading& r = p.reading();
        if (r.frac_clamped) clamped_events++;
        char buf[160];
        snprintf(buf, sizeof(buf), "%s %s %u %u %u %u %u %d %u %d", "ok", raw.c_str(),
                 (unsigned)r.eco2_ppm, (unsigned)r.ech2o_ugm3, (unsigned)r.tvoc_ugm3, (unsigned)r.pm25_ugm3,
                 (unsigned)r.pm10_ugm3, (int)r.temp_x10, (unsigned)r.rh_x10, r.frac_clamped ? 1 : 0);
        out += buf;
      } else if (ev == m702::EV_ERR_CHECKSUM) {
        out += "checksum " + raw;
      } else if (ev == m702::EV_ERR_CKSUM_OFF80) {
        out += "cksum_off80 " + raw;
      } else {
        out += "unknown_event " + raw;
      }
    }
    // counters must agree with the events that were returned
    const m702::Counters& c = p.counters();
    uint32_t counted = c.ok + c.err_checksum + c.err_cksum_off80;
    if (counted != sum_events || c.bytes != bytes.size() || c.frac_clamped != clamped_events)
      out += (out.empty() ? "" : ";") + std::string("counter_mismatch x");
    std::cout << (out.empty() ? "-" : out) << "\n";
  }
  return 0;
}
