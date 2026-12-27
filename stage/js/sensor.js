// The air sensor: decides which of the four display states applies and what may
// be shown in it.
//
//   live       the bridge answers with a current reading from the real device
//   replay     the bridge is replaying a recording (mode "replay")
//   simulated  the bridge serves fixture or simulated data; never shown as a reading
//   recorded   anything else: the genuine recording bundled with the stage
//
// The bridge's replay tool marks its answers with both mode "replay" and
// "fixture": true, so the replay test runs before the fixture test. Nothing here
// fills, smooths or repeats a value.

import { ictDate, ictHM, ictStamp, ictTime, isNum, parseTime } from './util.js';

const POLL_MS = 2000;
const REQUEST_TIMEOUT_MS = 1500;
const HISTORY_EVERY_MS = 10000;
const WINDOW_MS = 30 * 60 * 1000;
const BREAK_MS = 15000; // a longer step than this breaks the trend line
const RECORDED_STEP = 5; // every 5th record of the recording is plotted (about 10 s, like the live history)

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctl.signal, credentials: 'omit' });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The contract's decision, with replay tested before fixture (see the note above). */
export function classify(latest) {
  if (!latest || typeof latest !== 'object') return 'recorded';
  const rec = latest.record && typeof latest.record === 'object' ? latest.record : null;
  const src = rec && rec.source ? rec.source.kind : null;
  if (latest.mode === 'live' && latest.state === 'live' && latest.fixture === false
    && rec && rec.fixture !== true && src === 'live_device') return 'live';
  if (latest.mode === 'replay') return 'replay';
  if (latest.fixture === true || latest.mode === 'simulated' || (rec && rec.fixture === true) || src === 'dev_fixture') return 'simulated';
  return 'recorded';
}

function measured(rec) {
  const m = rec && rec.measured ? rec.measured : {};
  return {
    pm25: isNum(m.pm25_ugm3) ? m.pm25_ugm3 : null,
    pm10: isNum(m.pm10_ugm3) ? m.pm10_ugm3 : null,
    temp: isNum(m.temp_c) ? m.temp_c : null,
    rh: isNum(m.rh_pct) ? m.rh_pct : null,
  };
}

const qualityOk = (rec) => !(rec && rec.quality && rec.quality.ok === false);

function stats(points) {
  if (!points.length) return null;
  let min = Infinity, max = -Infinity, sum = 0;
  for (const p of points) { min = Math.min(min, p.v); max = Math.max(max, p.v); sum += p.v; }
  return { n: points.length, min, max, mean: sum / points.length };
}

/** The bundled recording, played at its own pace with its own clock. It stops at its end; it never loops. */
class Recording {
  constructor(file) {
    this.file = file || null;
    this.rows = [];
    if (!file || !Array.isArray(file.rows) || !Array.isArray(file.columns)) return;
    const col = (name) => file.columns.indexOf(name);
    const ix = { t: col('t_ms'), pm25: col('pm25'), pm10: col('pm10'), temp: col('temp_c'), rh: col('rh_pct'), ok: col('ok') };
    if (ix.t < 0 || ix.pm25 < 0) return;
    const pick = (r, i) => (i >= 0 && isNum(r[i]) ? r[i] : null);
    this.rows = file.rows
      .filter((r) => Array.isArray(r) && isNum(r[ix.t]))
      .map((r) => ({ t: r[ix.t], pm25: pick(r, ix.pm25), pm10: pick(r, ix.pm10), temp: pick(r, ix.temp), rh: pick(r, ix.rh), ok: ix.ok < 0 || r[ix.ok] === 1 }));
    if (!this.rows.length) return;
    // Start half an hour in, so there is a full window of real readings behind the cursor.
    const t0 = this.rows[0].t;
    const tEnd = this.rows[this.rows.length - 1].t;
    const startT = tEnd - t0 > WINDOW_MS + 60000 ? t0 + WINDOW_MS : t0 + (tEnd - t0) / 2;
    this.startIndex = Math.max(0, this.rows.findIndex((r) => r.t >= startT));
    this.index = this.startIndex;
    this.wallStart = performance.now();
  }

  get available() { return this.rows.length > 0; }

  restart() {
    if (!this.available) return;
    this.index = this.startIndex;
    this.wallStart = performance.now();
  }

  /** Move the cursor to where the recording's own clock now stands. Returns true if it moved. */
  advance() {
    if (!this.available) return false;
    const target = this.rows[this.startIndex].t + (performance.now() - this.wallStart);
    let i = this.index;
    while (i + 1 < this.rows.length && this.rows[i + 1].t <= target) i += 1;
    const moved = i !== this.index;
    this.index = i;
    return moved;
  }

  view() {
    const rows = this.rows;
    const cur = rows[this.index];
    // The newest record at or before the cursor that passed the quality checks.
    let k = this.index;
    while (k >= 0 && !(rows[k].ok && rows[k].pm25 !== null)) k -= 1;
    const shown = k >= 0 ? rows[k] : null;
    const from = cur.t - WINDOW_MS;
    const points = [];
    for (let i = this.index; i >= 0 && rows[i].t >= from; i -= 1) {
      if ((i === this.index || i % RECORDED_STEP === 0) && rows[i].ok && rows[i].pm25 !== null) points.push({ t: rows[i].t, v: rows[i].pm25 });
    }
    points.reverse();
    return { cur, shown, points, from, to: cur.t, atEnd: this.index === rows.length - 1 };
  }
}

export class Sensor {
  /**
   * @param {{base: string, disabled: boolean, recording: object|null, onChange: () => void}} opts
   */
  constructor({ base, disabled, recording, onChange }) {
    this.base = String(base).replace(/\/+$/, '');
    this.disabled = !!disabled;
    this.recording = new Recording(recording);
    this.onChange = onChange || (() => {});
    this.kind = 'recorded';
    this.bridge = { asked: false, reachable: false, latest: null, health: null, history: null, historyKind: null, historyAt: 0 };
    this.lastSampleKey = null;
    this.fresh = false; // true for the one update in which a new live sample arrived
    this.canProbe = true; // stage/serve.mjs can say whether the bridge port is open at all
  }

  /**
   * Ask the stage's own server whether anything listens on the bridge port, so that a
   * missing bridge is not requested (a failed request is logged by the browser).
   * Under any other server the question has no answer and the bridge is asked directly.
   */
  async bridgeListening() {
    if (!this.canProbe) return true;
    const r = await getJson(`__stage/bridge-up?station=${encodeURIComponent(this.base)}`);
    if (!r || typeof r.up !== 'boolean') { this.canProbe = false; return true; }
    return r.up;
  }

  /** Resolves once the first decision is made, so the first frame already shows the right state. */
  async start() {
    setInterval(() => {
      if (this.kind === 'recorded' && this.recording.advance()) this.onChange();
    }, 500);
    if (this.disabled) return;
    await this.poll();
    const loop = async () => {
      const began = performance.now();
      await this.poll();
      setTimeout(loop, Math.max(200, POLL_MS - (performance.now() - began)));
    };
    setTimeout(loop, POLL_MS);
  }

  async poll() {
    const latest = (await this.bridgeListening()) ? await getJson(`${this.base}/api/telemetry/latest`) : null;
    const b = this.bridge;
    b.asked = true;
    b.reachable = !!latest;
    b.latest = latest;
    const kind = classify(latest);
    const changed = kind !== this.kind;
    this.kind = kind;
    const now = performance.now();
    if (latest && (changed || now - b.historyAt >= HISTORY_EVERY_MS || !b.health)) {
      b.historyAt = now;
      const wantHistory = kind !== 'recorded';
      const [health, history] = await Promise.all([
        getJson(`${this.base}/api/health`),
        wantHistory ? getJson(`${this.base}/api/telemetry/history?minutes=30&step_s=10`) : Promise.resolve(null),
      ]);
      b.health = health;
      b.history = history;
      b.historyKind = wantHistory && history ? kind : null;
    }
    if (!latest) { b.health = null; b.history = null; b.historyKind = null; }
    const rec = latest && latest.record;
    const key = rec ? `${rec.host_ts}|${rec.seq}` : null;
    this.fresh = kind === 'live' && key !== null && key !== this.lastSampleKey;
    this.lastSampleKey = key;
    this.onChange();
    this.fresh = false;
  }

  /** Points for the trend from the bridge's history, plus the newest reading. Quality failures are left out. */
  bridgePoints(now) {
    const b = this.bridge;
    const points = [];
    const records = b.historyKind === this.kind && b.history && Array.isArray(b.history.records) ? b.history.records : [];
    for (const r of records) {
      const t = parseTime(r && r.host_ts);
      const v = measured(r).pm25;
      if (t !== null && v !== null && qualityOk(r)) points.push({ t, v });
    }
    const rec = b.latest && b.latest.record;
    const t = parseTime(rec && rec.host_ts);
    const v = measured(rec).pm25;
    if (t !== null && v !== null && qualityOk(rec) && (!points.length || t > points[points.length - 1].t)) points.push({ t, v });
    return points.filter((p) => p.t >= now - WINDOW_MS && p.t <= now + 5000);
  }

  /** Everything scene 1 and its details need, for the state that applies now. */
  view() {
    const kind = this.kind;
    const b = this.bridge;
    const rec = b.latest && b.latest.record ? b.latest.record : null;
    const base = {
      kind, fresh: this.fresh, breakMs: BREAK_MS, windowMs: WINDOW_MS,
      pm25: null, pm10: null, temp: null, rh: null,
      label: '', note: '', time: '', site: '', caption: '', axis: null, points: [], from: 0, to: 0, stats: null,
      flags: rec && rec.quality && Array.isArray(rec.quality.flags) ? rec.quality.flags.filter((f) => typeof f === 'string') : [],
      rejected: false,
      bridge: {
        base: this.base, disabled: this.disabled, asked: b.asked, reachable: b.reachable,
        state: b.latest ? b.latest.state : null, mode: b.latest ? b.latest.mode : null, fixture: b.latest ? b.latest.fixture : null,
        health: b.health, source: rec ? rec.source : null,
      },
      recordingAvailable: this.recording.available,
    };

    if (kind === 'recorded') return this.recordedView(base);

    const now = Date.now();
    const m = measured(rec);
    const ok = rec ? qualityOk(rec) : false;
    const sampleT = parseTime(rec && rec.host_ts);
    base.site = rec && rec.site && typeof rec.site.label === 'string' ? rec.site.label : '';
    base.points = this.bridgePoints(now);
    base.from = now - WINDOW_MS;
    base.to = now;
    base.stats = stats(base.points);
    base.rejected = !!rec && !ok;
    if (ok) Object.assign(base, m);

    if (kind === 'live') {
      base.label = 'LIVE';
      base.time = sampleT !== null ? ictStamp(sampleT) : '';
      if (base.rejected) base.note = `reading set aside: ${base.flags.join(', ') || 'failed a quality check'}`;
      base.caption = 'Last 30 minutes';
      base.axis = [ictHM(base.from), ictHM(base.to)];
    } else if (kind === 'simulated') {
      base.label = 'SIMULATED, not a measurement';
      base.time = sampleT !== null ? `generated ${ictTime(sampleT)} ICT` : 'no simulated value yet';
      base.caption = 'Simulated values, last 30 minutes';
      base.axis = ['30 min ago', 'now'];
    } else {
      // replay: the record's host_ts is the time it was served again, so the
      // recording's own times come from the bridge's health answer.
      const rp = b.health && b.health.replay ? b.health.replay : null;
      let from = parseTime(rp && rp.recorded_from);
      const to = parseTime(rp && rp.recorded_to);
      const inLabel = /^REPLAY of a recording from (\S+), not live: (.*)$/.exec(base.site);
      if (inLabel) {
        if (from === null) from = parseTime(inLabel[1]);
        base.site = inLabel[2];
      }
      base.label = 'RECORDED';
      base.note = 'replayed by the bridge';
      if (from !== null && to !== null) {
        base.time = ictDate(from) === ictDate(to)
          ? `${ictDate(from)}, ${ictHM(from)} to ${ictHM(to)} ICT`
          : `${ictDate(from)}, ${ictHM(from)} to ${ictDate(to)}, ${ictHM(to)} ICT`;
      } else if (from !== null) {
        base.time = `recording from ${ictDate(from)}, ${ictHM(from)} ICT`;
      } else {
        base.time = 'recording time not reported';
      }
      // The trend runs on the replay's own clock, from the moment the replay started (or the
      // last half hour of it), and is labelled as a replay: nothing on the axis reads as "now".
      const started = parseTime(b.health && b.health.started_at);
      const fromStart = started !== null && started > now - WINDOW_MS && started < now;
      if (fromStart) base.from = started;
      base.caption = 'The recording, as replayed by the bridge';
      base.axis = [fromStart ? 'replay started' : 'earlier in the replay', 'latest replayed'];
    }
    return base;
  }

  recordedView(base) {
    const file = this.recording.file;
    base.label = 'RECORDED';
    base.note = 'sensor not connected now';
    if (!this.recording.available) {
      base.time = 'the recording file is missing';
      base.caption = 'No recording to show';
      return base;
    }
    const v = this.recording.view();
    const day0 = parseTime(file.recorded_from);
    base.label = `RECORDED ${ictDate(day0 !== null ? day0 : v.cur.t)}`;
    if (v.shown) {
      base.pm25 = v.shown.pm25;
      base.pm10 = v.shown.pm10;
      base.temp = v.shown.temp;
      base.rh = v.shown.rh;
      base.time = ictStamp(v.shown.t);
    } else {
      base.time = ictStamp(v.cur.t);
    }
    base.rejected = !v.cur.ok;
    base.site = file.site && typeof file.site.label === 'string' ? file.site.label : '';
    base.points = v.points;
    base.from = v.from;
    base.to = v.to;
    base.stats = stats(v.points);
    base.caption = '30 minutes of the recording';
    base.axis = [ictHM(v.from), ictHM(v.to)];
    return base;
  }
}
