#!/usr/bin/env python3
"""End-to-end tests of the station bridge against the QA simulator.

  bridge_e2e.py [--transport pty|tcp|both] [--bridge-dir <station/bridge>] [--keep]

Starts `node src/server.js` with --port <pseudo-terminal> or --tcp <host:port>,
always with its own --http-port and --data-dir, and asserts over HTTP.
The bridge is never started in auto-discovery mode, so it must not open a real
/dev/cu.usbmodem* device; a tripwire (lsof) stops the run if it does.

Everything the simulator sends is artificial. The data directory used here is
qa/.out/e2e-*/data and holds simulated records only.
"""
import argparse
import atexit
import glob
import http.client
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, os.path.join(HERE, "..", "contract"))
import m702ref              # noqa: E402
import report               # noqa: E402
import simcore              # noqa: E402
import validate_telemetry   # noqa: E402

DEFAULT_BRIDGE = os.path.join(report.BUILD, "wt-station", "station", "bridge")
STALE_S = 6.0
PERIOD = 1.0
ACCEPTABLE = ("valid", "stuck", "negtemp", "warm", "range:", "frac_gt9")
_children = []


def cleanup():
    for p in _children:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
    time.sleep(0.3)
    for p in _children:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


atexit.register(cleanup)


def node20():
    out = subprocess.run(["bash", "-c", "source ~/.nvm/nvm.sh >/dev/null 2>&1 && nvm which 20"], capture_output=True, text=True)
    path = out.stdout.strip().splitlines()[-1] if out.stdout.strip() else ""
    return path if path and os.path.exists(path) else "node"


RESERVED_PORTS = {8787}     # the coordinator's live bridge: never used by QA


def free_port():
    while True:
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        p = s.getsockname()[1]
        s.close()
        if p not in RESERVED_PORTS:
            return p


class Bridge:
    def __init__(self, bridge_dir, link_args, workdir, no_display=False, data_dir=None):
        self.port = free_port()
        os.makedirs(workdir, exist_ok=True)
        self.data_dir = data_dir or os.path.join(workdir, "data")
        os.makedirs(self.data_dir, exist_ok=True)
        self.log_path = os.path.join(workdir, "bridge.log")
        self.args = link_args + ["--http-port", str(self.port), "--data-dir", self.data_dir] + (["--no-display"] if no_display else [])
        assert any(a in ("--port", "--tcp") for a in link_args), "the bridge is never started in auto-discovery mode"
        self.log = open(self.log_path, "ab")
        self.proc = subprocess.Popen([node20(), "src/server.js"] + self.args, cwd=bridge_dir, stdout=self.log,
                                     stderr=subprocess.STDOUT, start_new_session=True)
        _children.append(self.proc)

    def get(self, path, timeout=3.0):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            c.request("GET", path)
            r = c.getresponse()
            body = r.read().decode("utf-8", "replace")
            try:
                return r.status, json.loads(body)
            except ValueError:
                return r.status, body
        finally:
            c.close()

    def wait_up(self, seconds=10.0):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self.proc.poll() is not None:
                return False
            try:
                st, _ = self.get("/api/health", timeout=1.0)
                if st == 200:
                    return True
            except OSError:
                pass
            time.sleep(0.15)
        return False

    def alive(self):
        return self.proc.poll() is None

    def real_ports_open(self):
        """Tripwire: names of real serial devices this bridge process holds open."""
        try:
            out = subprocess.run(["lsof", "-a", "-p", str(self.proc.pid), "-Fn"], capture_output=True, text=True, timeout=10).stdout
        except (OSError, subprocess.TimeoutExpired):
            return []
        return [line[1:] for line in out.splitlines() if line.startswith("n/dev/cu.") or line.startswith("n/dev/tty.usb")]

    def log_text(self):
        self.log.flush()
        with open(self.log_path, "r", errors="replace") as fh:
            return fh.read()

    def stop(self):
        if self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(self.proc.pid, signal.SIGKILL)
        self.log.close()


class Sse(threading.Thread):
    """Collects server-sent events from /api/telemetry/stream."""

    def __init__(self, port):
        super().__init__(daemon=True)
        self.port = port
        self.events = []        # (mono, event, data)
        self.error = None
        self._stop = False

    def run(self):
        try:
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=120)
            c.request("GET", "/api/telemetry/stream", headers={"Accept": "text/event-stream"})
            r = c.getresponse()
            self.status = r.status
            self.ctype = r.getheader("Content-Type", "")
            ev, data = "message", []
            while not self._stop:
                line = r.fp.readline()
                if not line:
                    break
                line = line.decode("utf-8", "replace").rstrip("\r\n")
                if line == "":
                    if data:
                        try:
                            obj = json.loads("\n".join(data))
                        except ValueError:
                            obj = "\n".join(data)
                        self.events.append((time.monotonic(), ev, obj))
                    ev, data = "message", []
                elif line.startswith("event:"):
                    ev = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())
        except Exception as exc:  # noqa: BLE001
            if not self._stop:
                self.error = repr(exc)

    def stop(self):
        self._stop = True


def make_transport(kind):
    return simcore.PtyTransport() if kind == "pty" else simcore.TcpTransport()


def link_args(kind, *transports):
    out = []
    for t in transports:
        out += ["--port", t.path] if kind == "pty" else ["--tcp", t.describe()]
    return out


def sent_index(sensor):
    return {(e["boot"], e["seq"]): e for e in sensor.sent}


def acceptable(kind):
    return kind.startswith(ACCEPTABLE)


def audit_record(rec, idx):
    """Errors for one served record: schema, fixture marking, and that it is exactly a line the
    simulator sent as an honest reading (nothing synthesised, nothing altered)."""
    errs, _ = validate_telemetry.check_record(rec, expect_fixture=True)
    if errs:
        return errs
    key = (rec["source"]["boot"], rec["seq"])
    e = idx.get(key)
    if e is None:
        return ["served record boot=%s seq=%s was never sent by the simulator (synthetic?)" % key]
    if not acceptable(e["kind"]):
        return ["served a line that must be rejected: kind=%s boot=%s seq=%s" % (e["kind"], key[0], key[1])]
    if rec["raw"] != e["raw"]:
        return ["served raw differs from the sent raw for boot=%s seq=%s" % key]
    if rec["up_ms"] != e["up_ms"]:
        return ["served up_ms %r differs from sent %r" % (rec["up_ms"], e["up_ms"])]
    try:
        ts = time_from_iso(rec["host_ts"])
        if not -1.0 <= ts - e["wall"] <= 3.0:
            return ["host_ts is %.1f s away from when the line was sent (the laptop stamps receipt time)" % (ts - e["wall"])]
    except ValueError:
        return ["host_ts unparseable"]
    return []


def time_from_iso(s):
    import datetime
    return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def wait_for(fn, seconds, step=0.1):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return fn()


VALUE_KEYS = ("pm25", "pm10", "tc", "rh")


def run_main_sequence(rp, kind, bridge_dir, workdir):
    T = "[%s] " % kind
    st, dt = make_transport(kind), make_transport(kind)
    sensor = simcore.SensorSim(st, period=PERIOD, seed=11, hello_every=30.0).start()
    display = simcore.DisplaySim(dt, seed=12, hello_every=30.0, log_path=os.path.join(workdir, "display-capture.jsonl")).start()
    real_data = os.path.join(bridge_dir, "..", "data")
    br = Bridge(bridge_dir, link_args(kind, st, dt), workdir)
    sse = None
    try:
        if not rp.ok(br.wait_up(), T + "bridge starts and answers /api/health", "bridge log: " + br.log_text()[-600:]):
            return
        time.sleep(1.0)
        opened = br.real_ports_open()
        if opened:
            rp.fail(T + "TRIPWIRE: bridge opened a real serial device while forced to a test transport", ", ".join(opened))
            return
        rp.add("PASS", T + "bridge holds no real /dev/cu.* device open (lsof)")
        sse = Sse(br.port)
        sse.start()

        # ---- A. nothing received yet
        wait_for(lambda: sensor.queries > 0 and display.queries > 0, 5)
        rp.ok(sensor.queries > 0 and display.queries > 0, T + "bridge sends '?' to each device", "sensor %d, display %d" % (sensor.queries, display.queries))
        time.sleep(1.5)
        _, lt = br.get("/api/telemetry/latest")
        rp.ok(isinstance(lt, dict) and lt.get("state") == "no_data" and lt.get("record") is None,
              T + "before any reading: latest is no_data with a null record", json.dumps(lt)[:300])
        _, h = br.get("/api/health")
        rp.ok(isinstance(h, dict) and h.get("mode") != "live", T + "health.mode is not 'live' once a simulator has said hello", "mode=%r" % (h.get("mode") if isinstance(h, dict) else h))
        wait_for(lambda: len(display.d_lines) >= 2, 5)
        dl = [d for d in display.d_lines]
        rp.ok(len(dl) >= 2, T + "display simulator receives D lines before any reading", "%d lines" % len(dl))
        bad = [t for _, _, o, t in dl if not isinstance(o, dict) or o.get("state") != "no_data" or any(k in o for k in VALUE_KEYS)]
        rp.ok(dl and not bad, T + "D lines with no data: state no_data and no value keys", "; ".join(bad[:3]))

        # ---- B. normal traffic
        t_start = time.monotonic()
        sensor.mode = "normal"
        got = wait_for(lambda: br.get("/api/telemetry/latest")[1].get("state") == "live", 6, 0.1)
        rp.ok(got, T + "live within a few seconds of the first frame", "still %r after 6 s" % br.get("/api/telemetry/latest")[1].get("state"))
        rp.info(T + "time from first frame to state live: %.1f s" % (time.monotonic() - t_start))
        errs = []
        ages = []
        end = time.monotonic() + 5
        while time.monotonic() < end:
            _, lt = br.get("/api/telemetry/latest")
            if lt.get("record"):
                errs += audit_record(lt["record"], sent_index(sensor))
                ages.append(lt.get("age_ms"))
                if lt.get("state") != "live":
                    errs.append("state %r while frames arrive every second" % lt.get("state"))
            time.sleep(0.25)
        rp.ok(not errs, T + "latest: every record is schema-valid, fixture-marked and exactly a line that was sent", "; ".join(sorted(set(errs))[:4]))
        rp.ok(ages and all(isinstance(a, (int, float)) and 0 <= a < 2500 for a in ages), T + "latest.age_ms is small while live", repr(ages[:8]))
        _, h = br.get("/api/health")
        hk = [k for k in ("ok", "mode", "serial", "port", "last_frame_age_ms", "counters") if k not in h]
        rp.ok(not hk, T + "health has the documented keys", "missing %s" % hk)
        rp.ok(h.get("mode") != "live", T + "health.mode is not 'live' while the source is the simulator", "mode=%r" % h.get("mode"))
        rp.ok(h.get("mode") in ("simulated", "replay"), T + "health.mode is a documented non-live value (simulated or replay, per the dashboard handoff)", "mode=%r" % h.get("mode"))
        rp.ok(h.get("serial") == "connected", T + "health.serial is connected", repr(h.get("serial")))
        d_live = [(m, o) for m, _, o, _ in display.d_lines if isinstance(o, dict) and o.get("state") == "live"]
        idx = sent_index(sensor)
        derr = []
        for _, o in d_live:
            e = idx.get((sensor.boot, o.get("seq")))
            if o.get("fixture") is not True:
                derr.append("D line without fixture:true: %s" % json.dumps(o))
            if e is None or not acceptable(e["kind"]):
                derr.append("D line seq %r is not a sent reading" % o.get("seq"))
            elif (o.get("pm25"), o.get("pm10"), m702ref.to10(o.get("tc")), m702ref.to10(o.get("rh"))) != (
                    e["vals"]["pm25"], e["vals"]["pm10"], e["vals"]["tc10"], e["vals"]["rh10"]):
                derr.append("D line values differ from the sent reading seq %r" % o.get("seq"))
            if o.get("src") != sensor.board:
                derr.append("D line src %r, expected %r" % (o.get("src"), sensor.board))
            if not isinstance(o.get("age_ms"), (int, float)) or o["age_ms"] > STALE_S * 1000:
                derr.append("D line state live with age_ms %r" % o.get("age_ms"))
        rp.ok(len(d_live) >= 3 and not derr, T + "display gets live D lines: fixture:true, real values, src, age", "%d live lines; %s" % (len(d_live), "; ".join(sorted(set(derr))[:3])))
        recent = display.d_lines[-8:]
        gaps = [b[0] - a[0] for a, b in zip(recent, recent[1:])]
        rp.ok(len(gaps) >= 3 and 0.6 <= sorted(gaps)[len(gaps) // 2] <= 1.6, T + "D lines arrive about once a second", "intervals %s" % ["%.2f" % g for g in gaps])
        rp.ok(not sensor.d_lines, T + "the sensor source (display:false) receives no D lines", "%d received" % len(sensor.d_lines))

        # ---- C. lines that must be rejected
        sensor.mode = "silent"
        time.sleep(0.3)
        _, h0 = br.get("/api/health")
        served_bad = []
        sensor.send_valid()
        time.sleep(0.3)

        def probe(obj, what):
            time.sleep(0.25)
            _, lt = br.get("/api/telemetry/latest")
            r = lt.get("record") or {}
            if r.get("seq") == obj["seq"] and r.get("source", {}).get("boot") == obj["boot"]:
                served_bad.append(what)

        for _ in range(3):
            probe(sensor.send_bad_checksum(), "bad checksum")
        rp.ok(not served_bad, T + "bad-checksum frames are never served", str(served_bad))
        n0 = len(served_bad)
        for _ in range(3):
            probe(sensor.send_bad_checksum(off80=True), "checksum off by 0x80")
        rp.ok(len(served_bad) == n0, T + "off-by-0x80 checksum frames are never served", str(served_bad[n0:]))
        n0 = len(served_bad)
        for f, d in (("pm25", 7), ("pm10", -3), ("tc10", 0.1), ("rh10", -0.1), ("tvoc", 1), ("eco2", 1), ("ech2o", 1)):
            probe(sensor.send_mismatch(f, d), "mismatch in " + f)
        rp.ok(len(served_bad) == n0, T + "readings whose fields disagree with the raw frame are never served (each field)", str(served_bad[n0:]))
        sensor.send_valid()
        time.sleep(0.4)
        _, h1 = br.get("/api/health")

        def total_rejected(h):
            c = h.get("counters", {}) if isinstance(h, dict) else {}
            return sum(v for k, v in c.items() if isinstance(v, (int, float)) and "reject" in k)

        rp.ok(total_rejected(h1) - total_rejected(h0) >= 13, T + "rejected lines are counted in health.counters",
              "rejected counters rose by %s for 13 bad lines" % (total_rejected(h1) - total_rejected(h0)), warn=True)

        # ---- D. garbage, oversize lines, fragments
        n_before = len(sensor.sent)
        sensor.send_raw(b"A" * (20000 if kind == "pty" else 200000) + b"\n")
        sensor.send_raw(bytes(range(256)) * 4 + b"\n")
        sensor.garbage = True
        sensor.mode = "normal"
        time.sleep(4.2)
        sensor.garbage = False
        sensor.split = True
        time.sleep(4.2)
        sensor.split = False
        time.sleep(0.5)
        rp.ok(br.alive(), T + "bridge survives garbage, binary noise and a very long line", br.log_text()[-400:])
        gs_sent = [e for e in sensor.sent[n_before:] if e["kind"] == "valid"]

        # ---- E. silence
        sensor.mode = "silent"
        time.sleep(0.2)
        last = [e for e in sensor.sent if acceptable(e["kind"])][-1]
        t_last = last["mono"]
        n_d_before = len(display.d_lines)
        samples = []
        while time.monotonic() - t_last < 9.5:
            _, lt = br.get("/api/telemetry/latest")
            samples.append((time.monotonic() - t_last, lt))
            time.sleep(0.25)
        early = [s for s in samples if s[0] < STALE_S - 0.7 and s[1].get("state") != "live"]
        late = [s for s in samples if s[0] > STALE_S + 0.7 and s[1].get("state") != "stale"]
        rp.ok(not early, T + "silence: still live before 6 s have passed", "state %r at %.1f s" % (early[0][1].get("state"), early[0][0]) if early else "")
        rp.ok(not late, T + "silence: stale within 6 s", "state %r at %.1f s" % (late[0][1].get("state"), late[0][0]) if late else "")
        ident = {(s[1].get("record") or {}).get("seq") for s in samples} | {(s[1].get("record") or {}).get("host_ts") for s in samples}
        same = all((s[1].get("record") or {}).get("seq") == last["seq"] and (s[1].get("record") or {}).get("raw") == last["raw"] for s in samples)
        rp.ok(same and len(ident) == 2, T + "silence: the record stays the last real one, never a synthetic or re-stamped record", "seqs/timestamps seen: %s" % sorted(map(str, ident))[:6])
        agesok = all(isinstance(s[1].get("age_ms"), (int, float)) and abs(s[1]["age_ms"] / 1000.0 - s[0]) < 1.0 for s in samples)
        rp.ok(agesok, T + "silence: age_ms tracks the real age of the last record", str([(round(s[0], 1), s[1].get("age_ms")) for s in samples[::8]]))
        d_sil = [(m - t_last, o) for m, _, o, _ in display.d_lines[n_d_before:] if isinstance(o, dict)]
        d_stale = [o for t, o in d_sil if o.get("state") == "stale"]
        derr = []
        for t, o in d_sil:
            if t > STALE_S + 1.2 and o.get("state") != "stale":
                derr.append("state %r at %.1f s of silence" % (o.get("state"), t))
            if o.get("state") == "live" and t > STALE_S + 1.2:
                derr.append("shown as live %.1f s after the last frame" % t)
            if o.get("fixture") is not True:
                derr.append("no fixture:true")
            if o.get("seq") != last["seq"] or (o.get("pm25"), o.get("pm10"), m702ref.to10(o.get("tc", 0)), m702ref.to10(o.get("rh", 0))) != (
                    last["vals"]["pm25"], last["vals"]["pm10"], last["vals"]["tc10"], last["vals"]["rh10"]):
                derr.append("values are not the last real ones")
            if o.get("state") == "stale" and not (isinstance(o.get("age_ms"), (int, float)) and o["age_ms"] >= STALE_S * 1000 - 300):
                derr.append("stale with age_ms %r" % o.get("age_ms"))
        rp.ok(d_stale and not derr, T + "display: D lines turn stale, keep the last real values and say how old", "%d stale lines; %s" % (len(d_stale), "; ".join(sorted(set(derr))[:3])))
        _, h = br.get("/api/health")
        rp.ok(isinstance(h.get("last_frame_age_ms"), (int, float)) and h["last_frame_age_ms"] >= 6000, T + "health.last_frame_age_ms grows during silence", repr(h.get("last_frame_age_ms")))
        t_sil_start_wall, t_sil_end_wall = last["wall"], time.time()

        # ---- F. resume, no restart
        sensor.mode = "normal"
        t0 = time.monotonic()
        got = wait_for(lambda: br.get("/api/telemetry/latest")[1].get("state") == "live", 4, 0.1)
        rp.ok(got, T + "live again after the silence without restarting anything", "not live after 4 s")
        first_after = next((e for e in sensor.sent if e["mono"] > t0 - 0.05 and acceptable(e["kind"])), None)
        time.sleep(2.5)

        # ---- G. board reset
        old_boot = sensor.boot
        sensor.reset()
        got = wait_for(lambda: (br.get("/api/telemetry/latest")[1].get("record") or {}).get("source", {}).get("boot") == sensor.boot, 5, 0.1)
        _, lt = br.get("/api/telemetry/latest")
        rp.ok(got and lt.get("state") == "live", T + "reset (new boot id, seq restarts, hello sent): new records served", "latest boot %r, sim boot %r (old %r), state %r" % (
            (lt.get("record") or {}).get("source", {}).get("boot"), sensor.boot, old_boot, lt.get("state")))
        time.sleep(1.5)
        # reset where the hello is lost: the bridge has to ask
        old_boot = sensor.boot
        t_lost_hello = time.monotonic()
        sensor.boot = simcore.new_boot(sensor.rng)
        lost_hello_boot = sensor.boot
        sensor.seq = 0
        sensor.t0 = time.monotonic()
        wait_for(lambda: sensor._last_hello > t_lost_hello, 8, 0.05)
        t_hello_again = sensor._last_hello if sensor._last_hello > t_lost_hello else time.monotonic()
        got = wait_for(lambda: (br.get("/api/telemetry/latest")[1].get("record") or {}).get("source", {}).get("boot") == sensor.boot, 8, 0.1)
        rp.ok(got, T + "reset with the hello lost: bridge asks again and recovers within 8 s", "latest still from boot %r" % old_boot)
        time.sleep(1.2)

        # ---- H. out-of-range values
        sensor.mode = "silent"
        time.sleep(0.3)
        rng_err, voc_err, rng_info = [], [], []
        for which, measured in (("pm25", True), ("pm10", True), ("rh", True), ("hot", True), ("cold", True), ("tvoc", False), ("eco2", False), ("ech2o", False)):
            o = sensor.send_range(which)
            time.sleep(0.3)
            _, lt = br.get("/api/telemetry/latest")
            r = lt.get("record") or {}
            served = r.get("seq") == o["seq"] and r.get("source", {}).get("boot") == o["boot"]
            q = r.get("quality", {}) if served else {}
            rng_info.append("%s: %s" % (which, "served %s ok %s" % (q.get("flags"), q.get("ok")) if served else "not served"))
            if measured:
                if served and not ("range" in q.get("flags", []) and q.get("ok") is False):
                    rng_err.append("%s out of range served with flags %s ok %s" % (which, q.get("flags"), q.get("ok")))
            else:
                if not served or "voc_range" not in q.get("flags", []) or "range" in q.get("flags", []) or q.get("ok") is not True:
                    voc_err.append("%s out of range: %s" % (which, "served with flags %s ok %s" % (q.get("flags"), q.get("ok")) if served else "not served"))
        rp.ok(not rng_err, T + "out-of-range PM, humidity and temperature are rejected or flagged range with ok false", "; ".join(rng_err))
        rp.ok(not voc_err, T + "out-of-range TVOC, eCO2, eCH2O (after warm-up) are served with voc_range and ok stays true", "; ".join(voc_err))
        rp.info(T + "range handling: " + "; ".join(rng_info))
        # a fraction byte above 9 is read as 9 on both sides
        _, hf0 = br.get("/api/health")
        o = sensor.send_frac_gt9(as_firmware=True)
        time.sleep(0.35)
        _, lt = br.get("/api/telemetry/latest")
        r = lt.get("record") or {}
        _, hf1 = br.get("/api/health")
        rp.ok(r.get("seq") == o["seq"] and m702ref.to10(r.get("measured", {}).get("temp_c", 0)) % 10 == 9 and m702ref.to10(r.get("measured", {}).get("rh_pct", 0)) % 10 == 9,
              T + "fraction bytes 45 and 99 with the fields the firmware sends (.9): served, values end in .9", "seq %r want %r measured %s" % (r.get("seq"), o["seq"], json.dumps(r.get("measured"))))
        rp.ok(hf1.get("counters", {}).get("frac_gt9", 0) == hf0.get("counters", {}).get("frac_gt9", 0) + 1, T + "health counter frac_gt9 rises by one",
              "%r -> %r" % (hf0.get("counters", {}).get("frac_gt9"), hf1.get("counters", {}).get("frac_gt9")))
        o = sensor.send_frac_gt9(as_firmware=False)
        time.sleep(0.35)
        _, lt = br.get("/api/telemetry/latest")
        r = lt.get("record") or {}
        rp.ok(r.get("seq") != o["seq"], T + "the same frame with fields that claim the unclamped value is rejected", "served seq %r" % r.get("seq"))
        o = sensor.send_valid()
        time.sleep(0.35)
        _, lt = br.get("/api/telemetry/latest")
        r = lt.get("record") or {}
        rp.ok(r.get("seq") == o["seq"] and r.get("quality", {}).get("ok") is True and "range" not in r.get("quality", {}).get("flags", []),
              T + "an in-range frame right after is served with ok true", json.dumps(r.get("quality")) + " seq %r want %r" % (r.get("seq"), o["seq"]))

        # ---- I. negative temperature (bit 7 of the temperature integer byte)
        neg_err = []
        for tc10 in (-273, -5, -50, -99):
            v = sensor.ramp()
            v["tc10"] = tc10
            o = sensor.send_valid(vals=v, kind="negtemp")
            time.sleep(0.3)
            _, lt = br.get("/api/telemetry/latest")
            r = lt.get("record") or {}
            if r.get("seq") != o["seq"]:
                neg_err.append("%.1f C not served" % (tc10 / 10.0))
            elif m702ref.to10(r["measured"]["temp_c"]) != tc10:
                neg_err.append("%.1f C served as %r" % (tc10 / 10.0, r["measured"]["temp_c"]))
            elif tc10 >= -100 and (r["quality"]["ok"] is not True or "range" in r["quality"]["flags"]):
                neg_err.append("%.1f C flagged %s although inside every documented range" % (tc10 / 10.0, r["quality"]["flags"]))
        rp.ok(not neg_err, T + "negative temperatures are decoded with the sign flag (-27.3, -0.5, -5.0, -9.9)", "; ".join(neg_err))

        # ---- J. warm-up flag must not make ok false
        o = sensor.send_valid(warm=True, kind="warm")
        time.sleep(0.35)
        _, lt = br.get("/api/telemetry/latest")
        r = lt.get("record") or {}
        q = r.get("quality", {})
        rp.ok(r.get("seq") == o["seq"] and "warmup" in q.get("flags", []) and q.get("ok") is True,
              T + "warm:true gives the warmup flag and quality.ok stays true", "seq %r want %r quality %s" % (r.get("seq"), o["seq"], json.dumps(q)))

        # ---- K. the same line replayed byte for byte
        sensor.resend_last()
        time.sleep(0.3)
        dup_seq = (o["boot"], o["seq"])

        # ---- L. stuck values
        for _ in range(70):
            sensor.send_valid(vals=sensor.ramp(7), kind="stuck", advance=False)
            time.sleep(0.04)
        time.sleep(0.4)
        _, lt = br.get("/api/telemetry/latest")
        q = (lt.get("record") or {}).get("quality", {})
        rp.ok("stuck" in q.get("flags", []) and q.get("ok") is False, T + "70 identical frames: flagged stuck, ok false", json.dumps(q))
        o = sensor.send_valid()
        time.sleep(0.35)
        _, lt = br.get("/api/telemetry/latest")
        q = (lt.get("record") or {}).get("quality", {})
        rp.ok("stuck" not in q.get("flags", []), T + "stuck clears when the values change again", json.dumps(q), warn=True)
        sensor.mode = "normal"
        time.sleep(2.2)

        # ---- L2. the bridge process is suspended for 7.5 s (laptop sleep, debugger). Lines that
        # pile up meanwhile cannot be time-stamped honestly and must not become records.
        _, hp0 = br.get("/api/health")
        t_stop = time.monotonic()
        os.kill(br.proc.pid, signal.SIGSTOP)        # our own child, by process id
        time.sleep(7.5)
        os.kill(br.proc.pid, signal.SIGCONT)
        t_cont = time.monotonic()
        got = wait_for(lambda: br.get("/api/telemetry/latest")[1].get("state") == "live", 5, 0.1)
        t_live = time.monotonic()
        time.sleep(1.5)
        _, hp1 = br.get("/api/health")
        rej0 = hp0.get("counters", {}).get("rejected", {}).get("untimed_after_pause", 0)
        rej1 = hp1.get("counters", {}).get("rejected", {}).get("untimed_after_pause", 0)
        rp.ok(got, T + "after a 7.5 s suspension of the bridge it is live again within 5 s", "still %r" % br.get("/api/telemetry/latest")[1].get("state"))
        rp.info(T + "suspension: %d line(s) rejected as untimed_after_pause, live again %.1f s after resuming" % (rej1 - rej0, t_live - t_cont))
        sensor.mode = "silent"
        time.sleep(0.6)

        # ---- M. whole-session audits
        idx = sent_index(sensor)
        # the log on disk is the full list of what the bridge accepted
        files = sorted(glob.glob(os.path.join(br.data_dir, "**", "*"), recursive=True))
        files = [f for f in files if os.path.isfile(f)]
        logged, lerr = [], []
        for f in files:
            with open(f, errors="replace") as fh:
                for n, line in enumerate(fh, 1):
                    if not line.strip():
                        continue
                    try:
                        rec = json.loads(line)
                    except ValueError:
                        lerr.append("%s:%d is not JSON" % (os.path.basename(f), n))
                        continue
                    logged.append(rec)
                    for e in audit_record(rec, idx):
                        lerr.append("%s:%d %s" % (os.path.basename(f), n, e))
        rp.ok(logged and not lerr, T + "log on disk: every line schema-valid, fixture:true, dev_fixture, and exactly a line that was sent",
              "%d lines in %s; %s" % (len(logged), [os.path.basename(f) for f in files], "; ".join(sorted(set(lerr))[:4])))
        keys = [(r.get("source", {}).get("boot"), r.get("seq")) for r in logged]
        rp.ok(keys.count(dup_seq) <= 1, T + "a line replayed byte for byte is not recorded twice", "%d copies" % keys.count(dup_seq), warn=True)
        # Readings sent after an unannounced reset and before the bridge has asked who is there
        # cannot be accepted (no hello for that boot yet); they are counted separately.
        unknown_boot = [(e["boot"], e["seq"]) for e in sensor.sent
                        if e["boot"] == lost_hello_boot and e["mono"] <= t_hello_again + 0.05]
        # Lines sent while the bridge was suspended, and in the second after, are refused by design.
        paused = [(e["boot"], e["seq"]) for e in sensor.sent if t_stop - 0.2 <= e["mono"] <= t_cont + 1.3]
        paused_logged = [k for k in paused if k in set(keys)]
        in_pause = [(e["boot"], e["seq"]) for e in sensor.sent if t_stop + 0.5 <= e["mono"] <= t_cont - 0.5 and (e["boot"], e["seq"]) in set(keys)]
        rp.ok(not in_pause, T + "no line sent while the bridge was suspended became a record (it could only carry a wrong time)", "%d became records: %s" % (len(in_pause), in_pause[:4]))
        want = [(e["boot"], e["seq"]) for e in sensor.sent if e["kind"] in ("valid", "negtemp", "warm", "stuck", "frac_gt9")
                and (e["boot"], e["seq"]) not in unknown_boot and (e["boot"], e["seq"]) not in paused]
        lost = [k for k in want if k not in set(keys)]
        rp.info(T + "reset with lost hello: %d reading(s) arrived before the bridge knew the new boot (%.1f s), %d of them dropped" % (
            len(unknown_boot), t_hello_again - t_lost_hello, len([k for k in unknown_boot if k not in set(keys)])))
        rp.ok(not lost, T + "no honest reading was lost (%d sent)" % len(want), "%d lost, first %s" % (len(lost), lost[:5]))
        gs_lost = [(e["boot"], e["seq"]) for e in gs_sent if (e["boot"], e["seq"]) not in set(keys)]
        rp.ok(not gs_lost, T + "readings between garbage, and readings delivered in fragments, all arrive (%d)" % len(gs_sent), "%d lost" % len(gs_lost))
        gb = [r for r in logged if (r["source"]["boot"], r["seq"]) == ((first_after or {}).get("boot"), (first_after or {}).get("seq"))]
        rp.ok(gb and "gap_before" in gb[0]["quality"]["flags"] and gb[0]["quality"]["ok"] is True,
              T + "first record after the silence carries gap_before (and stays ok)", json.dumps(gb[0]["quality"]) if gb else "record not found")
        nogap = [r for r in logged if "gap_before" in r["quality"]["flags"]]
        rp.info(T + "%d of %d logged records carry gap_before" % (len(nogap), len(logged)))
        # The real log (the coordinator's live bridge may be writing it) must hold nothing of this run.
        mine = {e["boot"] for e in sensor.sent} | {simcore.SIM_FW}
        hits = 0
        for f in glob.glob(os.path.join(real_data, "*.ndjson")):
            with open(f, errors="replace") as fh:
                for line in fh:
                    if any(m in line for m in mine):
                        hits += 1
        rp.ok(hits == 0, T + "nothing of this simulated run is in the real station/data log (read-only scan)", "%d line(s) carry a QA boot id or the QA fw name" % hits)

        # history
        for step in (1, 10):
            st_, hist = br.get("/api/telemetry/history?minutes=10&step_s=%d" % step)
            recs = hist.get("records") if isinstance(hist, dict) else None
            if not rp.ok(st_ == 200 and isinstance(recs, list) and recs, T + "history?step_s=%d returns {records: [...]}" % step, repr(hist)[:200]):
                continue
            by_key = {(r["source"]["boot"], r["seq"]): r for r in logged}
            herr = []
            for r in recs:
                k = (r.get("source", {}).get("boot"), r.get("seq"))
                if k not in by_key:
                    herr.append("history record boot=%s seq=%s is not in the log (synthetic?)" % k)
                elif by_key[k] != r:
                    herr.append("history record boot=%s seq=%s differs from the logged record" % k)
            ts = [time_from_iso(r["host_ts"]) for r in recs if isinstance(r.get("host_ts"), str)]
            if ts != sorted(ts):
                herr.append("records are not in time order")
            inside = [t for t in ts if t_sil_start_wall + 0.5 < t < t_sil_end_wall - 0.5]
            if inside:
                herr.append("%d record(s) inside the silent window: a gap was filled" % len(inside))
            span = (max(ts) - min(ts)) if ts else 0
            if len(recs) > span / step + 2:
                herr.append("%d records for a %.0f s span at step %d s" % (len(recs), span, step))
            biggest = max((b - a for a, b in zip(ts, ts[1:])), default=0)
            if biggest < (t_sil_end_wall - t_sil_start_wall) - 1.5:
                herr.append("largest spacing %.1f s, but the silence lasted %.1f s" % (biggest, t_sil_end_wall - t_sil_start_wall))
            rp.ok(not herr, T + "history?step_s=%d: only real records, in order, gaps left as gaps" % step, "; ".join(sorted(set(herr))[:4]))

        # summary
        st_, sm = br.get("/api/telemetry/summary?minutes=10")
        ok_shape = st_ == 200 and isinstance(sm, dict)
        serr = []
        if ok_shape:
            for ptr, v in report.walk(sm):
                if isinstance(v, dict) and all(k in v for k in ("min", "mean", "max")) and all(report.is_num(v[k]) for k in ("min", "mean", "max")):
                    if not v["min"] - 1e-9 <= v["mean"] <= v["max"] + 1e-9:
                        serr.append("%s: min <= mean <= max does not hold" % ptr)
                if isinstance(v, float) and v != v:
                    serr.append("%s: NaN" % ptr)
            flat = json.dumps(sm)
            for word in ("min", "mean", "max", "valid", "rejected", "gap"):
                if word not in flat:
                    serr.append("no %r in the summary" % word)
            pm = [(p, v) for p, v in report.walk(sm) if isinstance(v, dict) and "pm25" in p and "max" in v]
            okr = [r for r in logged if r["quality"]["ok"]]
            if pm and okr and report.is_num(pm[0][1].get("max")):
                all_max = max(r["measured"]["pm25_ugm3"] for r in logged)
                ok_max = max(r["measured"]["pm25_ugm3"] for r in okr)
                rp.info(T + "summary pm25 max = %r (max over ok records %r, over all records %r)" % (pm[0][1]["max"], ok_max, all_max))
                if pm[0][1]["max"] not in (all_max, ok_max):
                    serr.append("pm25 max %r matches neither the ok records (%r) nor all records (%r)" % (pm[0][1]["max"], ok_max, all_max))
            clean_voc = [r for r in logged if r["quality"]["ok"] and "warmup" not in r["quality"]["flags"] and "voc_range" not in r["quality"]["flags"]]
            tv = (sm.get("channels") or {}).get("tvoc_ugm3") if isinstance(sm.get("channels"), dict) else None
            if not isinstance(sm.get("voc_stats_over"), str):
                serr.append("no voc_stats_over text")
            if isinstance(tv, dict) and clean_voc and report.is_num(tv.get("max")):
                want_max = max(r["indicative"]["tvoc_ugm3"] for r in clean_voc)
                all_max = max(r["indicative"]["tvoc_ugm3"] for r in logged)
                rp.info(T + "summary tvoc max = %r (over records without warmup or voc_range %r, over all records %r)" % (tv["max"], want_max, all_max))
                if tv["max"] != want_max:
                    serr.append("tvoc max %r, expected %r from records that are ok and carry neither warmup nor voc_range" % (tv["max"], want_max))
        rp.ok(ok_shape and not serr, T + "summary: per-channel min, mean, max; counts; gaps; VOC statistics leave out warmup and voc_range records", "; ".join(serr[:4]) or repr(sm)[:200])

        # server-sent events
        time.sleep(0.3)
        ev = list(sse.events)
        kinds = {}
        for _, e, _ in ev:
            kinds[e] = kinds.get(e, 0) + 1
        rp.ok(not sse.error and kinds.get("reading", 0) > 0 and kinds.get("status", 0) > 0 and kinds.get("problem", 0) > 0,
              T + "stream delivers reading, status and problem events", "%s error=%s" % (kinds, sse.error))
        eerr = []
        for _, e, o in ev:
            if e == "reading":
                eerr += audit_record(o, idx) if isinstance(o, dict) else ["reading event is not JSON"]
            if e == "problem" and isinstance(o, dict) and o.get("fixture") is not True:
                eerr.append("problem event about simulated traffic without fixture:true")
            if e == "status" and isinstance(o, dict) and o.get("mode") == "live":
                eerr.append("status event says mode live")
        ev_keys = [(o["source"]["boot"], o["seq"]) for _, e, o in ev if e == "reading" and isinstance(o, dict) and "source" in o]
        if len(ev_keys) != len(set(ev_keys)):
            eerr.append("a reading event was sent twice")
        if set(ev_keys) != set(keys):
            eerr.append("reading events (%d) and logged records (%d) differ" % (len(set(ev_keys)), len(set(keys))))
        rp.ok(not eerr, T + "stream: each reading is sent once, valid, fixture-marked; nothing says live", "; ".join(sorted(set(eerr))[:4]))

        # ---- N. unplug and replug (TCP only: a pseudo-terminal cannot be unplugged)
        if kind == "tcp":
            sensor.mode = "normal"
            time.sleep(2.2)
            acc0 = st.accepts
            st.unplug()
            got = wait_for(lambda: br.get("/api/health")[1].get("serial") == "searching", 4, 0.1)
            rp.ok(got, T + "unplug: health.serial becomes searching", repr(br.get("/api/health")[1].get("serial")))
            _, lt = br.get("/api/telemetry/latest")
            rp.ok(lt.get("state") == "stale", T + "unplug: latest is stale at once, not live for another 6 s (live needs a connected sensor)", "state %r age_ms %r" % (lt.get("state"), lt.get("age_ms")))
            time.sleep(STALE_S + 1.0)
            _, lt = br.get("/api/telemetry/latest")
            rp.ok(lt.get("state") == "stale" and lt.get("record") is not None, T + "unplug: latest goes stale and keeps the last real record", "state %r" % lt.get("state"))
            st.replug()
            got = wait_for(lambda: br.get("/api/telemetry/latest")[1].get("state") == "live", 8, 0.1)
            rp.ok(got and st.accepts > acc0, T + "replug: bridge reconnects by itself and is live again", "accepts %d -> %d, state %r" % (acc0, st.accepts, br.get("/api/telemetry/latest")[1].get("state")))
            _, lt = br.get("/api/telemetry/latest")
            rp.ok(lt.get("record") and not audit_record(lt["record"], sent_index(sensor)), T + "after replug: records are still fixture-marked real lines", str(audit_record(lt["record"], sent_index(sensor)))[:300] if lt.get("record") else "no record")

        # ---- O. the bridge itself
        text = br.log_text()
        crash = [w for w in ("TypeError", "ReferenceError", "UnhandledPromiseRejection", "uncaughtException", "RangeError", "    at ") if w in text]
        rp.ok(br.alive() and not crash, T + "bridge still running, no exception in its output", "%s ... %s" % (crash, text[-300:]))
        opened = br.real_ports_open()
        rp.ok(not opened, T + "bridge never opened a real serial device during the run (lsof at the end)", ", ".join(opened))
        _, h = br.get("/api/health")
        rp.info(T + "counters: " + json.dumps(h.get("counters"))[:500])
    finally:
        if sse:
            sse.stop()
        br.stop()
        sensor.stop()
        display.stop()
        st.close()
        dt.close()
    return br.data_dir


def run_restart_on_fixture_dir(rp, kind, bridge_dir, workdir, data_dir):
    """Restart on a data directory that holds only simulated records, with nothing that can be a
    sensor attached. The bridge may load old records back as history; simulated ones must never
    appear as live data."""
    T = "[%s restart] " % kind
    dt = make_transport(kind)
    display = simcore.DisplaySim(dt, seed=31).start()
    br = Bridge(bridge_dir, link_args(kind, dt), workdir, data_dir=data_dir)
    try:
        if not rp.ok(br.wait_up(), T + "bridge starts on a data directory that holds simulated records", br.log_text()[-400:]):
            return
        # live needs a sensor connected to this process, so a record loaded back from the log is
        # never "live", however young it is. Judge straight away.
        t_judge = time.monotonic()
        time.sleep(2.0)
        _, h = br.get("/api/health")
        _, lt = br.get("/api/telemetry/latest")
        _, hist = br.get("/api/telemetry/history?minutes=360&step_s=10")
        recs = (hist.get("records") if isinstance(hist, dict) else None) or []
        mode = h.get("mode")
        bad = []
        if lt.get("state") == "live":
            bad.append("latest.state is live with no sensor attached")
        for r in ([lt["record"]] if lt.get("record") else []) + recs:
            if r.get("fixture") is not True or r.get("source", {}).get("kind") != "dev_fixture":
                bad.append("a simulated record came back without its fixture marking")
            elif mode == "live":
                bad.append("health.mode is live while the API serves fixture records (%d in history)" % len(recs))
        rp.ok(not bad, T + "old simulated records are never served as live data after a restart",
              "; ".join(sorted(set(bad))) + " | mode=%r state=%r history=%d" % (mode, lt.get("state"), len(recs)))
        rp.info(T + "mode=%r latest.state=%r history records=%d" % (mode, lt.get("state"), len(recs)))
        d = [o for m, _, o, _ in display.d_lines if isinstance(o, dict) and m >= t_judge]
        early = [o for m, _, o, _ in display.d_lines if isinstance(o, dict) and m < t_judge]
        bad = [o for o in d if o.get("state") == "live" or (any(k in o for k in VALUE_KEYS) and o.get("fixture") is not True)]
        bad += [o for o in early if any(k in o for k in VALUE_KEYS) and o.get("fixture") is not True]
        rp.ok(d and not bad, T + "display: old simulated values are never shown as live or without fixture:true", json.dumps(bad[:2]) if bad else "no D line received")
    finally:
        br.stop()
        display.stop()
        dt.close()


def run_guard(rp, kind, bridge_dir, workdir, variant):
    """Short adversarial runs, each with its own bridge."""
    T = "[%s %s] " % (kind, variant)
    st = make_transport(kind)
    if variant == "nohello":
        # readings arrive, the device never says who it is
        sensor = simcore.SensorSim(st, period=0.5, seed=21, hello_every=0, answer_query=False).start()
    else:
        # TCP only: a hello that does not say sim:true. Everything over --tcp is a fixture anyway.
        assert kind == "tcp"
        sensor = simcore.SensorSim(st, period=0.5, seed=22, hello_every=30.0, announce_sim=False).start()
    br = Bridge(bridge_dir, link_args(kind, st), workdir)
    try:
        if not rp.ok(br.wait_up(), T + "bridge starts", br.log_text()[-400:]):
            return
        sensor.mode = "normal"
        time.sleep(5.0)
        _, lt = br.get("/api/telemetry/latest")
        _, h = br.get("/api/health")
        _, hist = br.get("/api/telemetry/history?minutes=5&step_s=1")
        recs = ([lt["record"]] if lt.get("record") else []) + ((hist.get("records") if isinstance(hist, dict) else None) or [])
        logged = []
        for f in glob.glob(os.path.join(br.data_dir, "**", "*"), recursive=True):
            if os.path.isfile(f):
                with open(f, errors="replace") as fh:
                    for line in fh:
                        try:
                            logged.append(json.loads(line))
                        except ValueError:
                            pass
        unmarked = [r for r in recs + logged if r.get("fixture") is not True or r.get("source", {}).get("kind") != "dev_fixture"]
        if variant == "nohello":
            rp.ok(not unmarked, T + "readings from a device that never said hello are never served or logged as live",
                  "%d unmarked record(s); latest.state=%r mode=%r" % (len(unmarked), lt.get("state"), h.get("mode")))
            rp.ok(not recs and not logged, T + "readings before any hello are not accepted at all", "%d served, %d logged" % (len(recs), len(logged)), warn=True)
            rp.ok(sensor.queries >= 2, T + "bridge keeps asking '?' while no hello arrives", "%d queries" % sensor.queries, warn=True)
        else:
            rp.ok(recs and not unmarked, T + "over --tcp everything is fixture-marked even when hello does not say sim",
                  "%d records, %d unmarked" % (len(recs), len(unmarked)))
            rp.ok(h.get("mode") != "live", T + "health.mode is not 'live' on the test transport", "mode=%r" % h.get("mode"))
    finally:
        br.stop()
        sensor.stop()
        st.close()


def run_replay(rp, bridge_dir, workdir):
    """tools/replay.js must re-mark everything it serves, even when the recording says live."""
    T = "[replay] "
    tool = os.path.join(bridge_dir, "tools", "replay.js")
    if not os.path.isfile(tool):
        rp.skip(T + "replay tool", "tools/replay.js does not exist yet")
        return
    os.makedirs(workdir, exist_ok=True)
    # Test input only: records that CLAIM to be live, to prove the tool cannot be made to pass
    # them on as live. The site label says what the file is; it is deleted after the run.
    src = os.path.join(workdir, "replay-input-SYNTHETIC-not-a-measurement.ndjson")
    now = time.time()
    raws = []
    with open(src, "w") as fh:
        for i in range(12):
            vals = {"eco2": 450 + i, "ech2o": 5, "tvoc": 100 + i, "pm25": 10 + i, "pm10": 15 + i, "tc10": 250 + i, "rh10": 500 + i}
            raw = m702ref.encode(**vals).hex()
            raws.append(raw)
            ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now - 600 + i)) + ".000Z"
            fh.write(json.dumps({
                "schema": "fahsai.telemetry/1", "fixture": False,
                "source": {"kind": "live_device", "board": "uno_r4", "sensor": "M702-UART", "fw": "qa-synthetic-input", "boot": "0badf00d"},
                "site": {"id": "qa-synthetic", "label": "QA SYNTHETIC TEST INPUT, not a measurement", "indoor": True},
                "host_ts": ts, "seq": i, "up_ms": 1000 * i, "raw": raw,
                "measured": {"pm25_ugm3": vals["pm25"], "pm10_ugm3": vals["pm10"], "temp_c": vals["tc10"] / 10.0, "rh_pct": vals["rh10"] / 10.0},
                "indicative": {"tvoc_ugm3": vals["tvoc"]}, "estimated": {"eco2_ppm": vals["eco2"], "ech2o_ugm3": vals["ech2o"]},
                "quality": {"ok": True, "flags": []}}) + "\n")
    port = free_port()
    log = open(os.path.join(workdir, "replay.log"), "ab")
    proc = subprocess.Popen([node20(), "tools/replay.js", src, "--http-port", str(port), "--speed", "2"], cwd=bridge_dir,
                            stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    _children.append(proc)

    def get(path):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            c.request("GET", path)
            r = c.getresponse()
            return r.status, json.loads(r.read().decode("utf-8", "replace"))
        except (OSError, ValueError):
            return 0, {}
        finally:
            c.close()
    try:
        up = wait_for(lambda: get("/api/health")[0] == 200, 8, 0.15)
        if not rp.ok(up, T + "replay tool starts and answers /api/health", open(os.path.join(workdir, "replay.log"), errors="replace").read()[-400:]):
            return
        seen, modes, states = [], set(), set()
        end = time.monotonic() + 5.0
        while time.monotonic() < end:
            _, lt = get("/api/telemetry/latest")
            _, h = get("/api/health")
            modes.add(h.get("mode"))
            states.add(lt.get("state"))
            if lt.get("record"):
                seen.append(lt["record"])
            time.sleep(0.2)
        _, hist = get("/api/telemetry/history?minutes=30&step_s=1")
        seen += (hist.get("records") or []) if isinstance(hist, dict) else []
        bad = []
        for r in seen:
            errs, _ = validate_telemetry.check_record(r, expect_fixture=True)
            bad += errs
            if r.get("raw") not in raws:
                bad.append("served a record that is not in the recording")
            if "REPLAY" not in r.get("site", {}).get("label", "").upper():
                bad.append("site label does not say replay")
        rp.ok(seen and not bad, T + "a recording that claims to be live is served only as fixture:true, dev_fixture, labelled replay",
              "%d records; %s" % (len(seen), "; ".join(sorted(set(bad))[:4])))
        rp.ok(modes == {"replay"}, T + "health.mode is replay throughout", "modes seen: %s" % sorted(map(str, modes)))
        _, h = get("/api/health")
        rp.ok(h.get("serial") == "none", T + "health.serial is 'none' in replay (handoff section 5)", repr(h.get("serial")), warn=True)
        time.sleep(STALE_S + 3.5)
        _, lt = get("/api/telemetry/latest")
        rp.ok(lt.get("state") == "stale", T + "when the recording ends the state goes stale (nothing is repeated as new)", "state %r age %r" % (lt.get("state"), lt.get("age_ms")))
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        log.close()
        try:
            os.remove(src)
        except OSError:
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--transport", choices=["pty", "tcp", "both"], default="both")
    ap.add_argument("--bridge-dir", default=DEFAULT_BRIDGE)
    ap.add_argument("--quick", action="store_true", help="main sequence only")
    a = ap.parse_args()
    rp = report.Report("bridge-e2e")
    bridge_dir = os.path.abspath(a.bridge_dir)
    if not os.path.isfile(os.path.join(bridge_dir, "src", "server.js")):
        rp.skip("bridge e2e", "no src/server.js under %s yet" % bridge_dir)
        report.main_exit(rp.finish())
    if not os.path.isdir(os.path.join(bridge_dir, "node_modules", "serialport")):
        rp.skip("bridge e2e", "the bridge's dependency 'serialport' is not installed in %s (QA does not run installs there)" % bridge_dir)
        report.main_exit(rp.finish())
    real = sorted(glob.glob("/dev/cu.usbmodem*"))
    rp.info("real serial devices present (never opened by this test): %s" % (", ".join(real) or "none"))
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for kind in (["pty", "tcp"] if a.transport == "both" else [a.transport]):
        work = os.path.join(report.OUT, "e2e-%s-%s" % (kind, stamp))
        os.makedirs(work, exist_ok=True)
        try:
            data_dir = run_main_sequence(rp, kind, bridge_dir, work)
            if a.quick:
                continue
            if data_dir:
                run_restart_on_fixture_dir(rp, kind, bridge_dir, os.path.join(work, "restart"), data_dir)
            os.makedirs(os.path.join(work, "nohello"), exist_ok=True)
            run_guard(rp, kind, bridge_dir, os.path.join(work, "nohello"), "nohello")
            if kind == "tcp":
                os.makedirs(os.path.join(work, "nosim"), exist_ok=True)
                run_guard(rp, kind, bridge_dir, os.path.join(work, "nosim"), "hello-without-sim")
        except Exception as exc:  # noqa: BLE001
            import traceback
            rp.fail("[%s] test harness error" % kind, "%r %s" % (exc, traceback.format_exc()[-700:]))
    if not a.quick:
        try:
            run_replay(rp, bridge_dir, os.path.join(report.OUT, "e2e-replay-%s" % stamp))
        except Exception as exc:  # noqa: BLE001
            import traceback
            rp.fail("[replay] test harness error", "%r %s" % (exc, traceback.format_exc()[-700:]))
    cleanup()
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
