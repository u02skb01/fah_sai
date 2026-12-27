#!/usr/bin/env python3
"""Checks for what the dashboard developer gets instead of hardware:

1. the mock (`node tools/mock.js --http-port <n>`, also through `npm run mock`), run from a
   copy of the bridge package that has no node_modules: every documented route answers,
   mode is "replay", every record is fixture-marked;
2. `samples/api/*`: the captured responses have the keys the real server returns (both ways);
3. `tools/review_request.js`: refuses fixture data without --include-fixtures, marks it with.

  check_mock.py [--bridge-dir <station/bridge>]

Never uses port 8787, never touches station/data, never opens a serial device.
"""
import argparse
import glob
import http.client
import json
import os
import shutil
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, os.path.join(HERE, "..", "e2e"))
sys.path.insert(0, HERE)
import report               # noqa: E402
import simcore              # noqa: E402
import validate_telemetry   # noqa: E402
import bridge_e2e           # noqa: E402
import check_handoff        # noqa: E402
from bridge_e2e import wait_for, free_port, node20  # noqa: E402

ROUTES = ["/api/telemetry/latest", "/api/health", "/api/telemetry/history?minutes=10&step_s=10",
          "/api/telemetry/summary?minutes=10", "/api/devices"]
OPEN = ("/counters", "/counts/rejected_by_reason", "/flags", "/problems")


def get(port, path, timeout=4):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        c.request("GET", path, headers={"Origin": "http://localhost:5173"})
        r = c.getresponse()
        body = r.read().decode("utf-8", "replace")
        hdr = {k.lower(): v for k, v in r.getheaders()}
        try:
            return r.status, json.loads(body), hdr
        except ValueError:
            return r.status, body, hdr
    except OSError as exc:
        return 0, repr(exc), {}
    finally:
        c.close()


def records_in(obj):
    out = []
    if isinstance(obj, dict):
        if obj.get("schema") == "fahsai.telemetry/1":
            out.append(obj)
        for v in obj.values():
            out += records_in(v)
    elif isinstance(obj, list):
        for v in obj:
            out += records_in(v)
    return out


def modes_in(obj, path=""):
    out = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == "mode" and isinstance(v, str):
                out.append((path + "/mode", v))
            out += modes_in(v, path + "/" + k)
    elif isinstance(obj, list):
        for i, v in enumerate(obj[:50]):
            out += modes_in(v, "%s/%d" % (path, i))
    return out


def mock_part(rp, bridge_dir, work, ex):
    if not os.path.isfile(os.path.join(bridge_dir, "tools", "mock.js")):
        rp.skip("mock", "tools/mock.js does not exist")
        return
    copy = os.path.join(work, "bridge-copy-no-node_modules")
    shutil.copytree(bridge_dir, copy, ignore=shutil.ignore_patterns("node_modules", ".build", "data"))
    rp.ok(not os.path.exists(os.path.join(copy, "node_modules")), "mock: package copied without node_modules (%d files)" % sum(len(f) for _, _, f in os.walk(copy)))
    for how in ("node tools/mock.js", "npm run mock"):
        port = free_port()
        if how.startswith("node"):
            cmd = [node20(), "tools/mock.js", "--http-port", str(port), "--speed", "4"]
            env = None
        else:
            npm = os.path.join(os.path.dirname(node20()), "npm")
            if not os.path.exists(npm):
                rp.skip("mock through npm run mock", "npm not found next to node")
                continue
            cmd = [npm, "run", "mock", "--", "--http-port", str(port), "--speed", "4"]
            env = dict(os.environ, PATH=os.path.dirname(node20()) + os.pathsep + os.environ.get("PATH", ""))
        log = open(os.path.join(work, "mock-%s.log" % how.split()[0]), "ab")
        proc = subprocess.Popen(cmd, cwd=copy, stdout=log, stderr=subprocess.STDOUT, start_new_session=True, env=env)
        bridge_e2e._children.append(proc)
        T = "mock (%s --http-port %d): " % (how, port)
        try:
            up = wait_for(lambda: get(port, "/api/health", 1)[0] == 200, 10, 0.2)
            if not rp.ok(up, T + "starts with no installed package and answers", open(log.name, errors="replace").read()[-400:]):
                continue
            if how.startswith("npm"):
                st, h, _ = get(port, "/api/health")
                rp.ok(st == 200 and isinstance(h, dict) and h.get("mode") == "replay", T + "serves the API with mode replay", "%s %r" % (st, h.get("mode") if isinstance(h, dict) else h))
                continue
            time.sleep(2.5)
            sse = bridge_e2e.Sse(port)
            sse.start()
            got, errs, modes, recs = {}, [], [], []
            for path in ROUTES:
                st, body, hdr = get(port, path)
                got[path] = body
                if st != 200 or not isinstance(body, dict):
                    errs.append("%s -> %s" % (path, st))
                    continue
                if hdr.get("access-control-allow-origin") not in ("*", "http://localhost:5173"):
                    errs.append("%s: no CORS header" % path)
                modes += [(path.split("?")[0] + p, m) for p, m in modes_in(body)]
                recs += records_in(body)
            time.sleep(3.0)
            sse.stop()
            kinds = {}
            for _, e, o in sse.events:
                kinds[e] = kinds.get(e, 0) + 1
                if e == "reading":
                    recs += records_in(o)
                if e == "status":
                    modes += [("/stream status" + p, m) for p, m in modes_in(o)]
            rp.ok(not errs and kinds.get("status", 0) > 0 and kinds.get("reading", 0) > 0, T + "every documented route answers, the stream sends status and reading events",
                  "; ".join(errs) + " stream events %s %s" % (kinds, sse.error or ""))
            wrong = [(p, m) for p, m in modes if m != "replay"]
            rp.ok(modes and not wrong, T + "mode is \"replay\" in every answer (%d places)" % len(modes), str(wrong[:5]))
            bad = []
            for r in recs:
                e, _ = validate_telemetry.check_record(r, expect_fixture=True)
                bad += e
                label = r.get("site", {}).get("label", "").upper()
                if "SIMULATED" not in label and "REPLAY" not in label:
                    bad.append("site label does not say simulated or replay: %r" % r.get("site", {}).get("label"))
            rp.ok(recs and not bad, T + "every record (%d seen) is schema-valid, fixture: true, dev_fixture, and its site label says so" % len(recs), "; ".join(sorted(set(bad))[:4]))
            h = got.get("/api/health", {})
            lt = got.get("/api/telemetry/latest", {})
            rp.ok(isinstance(h, dict) and h.get("fixture") is True and h.get("serial") == "none" and isinstance(lt, dict) and lt.get("fixture") is True,
                  T + "health says fixture true and serial none; latest says fixture true", "health fixture %r serial %r, latest fixture %r" % (
                      h.get("fixture") if isinstance(h, dict) else None, h.get("serial") if isinstance(h, dict) else None, lt.get("fixture") if isinstance(lt, dict) else None))
            for name, needle, path in (("latest", "/api/telemetry/latest", ROUTES[0]), ("health", "/api/health", ROUTES[1]),
                                       ("history", "/api/telemetry/history", ROUTES[2]), ("summary", "/api/telemetry/summary", ROUTES[3])):
                e = check_handoff.find(ex, needle)
                if isinstance(e, dict) and isinstance(got.get(path), dict):
                    check_handoff.summarise(rp, "mock /%s against the handoff document" % name, check_handoff.conform(e, got[path]), "the mock (tools/replay.js)")
            rp.ok(not glob.glob(os.path.join(copy, "..", "data")) and not os.path.isdir(os.path.join(copy, "data")), T + "writes no data directory", "")
        finally:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            log.close()


def shape_diff(a, b, path=""):
    """Keys of a that b lacks or has with another JSON type. Lists: first element only."""
    out = []
    ta, tb = check_handoff.jtype(a), check_handoff.jtype(b)
    if ta == "null" or tb == "null":
        return out
    if ta != tb:
        return ["%s: %s against %s" % (path or "/", ta, tb)]
    if ta == "object":
        if path in OPEN or path.endswith(OPEN):
            return out
        for k, v in a.items():
            if k not in b:
                out.append("%s/%s" % (path, k))
            else:
                out += shape_diff(v, b[k], path + "/" + k)
    elif ta == "array" and a and b:
        out += shape_diff(a[0], b[0], path + "/0")
    return out


def samples_part(rp, bridge_dir, work):
    sdir = os.path.join(bridge_dir, "samples", "api")
    if not os.path.isdir(sdir):
        rp.skip("samples/api", "folder does not exist")
        return
    samples = {}
    for fn in sorted(os.listdir(sdir)):
        if fn.endswith(".json"):
            try:
                samples[fn] = json.load(open(os.path.join(sdir, fn)))
            except ValueError as exc:
                rp.fail("samples/api/%s parses" % fn, repr(exc))
    recs = [r for v in samples.values() for r in records_in(v)]
    bad = []
    for r in recs:
        e, _ = validate_telemetry.check_record(r, expect_fixture=True)
        bad += e
    notfix = [fn for fn, v in samples.items() if isinstance(v, dict) and "fixture" in v and v.get("fixture") is not True]
    live = [(fn, p, m) for fn, v in samples.items() for p, m in modes_in(v) if m == "live"]
    rp.ok(recs and not bad and not notfix and not live, "samples/api: every record (%d) is schema-valid and fixture-marked; no file says fixture false or mode live" % len(recs),
          "; ".join(sorted(set(bad))[:3]) + " %s %s" % (notfix, live[:3]))
    # the real server, in the same situations
    st_, dt = simcore.TcpTransport(), simcore.TcpTransport()
    sensor = simcore.SensorSim(st_, period=1.0, seed=51).start()
    display = simcore.DisplaySim(dt, seed=52).start()
    br = bridge_e2e.Bridge(bridge_dir, ["--tcp", st_.describe(), "--tcp", dt.describe()], os.path.join(work, "real"))
    real = {}
    try:
        if not rp.ok(br.wait_up(), "samples/api: real bridge starts for the comparison", br.log_text()[-300:]):
            return None
        time.sleep(1.5)
        real["latest-no_data.json"] = br.get("/api/telemetry/latest")[1]
        sensor.mode = "normal"
        time.sleep(5.0)
        sensor.send_bad_checksum()
        time.sleep(0.5)
        real["latest-live.json"] = br.get("/api/telemetry/latest")[1]
        real["health.json"] = br.get("/api/health")[1]
        real["history.json"] = br.get("/api/telemetry/history?minutes=5&step_s=10")[1]
        real["summary.json"] = br.get("/api/telemetry/summary?minutes=5")[1]
        real["devices.json"] = br.get("/api/devices")[1]
        sensor.mode = "silent"
        time.sleep(7.5)
        real["latest-stale.json"] = br.get("/api/telemetry/latest")[1]
        for fn, r in real.items():
            if fn not in samples:
                rp.fail("samples/api/%s exists" % fn, "the capture list names it, the file is missing")
                continue
            miss_in_real = shape_diff(samples[fn], r)
            miss_in_sample = shape_diff(r, samples[fn])
            rp.ok(not miss_in_real and not miss_in_sample, "samples/api/%s has the keys the real server returns, and no others" % fn,
                  "in the sample but not in the real answer: %s | in the real answer but not in the sample: %s" % (miss_in_real[:8], miss_in_sample[:8]))
            for k in ("state",):
                if isinstance(samples[fn], dict) and k in samples[fn] and fn.startswith("latest-"):
                    want = fn[len("latest-"):-len(".json")]
                    rp.ok(samples[fn][k] == want == r.get(k), "samples/api/%s: state is %s in the sample and in the real answer" % (fn, want), "sample %r real %r" % (samples[fn][k], r.get(k)))
        stream = os.path.join(sdir, "stream.txt")
        if os.path.isfile(stream):
            text = open(stream, errors="replace").read()
            names = set(x.split(":", 1)[1].strip() for x in text.splitlines() if x.startswith("event:"))
            rp.ok({"status", "reading"} <= names, "samples/api/stream.txt holds status and reading events", "events %s" % sorted(names))
        return br.data_dir
    finally:
        br.stop()
        sensor.stop()
        display.stop()
        st_.close()
        dt.close()


def review_part(rp, bridge_dir, work, data_dir):
    tool = os.path.join(bridge_dir, "tools", "review_request.js")
    if not os.path.isfile(tool):
        rp.skip("review_request", "tools/review_request.js does not exist")
        return
    if not data_dir or not glob.glob(os.path.join(data_dir, "*.ndjson")):
        rp.skip("review_request", "no QA data directory with simulated records to run it on")
        return

    def run(extra, out):
        cmd = [node20(), "tools/review_request.js", "--minutes", "10", "--reason", "QA check of the fixture rule", "--data-dir", data_dir, "--out", out] + extra
        p = subprocess.run(cmd, cwd=bridge_dir, capture_output=True, text=True, timeout=30)
        return p.returncode, (p.stdout + p.stderr)

    out1 = os.path.join(work, "review-refused")
    rc, text = run([], out1)
    wrote = os.path.isdir(out1) and os.listdir(out1)
    rp.ok(rc != 0 and not wrote and ("simulated" in text.lower() or "fixture" in text.lower()),
          "review_request refuses a window of simulated records without --include-fixtures and writes nothing", "exit %d, files %s, said: %s" % (rc, wrote, text.strip()[:200]))
    out2 = os.path.join(work, "review-allowed")
    rc, text = run(["--include-fixtures"], out2)
    files = sorted(os.listdir(out2)) if os.path.isdir(out2) else []
    req = [f for f in files if f.endswith(".json")]
    nd = [f for f in files if f.endswith(".ndjson")]
    ok = rc == 0 and len(req) == 1 and len(nd) == 1
    detail = "exit %d, files %s, said: %s" % (rc, files, text.strip()[:200])
    if ok:
        doc = json.load(open(os.path.join(out2, req[0])))
        reason = doc.get("reason") if isinstance(doc.get("reason"), str) else json.dumps(doc.get("reason"))
        lines = [json.loads(x) for x in open(os.path.join(out2, nd[0])) if x.strip()]
        ok = (doc.get("fixture") is True and str(reason).startswith("SIMULATED") and doc.get("kind") == "operator_request"
              and doc.get("trigger_rule") is None and lines and all(r.get("fixture") is True for r in lines))
        detail = "fixture %r, reason %r, kind %r, trigger_rule %r, %d records" % (doc.get("fixture"), str(reason)[:60], doc.get("kind"), doc.get("trigger_rule"), len(lines))
        txt = json.dumps(doc).lower()
        rp.ok("moves no money" in txt or "never moves money" in txt or "no money" in txt, "review_request: the request states that it moves no money", txt[:200], warn=True)
    rp.ok(ok, "review_request with --include-fixtures: request has fixture true, reason starts with SIMULATED, kind operator_request, no trigger rule, records all fixture", detail)
    empty = os.path.join(work, "empty-data")
    os.makedirs(empty, exist_ok=True)
    p = subprocess.run([node20(), "tools/review_request.js", "--minutes", "10", "--reason", "QA check", "--data-dir", empty, "--out", os.path.join(work, "review-empty")],
                       cwd=bridge_dir, capture_output=True, text=True, timeout=30)
    rp.ok(p.returncode != 0 and not os.path.isdir(os.path.join(work, "review-empty")), "review_request refuses when the window holds no record", "exit %d %s" % (p.returncode, (p.stdout + p.stderr).strip()[:160]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bridge-dir", default=os.path.join(report.BUILD, "wt-station", "station", "bridge"))
    a = ap.parse_args()
    rp = report.Report("mock-and-samples")
    bridge_dir = os.path.abspath(a.bridge_dir)
    if not os.path.isfile(os.path.join(bridge_dir, "src", "server.js")):
        rp.skip("mock and samples", "bridge not present")
        report.main_exit(rp.finish())
    work = os.path.join(report.OUT, "mock-%s" % time.strftime("%Y%m%d-%H%M%S"))
    os.makedirs(work, exist_ok=True)
    ex = {}
    if os.path.isfile(check_handoff.DOC):
        ex = check_handoff.examples(open(check_handoff.DOC, encoding="utf-8").read())
    try:
        mock_part(rp, bridge_dir, work, ex)
        data_dir = None
        if os.path.isdir(os.path.join(bridge_dir, "node_modules", "serialport")):
            data_dir = samples_part(rp, bridge_dir, work)
        else:
            rp.skip("samples/api against the real server", "the bridge's dependencies are not installed")
        review_part(rp, bridge_dir, work, data_dir)
    except Exception as exc:  # noqa: BLE001
        import traceback
        rp.fail("mock check harness error", "%r %s" % (exc, traceback.format_exc()[-800:]))
    bridge_e2e.cleanup()
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
