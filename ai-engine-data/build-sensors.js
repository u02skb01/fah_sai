// Builds <village>/sensor-hourly.csv and sensor-daily.csv from public ground-sensor records.
// Usage: node build-sensors.js   (sensor numbers are in private/sensors.json)
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const START = Date.UTC(2025, 0, 1), DAYS = 151, HOUR = 36e5, MIN_HOURS = 18;
const ids = JSON.parse(fs.readFileSync(path.join(__dirname, "private/sensors.json"), "utf8"));
const dates = Array.from({ length: DAYS }, (_, i) => new Date(START + i * 24 * HOUR).toISOString().slice(0, 10));
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const fix = (v, d = 1) => (v == null || Number.isNaN(v) ? "" : v.toFixed(d));

async function get(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i === 3) throw e; await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); }
  }
}
// OpenAQ archive: one file per day. The timestamp marks the END of each hour, so step back one hour.
async function openaq(id) {
  const out = {};
  const days = [...dates, "2025-06-01"];
  for (let i = 0; i < days.length; i += 12) await Promise.all(days.slice(i, i + 12).map(async (d) => {
    const b = await get(`https://openaq-data-archive.s3.amazonaws.com/records/csv.gz/locationid=${id}/year=2025/month=${d.slice(5, 7)}/location-${id}-${d.replace(/-/g, "")}.csv.gz`);
    if (!b) return;
    for (const line of zlib.gunzipSync(b).toString().split("\n").slice(1)) {
      const m = line.match(/"(\d{4}-\d\d-\d\dT\d\d):\d\d:\d\d\+07:00",.*"([a-z0-9]+)","[^"]*","?(-?[\d.]+)"?\s*$/);
      if (!m) continue;
      const t = new Date(Date.parse(m[1] + ":00:00Z") - HOUR).toISOString().slice(0, 13);
      const v = +m[3];
      if (v >= 0) (out[t] ||= {})[m[2]] = v;
    }
  }));
  return out;
}
// AirGradient map: has CO2, but its public history starts on 28 March 2025. Times are UTC, hour start.
async function airgradient(id, out) {
  for (const [measure, name] of [["rco2", "co2"]]) {
    const b = await get(`https://map-data.airgradient.com/map/api/v1/locations/${id}/measures/history?start=2025-03-01T00:00:00Z&end=2025-06-01T00:00:00Z&bucketSize=1h&measure=${measure}`);
    for (const x of JSON.parse(b).data) if (x.value != null) (out[new Date(Date.parse(x.timebucket) + 7 * HOUR).toISOString().slice(0, 13)] ||= {})[name] = +x.value;
  }
}
// US EPA correction for this type of low-cost sensor (Barkjohn et al. 2021). Needs humidity.
const correct = (pm, rh) => (pm == null || rh == null ? null : Math.max(0, 0.524 * pm - 0.0862 * rh + 5.75));
// US EPA AQI for 24-hour PM2.5, 2024 breakpoints
const BP = [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]];
const aqi = (pm) => { if (pm == null) return ""; const c = Math.floor(pm * 10) / 10, b = BP.find((x) => c <= x[1]) || BP[5]; return Math.min(500, Math.round((b[3] - b[2]) / (b[1] - b[0]) * (c - b[0]) + b[2])); };

(async () => {
  const ref = await openaq(ids.reference.openaq);
  const daily = (rows, d, k) => { const v = rows.filter((r) => r.t.startsWith(d) && r[k] != null).map((r) => r[k]); return v.length >= MIN_HOURS ? mean(v) : null; };
  // The government station reports a trailing 24-hour average, so the day's value is the one at the end of the day
  const refDay = (d) => [23, 22, 21].map((h) => ref[`${d}T${h}`]?.pm25).find((x) => x != null) ?? null;
  for (const v of ["village-a", "village-b"]) {
    const h = await openaq(ids[v].openaq); await airgradient(ids[v].map, h);
    const rows = dates.flatMap((d) => Array.from({ length: 24 }, (_, i) => { const t = `${d}T${String(i).padStart(2, "0")}`, x = h[t] || {}; return { t, pm1: x.pm1, raw: x.pm25, cor: correct(x.pm25, x.relativehumidity), co2: x.co2, temp: x.temperature, rh: x.relativehumidity }; }));
    fs.writeFileSync(path.join(__dirname, v, "sensor-hourly.csv"), "local_time,pm1_raw_ug_m3,pm25_raw_ug_m3,pm25_corrected_ug_m3,co2_ppm,temperature_c,humidity_pct\n" +
      rows.map((r) => [`${r.t}:00`, fix(r.pm1), fix(r.raw), fix(r.cor), fix(r.co2, 0), fix(r.temp), fix(r.rh, 0)].join(",")).join("\n") + "\n");
    const D = dates.map((d) => ({ d, n: rows.filter((r) => r.t.startsWith(d) && r.raw != null).length, raw: daily(rows, d, "raw"), cor: daily(rows, d, "cor"), co2: daily(rows, d, "co2"), ref: refDay(d) }));
    fs.writeFileSync(path.join(__dirname, v, "sensor-daily.csv"), "date,hours_of_data,pm25_raw_ug_m3,pm25_corrected_ug_m3,us_aqi,co2_ppm,government_station_pm25_24h_ug_m3\n" +
      D.map((x) => [x.d, x.n, fix(x.raw), fix(x.cor), aqi(x.cor), fix(x.co2, 0), fix(x.ref)].join(",")).join("\n") + "\n");
    const both = D.filter((x) => x.cor != null && x.ref != null), avg = (a, b, k) => fix(mean(D.filter((x) => x.d >= a && x.d <= b && x[k] != null).map((x) => x[k])));
    console.log(v, "full days", D.filter((x) => x.raw != null).length, "CO2 days", D.filter((x) => x.co2 != null).length, "ratio to government: raw", fix(mean(both.map((x) => x.raw)) / mean(both.map((x) => x.ref)), 2), "corrected", fix(mean(both.map((x) => x.cor)) / mean(both.map((x) => x.ref)), 2),
      "| 14-20 Mar", avg("2025-03-14", "2025-03-20", "cor"), "21-27 Mar", avg("2025-03-21", "2025-03-27", "cor"), "| missing", D.filter((x) => x.raw == null).map((x) => x.d.slice(5)).join(" "));
  }
})().catch((e) => { console.error("FAILED", e.message); process.exit(1); });
