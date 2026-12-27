// m702.cpp: see m702.h. Pure C++, no Arduino dependency.
#include "m702.h"

#include <string.h>

namespace m702 {

uint8_t checksum(const uint8_t* frame) {
  unsigned sum = 0;
  for (size_t i = 0; i < FRAME_LEN - 1; i++) sum += frame[i];
  return (uint8_t)(sum & 0xFF);
}

static uint16_t be16(const uint8_t* p) {
  return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

void decode(const uint8_t* f, Reading* out) {
  out->eco2_ppm = be16(f + 2);
  out->ech2o_ugm3 = be16(f + 4);
  out->tvoc_ugm3 = be16(f + 6);
  out->pm25_ugm3 = be16(f + 8);
  out->pm10_ugm3 = be16(f + 10);

  out->frac_clamped = false;

  // Temperature: bit 7 of the integer byte is the sign flag, the rest is the magnitude.
  uint8_t t_int = (uint8_t)(f[12] & 0x7F);
  uint8_t t_frac = f[13];
  if (t_frac > 9) {  // assumption: tenths. See m702.h.
    t_frac = 9;
    out->frac_clamped = true;
  }
  int16_t t = (int16_t)(t_int * 10 + t_frac);
  out->temp_negative = (f[12] & 0x80) != 0;
  out->temp_x10 = out->temp_negative ? (int16_t)-t : t;

  uint8_t h_frac = f[15];
  if (h_frac > 9) {
    h_frac = 9;
    out->frac_clamped = true;
  }
  out->rh_x10 = (uint16_t)(f[14] * 10 + h_frac);
}

MeasuredRange out_of_stated_range(const Reading& r) {
  MeasuredRange m;
  m.pm25 = r.pm25_ugm3 > PM25_MAX_UGM3;
  m.pm10 = r.pm10_ugm3 > PM10_MAX_UGM3;
  m.temp = r.temp_x10 > TEMP_ABS_MAX_X10 || r.temp_x10 < -TEMP_ABS_MAX_X10;
  m.rh = r.rh_x10 > RH_MAX_X10;
  return m;
}

Parser::Parser() { reset(); }

void Parser::reset() {
  len_ = 0;
  memset(buf_, 0, sizeof(buf_));
  memset(last_, 0, sizeof(last_));
  memset(&reading_, 0, sizeof(reading_));
  memset(&counters_, 0, sizeof(counters_));
}

Event Parser::feed(uint8_t b) {
  counters_.bytes++;

  if (len_ == 0) {
    if (b == HEADER0) {
      buf_[0] = b;
      len_ = 1;
    } else {
      counters_.discarded++;
    }
    return EV_NONE;
  }

  if (len_ == 1) {
    if (b == HEADER1) {
      buf_[1] = b;
      len_ = 2;
    } else if (b == HEADER0) {
      counters_.discarded++;  // the earlier 3C was not a header; this one may be
    } else {
      counters_.discarded += 2;
      len_ = 0;
    }
    return EV_NONE;
  }

  buf_[len_++] = b;
  if (len_ < FRAME_LEN) return EV_NONE;
  return complete();
}

Event Parser::complete() {
  memcpy(last_, buf_, FRAME_LEN);
  const uint8_t want = checksum(buf_);
  const uint8_t got = buf_[FRAME_LEN - 1];

  if (want == got) {
    // A correct checksum always gives a reading. Values are not judged here.
    len_ = 0;
    decode(last_, &reading_);
    if (reading_.frac_clamped) counters_.frac_clamped++;
    counters_.ok++;
    return EV_READING;
  }

  const Event ev = ((uint8_t)(want ^ got) == 0x80) ? EV_ERR_CKSUM_OFF80 : EV_ERR_CHECKSUM;
  if (ev == EV_ERR_CKSUM_OFF80) counters_.err_cksum_off80++;
  else counters_.err_checksum++;

  // Resync: look for a later header inside the failed candidate and keep its tail.
  size_t keep_from = FRAME_LEN;
  for (size_t i = 1; i < FRAME_LEN; i++) {
    if (buf_[i] != HEADER0) continue;
    if (i == FRAME_LEN - 1 || buf_[i + 1] == HEADER1) {
      keep_from = i;
      break;
    }
  }
  len_ = FRAME_LEN - keep_from;
  if (len_ > 0) memmove(buf_, buf_ + keep_from, len_);
  return ev;
}

}  // namespace m702
