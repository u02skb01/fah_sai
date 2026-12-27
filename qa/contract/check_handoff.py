#!/usr/bin/env python3
"""Conformance of the real bridge responses and evidence files to the external
contract handoff/DASHBOARD_INTEGRATION.md.

The example payloads are read out of the document itself, so the check follows
the document when it changes. For every key an example shows, the real payload
must have that key with the same JSON type. Differences are reported with the
side that differs; nothing is changed on either side.

  check_handoff.py [--bridge-dir <station/bridge>] [--evidence-out <evidence-lab/out>] [--doc <md>]

Bridge part: starts the bridge on the TCP test transport against the QA
simulator (fixture-marked traffic), collects /latest, /health, /history and
/summary in the no_data, live and stale states, and checks CORS from Origin
null, http://localhost:5173 and an https origin, including an OPTIONS
preflight with Access-Control-Request-Private-Network: true.
"""
import argparse
import http.client
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, os.path.join(HERE, "..", "e2e"))
sys.path.insert(0, HERE)
import report               # noqa: E402
import check_analysis       # noqa: E402
import validate_telemetry   # noqa: E402
from report import is_num   # noqa: E402

DOC = os.path.join(report.BUILD, "handoff", "DASHBOARD_INTEGRATION.md")
ORIGINS = ["null", "http://localhost:5173", "https://example.github.io"]
# Objects whose keys are data, not a fixed shape.
OPEN_MAPS = {"/counters", "/counts/rejected_by_reason"}
# Values the document (section 5) says can be null.
DOCUMENTED_NULL = [r"^/last_frame_age_ms$", r"^/channels/[^/]+/(min|mean|max)$", r"^/scenes/N/nbr$", r"^/rule/unclear_reason$",
                   r"^/pair$", r"^/onchain_evidence$"]


def jtype(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if is_num(v):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    if isinstance(v, dict):
        return "object"
    return type(v).__name__


def examples(md):
    """{heading text: parsed JSON} for every ```json block, keyed by the nearest heading above it,
    plus the inline no-data example."""
    out = {}
    heading = None
    lines = md.splitlines()
    i = 0
    while i < len(lines):
        ln = lines[i]
        m = re.match(r"^#{2,4}\s+(.*)$", ln)
        if m:
            heading = m.group(1).strip()
        if ln.strip() == "```json":
            j = i + 1
            buf = []
            while j < len(lines) and lines[j].strip() != "```":
                buf.append(lines[j])
                j += 1
            try:
                out[heading] = json.loads("\n".join(buf))
            except ValueError as exc:
                out[heading] = exc
            i = j
        m2 = re.match(r"^With no data yet: `(\{.*\})`", ln)
        if m2:
            try:
                out["no_data"] = json.loads(m2.group(1))
            except ValueError as exc:
                out["no_data"] = exc
        i += 1
    return out


def find(ex, needle):
    for k, v in ex.items():
        if k and needle in k:
            return v
    return None


def conform(example, actual, path="", diffs=None, nullable_paths=()):
    """Every key the example shows must exist in `actual` with the same JSON type.
    Returns a list of (level, text); level is FAIL, NULL (document shows a value, the payload
    has null) or EXTRA (key not in the document)."""
    diffs = [] if diffs is None else diffs
    te, ta = jtype(example), jtype(actual)
    if te == "null" or example == "…":
        return diffs                      # the document shows no type here
    if te != ta:
        if ta == "null":
            diffs.append(("NULL", "%s: the document shows %s, the payload has null" % (path or "/", te)))
        else:
            diffs.append(("FAIL", "%s: the document shows %s, the payload has %s" % (path or "/", te, ta)))
        return diffs
    if te == "object":
        if path in OPEN_MAPS:
            return diffs
        for k, v in example.items():
            if k == "…":
                continue
            if k not in actual:
                diffs.append(("FAIL", "%s/%s: shown in the document, missing in the payload" % (path, k)))
            else:
                conform(v, actual[k], path + "/" + k, diffs)
        for k in actual:
            if k not in example and "…" not in example:
                diffs.append(("EXTRA", "%s/%s" % (path, k)))
    elif te == "array" and example:
        for i, item in enumerate(actual):
            sub = []
            conform(example[0], item, "%s/%d" % (path, i), sub)
            diffs.extend(sub)
    return diffs


def summarise(rp, label, diffs, side_missing="the code (or the document is ahead of it)"):
    fails = [d for lv, d in diffs if lv == "FAIL"]
    nulls = [d for lv, d in diffs if lv == "NULL"]
    extra = sorted({re.sub(r"/\d+", "/N", d) for lv, d in diffs if lv == "EXTRA"})
    grouped = {}
    for d in fails:
        grouped.setdefault(re.sub(r"/\d+", "/N", d), 0)
        grouped[re.sub(r"/\d+", "/N", d)] += 1
    rp.ok(not fails, "%s: every key the document shows is present with the documented type" % label,
          "; ".join("%s (x%d)" % (k, n) if n > 1 else k for k, n in list(grouped.items())[:10]) + " | side that differs: " + side_missing)
    if nulls:
        g, known = {}, {}
        for d in nulls:
            key = re.sub(r"/\d+", "/N", d)
            ptr = key.split(":")[0]
            tgt = known if any(re.match(rx, ptr) for rx in DOCUMENTED_NULL) else g
            tgt[key] = tgt.get(key, 0) + 1
        if g:
            rp.warn("%s: null where the document shows a value (document does not say it can be null)" % label,
                    "; ".join("%s (x%d)" % (k, n) for k, n in list(g.items())[:8]))
        if known:
            rp.info("%s: null values the document says can be null: %s" % (label, ", ".join(k.split(":")[0] for k in known)))
    if extra:
        rp.info("%s: keys in the payload that the document does not show: %s" % (label, ", ".join(extra[:25])))


# --------------------------------------------------------------------------- bridge

def raw_request(port, method, path, headers):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
    try:
        c.request(method, path, headers=headers)
        r = c.getresponse()
        hdrs = {k.lower(): v for k, v in r.getheaders()}
        if "text/event-stream" not in hdrs.get("content-type", ""):
            r.read()
        return r.status, hdrs
    finally:
        c.close()


def cors_checks(rp, port):
    for origin in ORIGINS:
        problems = []
        for path in ("/api/telemetry/latest", "/api/health", "/api/telemetry/history?minutes=5&step_s=10",
                     "/api/telemetry/summary?minutes=5", "/api/telemetry/stream"):
            st, h = raw_request(port, "GET", path, {"Origin": origin})
            acao = h.get("access-control-allow-origin")
            if st != 200 or acao not in ("*", origin):
                problems.append("GET %s -> %d, Access-Control-Allow-Origin %r" % (path.split("?")[0], st, acao))
        rp.ok(not problems, "CORS: a page with Origin %s can read every GET route" % origin,
              "; ".join(problems[:3]) + " | the document says CORS is open for GET; side that differs: the code (src/api.js)")
        st, h = raw_request(port, "OPTIONS", "/api/telemetry/latest", {
            "Origin": origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Private-Network": "true"})
        problems = []
        if not 200 <= st < 300:
            problems.append("status %d" % st)
        if h.get("access-control-allow-origin") not in ("*", origin):
            problems.append("Access-Control-Allow-Origin %r" % h.get("access-control-allow-origin"))
        if "GET" not in (h.get("access-control-allow-methods") or "").upper():
            problems.append("Access-Control-Allow-Methods %r" % h.get("access-control-allow-methods"))
        if (h.get("access-control-allow-private-network") or "").lower() != "true":
            problems.append("Access-Control-Allow-Private-Network %r" % h.get("access-control-allow-private-network"))
        rp.ok(not problems, "CORS: private-network preflight (OPTIONS) from Origin %s is answered" % origin,
              "; ".join(problems) + " | the document says the private-network preflight is answered; side that differs: the code (src/api.js)")


def bridge_part(rp, ex, bridge_dir):
    import bridge_e2e
    import simcore
    if not os.path.isfile(os.path.join(bridge_dir, "src", "server.js")) or not os.path.isdir(os.path.join(bridge_dir, "node_modules", "serialport")):
        rp.skip("bridge conformance", "bridge not present or its dependencies are not installed")
        return
    work = os.path.join(report.OUT, "handoff-%s" % time.strftime("%Y%m%d-%H%M%S"))
    tr = simcore.TcpTransport()
    sensor = simcore.SensorSim(tr, period=1.0, seed=41).start()
    br = bridge_e2e.Bridge(bridge_dir, ["--tcp", tr.describe()], work)
    try:
        if not rp.ok(br.wait_up(), "bridge starts for the conformance run", br.log_text()[-300:]):
            return
        time.sleep(1.5)
        ex_latest, ex_health = find(ex, "/api/telemetry/latest"), find(ex, "/api/health")
        ex_hist, ex_sum, ex_nodata = find(ex, "/api/telemetry/history"), find(ex, "/api/telemetry/summary"), ex.get("no_data")
        for name, e in (("latest", ex_latest), ("health", ex_health), ("history", ex_hist), ("summary", ex_sum), ("no_data", ex_nodata)):
            if not isinstance(e, dict):
                rp.fail("document: example payload for %s is readable JSON" % name, repr(e)[:200] + " | side that differs: the document")
        if isinstance(ex_latest, dict) and isinstance(ex_latest.get("record"), dict):
            errs, _ = validate_telemetry.check_record(ex_latest["record"], expect_fixture=False)
            rp.ok(not errs, "document: its own example record is schema-valid and its raw frame encodes its values", "; ".join(errs) + " | side that differs: the document")

        def grab(tag):
            got = {}
            for name, path in (("latest", "/api/telemetry/latest"), ("health", "/api/health"),
                               ("history", "/api/telemetry/history?minutes=30&step_s=10"), ("summary", "/api/telemetry/summary?minutes=60")):
                st, body = br.get(path)
                got[name] = body if st == 200 and isinstance(body, dict) else {"__error__": "%s -> %s %r" % (path, st, str(body)[:100])}
            return got

        # ---- no_data
        g = grab("no_data")
        lt = g["latest"]
        if isinstance(ex_nodata, dict):
            want = {k: v for k, v in ex_nodata.items() if k not in ("fixture", "mode")}
            diff = ["%s: document %r, bridge %r" % (k, v, lt.get(k, "<missing>")) for k, v in want.items() if lt.get(k, "<missing>") != v]
            diff += ["%s missing" % k for k in ("fixture", "mode") if k not in lt]
            rp.ok(not diff, "no_data: /latest equals the document's no-data example (state, age_ms null, record null, fixture, mode)", "; ".join(diff) + " | side that differs: the code")
        for name, e in (("health", ex_health), ("history", ex_hist), ("summary", ex_sum)):
            if isinstance(e, dict):
                d = conform(e, g[name])
                # with no sensor reading yet some values are legitimately absent; report them, as the document shows no such case
                summarise(rp, "no_data: /%s" % name, d)
        # ---- live
        sensor.mode = "normal"
        time.sleep(4.5)
        sensor.send_bad_checksum(with_e=True)
        time.sleep(0.6)
        g = grab("live")
        rp.ok(g["latest"].get("state") == "live", "live: /latest state is live (simulated source)", repr(g["latest"].get("state")))
        for name, e in (("latest", ex_latest), ("health", ex_health), ("history", ex_hist), ("summary", ex_sum)):
            if isinstance(e, dict):
                summarise(rp, "live: /%s" % name, conform(e, g[name]))
        h, hi, sm, lt = g["health"], g["history"], g["summary"], g["latest"]
        sem = []
        if h.get("mode") not in ("live", "simulated", "replay"):
            sem.append("health.mode %r is not live, simulated or replay" % h.get("mode"))
        if h.get("serial") not in ("connected", "searching", "none"):
            sem.append("health.serial %r is not connected, searching or none" % h.get("serial"))
        if lt.get("mode") != h.get("mode") or lt.get("fixture") != h.get("fixture"):
            sem.append("latest and health disagree on mode or fixture")
        if isinstance(hi.get("records"), list) and hi.get("count") != len(hi["records"]):
            sem.append("history.count %r but %d records" % (hi.get("count"), len(hi["records"])))
        if hi.get("minutes") != 30 or hi.get("step_s") != 10:
            sem.append("history does not echo minutes=30, step_s=10: %r, %r" % (hi.get("minutes"), hi.get("step_s")))
        if sm.get("minutes") != 60:
            sem.append("summary does not echo minutes=60: %r" % sm.get("minutes"))
        for k in ("from", "to"):
            for nm, o in (("history", hi), ("summary", sm)):
                if not (isinstance(o.get(k), str) and check_analysis.DATETIME.match(o[k])):
                    sem.append("%s.%s is not an ISO 8601 time: %r" % (nm, k, o.get(k)))
        ch = sm.get("channels") if isinstance(sm.get("channels"), dict) else {}
        for want in ("pm25_ugm3", "pm10_ugm3", "temp_c", "rh_pct", "tvoc_ugm3", "eco2_ppm", "ech2o_ugm3"):
            c = ch.get(want)
            if not (isinstance(c, dict) and all(k in c for k in ("group", "n", "min", "mean", "max"))):
                sem.append("summary.channels.%s missing or without group, n, min, mean, max" % want)
        groups = {k: v.get("group") for k, v in ch.items() if isinstance(v, dict)}
        if groups.get("eco2_ppm") != "estimated" or groups.get("ech2o_ugm3") != "estimated" or groups.get("tvoc_ugm3") != "indicative":
            sem.append("summary channel groups do not mark the estimates: %r" % groups)
        rp.ok(not sem, "live: values agree with what the document states (modes, echoes, counts, channel groups)", "; ".join(sem) + " | side that differs: the code")
        rbr = (sm.get("counts") or {}).get("rejected_by_reason") if isinstance(sm.get("counts"), dict) else None
        rp.ok(isinstance(rbr, dict) and "checksum" in rbr and "raw_checksum" in rbr,
              "summary.counts.rejected_by_reason: 'checksum' for a frame the device threw away, 'raw_checksum' for a line the bridge threw away (handoff section 5)",
              "bridge reports %r | side that differs: the code or the document's list of reasons" % rbr)
        cors_checks(rp, br.port)
        # ---- stale
        sensor.mode = "silent"
        time.sleep(7.5)
        g = grab("stale")
        lt = g["latest"]
        rp.ok(lt.get("state") == "stale" and isinstance(lt.get("record"), dict) and is_num(lt.get("age_ms")) and lt["age_ms"] > 6000,
              "stale: /latest state is stale, the record is kept and age_ms is above 6000", json.dumps({k: lt.get(k) for k in ("state", "age_ms")}))
        for name, e in (("latest", ex_latest), ("health", ex_health), ("history", ex_hist), ("summary", ex_sum)):
            if isinstance(e, dict):
                summarise(rp, "stale: /%s" % name, conform(e, g[name]))
        rp.ok(g["health"].get("state") == "stale", "stale: /health state is stale", repr(g["health"].get("state")))
    finally:
        br.stop()
        sensor.stop()
        tr.close()


# --------------------------------------------------------------------------- evidence files

def evidence_part(rp, ex, out):
    if not os.path.isdir(out):
        rp.skip("evidence files against the document", "no %s yet" % out)
        return
    ex_index, ex_an, ex_region = find(ex, "index.json"), find(ex, "analysis.json"), find(ex, "region.json")
    p = os.path.join(out, "index.json")
    if os.path.isfile(p) and isinstance(ex_index, dict):
        try:
            doc = report.load_json_strict(p)[0]
            summarise(rp, "index.json", conform(ex_index, doc), "the file (evidence-lab)")
        except Exception as exc:  # noqa: BLE001
            rp.fail("index.json parses", repr(exc))
    else:
        rp.skip("index.json against the document", "file or example missing")
    n = 0
    private_seen = False
    for name in sorted(os.listdir(out)):
        p = os.path.join(out, name, "analysis.json")
        if not os.path.isfile(p) or not isinstance(ex_an, dict):
            continue
        n += 1
        try:
            doc = report.load_json_strict(p)[0]
        except Exception as exc:  # noqa: BLE001
            rp.fail("%s/analysis.json parses" % name, repr(exc))
            continue
        want = json.loads(json.dumps(ex_an))
        public = isinstance(doc.get("plot"), dict) and isinstance(doc["plot"].get("location"), dict) and doc["plot"]["location"].get("public")
        if public is False:
            want["plot"]["location"] = {"public": False}       # no coordinates are expected, by the document's own rule
        summarise(rp, "%s/analysis.json" % name, conform(want, doc), "the file (evidence-lab)")
        if public is False:
            private_seen = True
            ck = check_analysis.Checker(rp, p, doc, open(p, "rb").read(), "%s/analysis.json" % name)
            ck.privacy(None)
            priv = [e for e in ck.errs if e.startswith("PRIVACY")]
            rp.ok(not priv, "%s/analysis.json: location.public is false and the file holds no coordinates" % name, " | ".join(priv[:8]) + " | side that differs: the file")
    if not n:
        rp.skip("analysis.json against the document", "no <plot>/analysis.json yet")
    elif not private_seen:
        rp.skip("a file with location.public false has no coordinates", "no non-public analysis exists yet (Village A and B need the private plot files)")
    p = os.path.join(out, "region", "region.json")
    if os.path.isfile(p) and isinstance(ex_region, dict):
        try:
            doc = report.load_json_strict(p)[0]
            summarise(rp, "region/region.json", conform(ex_region, doc), "the file (evidence-lab)")
        except Exception as exc:  # noqa: BLE001
            rp.fail("region/region.json parses", repr(exc))
    else:
        rp.skip("region/region.json against the document", "file not produced yet")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--doc", default=DOC)
    ap.add_argument("--bridge-dir", default=os.path.join(report.BUILD, "wt-station", "station", "bridge"))
    ap.add_argument("--evidence-out", default=os.path.join(report.BUILD, "wt-evidence", "evidence-lab", "out"))
    ap.add_argument("--only", choices=["bridge", "evidence"])
    a = ap.parse_args()
    rp = report.Report("handoff-" + (a.only or "all"))
    if not os.path.isfile(a.doc):
        rp.skip("handoff conformance", "document not found: %s" % a.doc)
        report.main_exit(rp.finish())
    with open(a.doc, encoding="utf-8") as fh:
        ex = examples(fh.read())
    rp.info("examples read from the document: %s" % ", ".join(str(k) for k in ex))
    try:
        if a.only in (None, "bridge"):
            bridge_part(rp, ex, os.path.abspath(a.bridge_dir))
        if a.only in (None, "evidence"):
            evidence_part(rp, ex, os.path.abspath(a.evidence_out))
    except Exception as exc:  # noqa: BLE001
        import traceback
        rp.fail("handoff check harness error", "%r %s" % (exc, traceback.format_exc()[-600:]))
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
