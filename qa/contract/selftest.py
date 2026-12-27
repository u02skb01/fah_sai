#!/usr/bin/env python3
"""Self-test of the QA checkers: each checker must accept a correct document and
must catch each planted defect. Every document built here is a synthetic test
fixture ("fixture": true) written under qa/.out/selftest/ only.
"""
import copy
import hashlib
import io
import json
import os
import struct
import sys
import zlib
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, HERE)
import m702ref              # noqa: E402
import report               # noqa: E402
import check_analysis       # noqa: E402
import validate_telemetry   # noqa: E402

WORK = os.path.join(report.OUT, "selftest")


def png(path, size=480):
    raw = b"".join(b"\x00" + b"\x7f" * size for _ in range(size))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(data)
    return "0x" + hashlib.sha256(data).hexdigest()


def base_analysis(d):
    os.makedirs(d, exist_ok=True)
    imgs = []
    for kind, date, date_b, px, sc in (("truecolor", "2025-03-04", None, 10, 4), ("truecolor", "2025-03-14", None, 10, 4),
                                       ("falsecolor", "2025-03-04", None, 20, 8), ("falsecolor", "2025-03-14", None, 20, 8),
                                       ("nbr", "2025-03-04", None, 20, 8), ("nbr", "2025-03-14", None, 20, 8),
                                       ("dnbr", "2025-03-04", "2025-03-14", 20, 8)):
        fn = "%s_%s%s.png" % (kind, date, "_" + date_b if date_b else "")
        imgs.append({"kind": kind, "date": date, "date_b": date_b, "file": fn, "sha256": png(os.path.join(d, fn)), "bands": "test",
                     "pixel_m": px, "scale": sc, "extent_m": 1200, "plot_outline": True, "legend": {"min": 0, "max": 1}})
    scenes = [{"id": "S2B_47QMB_202503%02d_0_L2A" % day, "date": "2025-03-%02d" % day, "cloud_cover_pct": 3.1, "clear_share": 1.0,
               "used": True, "excluded_reason": None, "nbr": {"mean": 0.41, "median": 0.42, "p10": 0.30, "p90": 0.50}}
              for day in (4, 6, 8, 10, 12, 14)]
    scenes.append({"id": "S2B_47QMB_20250316_0_L2A", "date": "2025-03-16", "cloud_cover_pct": 30.0, "clear_share": 0.2, "used": False,
                   "excluded_reason": "cloud_in_plot", "nbr": None})
    return {
        "schema": "fahsai.analysis/1", "fixture": True, "generated_at": "2026-12-26T13:05:00Z",
        "generator": {"package": "qa-selftest", "version": "0", "git": "none", "node": "none"},
        "plot": {"id": "selftest", "name": "QA self-test (invented)", "participants": "invented",
                 "season": {"start": "2025-01-01", "end": "2025-05-31"}, "size_m": 400, "location": {"public": False}},
        "onchain_evidence": None,
        "rule": {"constants": dict(check_analysis.CONSTANTS), "fire_test": "square_max_offset", "result": "burned",
                 "trace": [{"test": "enough_images", "value": 6, "threshold": 6, "pass": True},
                           {"test": "scar_share", "value": 0.9, "threshold": 0.2, "pass": True},
                           {"test": "fire_point_match", "value": 1, "threshold": 1, "pass": True}], "unclear_reason": None},
        "scenes": scenes,
        "pair": {"before": "2025-03-04", "after": "2025-03-14", "gap_days": 10,
                 "dnbr": {"mean": 0.38, "median": 0.40, "share_rule": 0.9, "histogram": {"edges": [-0.2, 0.0, 0.27, 1.0], "counts": [10, 30, 360]}}},
        "fire_points": [{"source": "VIIRS S-NPP", "used_by_rule": True, "date": "2025-03-12", "time_utc": "0546", "confidence": "n", "frp_mw": 13.55,
                         "scan_km": 0.39, "track_km": 0.36, "offset_m": None, "distance_m": None, "rule_offset_m": None, "offset_withheld": True}],
        "quality": {"scenes_found": 7, "scenes_used": 6, "excluded_cloud": 1, "max_gap_days": 2,
                    "uncovered_at_season_start_days": 62, "uncovered_at_season_end_days": 78, "longest_uncovered_days": 78,
                    "longest_uncovered": {"from": "2025-03-14", "to": "2025-05-31", "kind": "season_end"},
                    "warnings": [{"code": "long_gap", "text": "The longest stretch without a clear image is 78 days.", "days": 78},
                                 {"code": "plot_is_point_not_boundary", "text": "The plot is a square around a point, not a surveyed boundary."}]},
        "images": imgs,
        "sources": [{"name": "synthetic", "url": "https://example.invalid/x.csv", "retrieved_at": "2026-12-26T13:00:00Z", "sha256": "0x" + "0" * 64}],
        "limits": ["Synthetic self-test document, not evidence of anything."],
    }


def run_analysis(doc, name, text=None):
    d = os.path.join(WORK, "analysis")
    path = os.path.join(d, "analysis.json")
    with open(path, "w") as fh:
        fh.write(text if text is not None else json.dumps(doc))
    rp = report.Report("selftest-inner-" + name)
    with redirect_stdout(io.StringIO()):
        check_analysis.check_file(rp, path, allow_fixture=True, label=name)
    shape = [r for r in rp.rows if "shape" in r[1] or "parses" in r[1]]
    priv = [r for r in rp.rows if "no coordinate" in r[1] or r[1].endswith("privacy")]
    return (shape[0][0] if shape else None), (priv[0][0] if priv else None), rp.rows


def main():
    rp = report.Report("qa-selftest")
    # reference codec
    fr = m702ref.encode(412, 8, 103, 12, 15, 274, 512)
    rp.ok(fr.hex() == "3c02019c00080067000c000f1b043302b9" and m702ref.decode(fr)[0] == "ok", "reference codec: hand-summed vector")
    rp.ok(m702ref.encode(400, 0, 0, 1, 2, -273, 300)[12] == 0x9B, "reference codec: -27.3 C sets 0x9B")
    # telemetry validator
    rec = {"schema": "fahsai.telemetry/1", "fixture": True,
           "source": {"kind": "dev_fixture", "board": "uno_r4", "sensor": "M702-UART", "fw": "qa", "boot": "00000001"},
           "site": {"id": "qa", "label": "QA self-test, not a measurement", "indoor": True}, "host_ts": "2026-12-26T12:00:00.000Z",
           "seq": 1, "up_ms": 1, "raw": fr.hex(), "measured": {"pm25_ugm3": 12, "pm10_ugm3": 15, "temp_c": 27.4, "rh_pct": 51.2},
           "indicative": {"tvoc_ugm3": 103}, "estimated": {"eco2_ppm": 412, "ech2o_ugm3": 8}, "quality": {"ok": True, "flags": []}}
    rp.ok(not validate_telemetry.check_record(rec)[0], "telemetry validator accepts a correct record", str(validate_telemetry.check_record(rec)[0]))

    def mut(fn):
        r = copy.deepcopy(rec)
        fn(r)
        return bool(validate_telemetry.check_record(r)[0])
    cases = {
        "missing key": lambda r: r.pop("site"),
        "extra key": lambda r: r.update(extra=1),
        "fixture true but live_device": lambda r: r["source"].update(kind="live_device"),
        "fixture false but dev_fixture": lambda r: r.update(fixture=False),
        "value differs from raw frame": lambda r: r["measured"].update(pm25_ugm3=13),
        "raw with bad checksum": lambda r: r.update(raw=fr.hex()[:-2] + "00"),
        "ok true with range flag": lambda r: r["quality"].update(flags=["range"]),
        "ok false with only warmup": lambda r: r["quality"].update(ok=False, flags=["warmup"]),
        "unknown flag": lambda r: r["quality"].update(flags=["fine"]),
        "voc_range without a VOC value out of range": lambda r: r["quality"].update(flags=["voc_range"]),
        "ok false with only voc_range": lambda r: (r.update(raw=m702ref.encode(300, 8, 103, 12, 15, 274, 512).hex()), r["estimated"].update(eco2_ppm=300), r["quality"].update(ok=False, flags=["voc_range"])),
        "eCO2 300 after warm-up without voc_range": lambda r: (r.update(raw=m702ref.encode(300, 8, 103, 12, 15, 274, 512).hex()), r["estimated"].update(eco2_ppm=300)),
        "range flag for a VOC value only": lambda r: (r.update(raw=m702ref.encode(300, 8, 103, 12, 15, 274, 512).hex()), r["estimated"].update(eco2_ppm=300), r["quality"].update(ok=False, flags=["range"])),
        "PM2.5 1200 without range": lambda r: (r.update(raw=m702ref.encode(412, 8, 103, 1200, 15, 274, 512).hex()), r["measured"].update(pm25_ugm3=1200)),
        "seq as string": lambda r: r.update(seq="1"),
        "host_ts not a date-time": lambda r: r.update(host_ts="yesterday"),
    }
    for name, fn in cases.items():
        rp.ok(mut(fn), "telemetry validator catches: " + name)

    # analysis checker
    d = os.path.join(WORK, "analysis")
    base = base_analysis(d)
    shape, priv, rows = run_analysis(base, "baseline")
    rp.ok(shape == "PASS" and priv == "PASS", "analysis checker accepts a correct non-public document", str([r for r in rows if r[0] in ("FAIL",)])[:600])

    def amut(name, fn, want_shape=None, want_priv=None, text=None):
        doc = copy.deepcopy(base)
        if fn:
            fn(doc)
        shape, priv, rows = run_analysis(doc, name, text)
        ok = (want_shape is None or shape == want_shape) and (want_priv is None or priv == want_priv)
        rp.ok(ok, "analysis checker catches: " + name, "shape=%s privacy=%s" % (shape, priv))

    amut("coordinates in plot.location while public is false", lambda x: x["plot"]["location"].update(lon=98.4, lat=18.5), want_priv="FAIL")
    amut("bbox_lonlat on an image while public is false", lambda x: x["images"][0].update(bbox_lonlat=[98.39, 18.49, 98.41, 18.51]), want_priv="FAIL")
    amut("lon/lat on a fire point while public is false", lambda x: x["fire_points"][0].update(lon=98.4012, lat=18.5012), want_priv="FAIL")
    amut("UTM box under a neutral key name", lambda x: x["pair"].update(window=[432800, 2025280, 433200, 2025680]), want_priv="FAIL")
    amut("coordinate pair under a neutral key name", lambda x: x["quality"].update(where=[98.3661, 18.3183]), want_priv="FAIL")
    amut("coordinates inside a text", lambda x: x["limits"].append("The plot centre is at 98.3661, 18.3183 in the valley."), want_priv="FAIL")
    amut("scene footprint geometry", lambda x: x["scenes"][0].update(geometry={"type": "Polygon", "coordinates": []}), want_priv="FAIL")
    amut("image hash that does not match", lambda x: x["images"][0].update(sha256="0x" + "1" * 64), want_shape="FAIL")
    amut("image file that does not exist", lambda x: x["images"][0].update(file="missing.png"), want_shape="FAIL")
    amut("scenes_found that does not match the scene list", lambda x: x["quality"].update(scenes_found=61), want_shape="FAIL")
    amut("only used scenes counted", lambda x: x["quality"].update(scenes_used=7), want_shape="FAIL")
    amut("result outside the enumeration", lambda x: x["rule"].update(result="burnt"), want_shape="FAIL")
    amut("unclear without a reason", lambda x: x["rule"].update(result="unclear"), want_shape="FAIL")
    amut("trace pass that contradicts its numbers", lambda x: x["rule"]["trace"][1].update(value=0.1), want_shape="FAIL")
    amut("changed rule constant", lambda x: x["rule"]["constants"].update(scarShare=0.15), want_shape="FAIL")
    amut("null where a number is required (NaN in JavaScript)", lambda x: x["pair"]["dnbr"].update(mean=None), want_shape="FAIL")
    amut("NaN token", None, want_shape="FAIL", text=json.dumps(base).replace('"mean": 0.38', '"mean": NaN'))
    amut("missing plot_is_point_not_boundary warning", lambda x: x["quality"].update(warnings=x["quality"]["warnings"][:1]), want_shape="FAIL")
    amut("offset from a fire point published while public is false", lambda x: x["fire_points"][0].update(offset_m={"east": 120, "north": -80}), want_priv="FAIL")
    amut("distance to a fire point published while public is false", lambda x: x["fire_points"][0].update(distance_m=144), want_priv="FAIL")
    amut("rule offset published while public is false", lambda x: x["fire_points"][0].update(rule_offset_m=120.0), want_priv="FAIL")
    amut("context detection listed while public is false", lambda x: x["fire_points"].append(dict(x["fire_points"][0], used_by_rule=False)), want_priv="FAIL")
    amut("long_gap warning that disagrees with longest_uncovered_days", lambda x: x["quality"]["warnings"][0].update(days=23, text="The longest stretch is 23 days."), want_shape="FAIL")
    amut("long_gap missing although 78 days are uncovered", lambda x: x["quality"].update(warnings=x["quality"]["warnings"][1:]), want_shape="FAIL")
    amut("max_gap_days that is not the longest gap between used images", lambda x: x["quality"].update(max_gap_days=11), want_shape="FAIL")
    amut("longest_uncovered_days that is not the largest of the three", lambda x: x["quality"].update(longest_uncovered_days=62, longest_uncovered={"from": "2025-01-01", "to": "2025-03-04", "kind": "season_start"}), want_shape="FAIL")
    amut("fire test other than the square", lambda x: x["rule"].update(fire_test="circle"), want_shape="FAIL")
    amut("participants not marked invented", lambda x: x["plot"].update(participants="real"), want_shape="FAIL")
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
