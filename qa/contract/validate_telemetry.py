#!/usr/bin/env python3
"""Validate fahsai.telemetry/1 records against shared/schemas/telemetry.schema.json,
plus the semantic rules the documents state (05_SHARED_INTERFACES.md section 2,
CODEX_A_HARDWARE.md milestone 3).

  validate_telemetry.py [--expect-fixture | --expect-live] <file.json | file.ndjson> ...

Exit 0 when every record passes, 1 on any failure, 3 when there was nothing to check.
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
import m702ref      # noqa: E402
import minischema   # noqa: E402
import report       # noqa: E402

SCHEMA_PATH = os.path.join(report.BUILD, "shared", "schemas", "telemetry.schema.json")
_schema = None


def schema():
    global _schema
    if _schema is None:
        with open(SCHEMA_PATH) as fh:
            _schema = json.load(fh)
    return _schema


def check_record(rec, expect_fixture=None):
    """Return (errors, warnings) for one record."""
    errs = list(minischema.validate(rec, schema()))
    warns = []
    if errs:
        return errs, warns
    # fixture and source.kind must agree: a fixture is never a live_device.
    if rec["fixture"] != (rec["source"]["kind"] == "dev_fixture"):
        errs.append("fixture=%r but source.kind=%r" % (rec["fixture"], rec["source"]["kind"]))
    if expect_fixture is True and not (rec["fixture"] is True and rec["source"]["kind"] == "dev_fixture"):
        errs.append("expected a fixture record, got fixture=%r kind=%r" % (rec["fixture"], rec["source"]["kind"]))
    if expect_fixture is False and rec["fixture"] is not False:
        errs.append("expected a live record, got fixture=%r" % rec["fixture"])
    # raw frame must really encode the served values.
    frame = bytes.fromhex(rec["raw"])
    st, f = m702ref.decode(frame)
    if st != "ok":
        errs.append("raw frame is not valid (%s)" % st)
        return errs, warns
    got = {"pm25": rec["measured"]["pm25_ugm3"], "pm10": rec["measured"]["pm10_ugm3"],
           "tc10": m702ref.to10(rec["measured"]["temp_c"]), "rh10": m702ref.to10(rec["measured"]["rh_pct"]),
           "tvoc": rec["indicative"]["tvoc_ugm3"], "eco2": rec["estimated"]["eco2_ppm"],
           "ech2o": rec["estimated"]["ech2o_ugm3"]}
    for k in m702ref.FIELDS:
        if got[k] != f[k]:
            errs.append("%s served as %r but raw frame says %r" % (k, got[k], f[k]))
    for k, v in (("temp_c", rec["measured"]["temp_c"]), ("rh_pct", rec["measured"]["rh_pct"])):
        if abs(v * 10 - round(v * 10)) > 1e-6:
            errs.append("%s=%r has more precision than the frame carries" % (k, v))
    # quality (contract of 26 Dec, round two)
    flags = rec["quality"]["flags"]
    if len(set(flags)) != len(flags):
        errs.append("duplicate quality flags %r" % flags)
    want_ok = not ("range" in flags or "stuck" in flags)
    if rec["quality"]["ok"] != want_ok:
        errs.append("quality.ok=%r with flags %r (ok is false exactly for range and stuck; warmup and voc_range leave it true)"
                    % (rec["quality"]["ok"], flags))
    rh = f["rh10"] / 10.0
    if rh <= 85 and "rh_high" in flags:
        errs.append("rh=%.1f but rh_high set" % rh)
    if 85 < rh <= 100 and "rh_high" not in flags:
        errs.append("rh=%.1f but rh_high missing" % rh)
    # range: PM2.5, PM10, temperature, humidity only
    bad_measured = [k for k in m702ref.MEASURED if not m702ref.RANGES[k][0] <= f[k] <= m702ref.RANGES[k][1]]
    if bad_measured and "range" not in flags:
        errs.append("%s outside the stated range but no range flag" % ",".join(bad_measured))
    if not bad_measured and "range" in flags:
        errs.append("range flag although PM2.5, PM10, temperature and humidity are inside their stated ranges: %r" % f)
    # voc_range: TVOC, eCO2, eCH2O, only after warm-up
    bad_voc = [k for k in m702ref.VOC_DERIVED if not m702ref.RANGES[k][0] <= f[k] <= m702ref.RANGES[k][1]]
    if "warmup" in flags:
        if "voc_range" in flags:
            errs.append("voc_range together with warmup (the VOC channels are not judged while warming up)")
    else:
        if bad_voc and "voc_range" not in flags:
            errs.append("%s outside the stated range after warm-up but no voc_range flag" % ",".join(bad_voc))
        if not bad_voc and "voc_range" in flags:
            errs.append("voc_range flag although TVOC, eCO2 and eCH2O are inside their stated ranges: %r" % f)
    return errs, warns


def iter_records(path):
    with open(path) as fh:
        text = fh.read()
    if path.endswith(".ndjson") or path.endswith(".jsonl"):
        for n, line in enumerate(text.splitlines(), 1):
            if line.strip():
                try:
                    yield "%s:%d" % (path, n), json.loads(line)
                except ValueError as exc:
                    yield "%s:%d" % (path, n), exc
    else:
        try:
            doc = json.loads(text)
        except ValueError as exc:
            yield path, exc
            return
        if isinstance(doc, dict) and isinstance(doc.get("records"), list):
            for i, r in enumerate(doc["records"]):
                yield "%s#records/%d" % (path, i), r
        elif isinstance(doc, dict) and "record" in doc and "state" in doc:
            if doc["record"] is not None:
                yield path + "#record", doc["record"]
        elif isinstance(doc, list):
            for i, r in enumerate(doc):
                yield "%s#%d" % (path, i), r
        else:
            yield path, doc


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--expect-fixture", action="store_true")
    g.add_argument("--expect-live", action="store_true")
    ap.add_argument("--semantics-warn", action="append", default=[], metavar="FILE",
                    help="for this file a semantic problem is a warning (hand-written fixtures); schema problems still fail")
    ap.add_argument("files", nargs="+")
    a = ap.parse_args()
    expect = True if a.expect_fixture else False if a.expect_live else None
    rp = report.Report("telemetry-contract")
    n = bad = 0
    soft = {os.path.abspath(x) for x in a.semantics_warn}
    for path in a.files + [x for x in a.semantics_warn if x not in a.files]:
        if not os.path.exists(path):
            rp.skip(path, "file not found")
            continue
        kinds = {}
        for where, rec in iter_records(path):
            n += 1
            if isinstance(rec, Exception):
                bad += 1
                rp.fail(where, "not JSON: %s" % rec)
                continue
            errs, warns = check_record(rec, expect)
            if isinstance(rec, dict) and isinstance(rec.get("source"), dict):
                k = "fixture" if rec.get("fixture") else "live"
                kinds[k] = kinds.get(k, 0) + 1
            for w in warns:
                rp.warn(where, w)
            if errs and os.path.abspath(path) in soft and not minischema.validate(rec, schema()):
                rp.warn(where, "schema-valid, but not a record the bridge could produce under the current rules: " + "; ".join(errs))
            elif errs:
                bad += 1
                rp.fail(where, "; ".join(errs))
        rp.info("%s: %s" % (os.path.relpath(path, report.BUILD), ", ".join("%d %s" % (v, k) for k, v in sorted(kinds.items())) or "no records"))
    if n:
        rp.ok(bad == 0, "%d telemetry record(s) valid against the schema and semantic rules" % n, "%d of %d failed" % (bad, n))
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
