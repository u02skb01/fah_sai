// station.cpp: see station.h. Pure C++, no Arduino dependency.
#include "station.h"

#include <string.h>

namespace fahsai {

static uint32_t sat_add(uint32_t a, uint32_t b) {
  return (a > 0xFFFFFFFFul - b) ? 0xFFFFFFFFul : a + b;
}

Station::Station()
    : emit_(0),
      emit_ctx_(0),
      hello_extra_(0),
      hello_extra_ctx_(0),
      boot_(0),
      role_(ROLE_DISPLAY),
      seq_(0),
      have_valid_(false),
      local_fresh_(false),
      local_age_saturated_(false),
      last_valid_ms_(0),
      timeout_ref_ms_(0),
      gap_ref_ms_(0),
      gap_stale_(false),
      blind_count_(0),
      hello_ms_(0),
      warm_active_(false),
      warm_start_ms_(0),
      hlen_(0),
      hoverflow_(false),
      have_d_(false),
      host_fresh_(false),
      d_rx_ms_(0) {
  memset(&cfg_, 0, sizeof(cfg_));
  memset(&reading_, 0, sizeof(reading_));
  memset(raw_, 0, sizeof(raw_));
  memset(&host_, 0, sizeof(host_));
  memset(&d_, 0, sizeof(d_));
  hbuf_[0] = 0;
  obuf_[0] = 0;
}

void Station::begin(const Config& cfg, uint32_t boot_id, uint32_t now_ms, EmitFn emit_fn,
                    void* ctx) {
  cfg_ = cfg;
  emit_ = emit_fn;
  emit_ctx_ = ctx;
  boot_ = boot_id;
  role_ = cfg.fixed_sensor ? ROLE_SENSOR : ROLE_DISPLAY;
  seq_ = 0;
  parser_.reset();
  have_valid_ = false;
  local_fresh_ = false;
  local_age_saturated_ = false;
  warm_active_ = false;
  timeout_ref_ms_ = now_ms;
  gap_ref_ms_ = now_ms;
  gap_stale_ = false;
  blind_count_ = 0;
  hlen_ = 0;
  hoverflow_ = false;
  have_d_ = false;
  host_fresh_ = false;
  memset(&host_, 0, sizeof(host_));
  send_hello(now_ms);
}

void Station::emit(uint8_t links, const char* line, size_t len) {
  if (emit_ && len) emit_(emit_ctx_, links, line, len);
}

void Station::send_hello(uint32_t now_ms) {
  hello_ms_ = now_ms;
  const char* role = role_ == ROLE_SENSOR ? "sensor" : "display";
  const unsigned warmup_s = (unsigned)(WARMUP_MS / 1000);
  if (!hello_extra_) {
    const size_t n = proto::build_hello(obuf_, sizeof(obuf_), cfg_.fw, cfg_.board, role,
                                        cfg_.has_display, cfg_.sensor, boot_, warmup_s,
                                        parser_.counters().frac_clamped, "");
    emit(LINK_ALL, obuf_, n);
    return;
  }
  // One hello per link: its "link" key says which channel the line travels on.
  static const uint8_t links[2] = {LINK_USB, LINK_WIFI};
  static char extra[320];  // static: keeps this frame small (the main stack is modest)
  for (unsigned i = 0; i < 2; i++) {
    extra[0] = 0;
    hello_extra_(hello_extra_ctx_, links[i], extra, sizeof(extra));
    const size_t n = proto::build_hello(obuf_, sizeof(obuf_), cfg_.fw, cfg_.board, role,
                                        cfg_.has_display, cfg_.sensor, boot_, warmup_s,
                                        parser_.counters().frac_clamped, extra);
    emit(links[i], obuf_, n);
  }
}

void Station::send_error(uint32_t now_ms, const char* code, const uint8_t* raw) {
  const size_t n = proto::build_error(obuf_, sizeof(obuf_), boot_, now_ms, code, raw);
  emit(LINK_ALL, obuf_, n);
}

void Station::note_blind(uint32_t block_start_ms, uint32_t now_ms) {
  parser_.drop_partial();
  blind_count_++;
  timeout_ref_ms_ = now_ms;
  // If the sensor was alive when we stopped listening, the gap is ours, not the sensor's.
  if (have_valid_ && !gap_stale_ && (uint32_t)(block_start_ms - gap_ref_ms_) < TIMEOUT_MS) {
    gap_ref_ms_ = now_ms;
  }
}

void Station::sensor_byte(uint8_t b, uint32_t now_ms) {
  switch (parser_.feed(b)) {
    case m702::EV_READING:
      on_reading(now_ms);
      break;
    case m702::EV_ERR_CHECKSUM:
      send_error(now_ms, "checksum", parser_.frame());
      break;
    case m702::EV_ERR_CKSUM_OFF80:
      send_error(now_ms, "cksum_off80", parser_.frame());
      break;
    default:
      // EV_ERR_RANGE is reserved and never returned: no `e` line with code "range".
      break;
  }
}

void Station::on_reading(uint32_t now_ms) {
  // Warm-up window: 120 s from the first valid frame, and again from the first valid frame
  // after 6 s or more of silence (the module may have lost power in between).
  const bool after_gap =
      !have_valid_ || gap_stale_ || (uint32_t)(now_ms - gap_ref_ms_) >= TIMEOUT_MS;
  if (after_gap) {
    warm_active_ = true;
    warm_start_ms_ = now_ms;
  } else if (warm_active_ && (uint32_t)(now_ms - warm_start_ms_) >= WARMUP_MS) {
    warm_active_ = false;
  }

  have_valid_ = true;
  local_fresh_ = true;
  local_age_saturated_ = false;
  last_valid_ms_ = now_ms;
  timeout_ref_ms_ = now_ms;
  gap_ref_ms_ = now_ms;
  gap_stale_ = false;
  reading_ = parser_.reading();
  memcpy(raw_, parser_.frame(), m702::FRAME_LEN);

  // A display board announces itself as a sensor before its first reading line.
  if (role_ != ROLE_SENSOR) {
    role_ = ROLE_SENSOR;
    send_hello(now_ms);
  }

  seq_++;
  const size_t n = proto::build_reading(obuf_, sizeof(obuf_), boot_, seq_, now_ms, raw_, reading_,
                                        warm_active_);
  emit(LINK_ALL, obuf_, n);
}

void Station::host_byte(uint8_t b, uint32_t now_ms) {
  if (b == '\n' || b == '\r') {
    if (hoverflow_) {
      hoverflow_ = false;
      hlen_ = 0;
      host_.overflow++;
      return;
    }
    if (hlen_ == 0) return;
    hbuf_[hlen_] = 0;
    on_host_line(now_ms);
    hlen_ = 0;
    return;
  }
  if (hoverflow_) return;
  if (hlen_ < proto::HOST_LINE_MAX) hbuf_[hlen_++] = (char)b;
  else hoverflow_ = true;  // the whole line is dropped, never a truncated one parsed
}

void Station::on_host_line(uint32_t now_ms) {
  host_.lines++;
  const char* json = 0;
  size_t json_len = 0;
  switch (proto::classify_host_line(hbuf_, hlen_, &json, &json_len)) {
    case proto::HOST_QUERY:
      host_.queries++;
      send_hello(now_ms);
      break;
    case proto::HOST_DISPLAY: {
      if (!cfg_.has_display) {
        host_.d_ignored++;
        break;
      }
      proto::DisplayUpdate d;
      if (proto::parse_display(json, json_len, &d)) {
        d_ = d;
        have_d_ = true;
        host_fresh_ = true;
        d_rx_ms_ = now_ms;
        host_.d_ok++;
      } else {
        host_.d_bad++;  // a bad line is not a link: it does not refresh anything
      }
      break;
    }
    case proto::HOST_EMPTY:
      break;
    default:
      host_.unknown++;
      break;
  }
}

void Station::tick(uint32_t now_ms) {
  // Latches, so that nothing becomes "fresh" again when the 32-bit clock wraps (49.7 days).
  if (warm_active_ && (uint32_t)(now_ms - warm_start_ms_) >= WARMUP_MS) warm_active_ = false;
  if (local_fresh_ && (uint32_t)(now_ms - last_valid_ms_) >= STALE_MS) local_fresh_ = false;
  if (have_valid_ && !gap_stale_ && (uint32_t)(now_ms - gap_ref_ms_) >= TIMEOUT_MS) {
    gap_stale_ = true;
  }
  if (have_valid_ && !local_fresh_ && !local_age_saturated_ &&
      (uint32_t)(now_ms - last_valid_ms_) >= 0x7FFFFFFFul) {
    local_age_saturated_ = true;
  }
  if (host_fresh_ && (uint32_t)(now_ms - d_rx_ms_) >= LINK_TIMEOUT_MS) host_fresh_ = false;

  // A display board whose own frames stopped goes back to being a display.
  if (!cfg_.fixed_sensor && role_ == ROLE_SENSOR && !local_fresh_ &&
      (uint32_t)(now_ms - last_valid_ms_) >= ROLE_REVERT_MS) {
    role_ = ROLE_DISPLAY;
    send_hello(now_ms);
  }

  if (role_ == ROLE_SENSOR && (uint32_t)(now_ms - timeout_ref_ms_) >= TIMEOUT_MS) {
    timeout_ref_ms_ = now_ms;
    send_error(now_ms, "timeout", 0);
  }

  if ((uint32_t)(now_ms - hello_ms_) >= HELLO_PERIOD_MS) send_hello(now_ms);
}

uint32_t Station::local_age_ms(uint32_t now_ms) const {
  if (!have_valid_ || local_age_saturated_) return 0xFFFFFFFFul;
  return (uint32_t)(now_ms - last_valid_ms_);
}

uint32_t Station::host_rx_age_ms(uint32_t now_ms) const {
  if (!have_d_) return 0xFFFFFFFFul;
  if (!host_fresh_) return 0xFFFFFFFFul;  // only meaningful while the link is up
  return (uint32_t)(now_ms - d_rx_ms_);
}

void Station::view(uint32_t now_ms, View* v) const {
  memset(v, 0, sizeof(*v));
  v->kind = View::NO_LINK;
  v->source = View::SRC_NONE;

  // 1. Our own sensor, while its frames are fresh. Host data is ignored meanwhile.
  if (have_valid_ && local_fresh_ && (uint32_t)(now_ms - last_valid_ms_) < STALE_MS) {
    v->kind = View::LIVE;
    v->source = View::SRC_LOCAL;
    v->has_pm25 = v->has_pm10 = v->has_tc = v->has_rh = true;
    v->pm25 = reading_.pm25_ugm3;
    v->pm10 = reading_.pm10_ugm3;
    v->tc_x10 = reading_.temp_x10;
    v->rh_x10 = reading_.rh_x10;
    const m702::MeasuredRange oor = m702::out_of_stated_range(reading_);
    v->oor_pm25 = oor.pm25;
    v->oor_pm10 = oor.pm10;
    v->oor_tc = oor.temp;
    v->oor_rh = oor.rh;
    v->age_known = true;
    v->age_ms = (uint32_t)(now_ms - last_valid_ms_);
    v->voc_warming = warm_active_ && (uint32_t)(now_ms - warm_start_ms_) < WARMUP_MS;
    v->has_seq = true;
    v->seq = seq_;
    return;
  }

  // 2. What the laptop sent, while that link is up.
  if (have_d_ && host_fresh_ && (uint32_t)(now_ms - d_rx_ms_) < LINK_TIMEOUT_MS) {
    v->source = View::SRC_HOST;
    v->simulated = d_.fixture;
    memcpy(v->src, d_.src, sizeof(v->src));
    v->src[sizeof(v->src) - 1] = 0;
    v->has_seq = d_.has_seq;
    v->seq = d_.seq;
    if (d_.state == proto::D_NO_DATA) {
      v->kind = View::NO_SENSOR_DATA;
      return;
    }
    // A value outside what the screen can show honestly is treated as absent.
    if (d_.has_pm25 && d_.pm25_x10 >= 0 && d_.pm25_x10 <= 99990) {
      v->has_pm25 = true;
      v->pm25 = (d_.pm25_x10 + 5) / 10;
    }
    if (d_.has_pm10 && d_.pm10_x10 >= 0 && d_.pm10_x10 <= 99990) {
      v->has_pm10 = true;
      v->pm10 = (d_.pm10_x10 + 5) / 10;
    }
    if (d_.has_tc && d_.tc_x10 >= -999 && d_.tc_x10 <= 1999) {
      v->has_tc = true;
      v->tc_x10 = d_.tc_x10;
    }
    if (d_.has_rh && d_.rh_x10 >= 0 && d_.rh_x10 <= 1000) {
      v->has_rh = true;
      v->rh_x10 = d_.rh_x10;
    }
    if (!v->has_pm25 && !v->has_pm10 && !v->has_tc && !v->has_rh) {
      v->kind = View::NO_SENSOR_DATA;
      return;
    }
    v->age_known = d_.has_age;
    v->age_ms = sat_add(d_.has_age ? d_.age_ms : 0, (uint32_t)(now_ms - d_rx_ms_));
    // Live only when the bridge says live AND the value is provably younger than 6 s here.
    const bool live = d_.state == proto::D_LIVE && d_.has_age && v->age_ms < STALE_MS;
    v->kind = live ? View::LIVE : View::STALE;
    v->voc_warming = (d_.flags & proto::F_WARMUP) != 0;
    v->quality_bad = (d_.flags & (proto::F_RANGE | proto::F_STUCK)) != 0;
    v->rh_high = (d_.flags & proto::F_RH_HIGH) != 0;
    return;
  }

  // 3. Our own sensor went quiet and we still announce role sensor: dashes, not old values.
  if (role_ == ROLE_SENSOR && have_valid_) {
    v->kind = View::NO_SENSOR_DATA;
    v->source = View::SRC_LOCAL;
    v->age_known = !local_age_saturated_;
    v->age_ms = local_age_ms(now_ms);
    v->has_seq = true;
    v->seq = seq_;
    return;
  }

  // 4. Nothing from the laptop and nothing on the header.
}

}  // namespace fahsai
