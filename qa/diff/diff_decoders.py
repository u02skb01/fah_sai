#!/usr/bin/env python3
"""Differential test of the three M702 decoders:

  firmware  station/firmware/fahsai_station/m702.cpp (compiled natively, ASan + UBSan)
  bridge    station/bridge/src/m702.js
  reference qa/lib/m702ref.py (written from the documents only)

Generates a few thousand random and adversarial frames and byte streams
(synthetic test vectors, not sensor data) and compares field by field.

  diff_decoders.py [--station-dir <wt-station/station>] [--seed N]
"""
import argparse
import os
import random
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
import m702ref  # noqa: E402
import report   # noqa: E402

BUILD_DIR = os.path.join(HERE, ".build")


def node20():
    out = subprocess.run(["bash", "-c", "source ~/.nvm/nvm.sh >/dev/null 2>&1 && nvm which 20"], capture_output=True, text=True)
    path = out.stdout.strip().splitlines()[-1] if out.stdout.strip() else ""
    return path if path and os.path.exists(path) else "node"


# --------------------------------------------------------------------------- vectors

def plausible(rng, neg=False):
    tc = rng.randint(-400, -1) if neg else rng.randint(0, 600)
    return dict(eco2=rng.randint(400, 5000), ech2o=rng.randint(0, 1000), tvoc=rng.randint(0, 2000),
                pm25=rng.randint(0, 999), pm10=rng.randint(0, 1000), tc10=tc, rh10=rng.randint(0, 1000))


def with_cksum(payload16):
    return bytes(payload16) + bytes([m702ref.checksum(payload16)])


def gen_frames(rng):
    v = []
    for _ in range(2000):
        v.append(("plausible", m702ref.encode(**plausible(rng))))
    for _ in range(300):
        v.append(("negative-temperature", m702ref.encode(**plausible(rng, neg=True))))
    for tc10 in (-273, -270, -5, -1, -9, -10, -400, -399):
        p = plausible(rng)
        p["tc10"] = tc10
        v.append(("negative-temperature", m702ref.encode(**p)))
    # negative zero: sign flag set, magnitude zero
    z = bytearray(m702ref.encode(**dict(plausible(rng), tc10=0)))
    z[12] = 0x80
    v.append(("negative-temperature", with_cksum(z[:16])))
    # range boundaries, one field at a time
    base = dict(eco2=450, ech2o=10, tvoc=100, pm25=20, pm10=30, tc10=250, rh10=500)
    edges = {"pm25": (0, 999, 1000, 65535), "pm10": (0, 1000, 1001, 65535), "tvoc": (0, 2000, 2001, 65535),
             "eco2": (0, 399, 400, 5000, 5001, 65535), "ech2o": (0, 1000, 1001, 65535),
             "tc10": (-409, -401, -400, 0, 1000, 1001, 1279), "rh10": (0, 1000, 1001, 2559)}
    for k, vals in edges.items():
        for x in vals:
            v.append(("range-boundary", m702ref.encode(**dict(base, **{k: x}))))
    for _ in range(300):
        p = plausible(rng)
        k = rng.choice(list(edges))
        p[k] = {"pm25": rng.randint(1000, 65535), "pm10": rng.randint(1001, 65535), "tvoc": rng.randint(2001, 65535),
                "eco2": rng.choice([rng.randint(0, 399), rng.randint(5001, 65535)]), "ech2o": rng.randint(1001, 65535),
                "tc10": rng.choice([rng.randint(-1279, -401), rng.randint(1001, 1279)]), "rh10": rng.randint(1001, 2559)}[k]
        v.append(("out-of-range", m702ref.encode(**p)))
    # fraction bytes above 9: the sources do not say what they mean
    for _ in range(500):
        f = bytearray(m702ref.encode(**plausible(rng)))
        which = rng.randrange(3)
        if which in (0, 2):
            f[13] = rng.randint(10, 255)
        if which in (1, 2):
            f[15] = rng.randint(10, 255)
        v.append(("fraction-byte-above-9", with_cksum(f[:16])))
    for _ in range(1000):
        v.append(("random-payload", with_cksum(bytes([0x3C, 0x02]) + bytes(rng.getrandbits(8) for _ in range(14)))))
    for payload in (bytes(14), bytes([0xFF] * 14), bytes([0x3C, 0x02] * 7), bytes([0x80] * 14)):
        v.append(("random-payload", with_cksum(bytes([0x3C, 0x02]) + payload)))
    fixed = m702ref.encode(**base)
    for c in range(256):
        v.append(("every-checksum-byte", fixed[:16] + bytes([c])))
    for _ in range(500):
        f = bytearray(m702ref.encode(**plausible(rng)))
        f[16] = (f[16] + rng.choice([x for x in range(1, 256) if x != 0x80])) & 0xFF
        v.append(("bad-checksum", bytes(f)))
    for _ in range(300):
        f = bytearray(m702ref.encode(**plausible(rng, neg=rng.random() < 0.3)))
        f[16] ^= 0x80
        v.append(("checksum-off-0x80", bytes(f)))
    for _ in range(200):
        f = bytearray(m702ref.encode(**plausible(rng)))
        i = rng.randrange(2)
        f[i] = rng.choice([x for x in range(256) if x != f[i]])
        v.append(("bad-header", with_cksum(f[:16])))
    return v


def gen_streams(rng):
    v = []

    def good():
        return m702ref.encode(**plausible(rng, neg=rng.random() < 0.15))

    def noise(n):
        return bytes(rng.getrandbits(8) for _ in range(n))

    def chunks():
        return ",".join(str(rng.randint(1, 40)) for _ in range(rng.randint(1, 12)))

    crafted = [
        ("back-to-back", good() + good() + good()),
        ("false header then frame", bytes([0x3C, 0x02]) + noise(5) + good() + good()),
        ("false header 16 bytes before frame", bytes([0x3C, 0x02]) + bytes(14) + good()),
        ("lone 3C then frame", bytes([0x3C]) + good()),
        ("3C 3C 02", bytes([0x3C]) + good() + bytes([0x3C, 0x3C]) + good()),
        ("header bytes inside payload (rh 60.2)", m702ref.encode(450, 10, 100, 20, 30, 250, 602) + good()),
        ("header bytes inside a bad frame", (lambda f: bytes(f[:16]) + bytes([f[16] ^ 0x55]))(m702ref.encode(450, 10, 100, 20, 30, 250, 602)) + good()),
        ("truncated frame then frame", good()[:9] + good()),
        ("frame, noise, frame", good() + noise(40) + good()),
        ("nothing but 3C", bytes([0x3C] * 60) + good()),
        ("nothing but 3C 02", bytes([0x3C, 0x02] * 40) + good()),
        ("zeros", bytes(100) + good()),
    ]
    for name, data in crafted:
        v.append(("crafted: " + name, data, chunks()))
        v.append(("crafted: " + name, data, "1"))
    for _ in range(400):
        parts = []
        for _ in range(rng.randint(2, 14)):
            r = rng.random()
            if r < 0.45:
                parts.append(good())
            elif r < 0.6:
                parts.append(noise(rng.randint(1, 30)))
            elif r < 0.7:
                parts.append(bytes([0x3C, 0x02]) + noise(rng.randint(0, 20)))
            elif r < 0.8:
                parts.append(good()[:rng.randint(1, 16)])
            elif r < 0.9:
                f = bytearray(good())
                f[16] ^= rng.choice([0x80, 0x01, 0x55])
                parts.append(bytes(f))
            else:
                parts.append(bytes([0x3C]))
        v.append(("random stream", b"".join(parts), chunks()))
    return v


# --------------------------------------------------------------------------- running

def run_impl(cmd, lines):
    p = subprocess.run(cmd, input="\n".join(lines) + "\n", capture_output=True, text=True)
    if p.returncode != 0:
        return None, (p.stderr or p.stdout)[-1500:]
    out = p.stdout.splitlines()
    if len(out) != len(lines):
        return None, "expected %d output lines, got %d. stderr: %s" % (len(lines), len(out), p.stderr[-500:])
    return [parse(o) for o in out], None


def parse(line):
    ev = []
    if line.strip() == "-":
        return ev
    for part in line.split(";"):
        t = part.split()
        e = {"st": t[0], "raw": t[1] if len(t) > 1 else ""}
        if t[0] in ("ok", "range"):
            e["f"] = dict(zip(m702ref.FIELDS, map(int, t[2:9])))
            e["frac"] = t[9] if len(t) > 9 else "?"
            e["extra"] = t[10:]
        ev.append(e)
    return ev


def js_text(t10):
    """How JavaScript prints a number with one decimal: 27.4, 27, -0.5, 0."""
    sign = "-" if t10 < 0 else ""
    a = abs(t10)
    return sign + (str(a // 10) if a % 10 == 0 else "%d.%d" % (a // 10, a % 10))


def ref_frame(frame):
    # Contract of 26 Dec, round two: every checksum-valid frame is a reading, whatever its
    # values; a fraction byte above 9 is read as 9 and flagged.
    st = m702ref.classify(frame)
    if st == "ok":
        return [{"st": "ok", "raw": frame.hex(), "f": m702ref.fields(frame), "frac": "1" if m702ref.frac_gt9(frame) else "0"}]
    if st == "header":
        return []
    return [{"st": st, "raw": frame.hex()}]


def ref_stream(data):
    ev = []
    for _, st, fr in m702ref.stream_decode(data):
        if st == "ok":
            ev.append({"st": "ok", "raw": fr.hex(), "f": m702ref.fields(fr), "frac": "1" if m702ref.frac_gt9(fr) else "0"})
        else:
            ev.append({"st": st, "raw": fr.hex()})
    return ev


def norm(ev, merge_range, framing_only=False):
    """Comparable form. merge_range: the bridge decoder has no range status (ranges are a
    quality flag there), so range and ok are compared as the same thing. framing_only: compare
    which 17-byte candidates were accepted or refused, not the decoded fields (streams; the
    fields are compared frame by frame)."""
    out = []
    for e in ev:
        st = e["st"]
        if st == "header":
            continue
        if (merge_range or framing_only) and st == "range":
            st = "ok"
        out.append((st, e["raw"], (tuple(sorted(e["f"].items())), e.get("frac")) if "f" in e and not framing_only else None))
    return out


def compare(rp, title, cats, a_list, b_list, merge_range, a_name, b_name, vectors, framing_only=False):
    by_cat = {}
    for i, cat in enumerate(cats):
        d = by_cat.setdefault(cat, [0, 0, []])
        d[0] += 1
        if norm(a_list[i], merge_range, framing_only) != norm(b_list[i], merge_range, framing_only):
            d[1] += 1
            if len(d[2]) < 2:
                d[2].append("input %s -> %s: %s | %s: %s" % (
                    vectors[i].hex() if len(vectors[i]) <= 40 else vectors[i][:40].hex() + "...",
                    a_name, show(a_list[i]), b_name, show(b_list[i])))
    for cat in sorted(by_cat):
        n, bad, ex = by_cat[cat]
        rp.ok(bad == 0, "%s: %s (%d vectors)" % (title, cat, n), "%d differ. %s" % (bad, " || ".join(ex)))


def show(ev):
    if not ev:
        return "no event"
    out = []
    for e in ev[:4]:
        if "f" in e:
            f = e["f"]
            out.append("%s tc=%s rh=%s pm25=%d pm10=%d tvoc=%d eco2=%d ech2o=%d frac_gt9=%s" % (
                e["st"], f["tc10"] / 10.0, f["rh10"] / 10.0, f["pm25"], f["pm10"], f["tvoc"], f["eco2"], f["ech2o"], e.get("frac")))
        else:
            out.append(e["st"])
    return "; ".join(out) + (" ...(%d events)" % len(ev) if len(ev) > 4 else "")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--station-dir", default=os.path.join(report.BUILD, "wt-station", "station"))
    ap.add_argument("--seed", type=int, default=20261226)
    a = ap.parse_args()
    rp = report.Report("decoder-diff")
    rng = random.Random(a.seed)
    frames = gen_frames(rng)
    streams = gen_streams(rng)
    f_lines = ["F " + f.hex() for _, f in frames]
    s_lines = ["S %s %s" % (d.hex(), c) for _, d, c in streams]
    f_cats = [c for c, _ in frames]
    s_cats = [c.split(":")[0] if c.startswith("crafted") else c for c, _, _ in streams]
    f_vec = [f for _, f in frames]
    s_vec = [d for _, d, _ in streams]
    rp.info("synthetic test vectors: %d frames, %d streams, seed %d" % (len(frames), len(streams), a.seed))

    ref_f = [ref_frame(f) for f in f_vec]
    ref_s = [ref_stream(d) for d in s_vec]

    # ---- bridge decoder
    js_path = os.path.join(a.station_dir, "bridge", "src", "m702.js")
    js_f = js_s = None
    if not os.path.isfile(js_path):
        rp.skip("bridge decoder", "%s does not exist yet" % js_path)
    else:
        cmd = [node20(), os.path.join(HERE, "js_harness.mjs"), js_path]
        js_f, err = run_impl(cmd, f_lines)
        js_s, err2 = run_impl(cmd, s_lines)
        if js_f is None or js_s is None:
            rp.fail("bridge decoder harness runs", err or err2)
            js_f = js_s = None
        else:
            compare(rp, "bridge decoder = reference, frames", f_cats, js_f, ref_f, True, "bridge", "reference", f_vec)
            compare(rp, "bridge decoder = reference, stream framing", s_cats, js_s, ref_s, True, "bridge", "reference", s_vec, True)
            bad = []
            for ev in js_f:
                for e in ev:
                    if "f" in e and (e["extra"][0] != js_text(e["f"]["tc10"]) or e["extra"][1] != js_text(e["f"]["rh10"])):
                        bad.append("%s -> tc %s rh %s" % (e["raw"], e["extra"][0], e["extra"][1]))
            rp.ok(not bad, "bridge decoder: temperature and humidity are exact one-decimal numbers (no float noise, no -0)", "%d bad, e.g. %s" % (len(bad), bad[:3]))
            one, _ = run_impl(cmd, ["S %s 1" % d.hex() for d in s_vec])
            big, _ = run_impl(cmd, ["S %s 100000" % d.hex() for d in s_vec])
            same = one is not None and big is not None and all(
                norm(x, False) == norm(y, False) == norm(z, False) for x, y, z in zip(one, big, js_s))
            rp.ok(same, "bridge stream decoder: result does not depend on how the bytes are chunked (%d streams, 3 chunkings)" % len(s_vec))

    # ---- firmware parser
    fw_dir = os.path.join(a.station_dir, "firmware", "fahsai_station")
    fw_f = fw_s = None
    if not os.path.isfile(os.path.join(fw_dir, "m702.cpp")):
        rp.skip("firmware parser", "%s/m702.cpp does not exist yet" % fw_dir)
    else:
        os.makedirs(BUILD_DIR, exist_ok=True)
        exe = os.path.join(BUILD_DIR, "native_harness")
        cc = ["clang++", "-std=c++11", "-Wall", "-Wextra", "-O1", "-g", "-fsanitize=address,undefined", "-fno-sanitize-recover=undefined",
              "-I", fw_dir, os.path.join(HERE, "native_harness.cpp"), os.path.join(fw_dir, "m702.cpp"), "-o", exe]
        p = subprocess.run(cc, capture_output=True, text=True)
        if p.returncode != 0:
            rp.fail("firmware parser compiles natively (no Arduino dependency)", p.stderr[-1200:])
        else:
            warn = [line for line in p.stderr.splitlines() if "warning:" in line and "m702.cpp" in line]
            rp.ok(not warn, "firmware parser compiles natively with -Wall -Wextra, no warnings", "; ".join(warn[:3]), warn=True)
            fw_f, err = run_impl([exe], f_lines)
            fw_s, err2 = run_impl([exe], s_lines)
            if fw_f is None or fw_s is None:
                rp.fail("firmware parser runs under ASan and UBSan without a memory or undefined-behaviour error", err or err2)
                fw_f = fw_s = None
            else:
                rp.add("PASS", "firmware parser runs under ASan and UBSan without a memory or undefined-behaviour error")
                cm = sum(1 for ev in fw_f + fw_s for e in ev if e["st"] == "counter_mismatch")
                rp.ok(cm == 0, "firmware parser: counters agree with the events returned", "%d vectors" % cm)
                for lst in (fw_f, fw_s):
                    for ev in lst:
                        ev[:] = [e for e in ev if e["st"] != "counter_mismatch"]
                compare(rp, "firmware parser = reference, frames", f_cats, fw_f, ref_f, False, "firmware", "reference", f_vec)
                compare(rp, "firmware parser = reference, stream framing", s_cats, fw_s, ref_s, False, "firmware", "reference", s_vec, True)

    if fw_f is not None:
        dropped = sum(1 for cat, ev in zip(f_cats, fw_f) if cat in ("range-boundary", "out-of-range", "random-payload") and not any(e["st"] == "ok" for e in ev))
        total = sum(1 for cat in f_cats if cat in ("range-boundary", "out-of-range", "random-payload"))
        rp.ok(dropped == 0, "firmware parser turns every checksum-valid frame into a reading, whatever its values (%d frames with out-of-range values)" % total, "%d produced no reading" % dropped)

    # ---- what matters at run time: does the bridge agree with what the firmware sends?
    if fw_f is not None and js_f is not None:
        compare(rp, "firmware = bridge decoder, frames", f_cats, fw_f, js_f, True, "firmware", "bridge", f_vec)
        compare(rp, "firmware = bridge decoder, stream framing", s_cats, fw_s, js_s, True, "firmware", "bridge", s_vec, True)
        # a reading the firmware emits but whose fields the bridge decodes differently is rejected by the bridge
        rej = {}
        for cat, fw, js in zip(f_cats, fw_f, js_f):
            for e in fw:
                if e["st"] == "ok":
                    j = [x for x in js if x["st"] == "ok"]
                    if not j or j[0]["f"] != e["f"]:
                        rej[cat] = rej.get(cat, 0) + 1
        rp.ok(not rej, "every reading the firmware would emit re-verifies in the bridge decoder", "would be rejected by the bridge as a field mismatch: %s" % rej)
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
