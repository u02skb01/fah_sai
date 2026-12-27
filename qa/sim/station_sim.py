#!/usr/bin/env python3
"""QA station simulator (SIMULATED DATA, never a measurement).

Speaks the device -> host line protocol of planning/05_SHARED_INTERFACES.md
(sections 1 and 9): extended hello with "sim": true, r and e lines, and it
understands "?" and "D <json>" from the host.

  station_sim.py --transport pty --scenario normal
  station_sim.py --transport tcp --listen 127.0.0.1:9911 --scenario normal,bad-checksum,garbage
  station_sim.py --role display --transport pty --capture /tmp/d-lines.jsonl

Scenarios (comma separated, combinable):
  normal        one honest r line per period (default)
  bad-checksum  bursts of r lines whose raw frame fails the checksum, plus e lines
  off80         bursts whose checksum is off by exactly 0x80
  mismatch      bursts of r lines whose fields disagree with the (valid) raw frame
  range         bursts of valid frames carrying out-of-range values
  negtemp       negative temperatures (bit 7 of the temperature integer byte)
  stuck         every frame identical
  silence       stop after --silence-after s for --silence-for s, then resume
  reset         after --reset-after s: new boot id, seq restarts
  garbage       junk bytes and broken lines between the real lines
  split         every line delivered in fragments
  nohello       adversarial: never sends hello and ignores "?"

Start the bridge against it with:  node src/server.js --port <printed path>   (pty)
                                or  node src/server.js --tcp <printed host:port>
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
import simcore  # noqa: E402

SCENARIOS = {"normal", "bad-checksum", "off80", "mismatch", "range", "negtemp", "stuck", "silence",
             "reset", "garbage", "split", "nohello"}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--transport", choices=["pty", "tcp"], default="pty")
    ap.add_argument("--listen", default="127.0.0.1:0", help="tcp only: host:port to listen on")
    ap.add_argument("--role", choices=["sensor", "display"], default="sensor")
    ap.add_argument("--board", default=None)
    ap.add_argument("--scenario", default="normal")
    ap.add_argument("--period", type=float, default=2.0, help="seconds between frames (the module sends every 2 s)")
    ap.add_argument("--silence-after", type=float, default=10.0)
    ap.add_argument("--silence-for", type=float, default=10.0)
    ap.add_argument("--reset-after", type=float, default=15.0)
    ap.add_argument("--burst-every", type=float, default=5.0, help="seconds between bursts of bad lines")
    ap.add_argument("--burst-len", type=int, default=3)
    ap.add_argument("--warm-for", type=float, default=0.0, help="seconds after boot with warm:true")
    ap.add_argument("--duration", type=float, default=0.0, help="exit after this many seconds (0 = run until killed)")
    ap.add_argument("--path-file", help="write the pty path or tcp address here")
    ap.add_argument("--capture", help="display role: append received D lines to this file")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()

    scen = set(x for x in a.scenario.split(",") if x)
    bad = scen - SCENARIOS
    if bad:
        ap.error("unknown scenario: " + ", ".join(sorted(bad)))

    if a.transport == "pty":
        tr = simcore.PtyTransport()
    else:
        host, port = a.listen.rsplit(":", 1)
        tr = simcore.TcpTransport(host, int(port))

    common = dict(seed=a.seed, answer_query="nohello" not in scen, hello_every=30.0)
    if a.role == "display":
        dev = simcore.DisplaySim(tr, board=a.board or "wio_terminal", log_path=a.capture, **common)
    else:
        dev = simcore.SensorSim(tr, board=a.board or "uno_r4", period=a.period, **common)
        dev.warm_for = a.warm_for
        dev.split = "split" in scen
        dev.garbage = "garbage" in scen

    print("SIM %s %s" % (tr.kind, tr.describe()), flush=True)
    print("SIMULATED DATA: role=%s fw=%r sim=true. Not a measurement." % (a.role, simcore.SIM_FW), flush=True)
    if a.path_file:
        with open(a.path_file, "w") as fh:
            fh.write(tr.describe() + "\n")

    base = "stuck" if "stuck" in scen else "negtemp" if "negtemp" in scen else "normal"
    if a.role == "sensor":
        dev.mode = base
    dev.start()

    t0 = time.monotonic()
    next_burst = t0 + a.burst_every
    did_reset = False
    seen_d = 0
    cyc = 0
    mm_fields = ["pm25", "pm10", "tc10", "rh10", "tvoc", "eco2", "ech2o"]
    rg_kinds = ["pm25", "pm10", "rh", "hot", "cold", "tvoc", "eco2", "ech2o"]
    try:
        while True:
            now = time.monotonic()
            t = now - t0
            if a.duration and t >= a.duration:
                break
            if a.role == "sensor":
                if "silence" in scen:
                    dev.mode = "silent" if a.silence_after <= t < a.silence_after + a.silence_for else base
                if "reset" in scen and not did_reset and t >= a.reset_after:
                    did_reset = True
                    dev.reset()
                    if not a.quiet:
                        print("sim: reset, new boot %s" % dev.boot, flush=True)
                if now >= next_burst and dev.mode != "silent":
                    next_burst = now + a.burst_every
                    for _ in range(a.burst_len):
                        if "bad-checksum" in scen:
                            dev.send_bad_checksum()
                        if "off80" in scen:
                            dev.send_bad_checksum(off80=True)
                        if "mismatch" in scen:
                            dev.send_mismatch(mm_fields[cyc % len(mm_fields)])
                        if "range" in scen:
                            dev.send_range(rg_kinds[cyc % len(rg_kinds)])
                        cyc += 1
            if not a.quiet and len(dev.d_lines) > seen_d:
                for _, _, _, text in dev.d_lines[seen_d:]:
                    print("sim: host -> " + text, flush=True)
                seen_d = len(dev.d_lines)
            time.sleep(0.05)
    except KeyboardInterrupt:
        pass
    dev.stop()
    if not a.quiet:
        n = len(getattr(dev, "sent", []))
        print("sim: stopped. %d simulated lines sent, %d host queries, %d D lines received." % (n, dev.queries, len(dev.d_lines)), flush=True)
    tr.close()


if __name__ == "__main__":
    main()
