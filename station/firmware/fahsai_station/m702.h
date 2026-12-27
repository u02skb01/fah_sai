// m702.h: byte-fed frame parser for the YYS M702-UART seven-in-one module.
// Pure C++, no Arduino dependency, so the same file is compiled into the host tests.
//
// What this is based on (be exact):
//   - Frame layout and ranges: a project page quoting the module specification, and
//     ESPHome's documented layout for the sibling module SM300D2. No datasheet is held.
//   - 17 bytes, sent by the module about every 2 s at 9600 8N1:
//       0-1   header 3C 02
//       2-3   eCO2, ppm            (estimate derived from TVOC, per the quoted spec)
//       4-5   eCH2O, ug/m3         (estimate derived from TVOC, per the quoted spec)
//       6-7   TVOC, ug/m3
//       8-9   PM2.5, ug/m3
//       10-11 PM10, ug/m3
//       12    temperature integer, bit 7 = sign flag (0x9B = -27, 0x1B = 27)
//       13    temperature fraction
//       14    humidity integer
//       15    humidity fraction
//       16    checksum = low 8 bits of the sum of bytes 0..15
//   - ASSUMPTION: the fraction bytes are tenths. The quoted spec mentions both 0.1 and
//     0.01 resolution and does not state the scale. A fraction byte above 9 is clamped
//     to 9 and counted (frac_clamped); the raw frame always travels with the reading
//     so it can be re-read later.
//   - A checksum that is off by exactly 0x80 is INVALID here, but counted separately
//     (ESPHome reports the sibling doing this, partly with negative temperatures).
#ifndef FAHSAI_M702_H
#define FAHSAI_M702_H

#include <stddef.h>
#include <stdint.h>

namespace m702 {

const size_t FRAME_LEN = 17;
const uint8_t HEADER0 = 0x3C;
const uint8_t HEADER1 = 0x02;

// POLICY: a frame with a correct checksum always becomes a reading, whatever its values.
// Whether the values are plausible is decided on the laptop, where it becomes a quality
// flag. The device never drops a frame because of its values.
//
// The limits below are the stated ranges of the MEASURED channels only (page quoting the
// module specification). Their single use is the Wio Terminal screen with the sensor on its
// own header, where no laptop judges the values: a number outside them is greyed and the
// status line says OUT OF RANGE. TVOC, eCO2 and eCH2O are not judged on the device at all.
const uint16_t PM25_MAX_UGM3 = 999;
const uint16_t PM10_MAX_UGM3 = 1000;
const int16_t TEMP_ABS_MAX_X10 = 1000;  // magnitude 100.0 C
const uint16_t RH_MAX_X10 = 1000;       // 100.0 %

struct Reading {
  uint16_t eco2_ppm;     // estimate
  uint16_t ech2o_ugm3;   // estimate
  uint16_t tvoc_ugm3;    // indicative
  uint16_t pm25_ugm3;
  uint16_t pm10_ugm3;
  int16_t temp_x10;      // tenths of a degree C, signed
  uint16_t rh_x10;       // tenths of a percent
  bool temp_negative;    // the sign flag (bit 7 of byte 12) was set
  bool frac_clamped;     // a fraction byte was above 9 and was clamped to 9
};

enum Event {
  EV_NONE = 0,          // frame not complete yet
  EV_READING,           // checksum valid: reading() and frame() are valid
  EV_ERR_CHECKSUM,      // 17 bytes after a header, checksum wrong: frame() holds them
  EV_ERR_CKSUM_OFF80,   // as above, wrong by exactly 0x80
  EV_ERR_RANGE          // RESERVED, not used by this firmware: the parser never returns it
};

struct Counters {
  uint32_t bytes;            // every byte fed
  uint32_t ok;               // EV_READING
  uint32_t err_checksum;     // EV_ERR_CHECKSUM
  uint32_t err_cksum_off80;  // EV_ERR_CKSUM_OFF80
  uint32_t discarded;        // bytes skipped while hunting for a header
  uint32_t frac_clamped;     // valid frames in which a fraction byte was above 9
};

// Which measured channels are outside the module's stated range. For the screen only.
struct MeasuredRange {
  bool pm25, pm10, temp, rh;
  bool any() const { return pm25 || pm10 || temp || rh; }
};

// Low 8 bits of the sum of bytes 0..15.
uint8_t checksum(const uint8_t* frame);

// Decodes the fields of a 17-byte frame. Does not validate anything.
void decode(const uint8_t* frame, Reading* out);

// Compares the four measured channels with their stated ranges. Never used to drop a frame.
MeasuredRange out_of_stated_range(const Reading& r);

class Parser {
 public:
  Parser();
  void reset();

  // Feed one byte. Never blocks. Returns an event when the byte completes a frame.
  // After a failed checksum the 17 bytes are searched for a later header, so a false
  // header in noise does not swallow the real frame that follows it.
  Event feed(uint8_t b);

  // The 17 raw bytes of the most recent completed candidate (valid or not).
  const uint8_t* frame() const { return last_; }
  // Decoded fields of the most recent EV_READING frame.
  const Reading& reading() const { return reading_; }
  const Counters& counters() const { return counters_; }
  // Bytes of an incomplete frame currently held.
  size_t pending() const { return len_; }
  // Forgets an incomplete frame (used after the board was too busy to read the sensor).
  void drop_partial() { len_ = 0; }

 private:
  Event complete();

  uint8_t buf_[FRAME_LEN];
  uint8_t last_[FRAME_LEN];
  size_t len_;
  Reading reading_;
  Counters counters_;
};

}  // namespace m702

#endif
