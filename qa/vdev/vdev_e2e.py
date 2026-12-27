#!/usr/bin/env python3
"""Virtual-device end-to-end test: the firmware's real board-independent code
(station.cpp, proto.cpp, m702.cpp, compiled natively and unchanged) feeding the
real bridge over the TCP test transport.

  vdev_e2e.py [--station-dir <wt-station/station>]

What it covers: the firmware's frame parser, line builder, timeout, warm-up,
hello and reset behaviour, the screen model of a display board, and the
bridge's handling of those real lines.
What it does not cover: the sketch glue (UART at 9600 baud, USB CDC, dropped
lines, boot-id generation), the screen drawing, the bridge's serial transport,
real timing (the 120 s warm-up is skipped with a clock jump) and the sensor.

The bytes fed in are synthetic test frames. The bridge marks everything from
the TCP transport as fixture; the firmware has no way to announce "sim": true
without editing its files, so its fw string is set to "... qa-virtual" instead.
"""
import argparse
import json
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, os.path.join(HERE, "..", "contract"))
sys.path.insert(0, os.path.join(HERE, "..", "e2e"))
import m702ref              # noqa: E402
import report               # noqa: E402
import validate_telemetry   # noqa: E402
import bridge_e2e           # noqa: E402
from bridge_e2e import wait_for  # noqa: E402

BUILD_DIR = os.path.join(HERE, ".build")
FW_TEXT = "fahsai-station 0.1.0 qa-virtual"


class VDev:
    def __init__(self, exe, board):
        self.board = board
        self.proc = subprocess.Popen([exe, "--board", board, "--fw", FW_TEXT], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True, bufsize=1, start_new_session=True)
        bridge_e2e._children.append(self.proc)
        self.outs = []       # (mono, up_ms, obj-or-text)
        self.views = []
        self.host_events = []
        self.port = None
        self._ready = threading.Event()
        threading.Thread(target=self._read, daemon=True).start()
        self._ready.wait(10)

    def _read(self):
        for line in self.proc.stdout:
            line = line.rstrip("\n")
            now = time.monotonic()
            if line.startswith("PORT "):
                self.port = int(line.split()[1])
                self._ready.set()
            elif line.startswith("OUT "):
                _, up, body = line.split(" ", 2)
                try:
                    obj = json.loads(body)
                except ValueError:
                    obj = body
                self.outs.append((now, int(up), obj))
            elif line.startswith("VIEW "):
                self.views.append((now, dict(kv.split("=", 1) for kv in line.split()[1:])))
            elif line.startswith("HOST "):
                self.host_events.append((now, line.split()[1]))

    def cmd(self, text):
        self.proc.stdin.write(text + "\n")
        self.proc.stdin.flush()

    def feed(self, frame):
        self.cmd("B " + bytes(frame).hex())

    def view(self):
        n = len(self.views)
        self.cmd("V")
        wait_for(lambda: len(self.views) > n, 2, 0.02)
        return self.views[-1][1] if len(self.views) > n else {}

    def lines(self, t=None, since=0.0):
        return [(m, o) for m, _, o in self.outs if isinstance(o, dict) and m >= since and (t is None or o.get("t") == t)]

    def last_hello(self):
        h = self.lines("hello")
        return h[-1][1] if h else {}

    def stop(self):
        try:
            self.cmd("Q")
        except (OSError, ValueError):
            pass
        try:
            self.proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        return self.proc.stderr.read() if self.proc.stderr else ""


def build(rp, station_dir):
    fw = os.path.join(station_dir, "firmware", "fahsai_station")
    need = [os.path.join(fw, f) for f in ("station.cpp", "proto.cpp", "m702.cpp", "station.h")]
    if not all(os.path.isfile(f) for f in need):
        rp.skip("virtual device", "firmware sources not found under %s" % fw)
        return None
    os.makedirs(BUILD_DIR, exist_ok=True)
    exe = os.path.join(BUILD_DIR, "vdev")
    cc = ["clang++", "-std=c++17", "-Wall", "-Wextra", "-O1", "-g", "-fsanitize=address,undefined", "-fno-sanitize-recover=undefined",
          "-I", fw, os.path.join(HERE, "vdev.cpp")] + need[:3] + ["-o", exe]
    p = subprocess.run(cc, capture_output=True, text=True)
    if not rp.ok(p.returncode == 0, "firmware sources (station.cpp, proto.cpp, m702.cpp) compile natively, unchanged, into the virtual device", p.stderr[-800:]):
        return None
    return exe


def frame(**kw):
    base = dict(eco2=450, ech2o=10, tvoc=120, pm25=14, pm10=19, tc10=263, rh10=487)
    base.update(kw)
    return m702ref.encode(**base)


def run(rp, station_dir):
    bridge_dir = os.path.join(station_dir, "bridge")
    if not os.path.isfile(os.path.join(bridge_dir, "src", "server.js")) or not os.path.isdir(os.path.join(bridge_dir, "node_modules", "serialport")):
        rp.skip("virtual device against the bridge", "bridge not present or its dependencies are not installed")
        return
    exe = build(rp, station_dir)
    if not exe:
        return
    work = os.path.join(report.OUT, "vdev-%s" % time.strftime("%Y%m%d-%H%M%S"))
    uno, wio = VDev(exe, "uno_r4"), VDev(exe, "wio_terminal")
    if not rp.ok(uno.port and wio.port, "virtual devices start (uno_r4 as sensor node, wio_terminal as display)", "no port printed"):
        return
    br = bridge_e2e.Bridge(bridge_dir, ["--tcp", "127.0.0.1:%d" % uno.port, "--tcp", "127.0.0.1:%d" % wio.port], work)
    step = [0]

    def latest():
        return br.get("/api/telemetry/latest")[1]

    def health():
        return br.get("/api/health")[1]

    def send(fr, wait=0.45):
        uno.feed(fr)
        time.sleep(wait)
        lt = latest()
        return lt, (lt.get("record") or {})

    def varied(**kw):
        step[0] += 1
        v = dict(pm25=14 + step[0] % 30, tc10=263 + step[0] % 20)
        v.update(kw)
        return frame(**v)

    try:
        if not rp.ok(br.wait_up(), "bridge starts against the virtual devices", br.log_text()[-400:]):
            return
        opened = br.real_ports_open()
        if opened:
            rp.fail("TRIPWIRE: bridge opened a real serial device", ", ".join(opened))
            return

        # ---- hello, as the firmware really writes it
        h = uno.last_hello()
        want = {"t": "hello", "v": 1, "fw": FW_TEXT, "board": "uno_r4", "role": "sensor", "display": False, "sensor": "M702-UART", "warmup_s": 120}
        bad = ["%s=%r" % (k, h.get(k)) for k, v in want.items() if h.get(k) != v or type(h.get(k)) is not type(v)]
        boot = h.get("boot")
        rp.ok(not bad and isinstance(boot, str) and len(boot) == 8 and h.get("frac_gt9") == 0,
              "firmware hello (uno_r4): documented keys and types, role sensor, display false, frac_gt9 0", "; ".join(bad) + " " + json.dumps(h)[:200])
        rp.info("firmware hello carries no 'sim' key (station.h has no such option); fixture marking relies on the --tcp rule")
        hw = wio.last_hello()
        rp.ok(hw.get("board") == "wio_terminal" and hw.get("role") == "display" and hw.get("display") is True,
              "firmware hello (wio_terminal): starts as role display with display true", json.dumps(hw)[:200])
        wait_for(lambda: wio.view().get("kind") == "NO_SENSOR_DATA", 5, 0.3)
        v = wio.view()
        rp.ok(v.get("kind") == "NO_SENSOR_DATA" and v.get("pm25") == "-", "display board before any reading: screen model NO_SENSOR_DATA, no numbers", json.dumps(v))

        # ---- 1. normal frames
        t0 = time.monotonic()
        sent = []
        errs = []
        for i in range(6):
            fr = varied()
            sent.append(fr)
            lt, r = send(fr, 0.5)
            if i >= 1:
                e, _ = validate_telemetry.check_record(r, expect_fixture=True) if r else (["no record"], [])
                errs += e
                if r.get("raw") != fr.hex():
                    errs.append("record raw is not the frame just fed")
                if lt.get("state") != "live":
                    errs.append("state %r" % lt.get("state"))
            time.sleep(0.5)
        r = latest().get("record") or {}
        f = m702ref.fields(sent[-1])
        ok_src = r.get("source", {}).get("board") == "uno_r4" and r.get("source", {}).get("fw") == FW_TEXT and r.get("source", {}).get("boot") == boot
        rp.ok(not errs and ok_src, "normal frames: bridge is live; each record is schema-valid, fixture-marked, carries the frame fed and the firmware's board, fw and boot",
              "; ".join(sorted(set(errs))[:4]) + " source=%s" % json.dumps(r.get("source")))
        rl = [o for _, o in uno.lines("r")]
        lerr = []
        for o, fr in zip(rl, sent):
            ff = m702ref.fields(fr)
            got = (o.get("pm25"), o.get("pm10"), m702ref.to10(o.get("tc")), m702ref.to10(o.get("rh")), o.get("tvoc"), o.get("eco2"), o.get("ech2o"))
            if o.get("raw") != fr.hex() or got != (ff["pm25"], ff["pm10"], ff["tc10"], ff["rh10"], ff["tvoc"], ff["eco2"], ff["ech2o"]):
                lerr.append("r line seq %r does not match the frame fed" % o.get("seq"))
            if o.get("warm") is not True:
                lerr.append("warm is %r in the first 120 s" % o.get("warm"))
        seqs = [o.get("seq") for o in rl]
        rp.ok(len(rl) == 6 and not lerr and seqs == list(range(seqs[0], seqs[0] + 6)), "firmware r lines: one per frame, fields equal the reference decode of raw, seq counts up, warm true",
              "%d lines, seqs %s; %s" % (len(rl), seqs, "; ".join(sorted(set(lerr))[:3])))
        rp.ok(seqs and seqs[0] == 0, "first reading after start has seq 0 (handoff: 'restarts at 0 after a reset')", "first seq is %r | side that differs: firmware counts from 1, the document says 0" % (seqs[0] if seqs else None), warn=True)
        rp.ok(r.get("quality", {}).get("flags") == ["warmup"] and r.get("quality", {}).get("ok") is True, "during the firmware's warm-up: flag warmup, quality.ok true", json.dumps(r.get("quality")))
        v = wio.view()
        rp.ok(v.get("kind") == "LIVE" and v.get("simulated") == "1" and v.get("source") == "HOST" and v.get("pm25") == str(f["pm25"]),
              "display board (relay): screen model LIVE from the host, marked simulated, PM2.5 equal to the frame fed", json.dumps(v))

        # ---- 2. eCO2 300 while warming up
        n_e = len(uno.lines("e"))
        fr = varied(eco2=300)
        lt, r = send(fr)
        q = r.get("quality", {})
        rp.ok(r.get("raw") == fr.hex() and r.get("estimated", {}).get("eco2_ppm") == 300 and "warmup" in q.get("flags", []) and "voc_range" not in q.get("flags", []) and "range" not in q.get("flags", []) and q.get("ok") is True,
              "eCO2 300 during warm-up: the firmware sends a reading, the bridge serves it with warmup only, ok true", json.dumps(q) + " raw served %s" % (r.get("raw") == fr.hex()))
        rp.ok(len(uno.lines("e")) == n_e, "eCO2 300: the firmware sends no e line (no 'range' code)", json.dumps([o for _, o in uno.lines("e")][-1:]))

        # ---- 3. fraction byte 45
        _, h0 = br.get("/api/health")
        b = bytearray(varied())
        b[13], b[15] = 45, 99
        fr = bytes(b[:16]) + bytes([m702ref.checksum(b[:16])])
        lt, r = send(fr)
        ff = m702ref.fields(fr)
        rline = [o for _, o in uno.lines("r")][-1]
        _, h1 = br.get("/api/health")
        c0, c1 = h0.get("counters", {}), h1.get("counters", {})
        rp.ok(rline.get("raw") == fr.hex() and m702ref.to10(rline.get("tc")) == ff["tc10"] and m702ref.to10(rline.get("rh")) == ff["rh10"] and ff["tc10"] % 10 == 9,
              "fraction byte 45: the firmware reads it as 9 (temperature and humidity end in .9)", json.dumps(rline)[:260])
        rp.ok(r.get("raw") == fr.hex() and m702ref.to10(r.get("measured", {}).get("temp_c", 0)) == ff["tc10"] and m702ref.to10(r.get("measured", {}).get("rh_pct", 0)) == ff["rh10"],
              "fraction byte 45: the bridge accepts the reading and serves the same values (finding 1 of round one)", "served raw %r temp %r rh %r" % (r.get("raw"), r.get("measured", {}).get("temp_c"), r.get("measured", {}).get("rh_pct")))
        rp.ok(c1.get("frac_gt9", 0) == c0.get("frac_gt9", 0) + 1 and c1.get("records_rejected") == c0.get("records_rejected"),
              "fraction byte 45: bridge counter frac_gt9 rises by one, nothing is rejected", "frac_gt9 %r -> %r, rejected %r -> %r" % (c0.get("frac_gt9"), c1.get("frac_gt9"), c0.get("records_rejected"), c1.get("records_rejected")))

        # ---- 4. negative temperature
        fr = varied(tc10=-274)
        lt, r = send(fr)
        rline = [o for _, o in uno.lines("r")][-1]
        rp.ok(fr[12] == 0x9B and rline.get("tc") == -27.4 and r.get("measured", {}).get("temp_c") == -27.4 and r.get("quality", {}).get("ok") is True and "range" not in r.get("quality", {}).get("flags", []),
              "negative temperature (byte 0x9B): firmware line and bridge record both say -27.4, ok true", "line tc %r, record %r %s" % (rline.get("tc"), r.get("measured", {}).get("temp_c"), json.dumps(r.get("quality"))))

        # ---- 5. bad checksums
        _, h0 = br.get("/api/health")
        before_seq = r.get("seq")
        n_e, n_r = len(uno.lines("e")), len(uno.lines("r"))
        bad1 = bytearray(varied())
        bad1[16] = (bad1[16] + 3) & 0xFF
        bad2 = bytearray(varied())
        bad2[16] ^= 0x80
        uno.feed(bad1)
        time.sleep(0.3)
        uno.feed(bad2)
        time.sleep(0.5)
        es = [o for _, o in uno.lines("e")][n_e:]
        codes = [(o.get("code"), o.get("raw")) for o in es]
        rp.ok(codes == [("checksum", bytes(bad1).hex()), ("cksum_off80", bytes(bad2).hex())] and len(uno.lines("r")) == n_r,
              "bad checksums: the firmware sends e lines 'checksum' and 'cksum_off80' with the raw frame, and no reading", str(codes))
        lt = latest()
        _, h1 = br.get("/api/health")
        de0, de1 = h0.get("counters", {}).get("device_errors", {}), h1.get("counters", {}).get("device_errors", {})
        rp.ok((lt.get("record") or {}).get("seq") == before_seq and de1.get("checksum", 0) == de0.get("checksum", 0) + 1 and de1.get("cksum_off80", 0) == de0.get("cksum_off80", 0) + 1,
              "bad checksums: nothing new is served, the bridge counts both device errors", "seq %r -> %r, device_errors %s -> %s" % (before_seq, (lt.get("record") or {}).get("seq"), de0, de1))
        _, sm = br.get("/api/telemetry/summary?minutes=10")
        rbr = (sm.get("counts") or {}).get("rejected_by_reason", {}) if isinstance(sm, dict) else {}
        rp.ok("checksum" in rbr and "cksum_off80" in rbr, "summary.counts.rejected_by_reason lists checksum and cksum_off80 (handoff section 5)", json.dumps(rbr), warn=True)

        # ---- 6. eight seconds of sensor silence
        fr = varied()
        lt, r = send(fr)
        t_last = time.monotonic()
        last_seq = r.get("seq")
        states = []
        while time.monotonic() - t_last < 8.0:
            states.append((time.monotonic() - t_last, latest()))
            time.sleep(0.25)
        touts = [(m - t_last, o) for m, o in uno.lines("e", since=t_last) if o.get("code") == "timeout"]
        rp.ok(touts and 5.4 <= touts[0][0] <= 7.0 and "raw" not in touts[0][1],
              "8 s without sensor bytes: the firmware sends e 'timeout' about 6 s after the last frame, with no raw key", str([(round(t, 1), o) for t, o in touts][:2]))
        early = [s for s in states if s[0] < 5.2 and s[1].get("state") != "live"]
        late = [s for s in states if s[0] > 6.8 and s[1].get("state") != "stale"]
        same = all((s[1].get("record") or {}).get("seq") == last_seq for s in states)
        rp.ok(not early and not late and same, "8 s without sensor bytes: the bridge stays live until 6 s, then stale, keeping the last real record",
              "early %s late %s same record %s" % ([(round(s[0], 1), s[1].get("state")) for s in early][:2], [(round(s[0], 1), s[1].get("state")) for s in late][:2], same))
        v = wio.view()
        rp.ok(v.get("kind") == "STALE" and v.get("simulated") == "1", "display board during the silence: screen model STALE (never LIVE), still marked simulated", json.dumps(v))
        fr = varied()
        lt, r = send(fr)
        rp.ok(lt.get("state") == "live" and "gap_before" in r.get("quality", {}).get("flags", []), "frames resume: live again, first record flagged gap_before", "%s %s" % (lt.get("state"), json.dumps(r.get("quality"))))

        # ---- 7. after warm-up. The firmware restarts its 120 s warm-up after 6 s of silence, so the
        # device clock is stepped forward 2 s at a time with a frame at each step (63 frames, 126 s
        # of device time, a second or two of real time). Only the device's clock is fast-forwarded.
        t_j = time.monotonic()
        ff_frames = []
        for _ in range(63):
            uno.cmd("J 2000")
            fr = varied()
            ff_frames.append(fr.hex())
            uno.feed(fr)
            time.sleep(0.02)
        time.sleep(0.8)
        ff_lines = [o for _, o in uno.lines("r", since=t_j)]
        warm_seq = [o.get("warm") for o in ff_lines]
        first_cold = warm_seq.index(False) if False in warm_seq else None
        up_first = ff_lines[first_cold].get("up_ms") if first_cold is not None else None
        rp.ok(len(ff_lines) == 63 and first_cold is not None and all(w is False for w in warm_seq[first_cold:]),
              "63 frames over 126 s of device time: one r line each, warm turns false and stays false", "%d lines, warm flips at index %r" % (len(ff_lines), first_cold))
        rp.info("firmware warm-up ended at device up_ms %r (frames resumed at about %r after the silence test)" % (up_first, ff_lines[0].get("up_ms") if ff_lines else None))
        hello_after = [o for _, o in uno.lines("hello", since=t_j)]
        rp.ok(hello_after and hello_after[-1].get("frac_gt9") == 1, "periodic hello (every 30 s of device time) reports frac_gt9 1 (one such frame was fed)", json.dumps(hello_after[-1:]))
        fr = varied(eco2=300)
        lt, r = send(fr)
        rline = [o for _, o in uno.lines("r")][-1]
        q = r.get("quality", {})
        rp.ok(rline.get("warm") is False and r.get("raw") == fr.hex() and "voc_range" in q.get("flags", []) and "warmup" not in q.get("flags", []) and "range" not in q.get("flags", []) and q.get("ok") is True,
              "eCO2 300 after warm-up: reading served with voc_range, quality.ok stays true (finding 3 of round one)", "warm %r %s" % (rline.get("warm"), json.dumps(q)))
        fr = varied(pm25=1200)
        lt, r = send(fr)
        q = r.get("quality", {})
        rp.ok(r.get("raw") == fr.hex() and "range" in q.get("flags", []) and q.get("ok") is False, "PM2.5 1200 after warm-up: the firmware still sends the reading, the bridge flags range with ok false", json.dumps(q))
        wait_for(lambda: wio.view().get("quality_bad") == "1", 2.5, 0.2)
        v = wio.view()
        rp.ok(v.get("quality_bad") == "1" and v.get("pm25") == "1200", "display board: a record flagged range reaches the screen model as quality_bad (finding 6 of round one)", json.dumps(v))
        time.sleep(0.3)
        fr = varied()
        lt, r = send(fr)
        rp.ok(r.get("quality", {}).get("ok") is True and "range" not in r.get("quality", {}).get("flags", []) and "voc_range" not in r.get("quality", {}).get("flags", []), "a normal frame after that is clean again", json.dumps(r.get("quality")))

        # ---- 8. device restart
        old_boot = boot
        t_r = time.monotonic()
        uno.cmd("R")
        time.sleep(0.4)
        h = [o for _, o in uno.lines("hello", since=t_r)]
        boot = h[-1].get("boot") if h else None
        rp.ok(h and boot != old_boot, "reset: the firmware sends a new hello with a new boot id", json.dumps(h[-1:]))
        fr = varied()
        lt, r = send(fr, 0.6)
        if r.get("source", {}).get("boot") != boot:
            lt, r = send(varied(), 0.8)
        rl = [o for _, o in uno.lines("r", since=t_r)]
        rp.ok(r.get("source", {}).get("boot") == boot and lt.get("state") == "live" and rl and rl[0].get("warm") is True and r.get("seq") in (rl[0].get("seq"), rl[-1].get("seq")),
              "reset: the bridge serves readings of the new boot, seq restarted (%r), warm true again" % (rl[0].get("seq") if rl else None), "record boot %r want %r, state %r" % (r.get("source", {}).get("boot"), boot, lt.get("state")))
        # unplug: the host link drops and comes back
        uno.cmd("X")
        t_x = time.monotonic()
        got = wait_for(lambda: latest().get("state") == "stale", 2.5, 0.1)
        lt = latest()
        rp.ok(got and isinstance(lt.get("age_ms"), (int, float)) and lt.get("record") is not None, "link dropped: the bridge reports stale at once (live needs a connected sensor), record kept",
              "state %r age_ms %r after %.1f s" % (lt.get("state"), lt.get("age_ms"), time.monotonic() - t_x))
        rp.info("link dropped: state stale with age_ms %r, %.1f s after the drop" % (lt.get("age_ms"), time.monotonic() - t_x))
        got = wait_for(lambda: any(e == "connected" for m, e in uno.host_events if m > t_x), 8, 0.1)
        q0 = uno.view().get("queries")
        time.sleep(1.0)
        lt, r = send(varied(), 0.6)
        if lt.get("state") != "live":
            lt, r = send(varied(), 0.8)
        rp.ok(got and lt.get("state") == "live" and r.get("source", {}).get("boot") == boot, "link back: the bridge reconnects by itself, asks '?', the firmware answers, readings are live again",
              "reconnected %s, state %r, queries seen by the firmware %s" % (bool(got), lt.get("state"), uno.view().get("queries")))

        # ---- 9. direct topology: the display board gets its own sensor frames
        t_d = time.monotonic()
        for _ in range(3):
            wio.feed(varied())
            time.sleep(0.4)
        hw = [o for _, o in wio.lines("hello", since=t_d)]
        v = wio.view()
        rp.ok(hw and hw[-1].get("role") == "sensor" and v.get("role") == "sensor" and v.get("source") == "LOCAL" and v.get("simulated") == "0",
              "display board with frames on its own header: re-announces itself as role sensor and shows its own readings", "hello %s view %s" % (json.dumps(hw[-1:])[:200], json.dumps(v)))

        # ---- whole run
        log = []
        for root, _, files in os.walk(br.data_dir):
            for fn in files:
                with open(os.path.join(root, fn), errors="replace") as fh:
                    log += [json.loads(x) for x in fh if x.strip()]
        bad = []
        for rec in log:
            e, _ = validate_telemetry.check_record(rec, expect_fixture=True)
            bad += e
        rp.ok(log and not bad, "log on disk: %d records, all schema-valid, fixture-marked, values equal to their raw frame" % len(log), "; ".join(sorted(set(bad))[:4]))
        text = br.log_text()
        crash = [w for w in ("TypeError", "ReferenceError", "RangeError", "    at ") if w in text]
        rp.ok(br.alive() and not crash and not br.real_ports_open(), "bridge still running, no exception, no real serial device opened", "%s %s" % (crash, text[-200:]))
    finally:
        br.stop()
        err_u, err_w = uno.stop(), wio.stop()
        san = [e for e in (err_u, err_w) if "ERROR: AddressSanitizer" in e or "runtime error" in e]
        rp.ok(not san, "firmware code ran clean under ASan and UBSan in the virtual devices", (san[0][-500:] if san else ""))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--station-dir", default=os.path.join(report.BUILD, "wt-station", "station"))
    a = ap.parse_args()
    rp = report.Report("virtual-device")
    try:
        run(rp, os.path.abspath(a.station_dir))
    except Exception as exc:  # noqa: BLE001
        import traceback
        rp.fail("virtual device harness error", "%r %s" % (exc, traceback.format_exc()[-800:]))
    bridge_e2e.cleanup()
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
