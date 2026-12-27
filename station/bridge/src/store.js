// In-memory ring (6 hours) plus the append-only log.
//
// Live records and fixture records (simulator, test transport, replay) are kept in two separate
// series. Every query names the series it wants, so one response never mixes the two.
// Nothing here creates, repeats or interpolates a record.

import fs from 'node:fs';
import path from 'node:path';
import { validateRecord } from './schema.js';
import { GAP_MS } from './quality.js';

export const STALE_MS = 6000;
export const RING_MS = 6 * 3600 * 1000;

export const CHANNELS = [
  ['pm25_ugm3', 'measured'],
  ['pm10_ugm3', 'measured'],
  ['temp_c', 'measured'],
  ['rh_pct', 'measured'],
  ['tvoc_ugm3', 'indicative'],
  ['eco2_ppm', 'estimated'],
  ['ech2o_ugm3', 'estimated'],
];

const pad = (n) => String(n).padStart(2, '0');

/** telemetry-YYYYMMDD.ndjson, by the laptop's local date. */
export function logFileName(ms) {
  const d = new Date(ms);
  return `telemetry-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.ndjson`;
}

/** Parse an ndjson log. Returns { records, skipped }. Only schema-valid records are returned. */
export function readLog(file) {
  const records = [];
  const lines = []; // the exact text of each returned record's line, same order
  let skipped = 0;
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (validateRecord(rec).length === 0) { records.push(rec); lines.push(line); }
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { records, lines, skipped };
}

const num = (v, dflt, lo, hi) => {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};
const round2 = (x) => Math.round(x * 100) / 100;
const iso = (ms) => new Date(ms).toISOString();

/**
 * The summary behind /api/telemetry/summary, as a plain function so that other tools use the
 * very same code. `items` are { ms, rec } in time order; `rejections` are { ms, reason }.
 * `channels` limits the statistics to some of CHANNELS (by name).
 */
export function summarise({ items, rejections = [], now, from, minutes, fixture, channels: only = null }) {
  const wanted = CHANNELS.filter(([name]) => !only || only.includes(name));
  const channels = {};
  for (const [name, group] of wanted) channels[name] = { group, n: 0, min: null, mean: null, max: null, _sum: 0 };
  const flags = {};
  const gaps = [];
  let okCount = 0;
  let observedMs = 0;
  let prev = null;
  for (const e of items) {
    const r = e.rec;
    for (const f of r.quality.flags) flags[f] = (flags[f] || 0) + 1;
    if (prev !== null) {
      const delta = e.ms - prev;
      if (delta > GAP_MS) gaps.push({ from: iso(prev), to: iso(e.ms), seconds: round2(delta / 1000) });
      else observedMs += delta;
    }
    prev = e.ms;
    if (!r.quality.ok) continue;
    okCount += 1;
    // TVOC and the two estimates are not settled during warm-up, and are doubtful when flagged.
    const vocDoubtful = r.quality.flags.includes('warmup') || r.quality.flags.includes('voc_range');
    for (const [name, group] of wanted) {
      if (vocDoubtful && group !== 'measured') continue;
      const v = r[group][name];
      const c = channels[name];
      c.n += 1;
      c._sum += v;
      c.min = c.min === null ? v : Math.min(c.min, v);
      c.max = c.max === null ? v : Math.max(c.max, v);
    }
  }
  for (const c of Object.values(channels)) {
    c.mean = c.n ? round2(c._sum / c.n) : null;
    delete c._sum;
  }
  const rejectedBy = {};
  let rejected = 0;
  for (const e of rejections) {
    if (e.ms < from) continue;
    rejected += 1;
    rejectedBy[e.reason] = (rejectedBy[e.reason] || 0) + 1;
  }
  const first = items.length ? items[0] : null;
  const last = items.length ? items[items.length - 1] : null;
  return {
    fixture: !!fixture,
    minutes,
    from: iso(from),
    to: iso(now),
    stats_over: 'records with quality.ok true',
    voc_stats_over: 'records with quality.ok true and neither warmup nor voc_range (tvoc, eco2, ech2o only)',
    counts: { valid: items.length, quality_ok: okCount, quality_not_ok: items.length - okCount, rejected, rejected_by_reason: rejectedBy },
    flags,
    channels,
    gaps: {
      rule: `more than ${GAP_MS / 1000} s between two records`,
      count: gaps.length,
      total_s: round2(gaps.reduce((a, g) => a + g.seconds, 0)),
      longest_s: gaps.reduce((a, g) => Math.max(a, g.seconds), 0),
      list: gaps.slice(-50),
    },
    observed_s: round2(observedMs / 1000),
    first_record_ts: first ? first.rec.host_ts : null,
    last_record_ts: last ? last.rec.host_ts : null,
    since_last_s: last ? round2((now - last.ms) / 1000) : null,
    device_uptime_s: last ? round2(last.rec.up_ms / 1000) : null,
  };
}

/** The log files (by local date) that can hold records between two times, oldest first. */
export function logFilesBetween(dataDir, fromMs, toMs) {
  const names = [];
  const day = new Date(fromMs);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400 && day.getTime() <= toMs; i++) {
    const name = logFileName(day.getTime());
    if (!names.includes(name)) names.push(name);
    day.setDate(day.getDate() + 1);
  }
  return names.map((n) => path.join(dataDir, n));
}

export class Store {
  constructor({ clock, dataDir = null, staleMs = STALE_MS, ringMs = RING_MS } = {}) {
    this.clock = clock || { now: () => Date.now() };
    this.dataDir = dataDir;
    this.staleMs = staleMs;
    this.ringMs = ringMs;
    this.rings = { live: [], fixture: [] }; // entries { ms, rec }
    this.rejections = { live: [], fixture: [] }; // entries { ms, reason }
    this.counters = { logged: 0, log_write_errors: 0, restored: 0, restore_skipped: 0 };
    this.lastLogError = null;
  }

  _key(fixture) { return fixture ? 'fixture' : 'live'; }

  _prune() {
    const cutoff = this.clock.now() - this.ringMs;
    for (const list of [this.rings.live, this.rings.fixture, this.rejections.live, this.rejections.fixture]) {
      let i = 0;
      while (i < list.length && list[i].ms < cutoff) i += 1;
      if (i) list.splice(0, i);
    }
  }

  /** Add one accepted record: log first, then memory. */
  add(record, hostMs) {
    if (this.dataDir) {
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
        fs.appendFileSync(path.join(this.dataDir, logFileName(hostMs)), JSON.stringify(record) + '\n');
        this.counters.logged += 1;
        this.lastLogError = null;
      } catch (err) {
        this.counters.log_write_errors += 1;
        this.lastLogError = err.message;
      }
    }
    this.rings[this._key(record.fixture)].push({ ms: hostMs, rec: record });
    this._prune();
  }

  noteRejected(reason, fixture) {
    this.rejections[this._key(fixture)].push({ ms: this.clock.now(), reason });
  }

  /** Receipt time of the newest record in a series, or null. */
  lastMs(fixture) {
    const ring = this.rings[this._key(fixture)];
    return ring.length ? ring[ring.length - 1].ms : null;
  }

  /** { state: live|stale|no_data, age_ms, record }. The record is always a real stored one. */
  latest(fixture) {
    this._prune();
    const ring = this.rings[this._key(fixture)];
    if (!ring.length) return { state: 'no_data', age_ms: null, record: null };
    const last = ring[ring.length - 1];
    const age = Math.max(0, this.clock.now() - last.ms);
    // A record loaded back from the log was received by an earlier run: never live, whatever its age.
    return { state: age > this.staleMs || last.restored ? 'stale' : 'live', age_ms: age, record: last.rec };
  }

  _window(minutes, fixture) {
    this._prune();
    const now = this.clock.now();
    const from = now - minutes * 60000;
    const ring = this.rings[this._key(fixture)];
    // rings are in time order; walk back from the end
    let i = ring.length;
    while (i > 0 && ring[i - 1].ms >= from) i -= 1;
    return { now, from, items: ring.slice(i) };
  }

  /** Last record of each step; a step with no record has no entry (gaps stay gaps). */
  history(query, fixture) {
    const minutes = num(query.minutes, 60, 0.1, this.ringMs / 60000);
    const step_s = num(query.step_s, 10, 0, 3600);
    const { now, from, items } = this._window(minutes, fixture);
    let records;
    if (step_s <= 0) {
      records = items.map((e) => e.rec);
    } else {
      records = [];
      let lastBucket = null;
      for (const e of items) {
        const bucket = Math.floor(e.ms / (step_s * 1000));
        if (bucket === lastBucket) records[records.length - 1] = e.rec;
        else { records.push(e.rec); lastBucket = bucket; }
      }
    }
    return { fixture: !!fixture, minutes, step_s, from: iso(from), to: iso(now), count: records.length, records };
  }

  /** Per-channel min, mean, max over records with quality.ok; counts; gaps. */
  summary(query, fixture) {
    const minutes = num(query.minutes, 60, 0.1, this.ringMs / 60000);
    const { now, from, items } = this._window(minutes, fixture);
    return summarise({ items, rejections: this.rejections[this._key(fixture)], now, from, minutes, fixture: !!fixture });
  }

  /**
   * Load the last hours of logged records back into memory after a restart. They keep their
   * original receipt time and marks, so they appear as history and as a stale latest reading,
   * never as new.
   */
  restore() {
    if (!this.dataDir) return;
    const now = this.clock.now();
    const names = new Set([logFileName(now - 24 * 3600 * 1000), logFileName(now)]);
    for (const name of names) {
      const file = path.join(this.dataDir, name);
      if (!fs.existsSync(file)) continue;
      let parsed;
      try { parsed = readLog(file); } catch { continue; }
      this.counters.restore_skipped += parsed.skipped;
      for (const rec of parsed.records) {
        const ms = Date.parse(rec.host_ts);
        if (ms > now || ms < now - this.ringMs) continue;
        this.rings[this._key(rec.fixture)].push({ ms, rec, restored: true });
        this.counters.restored += 1;
      }
    }
    for (const ring of Object.values(this.rings)) ring.sort((a, b) => a.ms - b.ms);
  }
}
