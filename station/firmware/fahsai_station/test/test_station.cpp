// Host tests for the Arduino-free parts of the station firmware: m702 (frame parser),
// proto (line builder, D line parser) and station (roles, timeouts, warm-up, screen model).
// Build and run: ./run-tests.sh   (clang++ -std=c++17, no framework)
//
// EVERY FRAME BELOW IS A SYNTHETIC TEST VECTOR, built by hand from the frame table in
// m702.h. None of them was captured from a real M702 and none is a measurement.
#include <stdio.h>
#include <string.h>

#include <string>
#include <vector>

#include "../m702.h"
#include "../netstate.h"
#include "../proto.h"
#include "../station.h"

static int g_checks = 0;
static int g_failed = 0;
static const char* g_test = "";

#define CHECK(cond)                                                                  \
  do {                                                                               \
    g_checks++;                                                                      \
    if (!(cond)) {                                                                   \
      g_failed++;                                                                    \
      printf("FAIL [%s] %s:%d  %s\n", g_test, __FILE__, __LINE__, #cond);            \
    }                                                                                \
  } while (0)

#define CHECK_EQ(a, b)                                                               \
  do {                                                                               \
    g_checks++;                                                                      \
    const long long va_ = (long long)(a);                                            \
    const long long vb_ = (long long)(b);                                            \
    if (va_ != vb_) {                                                                \
      g_failed++;                                                                    \
      printf("FAIL [%s] %s:%d  %s == %s  (%lld vs %lld)\n", g_test, __FILE__,        \
             __LINE__, #a, #b, va_, vb_);                                            \
    }                                                                                \
  } while (0)

#define CHECK_STR(a, b)                                                              \
  do {                                                                               \
    g_checks++;                                                                      \
    const std::string sa_ = (a);                                                     \
    const std::string sb_ = (b);                                                     \
    if (sa_ != sb_) {                                                                \
      g_failed++;                                                                    \
      printf("FAIL [%s] %s:%d\n  got:  %s\n  want: %s\n", g_test, __FILE__,          \
             __LINE__, sa_.c_str(), sb_.c_str());                                    \
    }                                                                                \
  } while (0)

#define TEST(name) g_test = name

// ---------------------------------------------------------------------------------------
// Synthetic test vectors (hand-built).
//
// A: eCO2 412 (01 9C), eCH2O 8 (00 08), TVOC 103 (00 67), PM2.5 12 (00 0C), PM10 15 (00 0F),
//    temperature 27.4 (1B 04), humidity 51.2 (33 02).
//    Sum of bytes 0..15 = 60+2+1+156+0+8+0+103+0+12+0+15+27+4+51+2 = 441 = 0x1B9 -> B9.
static const uint8_t FRAME_A[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                    0x0C, 0x00, 0x0F, 0x1B, 0x04, 0x33, 0x02, 0xB9};
static const char FRAME_A_HEX[] = "3c02019c00080067000c000f1b043302b9";

// B: eCO2 400 (01 90), eCH2O 0, TVOC 0, PM2.5 5, PM10 7, temperature 25.0 (19 00),
//    humidity 40.5 (28 05). Sum = 60+2+1+144+5+7+25+40+5 = 289 = 0x121 -> 21.
static const uint8_t FRAME_B[17] = {0x3C, 0x02, 0x01, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00,
                                    0x05, 0x00, 0x07, 0x19, 0x00, 0x28, 0x05, 0x21};

// A with the sign flag set: byte 12 = 0x9B (-27), so -27.4. Sum = 441 + 128 = 569 = 0x239 -> 39.
static const uint8_t FRAME_NEG[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                      0x0C, 0x00, 0x0F, 0x9B, 0x04, 0x33, 0x02, 0x39};

// The same negative frame, but with the checksum the sibling module is reported to send
// sometimes (computed without the sign bit): B9, which is off by exactly 0x80.
static const uint8_t FRAME_NEG_OFF80[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                            0x0C, 0x00, 0x0F, 0x9B, 0x04, 0x33, 0x02, 0xB9};

// A with a wrong checksum (BA instead of B9).
static const uint8_t FRAME_BAD[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                      0x0C, 0x00, 0x0F, 0x1B, 0x04, 0x33, 0x02, 0xBA};

// A with a checksum off by 0x80 (39 instead of B9).
static const uint8_t FRAME_OFF80[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                        0x0C, 0x00, 0x0F, 0x1B, 0x04, 0x33, 0x02, 0x39};

// A with eCO2 300 (01 2C), below the stated 400. Sum = 441 - 156 + 44 = 329 = 0x149 -> 49.
// Checksum valid: it must produce a reading (values are judged on the laptop, not here).
static const uint8_t FRAME_RANGE_ECO2[17] = {0x3C, 0x02, 0x01, 0x2C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                             0x0C, 0x00, 0x0F, 0x1B, 0x04, 0x33, 0x02, 0x49};

// A with PM2.5 1000 (03 E8), above the stated 999. Sum = 441 - 12 + 3 + 232 = 664 = 0x298
// -> 98. Checksum valid: it must produce a reading; the Wio greys the number.
static const uint8_t FRAME_RANGE_PM25[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x03,
                                             0xE8, 0x00, 0x0F, 0x1B, 0x04, 0x33, 0x02, 0x98};

// Fraction bytes above 9: A with temperature fraction 45 (2D) and humidity fraction 12 (0C).
// Sum = 441 - 4 + 45 - 2 + 12 = 492 = 0x1EC -> EC. Decodes to 27.9 and 51.9 (clamped).
static const uint8_t FRAME_FRAC[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                       0x0C, 0x00, 0x0F, 0x1B, 0x2D, 0x33, 0x0C, 0xEC};

// A frame that contains the header bytes inside it: humidity 60.2 (3C 02).
// From A: humidity 51.2 -> 60.2 adds 9. Sum = 450 = 0x1C2 -> C2.
static const uint8_t FRAME_HDR_INSIDE[17] = {0x3C, 0x02, 0x01, 0x9C, 0x00, 0x08, 0x00, 0x67, 0x00,
                                             0x0C, 0x00, 0x0F, 0x1B, 0x04, 0x3C, 0x02, 0xC2};

// Every field at its largest: 14 bytes of FF after the header. Sum = 62 + 14 * 255 = 3632
// = 0xE30 -> 30. Decodes to 65535 everywhere, -127.9 C and 255.9 % (fractions clamped).
static const uint8_t FRAME_ALL_FF[17] = {0x3C, 0x02, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
                                         0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x30};

// Every field zero. Sum = 62 = 0x3E.
static const uint8_t FRAME_ALL_00[17] = {0x3C, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
                                         0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3E};

static std::vector<m702::Event> feed_all(m702::Parser& p, const uint8_t* data, size_t n) {
  std::vector<m702::Event> evs;
  for (size_t i = 0; i < n; i++) {
    m702::Event e = p.feed(data[i]);
    if (e != m702::EV_NONE) evs.push_back(e);
  }
  return evs;
}

static void test_parser() {
  TEST("checksum of hand-built vectors");
  CHECK_EQ(m702::checksum(FRAME_A), 0xB9);
  CHECK_EQ(m702::checksum(FRAME_B), 0x21);
  CHECK_EQ(m702::checksum(FRAME_NEG), 0x39);
  CHECK_EQ(m702::checksum(FRAME_RANGE_ECO2), 0x49);
  CHECK_EQ(m702::checksum(FRAME_RANGE_PM25), 0x98);
  CHECK_EQ(m702::checksum(FRAME_FRAC), 0xEC);
  CHECK_EQ(m702::checksum(FRAME_HDR_INSIDE), 0xC2);
  CHECK_EQ(m702::checksum(FRAME_ALL_FF), 0x30);
  CHECK_EQ(m702::checksum(FRAME_ALL_00), 0x3E);

  TEST("valid frame");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_A, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    const m702::Reading& r = p.reading();
    CHECK_EQ(r.eco2_ppm, 412);
    CHECK_EQ(r.ech2o_ugm3, 8);
    CHECK_EQ(r.tvoc_ugm3, 103);
    CHECK_EQ(r.pm25_ugm3, 12);
    CHECK_EQ(r.pm10_ugm3, 15);
    CHECK_EQ(r.temp_x10, 274);
    CHECK_EQ(r.rh_x10, 512);
    CHECK(!r.temp_negative);
    CHECK(!r.frac_clamped);
    CHECK(memcmp(p.frame(), FRAME_A, 17) == 0);
    CHECK_EQ(p.counters().ok, 1);
    CHECK_EQ(p.counters().bytes, 17);
    CHECK_EQ(p.counters().discarded, 0);
    CHECK_EQ(p.pending(), 0);
  }

  TEST("bad checksum");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_BAD, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_ERR_CHECKSUM);
    CHECK(memcmp(p.frame(), FRAME_BAD, 17) == 0);
    CHECK_EQ(p.counters().ok, 0);
    CHECK_EQ(p.counters().err_checksum, 1);
    CHECK_EQ(p.counters().err_cksum_off80, 0);
    // and the parser recovers on the next good frame
    evs = feed_all(p, FRAME_B, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().pm25_ugm3, 5);
  }

  TEST("checksum off by 0x80 is rejected and counted separately");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_OFF80, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_ERR_CKSUM_OFF80);
    CHECK_EQ(p.counters().ok, 0);
    CHECK_EQ(p.counters().err_cksum_off80, 1);
    CHECK_EQ(p.counters().err_checksum, 0);
    evs = feed_all(p, FRAME_NEG_OFF80, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_ERR_CKSUM_OFF80);
    CHECK_EQ(p.counters().err_cksum_off80, 2);
    CHECK_EQ(p.counters().ok, 0);
  }

  TEST("negative temperature");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_NEG, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK(p.reading().temp_negative);
    CHECK_EQ(p.reading().temp_x10, -274);
    CHECK_EQ(p.reading().rh_x10, 512);
    // the example from the quoted spec: 0x9B is -27, 0x1B is 27
    uint8_t f[17];
    memcpy(f, FRAME_NEG, 17);
    f[13] = 0;
    m702::Reading r;
    m702::decode(f, &r);
    CHECK_EQ(r.temp_x10, -270);
    f[12] = 0x1B;
    m702::decode(f, &r);
    CHECK_EQ(r.temp_x10, 270);
    CHECK(!r.temp_negative);
  }

  TEST("garbage then resync");
  {
    m702::Parser p;
    const uint8_t garbage[] = {0x00, 0xFF, 0x3C, 0x11, 0x02, 0x3C, 0x3C};  // ends with 3C 3C
    auto evs = feed_all(p, garbage, sizeof(garbage));
    CHECK_EQ(evs.size(), 0);
    evs = feed_all(p, FRAME_A + 1, 16);  // the last 3C of the garbage is the real header
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().pm25_ugm3, 12);
    CHECK_EQ(p.counters().discarded, 6);
    CHECK_EQ(p.counters().err_checksum, 0);
  }

  TEST("false header in noise does not swallow the real frame");
  {
    m702::Parser p;
    const uint8_t noise[] = {0x3C, 0x02, 0x55, 0xAA, 0x01};  // looks like a frame start
    auto evs = feed_all(p, noise, sizeof(noise));
    CHECK_EQ(evs.size(), 0);
    evs = feed_all(p, FRAME_A, 17);
    // 5 noise bytes + 12 real bytes make a failed candidate, then the real frame completes
    CHECK_EQ(evs.size(), 2);
    CHECK(evs[0] == m702::EV_ERR_CHECKSUM || evs[0] == m702::EV_ERR_CKSUM_OFF80);
    CHECK_EQ(evs[1], m702::EV_READING);
    CHECK(memcmp(p.frame(), FRAME_A, 17) == 0);
    CHECK_EQ(p.counters().ok, 1);
  }

  TEST("truncated frame, then a whole one");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_A, 9);  // first 9 bytes only, then the module restarts
    CHECK_EQ(evs.size(), 0);
    evs = feed_all(p, FRAME_B, 17);
    CHECK_EQ(evs.size(), 2);
    CHECK_EQ(evs[1], m702::EV_READING);
    CHECK_EQ(p.reading().pm10_ugm3, 7);
  }

  TEST("frame split across feeds");
  {
    for (size_t cut = 1; cut < 17; cut++) {
      m702::Parser p;
      auto e1 = feed_all(p, FRAME_A, cut);
      CHECK_EQ(e1.size(), 0);
      CHECK_EQ(p.pending(), cut);
      auto e2 = feed_all(p, FRAME_A + cut, 17 - cut);
      CHECK_EQ(e2.size(), 1);
      if (e2.size() == 1) CHECK_EQ(e2[0], m702::EV_READING);
      CHECK_EQ(p.reading().temp_x10, 274);
    }
  }

  TEST("back-to-back frames");
  {
    m702::Parser p;
    uint8_t stream[17 * 4];
    memcpy(stream, FRAME_A, 17);
    memcpy(stream + 17, FRAME_B, 17);
    memcpy(stream + 34, FRAME_HDR_INSIDE, 17);
    memcpy(stream + 51, FRAME_A, 17);
    std::vector<int> pm25;
    for (size_t i = 0; i < sizeof(stream); i++) {
      if (p.feed(stream[i]) == m702::EV_READING) pm25.push_back(p.reading().pm25_ugm3);
    }
    CHECK_EQ(pm25.size(), 4);
    CHECK_EQ(p.counters().ok, 4);
    CHECK_EQ(p.counters().discarded, 0);
    CHECK_EQ(p.counters().err_checksum, 0);
    if (pm25.size() == 4) {
      CHECK_EQ(pm25[0], 12);
      CHECK_EQ(pm25[1], 5);
    }
    CHECK_EQ(p.reading().rh_x10, 512);
  }

  TEST("header bytes inside a valid frame");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_HDR_INSIDE, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().rh_x10, 602);
    CHECK_EQ(p.pending(), 0);
  }

  TEST("a correct checksum always gives a reading, whatever the values");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_RANGE_ECO2, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().eco2_ppm, 300);
    CHECK_EQ(p.reading().pm25_ugm3, 12);
    evs = feed_all(p, FRAME_RANGE_PM25, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().pm25_ugm3, 1000);
    evs = feed_all(p, FRAME_ALL_00, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().eco2_ppm, 0);
    CHECK_EQ(p.reading().temp_x10, 0);
    evs = feed_all(p, FRAME_ALL_FF, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().eco2_ppm, 65535);
    CHECK_EQ(p.reading().pm25_ugm3, 65535);
    CHECK_EQ(p.reading().temp_x10, -1279);
    CHECK_EQ(p.reading().rh_x10, 2559);
    CHECK(memcmp(p.frame(), FRAME_ALL_FF, 17) == 0);
    CHECK_EQ(p.counters().ok, 4);
    CHECK_EQ(p.counters().err_checksum, 0);
    CHECK_EQ(p.counters().err_cksum_off80, 0);
    // the parser never returns the reserved event, for any frame with a correct checksum
    m702::Parser q;
    uint8_t f[17];
    memcpy(f, FRAME_A, 17);
    unsigned reserved = 0, readings = 0;
    for (unsigned v = 0; v < 65536; v += 257) {
      f[2] = (uint8_t)(v >> 8); f[3] = (uint8_t)v;      // eCO2
      f[8] = (uint8_t)v; f[9] = (uint8_t)(v >> 8);      // PM2.5
      f[12] = (uint8_t)v; f[14] = (uint8_t)(v >> 8);    // temperature, humidity
      f[16] = m702::checksum(f);
      for (int k = 0; k < 17; k++) {
        m702::Event e = q.feed(f[k]);
        if (e == m702::EV_ERR_RANGE) reserved++;
        if (e == m702::EV_READING) readings++;
      }
    }
    CHECK_EQ(reserved, 0);
    CHECK_EQ(readings, 256);
  }

  TEST("stated range of the measured channels (screen only)");
  {
    m702::Reading r;
    m702::decode(FRAME_A, &r);
    CHECK(!m702::out_of_stated_range(r).any());
    m702::Reading x = r;
    x.pm25_ugm3 = 999; CHECK(!m702::out_of_stated_range(x).pm25);
    x.pm25_ugm3 = 1000; CHECK(m702::out_of_stated_range(x).pm25);
    CHECK(!m702::out_of_stated_range(x).pm10 && !m702::out_of_stated_range(x).temp &&
          !m702::out_of_stated_range(x).rh);
    x = r; x.pm10_ugm3 = 1000; CHECK(!m702::out_of_stated_range(x).pm10);
    x.pm10_ugm3 = 1001; CHECK(m702::out_of_stated_range(x).pm10);
    x = r; x.temp_x10 = 1000; CHECK(!m702::out_of_stated_range(x).temp);
    x.temp_x10 = 1001; CHECK(m702::out_of_stated_range(x).temp);
    x.temp_x10 = -1000; CHECK(!m702::out_of_stated_range(x).temp);
    x.temp_x10 = -1001; CHECK(m702::out_of_stated_range(x).temp);
    x = r; x.rh_x10 = 1000; CHECK(!m702::out_of_stated_range(x).rh);
    x.rh_x10 = 1001; CHECK(m702::out_of_stated_range(x).rh);
    // TVOC, eCO2 and eCH2O are not judged on the device
    x = r; x.tvoc_ugm3 = 65535; x.eco2_ppm = 0; x.ech2o_ugm3 = 65535;
    CHECK(!m702::out_of_stated_range(x).any());
  }

  TEST("fraction byte above 9 is clamped and counted");
  {
    m702::Parser p;
    auto evs = feed_all(p, FRAME_FRAC, 17);
    CHECK_EQ(evs.size(), 1);
    CHECK_EQ(evs[0], m702::EV_READING);
    CHECK_EQ(p.reading().temp_x10, 279);
    CHECK_EQ(p.reading().rh_x10, 519);
    CHECK(p.reading().frac_clamped);
    CHECK_EQ(p.counters().frac_clamped, 1);
    CHECK(memcmp(p.frame(), FRAME_FRAC, 17) == 0);  // the raw bytes are untouched
  }
}

// ---------------------------------------------------------------------------------------

static void test_lines() {
  char line[proto::OUT_LINE_CAP];

  TEST("hello lines");
  size_t n = proto::build_hello(line, sizeof(line), "fahsai-station 0.1.0", "uno_r4", "sensor",
                                false, "M702-UART", 0xA1B2C3D4u, 120, 0, "");
  CHECK_STR(line,
            "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"uno_r4\","
            "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
            "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0}\n");
  CHECK_EQ(n, strlen(line));
  proto::build_hello(line, sizeof(line), "fahsai-station 0.1.0", "wio_terminal", "display", true,
                     "M702-UART", 0x0000000Fu, 120, 0, "");
  CHECK_STR(line,
            "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"wio_terminal\","
            "\"role\":\"display\",\"display\":true,\"sensor\":\"M702-UART\","
            "\"boot\":\"0000000f\",\"warmup_s\":120,\"frac_gt9\":0}\n");

  TEST("reading line");
  m702::Reading r;
  m702::decode(FRAME_A, &r);
  n = proto::build_reading(line, sizeof(line), 0xA1B2C3D4u, 17, 40213, FRAME_A, r, false);
  CHECK_STR(line, std::string("{\"t\":\"r\",\"v\":1,\"boot\":\"a1b2c3d4\",\"seq\":17,"
                              "\"up_ms\":40213,\"raw\":\"") +
                      FRAME_A_HEX +
                      "\",\"pm25\":12,\"pm10\":15,\"tc\":27.4,\"rh\":51.2,\"tvoc\":103,"
                      "\"eco2\":412,\"ech2o\":8,\"warm\":false}\n");
  CHECK_EQ(n, strlen(line));

  TEST("reading line, negative and small values");
  m702::decode(FRAME_NEG, &r);
  proto::build_reading(line, sizeof(line), 1, 1, 0, FRAME_NEG, r, true);
  CHECK(strstr(line, "\"tc\":-27.4,") != 0);
  CHECK(strstr(line, "\"warm\":true}") != 0);
  r.temp_x10 = -3;  // -0.3
  r.rh_x10 = 5;     // 0.5
  proto::build_reading(line, sizeof(line), 1, 1, 0, FRAME_NEG, r, true);
  CHECK(strstr(line, "\"tc\":-0.3,\"rh\":0.5,") != 0);
  r.temp_x10 = 0;
  proto::build_reading(line, sizeof(line), 1, 1, 0, FRAME_NEG, r, true);
  CHECK(strstr(line, "\"tc\":0.0,") != 0);

  TEST("reading line for a frame with every field at its largest");
  m702::decode(FRAME_ALL_FF, &r);
  proto::build_reading(line, sizeof(line), 1, 1, 0, FRAME_ALL_FF, r, false);
  CHECK(strstr(line, "\"raw\":\"3c02ffffffffffffffffffffffffffff30\",\"pm25\":65535,"
                     "\"pm10\":65535,\"tc\":-127.9,\"rh\":255.9,\"tvoc\":65535,"
                     "\"eco2\":65535,\"ech2o\":65535,") != 0);

  TEST("longest reading line fits");
  r.eco2_ppm = r.ech2o_ugm3 = r.tvoc_ugm3 = r.pm25_ugm3 = r.pm10_ugm3 = 65535;
  r.temp_x10 = -1279;
  r.rh_x10 = 2559;
  n = proto::build_reading(line, sizeof(line), 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, FRAME_A, r,
                           false);
  CHECK(n > 0);
  CHECK(n < proto::OUT_LINE_CAP);
  CHECK_EQ(line[n - 1], '\n');

  TEST("builders report a buffer that is too small");
  char tiny[20];
  CHECK_EQ(proto::build_reading(tiny, sizeof(tiny), 1, 1, 1, FRAME_A, r, false), 0);
  CHECK_EQ(proto::build_hello(tiny, sizeof(tiny), "f", "b", "sensor", false, "s", 1, 120, 0, ""),
           0);
  n = proto::build_hello(line, sizeof(line), "fahsai-station 0.1.0", "wio_terminal", "display",
                         true, "M702-UART", 0xFFFFFFFFu, 120, 0xFFFFFFFFu, "");
  CHECK(n > 0);
  CHECK(strstr(line, "\"warmup_s\":120,\"frac_gt9\":4294967295}\n") != 0);

  TEST("error lines");
  proto::build_error(line, sizeof(line), 0xA1B2C3D4u, 40990, "checksum", FRAME_BAD);
  CHECK_STR(line, "{\"t\":\"e\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":40990,\"code\":\"checksum\","
                  "\"raw\":\"3c02019c00080067000c000f1b043302ba\"}\n");
  proto::build_error(line, sizeof(line), 0xA1B2C3D4u, 6000, "timeout", 0);
  CHECK_STR(line, "{\"t\":\"e\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":6000,\"code\":\"timeout\"}\n");

  TEST("host line classes");
  const char* json = 0;
  size_t jl = 0;
  CHECK_EQ(proto::classify_host_line("?", 1, &json, &jl), proto::HOST_QUERY);
  CHECK_EQ(proto::classify_host_line(" ? ", 3, &json, &jl), proto::HOST_QUERY);
  CHECK_EQ(proto::classify_host_line("", 0, &json, &jl), proto::HOST_EMPTY);
  CHECK_EQ(proto::classify_host_line("  ", 2, &json, &jl), proto::HOST_EMPTY);
  CHECK_EQ(proto::classify_host_line("hello", 5, &json, &jl), proto::HOST_UNKNOWN);
  CHECK_EQ(proto::classify_host_line("D", 1, &json, &jl), proto::HOST_UNKNOWN);
  CHECK_EQ(proto::classify_host_line("Dx {}", 5, &json, &jl), proto::HOST_UNKNOWN);
  CHECK_EQ(proto::classify_host_line("D {\"a\":1}", 9, &json, &jl), proto::HOST_DISPLAY);
  CHECK_EQ(jl, 7);
  CHECK(json && json[0] == '{');
  CHECK_EQ(proto::classify_host_line("D{}", 3, &json, &jl), proto::HOST_DISPLAY);
  CHECK_EQ(jl, 2);
}

static bool parse(const std::string& s, proto::DisplayUpdate* d) {
  return proto::parse_display(s.c_str(), s.size(), d);
}

static void test_display_parser() {
  proto::DisplayUpdate d;

  TEST("D line from the interface file");
  CHECK(parse("{\"state\":\"live\",\"age_ms\":800,\"pm25\":12,\"pm10\":15,\"tc\":27.4,"
              "\"rh\":51.2,\"flags\":[\"warmup\"],\"src\":\"uno_r4\",\"seq\":17}",
              &d));
  CHECK_EQ(d.state, proto::D_LIVE);
  CHECK(!d.fixture);
  CHECK(d.has_age);
  CHECK_EQ(d.age_ms, 800);
  CHECK(d.has_pm25 && d.has_pm10 && d.has_tc && d.has_rh && d.has_seq);
  CHECK_EQ(d.pm25_x10, 120);
  CHECK_EQ(d.pm10_x10, 150);
  CHECK_EQ(d.tc_x10, 274);
  CHECK_EQ(d.rh_x10, 512);
  CHECK_EQ(d.flags, proto::F_WARMUP);
  CHECK_STR(d.src, "uno_r4");
  CHECK_EQ(d.seq, 17);

  TEST("D stale, no_data, fixture");
  CHECK(parse("{\"state\":\"stale\",\"age_ms\":125000,\"pm25\":3,\"pm10\":4,\"tc\":-2.5,"
              "\"rh\":99,\"flags\":[],\"src\":\"esp32s3\",\"seq\":4000000000}",
              &d));
  CHECK_EQ(d.state, proto::D_STALE);
  CHECK_EQ(d.age_ms, 125000);
  CHECK_EQ(d.tc_x10, -25);
  CHECK_EQ(d.rh_x10, 990);
  CHECK_EQ(d.flags, 0);
  CHECK_EQ(d.seq, 4000000000u);
  CHECK(parse("{\"state\":\"no_data\"}", &d));
  CHECK_EQ(d.state, proto::D_NO_DATA);
  CHECK(!d.has_pm25 && !d.has_pm10 && !d.has_tc && !d.has_rh && !d.has_age && !d.fixture);
  CHECK(parse("{\"state\":\"no_data\",\"fixture\":true}", &d));
  CHECK(d.fixture);
  CHECK(parse("{\"fixture\":true,\"state\":\"live\",\"age_ms\":10,\"pm25\":1}", &d));
  CHECK(d.fixture);
  CHECK(parse("{\"state\":\"live\",\"fixture\":false,\"age_ms\":10,\"pm25\":1}", &d));
  CHECK(!d.fixture);
  // when in doubt it is a fixture
  CHECK(parse("{\"state\":\"live\",\"fixture\":1}", &d));
  CHECK(d.fixture);
  CHECK(parse("{\"state\":\"live\",\"fixture\":\"yes\"}", &d));
  CHECK(d.fixture);
  CHECK(parse("{\"state\":\"live\",\"fixture\":true,\"fixture\":false}", &d));
  CHECK(d.fixture);
  // values sent with no_data are not values
  CHECK(parse("{\"state\":\"no_data\",\"pm25\":12,\"age_ms\":5}", &d));
  CHECK(!d.has_pm25 && !d.has_age);

  TEST("D unknown keys and shapes are skipped");
  CHECK(parse(" { \"zzz\" : {\"a\":[1,2,{\"b\":\"}]\"}],\"c\":null} , \"state\" : \"live\" ,"
              "\"note\":\"pm25\\\":99,\",\"arr\":[\"state\",\"no_data\"],\"age_ms\":5,"
              "\"pm25\":7,\"a_very_long_unknown_key_name\":true,\"x\":-1.5e3 } ",
              &d));
  CHECK_EQ(d.state, proto::D_LIVE);
  CHECK_EQ(d.pm25_x10, 70);
  CHECK_EQ(d.age_ms, 5);
  CHECK(!d.has_pm10);
  CHECK(parse("{\"state\":\"live\",\"flags\":[\"warmup\",\"rh_high\",\"new_flag\",7,\"stuck\"]}", &d));
  CHECK_EQ(d.flags, proto::F_WARMUP | proto::F_RH_HIGH | proto::F_STUCK);
  CHECK(parse("{\"state\":\"live\",\"pm25\":null,\"tc\":null,\"src\":null,\"flags\":null}", &d));
  CHECK(!d.has_pm25 && !d.has_tc);
  CHECK_STR(d.src, "");

  TEST("D numbers");
  CHECK(parse("{\"state\":\"live\",\"tc\":27.45,\"rh\":51.04,\"pm25\":12.0,\"age_ms\":800.9}", &d));
  CHECK_EQ(d.tc_x10, 275);
  CHECK_EQ(d.rh_x10, 510);
  CHECK_EQ(d.pm25_x10, 120);
  CHECK_EQ(d.age_ms, 800);
  CHECK(parse("{\"state\":\"live\",\"tc\":-0.04,\"age_ms\":99999999999}", &d));
  CHECK_EQ(d.tc_x10, 0);
  CHECK_EQ(d.age_ms, 0xFFFFFFFFu);
  CHECK(parse("{\"state\":\"live\",\"src\":\"a_board_name_longer_than_the_field\"}", &d));
  CHECK_EQ(strlen(d.src), 15);

  TEST("D lines that must be rejected");
  CHECK(!parse("", &d));
  CHECK(!parse("{}", &d));                                        // no state
  CHECK(!parse("{\"state\":\"LIVE\"}", &d));                      // unknown state
  CHECK(!parse("{\"state\":\"live\"", &d));                       // cut off
  CHECK(!parse("{\"state\":\"live\",\"pm25\":12", &d));
  CHECK(!parse("{\"state\":\"live\",\"pm25\":}", &d));
  CHECK(!parse("{\"state\":\"live\",\"pm25\":\"12\"}", &d));      // wrong kind
  CHECK(!parse("{\"state\":\"live\",\"pm25\":1e2}", &d));         // exponent: not guessed
  CHECK(!parse("{\"state\":\"live\",\"age_ms\":-5}", &d));
  CHECK(!parse("{\"state\":\"live\",\"pm25\":12,}", &d));
  CHECK(!parse("{\"state\":\"live\"} trailing", &d));
  CHECK(!parse("[{\"state\":\"live\"}]", &d));
  CHECK(!parse("{\"state\":live}", &d));
  CHECK(!parse("{\"state\":\"live\",\"flags\":\"warmup\"}", &d));
  CHECK(!parse("{\"state\":\"live\",\"note\":\"unterminated}", &d));
  CHECK(!parse("{\"state\":\"live\",\"pm25\":99999999999}", &d));
  CHECK(!parse("{\"s\\tate\":\"live\"}", &d));                    // an escaped key is not "state"

  TEST("D line of 256 bytes");
  {
    std::string s = "{\"state\":\"live\",\"age_ms\":800,\"pm25\":12,\"pad\":\"";
    const std::string tail = "\",\"pm10\":15}";
    while (s.size() + tail.size() < 254) s += 'x';
    s += tail;
    CHECK_EQ(s.size() + 2, 256);  // with the "D " prefix
    CHECK(parse(s, &d));
    CHECK_EQ(d.pm10_x10, 150);
  }
}

// ---------------------------------------------------------------------------------------

struct Sink {
  std::vector<std::string> lines;
  std::vector<int> links;  // which links each line was offered to
  static void emit(void* ctx, uint8_t link_mask, const char* line, size_t len) {
    static_cast<Sink*>(ctx)->lines.push_back(std::string(line, len));
    static_cast<Sink*>(ctx)->links.push_back(link_mask);
  }
  size_t count(const char* needle) const {
    size_t n = 0;
    for (const std::string& l : lines) {
      if (l.find(needle) != std::string::npos) n++;
    }
    return n;
  }
  void clear() {
    lines.clear();
    links.clear();
  }
};

static const fahsai::Config CFG_UNO = {"fahsai-station 0.1.0", "uno_r4", "M702-UART", false, true};
static const fahsai::Config CFG_ESP = {"fahsai-station 0.1.0", "esp32s3", "M702-UART", false, true};
static const fahsai::Config CFG_WIO = {"fahsai-station 0.1.0", "wio_terminal", "M702-UART", true,
                                       false};

static void feed_frame(fahsai::Station& s, const uint8_t* f, uint32_t now) {
  for (int i = 0; i < 17; i++) s.sensor_byte(f[i], now);
}

static void feed_host(fahsai::Station& s, const std::string& text, uint32_t now) {
  for (char ch : text) s.host_byte((uint8_t)ch, now);
}

// Runs tick() once per 100 ms over [from, to].
static void run(fahsai::Station& s, uint32_t from, uint32_t to) {
  for (uint32_t t = from; t <= to; t += 100) s.tick(t);
}

static void test_station_sensor_node() {
  TEST("sensor node: hello at boot, on ?, every 30 s");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    CHECK_EQ(sink.lines.size(), 1);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"uno_r4\","
              "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
              "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0}\n");
    feed_host(s, "?\n", 1000);
    CHECK_EQ(sink.count("\"t\":\"hello\""), 2);
    feed_host(s, "?\r\n", 1100);  // CR LF is one line
    CHECK_EQ(sink.count("\"t\":\"hello\""), 3);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":1,\"pm25\":5}\n", 1200);  // no screen here
    CHECK_EQ(s.host_counters().d_ignored, 1);
    feed_host(s, "what\n", 1300);
    CHECK_EQ(s.host_counters().unknown, 1);
    CHECK_EQ(sink.count("\"t\":\"hello\""), 3);
    // keep frames coming so only hello lines are counted
    sink.clear();
    for (uint32_t t = 2000; t <= 62000; t += 100) {
      if (t % 2000 == 0) feed_frame(s, FRAME_A, t);
      s.tick(t);
    }
    // last hello was at 1100, so 31100 and 61100
    CHECK_EQ(sink.count("\"t\":\"hello\""), 2);
    CHECK_EQ(sink.count("\"t\":\"e\""), 0);
    CHECK_EQ(sink.count("\"t\":\"r\""), 31);
  }

  TEST("sensor node: ESP32-S3 hello");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_ESP, 0x00C0FFEEu, 0, Sink::emit, &sink);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"esp32s3\","
              "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
              "\"boot\":\"00c0ffee\",\"warmup_s\":120,\"frac_gt9\":0}\n");
  }

  TEST("sensor node: one r line per valid frame, exact text");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    sink.clear();
    feed_frame(s, FRAME_A, 2000);
    CHECK_EQ(sink.lines.size(), 1);
    CHECK_STR(sink.lines[0], std::string("{\"t\":\"r\",\"v\":1,\"boot\":\"a1b2c3d4\",\"seq\":1,"
                                         "\"up_ms\":2000,\"raw\":\"") +
                                 FRAME_A_HEX +
                                 "\",\"pm25\":12,\"pm10\":15,\"tc\":27.4,\"rh\":51.2,"
                                 "\"tvoc\":103,\"eco2\":412,\"ech2o\":8,\"warm\":true}\n");
    feed_frame(s, FRAME_B, 4000);
    CHECK_EQ(sink.lines.size(), 2);
    CHECK(sink.lines[1].find("\"seq\":2,\"up_ms\":4000,") != std::string::npos);
    CHECK(sink.lines[1].find("\"pm25\":5,\"pm10\":7,\"tc\":25.0,\"rh\":40.5,\"tvoc\":0,"
                             "\"eco2\":400,\"ech2o\":0,") != std::string::npos);
  }

  TEST("sensor node: error lines carry the raw bytes, no r line for them");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    sink.clear();
    feed_frame(s, FRAME_BAD, 2000);
    feed_frame(s, FRAME_OFF80, 4000);
    CHECK_EQ(sink.lines.size(), 2);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"e\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":2000,\"code\":\"checksum\","
              "\"raw\":\"3c02019c00080067000c000f1b043302ba\"}\n");
    CHECK_STR(sink.lines[1],
              "{\"t\":\"e\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":4000,\"code\":\"cksum_off80\","
              "\"raw\":\"3c02019c00080067000c000f1b04330239\"}\n");
    CHECK_EQ(s.seq(), 0);
    CHECK(!s.has_local());
  }

  TEST("sensor node: no frame with a correct checksum is dropped for its values");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    sink.clear();
    feed_frame(s, FRAME_RANGE_ECO2, 2000);  // eCO2 300, below the stated 400
    feed_frame(s, FRAME_RANGE_PM25, 4000);  // PM2.5 1000
    feed_frame(s, FRAME_ALL_00, 6000);
    feed_frame(s, FRAME_ALL_FF, 8000);
    CHECK_EQ(sink.lines.size(), 4);
    CHECK_EQ(sink.count("\"t\":\"r\""), 4);
    CHECK_EQ(sink.count("\"t\":\"e\""), 0);
    CHECK_EQ(sink.count("\"code\":\"range\""), 0);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"r\",\"v\":1,\"boot\":\"a1b2c3d4\",\"seq\":1,\"up_ms\":2000,"
              "\"raw\":\"3c02012c00080067000c000f1b04330249\",\"pm25\":12,\"pm10\":15,"
              "\"tc\":27.4,\"rh\":51.2,\"tvoc\":103,\"eco2\":300,\"ech2o\":8,\"warm\":true}\n");
    CHECK(sink.lines[1].find("\"seq\":2,") != std::string::npos);
    CHECK(sink.lines[1].find("\"pm25\":1000,") != std::string::npos);
    CHECK(sink.lines[2].find("\"pm25\":0,\"pm10\":0,\"tc\":0.0,\"rh\":0.0,\"tvoc\":0,\"eco2\":0,"
                             "\"ech2o\":0,") != std::string::npos);
    CHECK(sink.lines[3].find("\"tc\":-127.9,\"rh\":255.9,") != std::string::npos);
    CHECK_EQ(s.seq(), 4);
    // and they count as valid frames: no timeout while they keep coming
    run(s, 8000, 13900);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 0);
  }

  TEST("hello reports how many valid frames had a fraction byte above 9");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    CHECK(sink.lines[0].find("\"warmup_s\":120,\"frac_gt9\":0}") != std::string::npos);
    feed_frame(s, FRAME_A, 2000);
    feed_frame(s, FRAME_FRAC, 4000);
    feed_frame(s, FRAME_ALL_FF, 6000);
    feed_frame(s, FRAME_B, 8000);
    sink.clear();
    feed_host(s, "?\n", 8100);
    CHECK_EQ(sink.lines.size(), 1);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"uno_r4\","
              "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
              "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":2}\n");
  }

  TEST("sensor node: timeout after 6 s without a valid frame, repeated every 6 s");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    sink.clear();
    run(s, 0, 5900);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 0);
    run(s, 6000, 6000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 1);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"e\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":6000,\"code\":\"timeout\"}\n");
    run(s, 6100, 18000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 3);
    // frames that fail do not stop the timeouts
    feed_frame(s, FRAME_BAD, 19000);
    run(s, 18100, 24000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 4);
    // a valid frame does
    feed_frame(s, FRAME_A, 25000);
    sink.clear();
    run(s, 25000, 30900);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 0);
    run(s, 31000, 31000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 1);
  }

  TEST("warm: true for 120 s from the first valid frame, again after a gap");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 1, 0, Sink::emit, &sink);
    // the module is plugged in late: the first valid frame arrives at 300 s
    run(s, 0, 299900);
    sink.clear();
    uint32_t t = 300000;
    for (; t < 300000 + 118001; t += 2000) {
      feed_frame(s, FRAME_A, t);
      s.tick(t);
    }
    CHECK_EQ(sink.count("\"warm\":true"), 60);
    CHECK_EQ(sink.count("\"warm\":false"), 0);
    sink.clear();
    feed_frame(s, FRAME_A, 420000);  // exactly 120 s after the first valid frame
    CHECK_EQ(sink.count("\"warm\":false"), 1);
    // 4 s gap: no new warm-up
    s.tick(424000);
    feed_frame(s, FRAME_A, 424000);
    CHECK_EQ(sink.count("\"warm\":false"), 2);
    // 6 s gap: the module may have lost power, warm-up starts again
    run(s, 424100, 430000);
    sink.clear();
    feed_frame(s, FRAME_A, 430000);
    CHECK_EQ(sink.count("\"warm\":true"), 1);
    CHECK(s.warm());
    for (t = 432000; t < 550000; t += 2000) {
      s.tick(t);
      feed_frame(s, FRAME_A, t);
    }
    sink.clear();
    s.tick(550000);
    feed_frame(s, FRAME_A, 550000);
    CHECK_EQ(sink.count("\"warm\":false"), 1);
  }
}

static void test_station_wio() {
  fahsai::View v;

  TEST("wio: starts as display, NO LINK, no timeouts");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    CHECK_EQ(sink.lines.size(), 1);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"wio_terminal\","
              "\"role\":\"display\",\"display\":true,\"sensor\":\"M702-UART\","
              "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0}\n");
    run(s, 0, 29900);
    CHECK_EQ(sink.count("\"t\":\"e\""), 0);
    CHECK_EQ(sink.lines.size(), 1);
    run(s, 30000, 30000);
    CHECK_EQ(sink.count("\"t\":\"hello\""), 2);
    s.view(30000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_LINK);
    CHECK_EQ(v.source, fahsai::View::SRC_NONE);
    CHECK(!v.has_pm25 && !v.has_pm10 && !v.has_tc && !v.has_rh);
  }

  TEST("wio relay: live D line, then it ages to stale, then NO LINK");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_host(s,
              "D {\"state\":\"live\",\"age_ms\":800,\"pm25\":12,\"pm10\":15,\"tc\":27.4,"
              "\"rh\":51.2,\"flags\":[\"warmup\"],\"src\":\"uno_r4\",\"seq\":17}\n",
              10000);
    s.tick(10000);
    s.view(10000, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK_EQ(v.source, fahsai::View::SRC_HOST);
    CHECK(!v.simulated);
    CHECK(v.has_pm25 && v.has_pm10 && v.has_tc && v.has_rh);
    CHECK_EQ(v.pm25, 12);
    CHECK_EQ(v.pm10, 15);
    CHECK_EQ(v.tc_x10, 274);
    CHECK_EQ(v.rh_x10, 512);
    CHECK_EQ(v.age_ms, 800);
    CHECK(v.voc_warming);
    CHECK(!v.quality_bad);
    CHECK_EQ(v.seq, 17);
    CHECK_STR(v.src, "uno_r4");
    // 5.1 s later with no newer line: 800 + 5100 = 5.9 s, still inside 6 s
    s.tick(15100);
    s.view(15100, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    // 5.2 s later: the value is 6.0 s old here, no longer shown as live
    s.tick(15200);
    s.view(15200, &v);
    CHECK_EQ(v.kind, fahsai::View::STALE);
    CHECK_EQ(v.age_ms, 6000);
    CHECK_EQ(v.pm25, 12);
    // 6 s without any D line: no link, no values
    s.tick(16000);
    s.view(16000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_LINK);
    CHECK(!v.has_pm25 && !v.has_pm10 && !v.has_tc && !v.has_rh);
    // the board stayed a display and sent nothing but hellos
    CHECK_EQ(s.role(), fahsai::ROLE_DISPLAY);
    CHECK_EQ(sink.count("\"t\":\"hello\""), sink.lines.size());
  }

  TEST("wio relay: stale, no_data, fixture");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_host(s, "D {\"state\":\"stale\",\"age_ms\":125000,\"pm25\":12,\"pm10\":15,\"tc\":27.4,"
                 "\"rh\":51.2,\"flags\":[],\"src\":\"uno_r4\",\"seq\":17}\n", 1000);
    s.view(2000, &v);
    CHECK_EQ(v.kind, fahsai::View::STALE);
    CHECK(v.age_known);
    CHECK_EQ(v.age_ms, 126000);
    CHECK_EQ(v.pm25, 12);
    feed_host(s, "D {\"state\":\"no_data\"}\n", 3000);
    s.view(3000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_SENSOR_DATA);
    CHECK_EQ(v.source, fahsai::View::SRC_HOST);
    CHECK(!v.has_pm25 && !v.has_pm10 && !v.has_tc && !v.has_rh);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":300,\"pm25\":40,\"pm10\":55,\"tc\":30.1,"
                 "\"rh\":60.0,\"flags\":[],\"src\":\"sim\",\"seq\":3,\"fixture\":true}\n", 4000);
    s.view(4000, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK(v.simulated);
    CHECK_EQ(v.pm25, 40);
    feed_host(s, "D {\"state\":\"no_data\",\"fixture\":true}\n", 5000);
    s.view(5000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_SENSOR_DATA);
    CHECK(v.simulated);
    // a real line after a fixture line is not simulated
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":300,\"pm25\":9}\n", 6000);
    s.view(6000, &v);
    CHECK(!v.simulated);
    CHECK_EQ(v.pm25, 9);
    CHECK(!v.has_pm10 && !v.has_tc && !v.has_rh);
  }

  TEST("wio relay: live without an age, or older than 6 s, is not shown as live");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_host(s, "D {\"state\":\"live\",\"pm25\":12}\n", 1000);
    s.view(1000, &v);
    CHECK_EQ(v.kind, fahsai::View::STALE);
    CHECK(!v.age_known);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":6000,\"pm25\":12}\n", 2000);
    s.view(2000, &v);
    CHECK_EQ(v.kind, fahsai::View::STALE);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":4294967295,\"pm25\":12}\n", 3000);
    s.view(3500, &v);
    CHECK_EQ(v.kind, fahsai::View::STALE);
    CHECK_EQ(v.age_ms, 0xFFFFFFFFu);
    // quality flags travel
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":12,\"flags\":[\"range\"]}\n", 4000);
    s.view(4000, &v);
    CHECK(v.quality_bad);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":12,\"flags\":[\"rh_high\"]}\n", 5000);
    s.view(5000, &v);
    CHECK(!v.quality_bad);
    CHECK(v.rh_high);
    // values that cannot be shown honestly are absent
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":-4,\"rh\":140,\"tc\":21.5}\n", 6000);
    s.view(6000, &v);
    CHECK(!v.has_pm25 && !v.has_rh && v.has_tc);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100}\n", 7000);
    s.view(7000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_SENSOR_DATA);
  }

  TEST("wio relay: bad and oversized D lines change nothing and are not a link");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":12}\n", 1000);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":99\n", 2000);       // cut off
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":1e2}\n", 2100);
    s.view(2200, &v);
    CHECK_EQ(v.pm25, 12);
    CHECK_EQ(s.host_counters().d_ok, 1);
    CHECK_EQ(s.host_counters().d_bad, 2);
    // a line longer than the buffer is dropped whole, even though its start is valid
    std::string big = "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":77,\"pad\":\"";
    big += std::string(600, 'x');
    big += "\"}\n";
    feed_host(s, big, 2300);
    s.view(2400, &v);
    CHECK_EQ(v.pm25, 12);
    CHECK_EQ(s.host_counters().overflow, 1);
    // the next line is read normally
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":13}\n", 2500);
    s.view(2500, &v);
    CHECK_EQ(v.pm25, 13);
    // only bad lines for 6 s: no link
    for (uint32_t t = 3000; t <= 9000; t += 1000) {
      feed_host(s, "D {\"state\":\"live\"\n", t);
      s.tick(t);
    }
    s.view(9000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_LINK);
    // a 256-byte line is accepted
    std::string l256 = "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":21,\"pad\":\"";
    while (l256.size() + 2 < 256) l256 += 'y';
    l256 += "\"}";
    CHECK_EQ(l256.size(), 256);
    feed_host(s, l256 + "\n", 10000);
    s.view(10000, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK_EQ(v.pm25, 21);
  }

  TEST("wio direct: valid frames make it a sensor; it reverts after 30 s of silence");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    sink.clear();
    // failed frames do not change the role, but are reported
    feed_frame(s, FRAME_BAD, 1000);
    CHECK_EQ(s.role(), fahsai::ROLE_DISPLAY);
    CHECK_EQ(sink.count("\"code\":\"checksum\""), 1);
    sink.clear();
    feed_frame(s, FRAME_A, 2000);
    CHECK_EQ(s.role(), fahsai::ROLE_SENSOR);
    CHECK_EQ(sink.lines.size(), 2);
    // the new hello comes BEFORE the first reading line
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"wio_terminal\","
              "\"role\":\"sensor\",\"display\":true,\"sensor\":\"M702-UART\","
              "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0}\n");
    CHECK(sink.lines[1].find("{\"t\":\"r\",\"v\":1,\"boot\":\"a1b2c3d4\",\"seq\":1,") == 0);
    s.view(2500, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK_EQ(v.source, fahsai::View::SRC_LOCAL);
    CHECK_EQ(v.pm25, 12);
    CHECK_EQ(v.age_ms, 500);
    CHECK(v.voc_warming);
    CHECK(!v.simulated);

    // host data is ignored while our own frames are fresh, even fixture data
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":500,\"fixture\":true}\n", 3000);
    s.view(3000, &v);
    CHECK_EQ(v.source, fahsai::View::SRC_LOCAL);
    CHECK_EQ(v.pm25, 12);
    CHECK(!v.simulated);

    // frames stop: after 6 s dashes, timeouts every 6 s, after 30 s back to display
    sink.clear();
    run(s, 3100, 7900);
    s.view(7900, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    run(s, 8000, 8000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 1);
    s.view(8000, &v);  // the host line from 3000 is 5 s old: still a link, so host data shows
    CHECK_EQ(v.source, fahsai::View::SRC_HOST);
    run(s, 8100, 9000);
    s.view(9000, &v);  // host link gone as well
    CHECK_EQ(v.kind, fahsai::View::NO_SENSOR_DATA);
    CHECK_EQ(v.source, fahsai::View::SRC_LOCAL);
    CHECK(!v.has_pm25 && !v.has_pm10 && !v.has_tc && !v.has_rh);
    CHECK_EQ(v.age_ms, 7000);
    run(s, 9100, 31900);
    CHECK_EQ(s.role(), fahsai::ROLE_SENSOR);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 4);  // 8, 14, 20, 26 s
    run(s, 32000, 32000);
    CHECK_EQ(s.role(), fahsai::ROLE_DISPLAY);
    CHECK(sink.lines.back().find("\"role\":\"display\",\"display\":true") != std::string::npos);
    const size_t timeouts = sink.count("\"code\":\"timeout\"");
    run(s, 32100, 60000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), timeouts);  // none in role display
    s.view(60000, &v);
    CHECK_EQ(v.kind, fahsai::View::NO_LINK);

    // frames come back: sensor again, new warm-up, seq continues
    sink.clear();
    feed_frame(s, FRAME_B, 61000);
    CHECK_EQ(s.role(), fahsai::ROLE_SENSOR);
    CHECK_EQ(sink.lines.size(), 2);
    CHECK(sink.lines[0].find("\"role\":\"sensor\"") != std::string::npos);
    CHECK(sink.lines[1].find("\"seq\":2,") != std::string::npos);
    CHECK(sink.lines[1].find("\"warm\":true") != std::string::npos);
  }

  TEST("wio direct: values are shown as they are; a measured channel out of range is marked");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_frame(s, FRAME_A, 2000);
    s.view(2100, &v);
    CHECK(!v.oor_pm25 && !v.oor_pm10 && !v.oor_tc && !v.oor_rh);
    feed_frame(s, FRAME_RANGE_ECO2, 4000);  // eCO2 300: not judged on the device
    s.view(4100, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK(!v.oor_pm25 && !v.oor_pm10 && !v.oor_tc && !v.oor_rh);
    feed_frame(s, FRAME_RANGE_PM25, 6000);  // PM2.5 1000: shown, marked
    s.view(6100, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK_EQ(v.source, fahsai::View::SRC_LOCAL);
    CHECK(v.has_pm25);
    CHECK_EQ(v.pm25, 1000);
    CHECK(v.oor_pm25);
    CHECK(!v.oor_pm10 && !v.oor_tc && !v.oor_rh);
    CHECK_EQ(v.pm10, 15);
    feed_frame(s, FRAME_ALL_FF, 8000);
    s.view(8100, &v);
    CHECK_EQ(v.kind, fahsai::View::LIVE);
    CHECK_EQ(v.pm25, 65535);
    CHECK_EQ(v.tc_x10, -1279);
    CHECK_EQ(v.rh_x10, 2559);
    CHECK(v.oor_pm25 && v.oor_pm10 && v.oor_tc && v.oor_rh);
    CHECK_EQ(sink.count("\"t\":\"r\""), 4);
    CHECK_EQ(sink.count("\"t\":\"e\""), 0);
    // host data is never marked by the device: the bridge's own flags apply there
    run(s, 8100, 40000);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":1500}\n", 41000);
    s.view(41000, &v);
    CHECK_EQ(v.source, fahsai::View::SRC_HOST);
    CHECK_EQ(v.pm25, 1500);
    CHECK(!v.oor_pm25);
  }

  TEST("clock wrap: an old value does not become fresh again");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_WIO, 1, 0, Sink::emit, &sink);
    feed_frame(s, FRAME_A, 1000);
    feed_host(s, "D {\"state\":\"live\",\"age_ms\":100,\"pm25\":12}\n", 1000);
    // tick in coarse steps right round the 32-bit clock
    for (uint64_t t = 2000; t < 0x100000000ull + 5000; t += 50000) s.tick((uint32_t)t);
    for (uint32_t t = 0; t < 5000; t += 100) {
      s.tick(t);
      s.view(t, &v);
      CHECK_EQ(v.kind, fahsai::View::NO_LINK);
    }
    CHECK(!s.local_fresh());
    CHECK(!s.host_fresh());
    CHECK_EQ(s.local_age_ms(1500), 0xFFFFFFFFu);
  }
}

// ---------------------------------------------------------------------------------------
// Wireless (interface section 10). The network names and addresses below are made up.

static proto::NetInfo net_info_up() {
  proto::NetInfo n;
  memset(&n, 0, sizeof(n));
  n.wifi = proto::WIFI_UP;
  snprintf(n.dev, sizeof(n.dev), "%s", "a0b1c2d3e4f5");
  snprintf(n.ssid, sizeof(n.ssid), "%s", "test-net");
  snprintf(n.ip, sizeof(n.ip), "%s", "192.168.1.23");
  n.port = 8788;
  n.has_rssi = true;
  n.rssi = -58;
  n.clients = 1;
  n.rejoins = 0;
  return n;
}

static size_t g_extra_calls = 0;
static proto::NetInfo g_extra_info;
static size_t test_hello_extra(void*, uint8_t link, char* out, size_t cap) {
  g_extra_calls++;
  return proto::build_hello_extra(out, cap, g_extra_info, link == fahsai::LINK_WIFI ? "wifi" : "usb");
}

static void test_wireless_lines() {
  char line[proto::OUT_LINE_CAP];
  char extra[320];

  TEST("net line, exactly as in the interface file");
  proto::NetInfo n = net_info_up();
  size_t len = proto::build_net(line, sizeof(line), 0xA1B2C3D4u, 40213, n);
  CHECK_STR(line, "{\"t\":\"net\",\"v\":1,\"boot\":\"a1b2c3d4\",\"up_ms\":40213,\"wifi\":\"up\","
                  "\"ssid\":\"test-net\",\"ip\":\"192.168.1.23\",\"port\":8788,\"rssi\":-58,"
                  "\"clients\":1,\"rejoins\":0}\n");
  CHECK_EQ(len, strlen(line));

  TEST("net line: a key with nothing to report is left out");
  proto::NetInfo off;
  memset(&off, 0, sizeof(off));
  proto::build_net(line, sizeof(line), 1, 5, off);
  CHECK_STR(line, "{\"t\":\"net\",\"v\":1,\"boot\":\"00000001\",\"up_ms\":5,\"wifi\":\"off\","
                  "\"clients\":0,\"rejoins\":0}\n");
  proto::NetInfo joining = net_info_up();
  joining.wifi = proto::WIFI_JOINING;
  joining.ip[0] = 0;
  joining.has_rssi = false;
  joining.clients = 0;
  joining.rejoins = 3;
  proto::build_net(line, sizeof(line), 1, 5, joining);
  CHECK_STR(line, "{\"t\":\"net\",\"v\":1,\"boot\":\"00000001\",\"up_ms\":5,\"wifi\":\"joining\","
                  "\"ssid\":\"test-net\",\"port\":8788,\"clients\":0,\"rejoins\":3}\n");
  proto::NetInfo ap = net_info_up();
  ap.wifi = proto::WIFI_AP;
  ap.has_rssi = false;
  snprintf(ap.ip, sizeof(ap.ip), "%s", "192.168.4.1");
  proto::build_net(line, sizeof(line), 1, 5, ap);
  CHECK(strstr(line, "\"wifi\":\"ap\",\"ssid\":\"test-net\",\"ip\":\"192.168.4.1\",\"port\":8788,"
                     "\"clients\":1,") != 0);

  TEST("hello with the wireless keys");
  proto::build_hello_extra(extra, sizeof(extra), n, "usb");
  CHECK_STR(extra, ",\"dev\":\"a0b1c2d3e4f5\",\"link\":\"usb\",\"wifi\":\"up\",\"ssid\":\"test-net\","
                   "\"ip\":\"192.168.1.23\",\"port\":8788,\"rssi\":-58");
  proto::build_hello(line, sizeof(line), "fahsai-station 0.1.0", "uno_r4", "sensor", false,
                     "M702-UART", 0xA1B2C3D4u, 120, 0, extra);
  CHECK_STR(line,
            "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"uno_r4\","
            "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
            "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0,\"dev\":\"a0b1c2d3e4f5\","
            "\"link\":\"usb\",\"wifi\":\"up\",\"ssid\":\"test-net\",\"ip\":\"192.168.1.23\","
            "\"port\":8788,\"rssi\":-58}\n");
  proto::build_hello_extra(extra, sizeof(extra), off, "usb");
  CHECK_STR(extra, ",\"link\":\"usb\",\"wifi\":\"off\"");
  proto::build_hello_extra(extra, sizeof(extra), joining, "wifi");
  CHECK_STR(extra, ",\"dev\":\"a0b1c2d3e4f5\",\"link\":\"wifi\",\"wifi\":\"joining\","
                   "\"ssid\":\"test-net\",\"port\":8788");

  TEST("network name is escaped; the longest hello fits");
  proto::NetInfo odd = net_info_up();
  snprintf(odd.ssid, sizeof(odd.ssid), "%s", "a\"b\\c\x01" "d");
  proto::build_net(line, sizeof(line), 1, 5, odd);
  CHECK(strstr(line, "\"ssid\":\"a\\\"b\\\\c\\u0001d\",") != 0);
  char esc[8];
  CHECK_EQ(proto::json_escape("abc\"def", esc, sizeof(esc)), 7);  // cut at the buffer end
  CHECK_STR(esc, "abc\\\"de");
  char esc5[5];
  CHECK_EQ(proto::json_escape("abc\"def", esc5, sizeof(esc5)), 3);  // an escape pair is never split
  CHECK_STR(esc5, "abc");
  memset(odd.ssid, 1, 32);  // 32 control characters: the worst case for escaping
  odd.ssid[32] = 0;
  odd.rssi = -100;
  snprintf(odd.ip, sizeof(odd.ip), "%s", "255.255.255.255");
  CHECK(proto::build_hello_extra(extra, sizeof(extra), odd, "wifi") > 0);
  len = proto::build_hello(line, sizeof(line), "fahsai-station 0.1.0", "uno_r4", "sensor", false,
                           "M702-UART", 0xFFFFFFFFu, 120, 0xFFFFFFFFu, extra);
  CHECK(len > 0);
  CHECK(len < proto::OUT_LINE_CAP);
  CHECK_EQ(line[len - 1], '\n');
  len = proto::build_net(line, sizeof(line), 0xFFFFFFFFu, 0xFFFFFFFFu, odd);
  CHECK(len > 0);

  TEST("beacon");
  proto::build_beacon(line, sizeof(line), n, 0xA1B2C3D4u, "fahsai-station 0.1.0");
  CHECK_STR(line, "{\"t\":\"beacon\",\"v\":1,\"dev\":\"a0b1c2d3e4f5\",\"boot\":\"a1b2c3d4\","
                  "\"ip\":\"192.168.1.23\",\"port\":8788,\"fw\":\"fahsai-station 0.1.0\"}\n");
}

// Drives NetState the way the board file does: a join attempt takes `join_ms` and succeeds
// only for the networks listed in `up`; opening our own network takes 2 s.
struct NetSim {
  fahsai::NetState ns;
  uint32_t now = 0;
  bool up[3] = {false, false, false};
  bool ap_works = true;
  uint32_t join_ms = 10000;
  std::vector<std::string> log;  // "join1@<s>", "ok1@<s>", "ap@<s>", ...

  void note(const char* what, unsigned idx) {
    char b[40];
    if (idx) snprintf(b, sizeof(b), "%s%u@%lu", what, idx, (unsigned long)(now / 1000));
    else snprintf(b, sizeof(b), "%s@%lu", what, (unsigned long)(now / 1000));
    log.push_back(b);
  }
  // one loop pass
  void step() {
    const fahsai::NetAction a = ns.poll(now);
    if (a == fahsai::NET_JOIN) {
      const unsigned i = ns.join_index();
      ns.join_started(i == 0 ? "net-one" : "net-two");
      note("join", i + 1);
      now += up[i] ? 3000 : join_ms;
      if (up[i]) {
        ns.join_ok(i == 0 ? "192.168.1.23" : "172.20.10.4", true, -60, now);
        note("ok", i + 1);
      } else {
        ns.join_failed(now);
      }
    } else if (a == fahsai::NET_START_AP) {
      now += 2000;
      if (ap_works) {
        ns.ap_started("station-net", "192.168.4.1", now);
        note("ap", 0);
      } else {
        ns.ap_failed(now);
        note("apfail", 0);
      }
    } else {
      now += 100;
    }
  }
  void run_until(uint32_t t) {
    while (now < t) step();
  }
  std::string joined() const {
    std::string out;
    for (const std::string& l : log) out += l + " ";
    return out;
  }
};

static void test_netstate() {
  TEST("rejoin pauses: 5, 10, 20, 30, 30 s; policy constants");
  CHECK_EQ(fahsai::rejoin_pause_ms(0), 0);
  CHECK_EQ(fahsai::rejoin_pause_ms(1), 5000);
  CHECK_EQ(fahsai::rejoin_pause_ms(2), 10000);
  CHECK_EQ(fahsai::rejoin_pause_ms(3), 20000);
  CHECK_EQ(fahsai::rejoin_pause_ms(4), 30000);
  CHECK_EQ(fahsai::rejoin_pause_ms(50), 30000);
  CHECK_EQ(fahsai::AP_FALLBACK_AFTER_MS, 180000);
  CHECK_EQ(fahsai::AP_RETRY_STA_EVERY_MS, 120000);

  TEST("nothing configured: off for good, one net line then every 30 s");
  {
    fahsai::NetState ns;
    ns.begin(0, false, false, 1000);
    CHECK_EQ(ns.info().wifi, proto::WIFI_OFF);
    CHECK_EQ(ns.info().port, 0);
    CHECK_EQ(ns.poll(1000), fahsai::NET_NONE);
    CHECK_EQ(ns.poll(999999), fahsai::NET_NONE);
    CHECK(ns.net_line_due(1000, true));
    CHECK(!ns.net_line_due(1001, true));
    CHECK(!ns.net_line_due(30999, true));
    CHECK(ns.net_line_due(31000, true));
    CHECK(!ns.beacon_due(40000, true));
    ns.begin(0, false, true, 0);  // D7 tied low but no own network configured: still off
    CHECK_EQ(ns.info().wifi, proto::WIFI_OFF);
  }

  TEST("network 1 joins at start");
  {
    NetSim sim;
    sim.up[0] = true;
    sim.ns.begin(2, true, false, 0);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_JOINING);
    CHECK_EQ(sim.ns.info().port, 8788);
    sim.run_until(60000);
    CHECK_STR(sim.joined(), "join1@0 ok1@3 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_UP);
    CHECK_STR(sim.ns.info().ssid, "net-one");
    CHECK_STR(sim.ns.info().ip, "192.168.1.23");
    CHECK_EQ(sim.ns.info().rejoins, 0);
    CHECK_EQ(sim.ns.poll(999000), fahsai::NET_NONE);  // up: nothing to do, own network not opened
  }

  TEST("network 1 down and 2 up: the second is joined on the second try");
  {
    NetSim sim;
    sim.up[1] = true;
    sim.ns.begin(2, true, false, 0);
    sim.run_until(60000);
    // try 1 (10 s, fails), 5 s pause, try 2 (3 s, joins)
    CHECK_STR(sim.joined(), "join1@0 join2@15 ok2@18 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_UP);
    CHECK_STR(sim.ns.info().ssid, "net-two");
    CHECK_STR(sim.ns.info().ip, "172.20.10.4");
    // it drops: network 1 is tried first again, after 5 s
    sim.log.clear();
    sim.now = 100000;
    sim.ns.link_lost(sim.now);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_JOINING);
    CHECK_STR(sim.ns.info().ip, "");
    CHECK_EQ(sim.ns.info().rejoins, 1);
    sim.run_until(140000);
    CHECK_STR(sim.joined(), "join1@105 join2@125 ok2@128 ");
  }

  TEST("both down: tries alternate with growing pauses, own network after 180 s");
  {
    NetSim sim;
    sim.ns.begin(2, true, false, 0);
    sim.run_until(190000);
    // tries at 0, 15, 35, 65, 105, 145 s (each 10 s long, pauses 5, 10, 20, 30, 30);
    // at 180 s no network has been joined: own network
    CHECK_STR(sim.joined(), "join1@0 join2@15 join1@35 join2@65 join1@105 join2@145 ap@182 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);
    CHECK_STR(sim.ns.info().ssid, "station-net");
    CHECK_STR(sim.ns.info().ip, "192.168.4.1");
    CHECK(!sim.ns.info().has_rssi);
    CHECK_EQ(sim.ns.info().port, 8788);

    // own network, no client: every 120 s one try on each network, then back
    sim.log.clear();
    sim.run_until(182000 + 120000 + 30000);
    CHECK_STR(sim.joined(), "join1@302 join2@312 ap@324 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);

    // ... and then network 1 returns: the next round finds it and stays
    sim.log.clear();
    sim.up[0] = true;
    sim.run_until(324000 + 120000 + 30000);
    CHECK_STR(sim.joined(), "join1@444 ok1@447 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_UP);
    CHECK_STR(sim.ns.info().ssid, "net-one");
    sim.log.clear();
    sim.run_until(900000);
    CHECK_STR(sim.joined(), "");
  }

  TEST("own network with a TCP client connected: it stays");
  {
    NetSim sim;
    sim.ns.begin(2, true, false, 0);
    sim.run_until(190000);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);
    sim.ns.set_clients(1, sim.now);
    sim.log.clear();
    sim.run_until(190000 + 600000);  // ten minutes with the client connected
    CHECK_STR(sim.joined(), "");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);
    CHECK_EQ(sim.ns.info().clients, 1);
    // the client leaves: 120 s later the station looks for home again
    const uint32_t left = sim.now;
    sim.ns.set_clients(0, left);
    sim.run_until(left + 119000);
    CHECK_STR(sim.joined(), "");
    sim.run_until(left + 150000);
    CHECK(sim.joined().find("join1@") == 0);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);  // nothing joined: back on our own network
  }

  TEST("D7 at start: own network at once, never left");
  {
    NetSim sim;
    sim.up[0] = true;  // even with network 1 in reach
    sim.ns.begin(2, true, true, 0);
    CHECK(sim.ns.ap_forced());
    sim.run_until(1000000);
    CHECK_STR(sim.joined(), "ap@2 ");
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_AP);
    // if it does not start, it is retried every 10 s and nothing else is tried
    NetSim bad;
    bad.ap_works = false;
    bad.ns.begin(2, true, true, 0);
    bad.run_until(30000);
    CHECK_STR(bad.joined(), "apfail@2 apfail@14 apfail@26 ");
    CHECK_EQ(bad.ns.info().wifi, proto::WIFI_JOINING);
  }

  TEST("own network will not start: the station keeps looking for the configured ones");
  {
    NetSim sim;
    sim.ap_works = false;
    sim.ns.begin(1, true, false, 0);
    sim.run_until(200000);
    CHECK(sim.joined().find("apfail@182") != std::string::npos);
    sim.up[0] = true;
    sim.run_until(260000);
    CHECK(sim.joined().find("ok1@") != std::string::npos);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_UP);
  }

  TEST("no own network configured: tries go on for ever, every 30 s in the end");
  {
    NetSim sim;
    sim.ns.begin(1, false, false, 0);
    sim.run_until(400000);
    CHECK(sim.joined().find("ap") == std::string::npos);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_JOINING);
    CHECK(sim.log.size() >= 9);
  }

  TEST("only an own network configured: opened at once");
  {
    NetSim sim;
    sim.ns.begin(0, true, false, 0);
    sim.run_until(500000);
    CHECK_STR(sim.joined(), "ap@2 ");
  }

  TEST("net line and beacon timing; what counts as news");
  {
    fahsai::NetState ns;
    const uint8_t mac[6] = {0xA0, 0xB1, 0xC2, 0xD3, 0xE4, 0xF5};
    ns.begin(1, true, false, 0);
    ns.set_dev(mac);
    CHECK_STR(ns.info().dev, "a0b1c2d3e4f5");
    CHECK(ns.net_line_due(0, true));
    CHECK(!ns.beacon_due(0, true));  // no address yet
    ns.join_started("test-net");
    CHECK(ns.net_line_due(1, true));  // the name being tried is news
    ns.join_ok("192.168.1.23", true, -58, 4000);
    CHECK(ns.net_line_due(4000, true));
    CHECK(!ns.net_line_due(4001, true));
    ns.set_rssi(true, -70);  // signal level alone is not news
    CHECK(!ns.net_line_due(4002, true));
    ns.set_clients(1, 4003);
    CHECK(ns.net_line_due(4003, true));
    ns.set_clients(1, 4004);
    CHECK(!ns.net_line_due(4004, true));
    CHECK(ns.net_line_due(34003, true));  // 30 s
    CHECK(ns.beacon_due(34003, true));
    CHECK(!ns.beacon_due(39002, true));
    CHECK(ns.beacon_due(39003, true));  // 5 s
    ns.link_lost(50000);
    ns.link_lost(50001);  // reported twice: counted once
    CHECK_EQ(ns.info().rejoins, 1);
    CHECK_EQ(ns.info().clients, 0);
    CHECK(!ns.info().has_rssi);
    CHECK(ns.net_line_due(50001, true));
    CHECK(!ns.beacon_due(60000, true));
  }

  TEST("Wi-Fi module stops answering: back to joining, the count goes up, retry after 5 s");
  {
    NetSim sim;
    sim.up[0] = true;
    sim.ns.begin(2, true, false, 0);
    sim.run_until(20000);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_UP);
    sim.ns.set_clients(1, sim.now);
    sim.log.clear();
    const uint32_t t = sim.now;
    sim.ns.module_lost(t);
    CHECK_EQ(sim.ns.info().wifi, proto::WIFI_JOINING);
    CHECK_EQ(sim.ns.info().clients, 0);
    CHECK_EQ(sim.ns.info().rejoins, 1);
    CHECK_EQ(sim.ns.poll(t + 4900), fahsai::NET_NONE);
    CHECK_EQ(sim.ns.poll(t + 5000), fahsai::NET_JOIN);
    CHECK_EQ(sim.ns.join_index(), 0);
  }

  TEST("clock wrap does not stop the retries");
  {
    fahsai::NetState ns;
    ns.begin(1, false, false, 0xFFFFF000u);
    CHECK_EQ(ns.poll(0xFFFFF000u), fahsai::NET_JOIN);
    ns.join_failed(0xFFFFFF00u);  // next try 5 s later, past the wrap
    CHECK_EQ(ns.poll(0xFFFFFFF0u), fahsai::NET_NONE);
    CHECK_EQ(ns.poll(4000), fahsai::NET_NONE);
    CHECK_EQ(ns.poll(5000), fahsai::NET_JOIN);
  }

  TEST("LED matrix: last number of the address, AP, walking dot");
  {
    uint8_t m[fahsai::MATRIX_ROWS][fahsai::MATRIX_COLS];
    auto row = [&](int r) {
      std::string out;
      for (int c = 0; c < fahsai::MATRIX_COLS; c++) out += m[r][c] ? '#' : '.';
      return out;
    };
    proto::NetInfo n = net_info_up();  // 192.168.1.23, one client
    fahsai::matrix_render(n, true, 0, m);
    CHECK_STR(row(0), "............");
    CHECK_STR(row(1), "....###.###.");  // 2 3
    CHECK_STR(row(2), "......#...#.");
    CHECK_STR(row(3), "....###.###.");
    CHECK_STR(row(4), "....#.....#.");
    CHECK_STR(row(5), "....###.###.");
    CHECK_STR(row(6), "............");
    CHECK_STR(row(7), "#..........#");  // frame beat, client connected
    snprintf(n.ip, sizeof(n.ip), "%s", "10.0.0.255");
    n.clients = 0;
    fahsai::matrix_render(n, false, 0, m);
    CHECK_STR(row(1), "###.###.###.");  // 2 5 5
    CHECK_STR(row(2), "..#.#...#...");
    CHECK_STR(row(7), "............");
    snprintf(n.ip, sizeof(n.ip), "%s", "10.0.0.7");
    fahsai::matrix_render(n, false, 0, m);
    CHECK_STR(row(1), "........###.");  // 7
    CHECK_STR(row(5), "..........#.");
    snprintf(n.ip, sizeof(n.ip), "%s", "garbage");  // nothing invented from a bad address
    fahsai::matrix_render(n, false, 0, m);
    CHECK_STR(row(1), "............");
    CHECK_STR(row(3), "............");
    n.wifi = proto::WIFI_AP;
    fahsai::matrix_render(n, false, 0, m);
    CHECK_STR(row(1), "..###.###...");  // A P
    CHECK_STR(row(4), "..#.#.#.....");
    n.wifi = proto::WIFI_JOINING;
    fahsai::matrix_render(n, false, 0, m);
    CHECK_STR(row(3), ".#..........");
    fahsai::matrix_render(n, false, 1500, m);
    CHECK_STR(row(3), "..........#.");
    CHECK_STR(row(1), "............");
    n.wifi = proto::WIFI_OFF;
    fahsai::matrix_render(n, true, 0, m);
    CHECK_STR(row(3), "............");
    CHECK_STR(row(7), "#...........");
  }

  TEST("query scanner: only a line that is just ? counts");
  {
    fahsai::QueryScanner q;
    auto feed = [&](const char* text) {
      int hits = 0;
      for (const char* p = text; *p; p++) {
        if (q.feed((uint8_t)*p)) hits++;
      }
      return hits;
    };
    CHECK_EQ(feed("?\n"), 1);
    CHECK_EQ(feed("?\r\n"), 1);
    CHECK_EQ(feed(" ? \n"), 1);
    CHECK_EQ(feed("??\n"), 0);
    CHECK_EQ(feed("hello?\n"), 0);
    CHECK_EQ(feed("?x\n"), 0);
    CHECK_EQ(feed("\n\n"), 0);
    CHECK_EQ(feed("D {\"state\":\"live\"}\n?\n"), 1);
    CHECK_EQ(feed("?"), 0);  // no line end yet
    CHECK_EQ(feed("\n"), 1);
  }
}

static void test_station_wireless() {
  TEST("wireless hello: one per link, each naming its own link; other lines once for both");
  {
    Sink sink;
    fahsai::Station s;
    g_extra_info = net_info_up();
    g_extra_calls = 0;
    s.set_hello_extra(test_hello_extra, 0);
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    CHECK_EQ(sink.lines.size(), 2);
    CHECK_EQ(sink.links[0], fahsai::LINK_USB);
    CHECK_EQ(sink.links[1], fahsai::LINK_WIFI);
    CHECK_STR(sink.lines[0],
              "{\"t\":\"hello\",\"v\":1,\"fw\":\"fahsai-station 0.1.0\",\"board\":\"uno_r4\","
              "\"role\":\"sensor\",\"display\":false,\"sensor\":\"M702-UART\","
              "\"boot\":\"a1b2c3d4\",\"warmup_s\":120,\"frac_gt9\":0,\"dev\":\"a0b1c2d3e4f5\","
              "\"link\":\"usb\",\"wifi\":\"up\",\"ssid\":\"test-net\",\"ip\":\"192.168.1.23\","
              "\"port\":8788,\"rssi\":-58}\n");
    CHECK(sink.lines[1].find("\"link\":\"wifi\",\"wifi\":\"up\"") != std::string::npos);
    sink.clear();
    feed_frame(s, FRAME_A, 2000);
    feed_frame(s, FRAME_BAD, 4000);
    CHECK_EQ(sink.lines.size(), 2);
    CHECK_EQ(sink.links[0], fahsai::LINK_ALL);
    CHECK_EQ(sink.links[1], fahsai::LINK_ALL);
    CHECK(sink.lines[0].find("{\"t\":\"r\",") == 0);
    // the reading line is the same as on a board without Wi-Fi
    CHECK(sink.lines[0].find("\"link\"") == std::string::npos);
    sink.clear();
    s.announce(5000);  // a "?" from the TCP client
    CHECK_EQ(sink.lines.size(), 2);
    feed_host(s, "?\n", 6000);  // a "?" from USB
    CHECK_EQ(sink.lines.size(), 4);
    // the state is asked for at the time of each hello, not cached
    g_extra_info.wifi = proto::WIFI_JOINING;
    g_extra_info.ip[0] = 0;
    g_extra_info.has_rssi = false;
    sink.clear();
    s.announce(7000);
    CHECK(sink.lines[0].find("\"link\":\"usb\",\"wifi\":\"joining\",\"ssid\":\"test-net\","
                             "\"port\":8788}") != std::string::npos);
  }

  TEST("a board without Wi-Fi keeps its hello and gets every line once");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 0xA1B2C3D4u, 0, Sink::emit, &sink);
    CHECK_EQ(sink.lines.size(), 1);
    CHECK_EQ(sink.links[0], fahsai::LINK_ALL);
    CHECK(sink.lines[0].find("\"frac_gt9\":0}\n") != std::string::npos);
    CHECK(sink.lines[0].find("\"link\"") == std::string::npos);
  }

  TEST("after the board was busy: half-read frame dropped, no timeout, no new warm-up");
  {
    Sink sink;
    fahsai::Station s;
    s.begin(CFG_UNO, 1, 0, Sink::emit, &sink);
    // frames every 2 s for 130 s: warm-up is over
    uint32_t t = 2000;
    for (; t <= 130000; t += 2000) {
      feed_frame(s, FRAME_A, t);
      s.tick(t);
    }
    sink.clear();
    feed_frame(s, FRAME_A, 132000);
    CHECK_EQ(sink.count("\"warm\":false"), 1);
    // half a frame arrives, then a network call blocks for 12 s
    for (int i = 0; i < 9; i++) s.sensor_byte(FRAME_B[i], 133000);
    s.note_blind(133000, 145000);
    CHECK_EQ(s.blind_count(), 1);
    sink.clear();
    s.tick(145000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 0);  // we were not listening: no claim
    feed_frame(s, FRAME_A, 146000);
    CHECK_EQ(sink.lines.size(), 1);                       // no checksum error from the half frame
    CHECK_EQ(sink.count("\"warm\":false"), 1);          // and no new warm-up
    CHECK(sink.lines[0].find("\"up_ms\":146000,") != std::string::npos);
    // if the sensor then really stays silent, the timeout comes 6 s after the last frame
    sink.clear();
    run(s, 146100, 151900);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 0);
    run(s, 152000, 152000);
    CHECK_EQ(sink.count("\"code\":\"timeout\""), 1);
    // a real silence followed by a busy period still counts as a gap: warm-up starts again
    s.note_blind(160000, 170000);
    sink.clear();
    feed_frame(s, FRAME_A, 171000);
    CHECK_EQ(sink.count("\"warm\":true"), 1);
  }
}

int main() {
  test_wireless_lines();
  test_netstate();
  test_station_wireless();
  test_parser();
  test_lines();
  test_display_parser();
  test_station_sensor_node();
  test_station_wio();
  printf("%d checks, %d failed\n", g_checks, g_failed);
  return g_failed ? 1 : 0;
}
