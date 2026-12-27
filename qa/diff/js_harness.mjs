// QA harness around the bridge's decoder (station/bridge/src/m702.js).
// Same line protocol and output format as native_harness.cpp, plus the exact text of the
// temperature and humidity numbers so that float formatting can be checked:
//   ok <raw> eco2 ech2o tvoc pm25 pm10 tc10 rh10 <frac_gt9 0|1> <tc as text> <rh as text>
// Written against the module's exports only: decodeHex / decodeFrame and M702Stream.
import { pathToFileURL } from 'node:url';
import readline from 'node:readline';

const mod = await import(pathToFileURL(process.argv[2]).href);
if (typeof mod.decodeFrame !== 'function' || typeof mod.M702Stream !== 'function') {
  process.stderr.write('m702.js does not export decodeFrame and M702Stream; adapt qa/diff/js_harness.mjs\n');
  process.exit(4);
}

const bytesOf = (h) => {
  const b = new Uint8Array(h.length >> 1);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return b;
};
const okText = (raw, f, frac) =>
  `ok ${raw} ${f.eco2} ${f.ech2o} ${f.tvoc} ${f.pm25} ${f.pm10} ${Math.round(f.tc * 10)} ${Math.round(f.rh * 10)} ${frac === undefined ? '?' : frac ? 1 : 0} ${String(f.tc)} ${String(f.rh)}`;

const rl = readline.createInterface({ input: process.stdin });
const out = [];
for await (const line of rl) {
  const [kind, h, chunks] = line.split(' ');
  const bytes = bytesOf(h || '');
  const ev = [];
  if (kind === 'F') {
    // the function the bridge uses to re-verify a raw frame
    const r = typeof mod.decodeHex === 'function' ? mod.decodeHex(h) : mod.decodeFrame(bytes);
    if (r.ok) ev.push(okText(r.raw, r.fields, r.frac_gt9));
    else ev.push(`${r.error} ${h}`);
  } else {
    const s = new mod.M702Stream();
    const sizes = chunks ? chunks.split(',').map(Number) : [bytes.length];
    let pos = 0;
    let i = 0;
    while (pos < bytes.length) {
      const n = Math.max(1, sizes[i++ % sizes.length]);
      for (const e of s.push(bytes.subarray(pos, pos + n))) {
        if (e.type === 'frame') ev.push(okText(e.raw, e.fields, e.frac_gt9));
        else ev.push(`${e.code} ${e.raw}`);
      }
      pos += n;
    }
  }
  out.push(ev.length ? ev.join(';') : '-');
}
process.stdout.write(out.join('\n') + '\n');
