#!/usr/bin/env python3
"""Read-only check of a running bridge (the coordinator's live one on port 8787).

  check_live_bridge.py [--url http://127.0.0.1:8787]

Only GET requests. Nothing is started, stopped or written outside qa/.out.
Checks: every route answers; /api/telemetry/latest validates against the schema
and the semantic rules; it reports fixture false, mode live, source.kind
live_device; the payloads have the keys the handoff document shows. Also reads
the fraction bytes (13 and 15) of the frames in the history, which is the open
question about the frame format. If the bridge is not up, says so and stops.
"""
import argparse
import http.client
import json
import os
import sys
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, HERE)
import m702ref              # noqa: E402
import report               # noqa: E402
import validate_telemetry   # noqa: E402
import check_handoff        # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8787")
    a = ap.parse_args()
    u = urllib.parse.urlparse(a.url)
    host, port = u.hostname, u.port or 80
    rp = report.Report("live-bridge")

    def get(path, timeout=4):
        c = http.client.HTTPConnection(host, port, timeout=timeout)
        try:
            c.request("GET", path)
            r = c.getresponse()
            body = r.read().decode("utf-8", "replace")
            try:
                return r.status, json.loads(body)
            except ValueError:
                return r.status, body
        except OSError as exc:
            return 0, repr(exc)
        finally:
            c.close()

    st, h = get("/api/health", 3)
    if st == 0:
        rp.skip("live bridge at %s" % a.url, "not reachable at %s (%s)" % (time.strftime("%H:%M:%S"), h))
        report.main_exit(rp.finish())
    rp.info("checked at %s local time, read-only" % time.strftime("%H:%M:%S"))
    routes = {"/api/health": None, "/api/telemetry/latest": None, "/api/telemetry/history?minutes=30&step_s=10": None,
              "/api/telemetry/summary?minutes=60": None, "/api/devices": None}
    bad = []
    for path in routes:
        s_, body = get(path)
        routes[path] = body
        if s_ != 200 or not isinstance(body, dict):
            bad.append("%s -> %s" % (path, s_))
    # the stream: read for a few seconds
    events = {}
    try:
        c = http.client.HTTPConnection(host, port, timeout=6)
        c.request("GET", "/api/telemetry/stream", headers={"Accept": "text/event-stream"})
        r = c.getresponse()
        end = time.monotonic() + 5
        if r.status != 200:
            bad.append("/api/telemetry/stream -> %s" % r.status)
        while r.status == 200 and time.monotonic() < end:
            line = r.fp.readline().decode("utf-8", "replace")
            if line.startswith("event:"):
                k = line[6:].strip()
                events[k] = events.get(k, 0) + 1
        c.close()
    except OSError as exc:
        if not events:
            bad.append("/api/telemetry/stream: %r" % exc)
    rp.ok(not bad and events.get("status", 0) > 0, "every route answers (health, latest, history, summary, devices, stream)", "; ".join(bad) + " stream events %s" % events)
    rp.info("stream events in 5 s: %s" % events)

    h, lt = routes["/api/health"], routes["/api/telemetry/latest"]
    hist, sm, dv = routes["/api/telemetry/history?minutes=30&step_s=10"], routes["/api/telemetry/summary?minutes=60"], routes["/api/devices"]
    if not isinstance(lt, dict) or not isinstance(h, dict):
        report.main_exit(rp.finish())
    rec = lt.get("record")
    rp.info("latest: state %r, age_ms %r, fixture %r, mode %r" % (lt.get("state"), lt.get("age_ms"), lt.get("fixture"), lt.get("mode")))
    rp.info("health: mode %r, fixture %r, state %r, serial %r, port %r, source %s" % (
        h.get("mode"), h.get("fixture"), h.get("state"), h.get("serial"), h.get("port"), json.dumps(h.get("source"))))
    if isinstance(rec, dict):
        errs, warns = validate_telemetry.check_record(rec, expect_fixture=False)
        rp.ok(not errs, "latest.record validates against the schema and the semantic rules (raw frame encodes the values, flags consistent)", "; ".join(errs))
        rp.info("latest.record as returned: host_ts %s, seq %r, up_ms %r, raw %s, measured %s, indicative %s, estimated %s, quality %s, source %s, site %r" % (
            rec.get("host_ts"), rec.get("seq"), rec.get("up_ms"), rec.get("raw"), json.dumps(rec.get("measured")), json.dumps(rec.get("indicative")),
            json.dumps(rec.get("estimated")), json.dumps(rec.get("quality")), json.dumps(rec.get("source")), rec.get("site", {}).get("label")))
        marks = (lt.get("fixture"), lt.get("mode"), rec.get("fixture"), rec.get("source", {}).get("kind"), h.get("fixture"), h.get("mode"))
        rp.ok(marks == (False, "live", False, "live_device", False, "live"),
              "it reports fixture false, mode live, source.kind live_device (latest, record and health)",
              "latest.fixture %r, latest.mode %r, record.fixture %r, source.kind %r, health.fixture %r, health.mode %r" % marks)
    else:
        rp.fail("latest has a record", "state %r, record %r" % (lt.get("state"), rec))
    # handoff conformance of the live payloads
    if os.path.isfile(check_handoff.DOC):
        ex = check_handoff.examples(open(check_handoff.DOC, encoding="utf-8").read())
        for name, needle, body in (("latest", "/api/telemetry/latest", lt), ("health", "/api/health", h),
                                   ("history", "/api/telemetry/history", hist), ("summary", "/api/telemetry/summary", sm)):
            e = check_handoff.find(ex, needle)
            if isinstance(e, dict) and isinstance(body, dict):
                check_handoff.summarise(rp, "live /%s against the handoff document" % name, check_handoff.conform(e, body))
    # every record the history serves
    recs = hist.get("records") if isinstance(hist, dict) else None
    if isinstance(recs, list) and recs:
        bad = []
        for r in recs:
            e, _ = validate_telemetry.check_record(r, expect_fixture=False)
            bad += e
        rp.ok(not bad, "history: %d records, all schema-valid, fixture false, values equal to their raw frame" % len(recs), "; ".join(sorted(set(bad))[:4]))
        fr = [bytes.fromhex(r["raw"]) for r in recs if isinstance(r.get("raw"), str) and len(r["raw"]) == 34]
        if fr:
            t_frac, h_frac = sorted({f[13] for f in fr}), sorted({f[15] for f in fr})
            gt9 = sum(1 for f in fr if m702ref.frac_gt9(f))
            rp.info("real frames in the history: %d. Temperature fraction byte values seen: %s. Humidity fraction byte values seen: %s. Frames with a fraction byte above 9: %d" % (
                len(fr), t_frac, h_frac, gt9))
            flags = {}
            for r in recs:
                for fl in r.get("quality", {}).get("flags", []):
                    flags[fl] = flags.get(fl, 0) + 1
            rp.info("quality flags in the history: %s; records with ok false: %d" % (flags or "none", sum(1 for r in recs if not r.get("quality", {}).get("ok"))))
    c = h.get("counters", {}) if isinstance(h.get("counters"), dict) else {}
    rp.info("health counters: records_valid %r, records_rejected %r, rejected %s, device_errors %s, frac_gt9 %r" % (
        c.get("records_valid"), c.get("records_rejected"), json.dumps(c.get("rejected")), json.dumps(c.get("device_errors")), c.get("frac_gt9")))
    if isinstance(dv, dict):
        rp.info("devices: %s" % json.dumps([{k: d.get(k) for k in ("path", "transport", "role", "board", "sim", "fixture", "fw", "is_source", "state")} for d in dv.get("devices", [])])[:600])
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
