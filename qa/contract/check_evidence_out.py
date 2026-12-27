#!/usr/bin/env python3
"""Check an evidence-lab out/ directory as far as the documents define it:
index.json (fahsai.evidence-index/1), every <plot>/analysis.json,
region/region.json (fahsai.region/1), scan/scan-summary.json (fahsai.scan/1),
and a re-identification test for non-public plots.

  check_evidence_out.py <path to evidence-lab/out> [--fixtures-dir <evidence-lab/test>]

The re-identification test joins the fire points of a non-public analysis to the
public fire points in region.json by date and radiative power. If the join is
unique, the published offset in metres gives away the plot position. The tool
reports only how many points matched; it never prints a derived position.
"""
import argparse
import datetime
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
sys.path.insert(0, HERE)
import report            # noqa: E402
import check_analysis    # noqa: E402
from report import is_num, walk  # noqa: E402

BOX = [98.2, 18.3, 98.6, 18.8]
SEASON = ("2025-01-01", "2025-05-31")


def load(rp, path, label):
    try:
        return report.load_json_strict(path)[0]
    except Exception as exc:  # noqa: BLE001
        rp.fail("%s parses as strict JSON" % label, "%s: %s" % (type(exc).__name__, exc))
        return None


def common(doc, schema_id, errs, warns=None):
    if not isinstance(doc, dict):
        errs.append("top level is not an object")
        return False
    if doc.get("schema") != schema_id:
        errs.append("schema is %r, expected %r" % (doc.get("schema"), schema_id))
    if "fixture" in doc and doc["fixture"] is not False:
        errs.append("fixture is %r in out/: real data only" % doc["fixture"])
    if "fixture" not in doc:
        msg = "no top-level 'fixture' key (05_SHARED_INTERFACES.md: every JSON document carries schema and fixture)"
        (warns if warns is not None else errs).append(msg)
    if not (isinstance(doc.get("generated_at"), str) and check_analysis.DATETIME.match(doc["generated_at"])):
        errs.append("generated_at missing or not a date-time")
    for ptr, v in walk(doc):
        if isinstance(v, float) and v != v:
            errs.append("%s: non-finite number" % ptr)
    return True


def find_points(doc):
    """Find the fire point list: the longest list of objects that carry lon, lat and date."""
    best = (None, [])
    for ptr, v in walk(doc):
        if isinstance(v, list) and v and all(isinstance(x, dict) and "lon" in x and "lat" in x and "date" in x for x in v):
            if len(v) > len(best[1]):
                best = (ptr, v)
    return best


def check_index(rp, out):
    path = os.path.join(out, "index.json")
    if not os.path.isfile(path):
        rp.skip("index.json", "not produced yet")
        return None
    doc = load(rp, path, "index.json")
    if doc is None:
        return None
    errs, warns = [], []
    if common(doc, "fahsai.evidence-index/1", errs):
        plots = doc.get("plots")
        if not isinstance(plots, list):
            errs.append("plots: missing or not a list")
            plots = []
        listed = set()
        for i, p in enumerate(plots):
            if not isinstance(p, dict):
                errs.append("plots/%d: not an object" % i)
                continue
            for k in ("id", "dir", "analysis"):
                if not isinstance(p.get(k), str):
                    errs.append("plots/%d/%s: missing or not a string" % (i, k))
            if not isinstance(p.get("location_public"), bool):
                errs.append("plots/%d/location_public: missing or not a boolean" % i)
            if isinstance(p.get("analysis"), str):
                ap_ = os.path.normpath(os.path.join(out, p["analysis"]))
                listed.add(ap_)
                if not ap_.startswith(os.path.normpath(out) + os.sep):
                    errs.append("plots/%d/analysis points outside out/" % i)
                elif not os.path.isfile(ap_):
                    errs.append("plots/%d/analysis %r does not exist" % (i, p["analysis"]))
                else:
                    try:
                        an = report.load_json_strict(ap_)[0]
                        loc = an.get("plot", {}).get("location", {})
                        if an.get("plot", {}).get("id") != p.get("id"):
                            errs.append("plots/%d: id %r but the analysis says %r" % (i, p.get("id"), an.get("plot", {}).get("id")))
                        if loc.get("public") != p.get("location_public"):
                            errs.append("plots/%d: location_public %r but the analysis says %r" % (i, p.get("location_public"), loc.get("public")))
                    except Exception:  # noqa: BLE001
                        pass
            if p.get("id") in ("village-a", "village-b") and p.get("location_public") is not False:
                errs.append("plots/%d: %s must not be public" % (i, p.get("id")))
        for k in ("region", "scan"):
            v = doc.get(k)
            if k not in doc:
                errs.append("missing key %r" % k)
            elif v is not None and not (isinstance(v, str) and os.path.isfile(os.path.join(out, v))):
                errs.append("%s: %r does not exist under out/" % (k, v))
        for name in sorted(os.listdir(out)):
            cand = os.path.join(out, name, "analysis.json")
            if os.path.isfile(cand) and os.path.normpath(cand) not in listed:
                errs.append("out/%s/analysis.json exists but index.json does not list it" % name)
    rp.ok(not errs, "index.json: shape and references", " | ".join(errs[:12]))
    for w in warns:
        rp.warn("index.json", w + "; the index example in the documents shows none")
    return doc


def check_region(rp, out):
    path = os.path.join(out, "region", "region.json")
    if not os.path.isfile(path):
        rp.skip("region/region.json", "not produced yet")
        return None
    doc = load(rp, path, "region/region.json")
    if doc is None:
        return None
    errs, warns = [], []
    if common(doc, "fahsai.region/1", errs):
        png = os.path.join(out, "region", "basemap.png")
        if not os.path.isfile(png):
            errs.append("basemap.png is missing")
        else:
            info = check_analysis.png_info(png)
            if info is None:
                errs.append("basemap.png is not a PNG")
            elif not 600 <= info[0] <= 2400:
                warns.append("basemap.png is %d px wide; about 1,200 is documented" % info[0])
            sha = check_analysis.sha256_file(png)
            if not any(isinstance(v, str) and v == sha for _, v in walk(doc)):
                warns.append("basemap.png hash is not recorded in region.json")
        text = " ".join(v for _, v in walk(doc) if isinstance(v, str)).lower()
        if "context" not in text:
            errs.append("the JSON does not say that the basemap is context only")
        bm = doc.get("basemap") if isinstance(doc.get("basemap"), dict) else {}
        corners = bm.get("corners_lonlat") if isinstance(bm.get("corners_lonlat"), dict) else None
        box = None
        if corners and all(isinstance(corners.get(k), list) and len(corners[k]) == 2 and all(is_num(x) for x in corners[k]) for k in ("nw", "ne", "se", "sw")):
            lons = [corners[k][0] for k in ("nw", "ne", "se", "sw")]
            lats = [corners[k][1] for k in ("nw", "ne", "se", "sw")]
            box = [min(lons), min(lats), max(lons), max(lats)]
            if box[0] < BOX[0] - 0.01 or box[1] < BOX[1] - 0.01 or box[2] > BOX[2] + 0.01 or box[3] > BOX[3] + 0.01:
                warns.append("the picture reaches outside the documented box %s: %s" % (BOX, [round(x, 4) for x in box]))
        else:
            errs.append("basemap.corners_lonlat (nw, ne, se, sw) not found: the picture cannot be placed")
        if os.path.isfile(png) and check_analysis.png_info(png) and is_num(bm.get("width")) and is_num(bm.get("height")):
            w_, h_, _ = check_analysis.png_info(png)
            if (w_, h_) != (bm["width"], bm["height"]):
                errs.append("basemap.png is %dx%d but region.json says %sx%s" % (w_, h_, bm["width"], bm["height"]))
        if not any(isinstance(v, str) and v.startswith("S2") and "_L2A" in v for _, v in walk(doc)):
            errs.append("no basemap scene id found")
        ptr, pts = find_points(doc)
        if ptr is None:
            errs.append("no fire point list found (objects with lon, lat, date, frp_mw, confidence)")
        else:
            bad = off = 0
            for f in pts:
                ok = (is_num(f.get("lon")) and is_num(f.get("lat")) and isinstance(f.get("date"), str)
                      and is_num(f.get("frp_mw")) and "confidence" in f and SEASON[0] <= f["date"] <= SEASON[1])
                if ok and box:
                    ok = box[0] - 1e-6 <= f["lon"] <= box[2] + 1e-6 and box[1] - 1e-6 <= f["lat"] <= box[3] + 1e-6
                if ok and is_num(f.get("x")) and is_num(f.get("y")) and is_num(bm.get("width")) and is_num(bm.get("height")):
                    ok = -0.5 <= f["x"] <= bm["width"] + 0.5 and -0.5 <= f["y"] <= bm["height"] + 0.5
                    if box and ok:
                        # dots must land where their coordinates say (plate carree estimate; the picture may be in UTM)
                        ex = (f["lon"] - box[0]) / (box[2] - box[0]) * bm["width"]
                        ey = (box[3] - f["lat"]) / (box[3] - box[1]) * bm["height"]
                        if abs(ex - f["x"]) > 0.03 * bm["width"] or abs(ey - f["y"]) > 0.03 * bm["height"]:
                            off += 1
                bad += 0 if ok else 1
            if bad:
                errs.append("%d of %d fire points lack a documented key, or lie outside the picture or the season" % (bad, len(pts)))
            if off:
                errs.append("%d of %d fire points have x, y more than 3%% of the picture away from where lon, lat put them" % (off, len(pts)))
            fpo = doc.get("fire_points") if isinstance(doc.get("fire_points"), dict) else {}
            if is_num(fpo.get("count")) and fpo["count"] != len(pts):
                errs.append("fire_points.count is %r but %d points are listed" % (fpo.get("count"), len(pts)))
            pm = fpo.get("per_month")
            if isinstance(pm, list) and all(isinstance(x, dict) and is_num(x.get("count")) for x in pm) and sum(x["count"] for x in pm) != len(pts):
                errs.append("per_month counts sum to %d but %d points are listed" % (sum(x["count"] for x in pm), len(pts)))
            keys = {tuple(sorted((k, repr(v)) for k, v in f.items())) for f in pts}
            if len(keys) != len(pts):
                warns.append("%d duplicate fire point rows" % (len(pts) - len(keys)))
            weekly = None
            for p_, v in walk(doc):
                k = p_.rsplit("/", 1)[-1].lower()
                if "week" in k and isinstance(v, (list, dict)):
                    vals = v.values() if isinstance(v, dict) else v
                    nums = [x if is_num(x) else (x.get("count") if isinstance(x, dict) else None) for x in vals]
                    if nums and all(is_num(x) for x in nums):
                        weekly = (p_, sum(nums))
            if weekly is None:
                errs.append("no counts per week found")
            elif weekly[1] != len(pts):
                errs.append("weekly counts at %s sum to %d but %d fire points are listed" % (weekly[0], weekly[1], len(pts)))
            rp.info("region.json: %d fire points at %s" % (len(pts), ptr))
    rp.ok(not errs, "region/region.json: shape as documented", " | ".join(errs[:12]))
    for w in warns:
        rp.warn("region/region.json", w)
    return doc


def check_scan(rp, out):
    path = os.path.join(out, "scan", "scan-summary.json")
    if not os.path.isfile(path):
        rp.skip("scan/scan-summary.json", "not produced yet")
        return None
    doc = load(rp, path, "scan/scan-summary.json")
    if doc is None:
        return None
    errs, warns = [], []
    if common(doc, "fahsai.scan/1", errs):
        text = " ".join(v for _, v in walk(doc) if isinstance(v, str)).lower()
        if "not random" not in text and "not a random" not in text:
            errs.append("does not state that the sample is not random over all cropland")
        if "accuracy" not in text:
            errs.append("does not state that the sample says nothing about the rule's accuracy")
        cells = (None, [])
        for ptr, v in walk(doc):
            if isinstance(v, list) and v and all(isinstance(x, dict) and "result" in x for x in v) and len(v) > len(cells[1]):
                cells = (ptr, v)
        if cells[0] is None:
            errs.append("no list of sampled cells with a result was found")
        else:
            cl = cells[1]
            n = {"burned": 0, "clean": 0, "unclear": 0}
            for i, c in enumerate(cl):
                r = c.get("result")
                if r not in n:
                    errs.append("%s/%d: result %r is not burned, clean or unclear" % (cells[0], i, r))
                    continue
                n[r] += 1
                if "unclear_reason" not in c:
                    errs.append("%s/%d: no unclear_reason key" % (cells[0], i))
                elif (r == "unclear") != (c["unclear_reason"] is not None):
                    errs.append("%s/%d: result %s with unclear_reason %r" % (cells[0], i, r, c["unclear_reason"]))
                elif c["unclear_reason"] is not None and c["unclear_reason"] not in check_analysis.UNCLEAR:
                    errs.append("%s/%d: unclear_reason %r is not a documented reason" % (cells[0], i, c["unclear_reason"]))
            if len(cl) > 36:
                errs.append("%d cells sampled; the pre-registered rule samples at most 24 + 12" % len(cl))
            if len(cl) not in (36, 18):
                short = (doc.get("sample_size") or {}).get("shortfall") if isinstance(doc.get("sample_size"), dict) else None
                if short:
                    rp.info("scan: %d cells sampled instead of 24 + 12; the file records why: %s" % (len(cl), "; ".join(map(str, short))[:300]))
                else:
                    warns.append("%d cells sampled; the rule says 24 + 12, or 12 + 6 if halved, and no shortfall is recorded" % len(cl))
            for r, cnt in n.items():
                found = [v for p_, v in walk(doc) if p_.rsplit("/", 1)[-1] == r and is_num(v)]
                if not found:
                    errs.append("no count of %s results found" % r)
                elif cnt not in found:
                    errs.append("count of %s is given as %r but %d cells have that result" % (r, found, cnt))
            # the chosen plot is the first unclear cell in sample order with at least six used scenes
            first = None
            for i, c in enumerate(cl):
                used = next((c[k] for k in ("scenes_used", "used_scenes", "images_used", "imagesUsed") if is_num(c.get(k))), None)
                if c.get("result") == "unclear" and (used is None or used >= 6):
                    first = (i, c, used)
                    break
            rp.info("scan: %d cells, %s; first unclear cell with enough scenes: %s" % (
                len(cl), n, "index %d" % first[0] if first else "none"))
            plot_c = os.path.join(out, "plot-c", "analysis.json")
            if first is None and os.path.isfile(plot_c):
                errs.append("no sampled cell qualifies as contestable, yet out/plot-c/analysis.json exists")
            if first is not None and os.path.isfile(plot_c):
                try:
                    an = report.load_json_strict(plot_c)[0]
                    loc = an["plot"]["location"]
                    c = first[1]
                    if is_num(c.get("lon")) and is_num(c.get("lat")) and is_num(loc.get("lon")):
                        if abs(c["lon"] - loc["lon"]) > 1e-6 or abs(c["lat"] - loc["lat"]) > 1e-6:
                            errs.append("plot-c is not the first unclear cell in sample order (pre-registered selection rule)")
                    if an.get("rule", {}).get("result") != c.get("result") or an.get("rule", {}).get("unclear_reason") != c.get("unclear_reason"):
                        errs.append("plot-c analysis result %r/%r differs from the scan's result for that cell %r/%r" % (
                            an.get("rule", {}).get("result"), an.get("rule", {}).get("unclear_reason"), c.get("result"), c.get("unclear_reason")))
                except Exception as exc:  # noqa: BLE001
                    warns.append("could not compare plot-c with the scan (%s)" % type(exc).__name__)
    rp.ok(not errs, "scan/scan-summary.json: shape as documented", " | ".join(errs[:12]))
    for w in warns:
        rp.warn("scan/scan-summary.json", w)
    return doc


WATERMARK = ("DEVELOPMENT FIXTURE", 'class="fixture-watermark"')


def check_figures(rp, out):
    """out/*/figures/index.json: every entry is a real, well-formed, self-contained SVG drawn from
    the current analysis.json or region.json; a figure of a real result carries no fixture watermark."""
    import hashlib
    import re
    import xml.etree.ElementTree as ET
    seen = 0
    for name in sorted(os.listdir(out)):
        fdir = os.path.join(out, name, "figures")
        ipath = os.path.join(fdir, "index.json")
        if not os.path.isfile(ipath):
            if os.path.isdir(fdir):
                rp.fail("%s/figures: a figures folder without index.json" % name)
            continue
        seen += 1
        try:
            idx = report.load_json_strict(ipath)[0]
        except Exception as exc:  # noqa: BLE001
            rp.fail("%s/figures/index.json parses" % name, repr(exc))
            continue
        errs, warns = [], []
        src_name = idx.get("source_file")
        src = os.path.join(out, name, src_name) if isinstance(src_name, str) and "/" not in src_name else None
        if not src or not os.path.isfile(src):
            errs.append("source_file %r does not exist next to the figures folder" % src_name)
            cur = None
            src_fixture = None
        else:
            raw = open(src, "rb").read()
            cur = "0x" + hashlib.sha256(raw).hexdigest()
            try:
                src_fixture = report.load_json_strict(src)[0].get("fixture")
            except Exception:  # noqa: BLE001
                src_fixture = None
            if idx.get("source_analysis_sha256") != cur:
                errs.append("index source_analysis_sha256 is not the hash of the current %s: the figures are older than the data" % src_name)
            if idx.get("fixture") != src_fixture:
                errs.append("index fixture is %r but %s says %r" % (idx.get("fixture"), src_name, src_fixture))
        figs = idx.get("figures")
        if not isinstance(figs, list) or not figs:
            errs.append("no figures listed")
            figs = []
        listed = set()
        for i, f in enumerate(figs):
            if not isinstance(f, dict):
                errs.append("figures/%d is not an object" % i)
                continue
            if f.get("skipped") is True or f.get("file") is None:
                if not f.get("reason"):
                    errs.append("figures/%d is skipped without a reason" % i)
                continue
            fn = f.get("file")
            if not isinstance(fn, str) or "/" in fn or not fn.endswith(".svg"):
                errs.append("figures/%d/file %r is not an SVG file name" % (i, fn))
                continue
            listed.add(fn)
            for k in ("title", "what_it_shows"):
                if not (isinstance(f.get(k), str) and len(f[k]) > 10):
                    errs.append("%s: no %s" % (fn, k))
            full = os.path.join(fdir, fn)
            if not os.path.isfile(full):
                errs.append("%s is listed but does not exist" % fn)
                continue
            data = open(full, "rb").read()
            try:
                root = ET.fromstring(data)
                if not root.tag.endswith("svg"):
                    errs.append("%s: root element is %s, not svg" % (fn, root.tag))
            except ET.ParseError as exc:
                errs.append("%s is not well-formed XML (%s)" % (fn, exc))
                continue
            if cur and f.get("source_analysis_sha256") != cur:
                errs.append("%s: source_analysis_sha256 is not the hash of the current %s" % (fn, src_name))
            if report.is_num(f.get("bytes")) and f["bytes"] != len(data):
                errs.append("%s: index says %r bytes, the file has %d" % (fn, f.get("bytes"), len(data)))
            text = data.decode("utf-8", "replace")
            marked = any(w in text for w in WATERMARK)
            if src_fixture is False and marked:
                errs.append("%s is drawn from a real result but carries the fixture watermark" % fn)
            if src_fixture is True and not marked:
                errs.append("%s is drawn from a fixture but carries no watermark" % fn)
            if f.get("fixture") is not None and f.get("fixture") != src_fixture:
                errs.append("%s: entry fixture %r, source %r" % (fn, f.get("fixture"), src_fixture))
            ext = re.findall(r'(?:xlink:)?href="(https?://[^"]+)"', text)
            ext = [u for u in ext if "w3.org" not in u]
            if ext or "<script" in text or "@import" in text:
                errs.append("%s is not self-contained: %s" % (fn, (ext[:2] or ["script or @import"])))
            if isinstance(root.attrib.get("viewBox"), str) is False and not root.attrib.get("width"):
                warns.append("%s has neither viewBox nor width" % fn)
        for fn in sorted(os.listdir(fdir)):
            if fn.endswith(".svg") and fn not in listed:
                warns.append("%s sits in the folder but index.json does not list it" % fn)
        rp.ok(not errs, "%s/figures: %d figure(s) exist, are well-formed self-contained SVG, match the current %s, no stray fixture watermark" % (
            name, len(listed), src_name), " | ".join(errs[:8]))
        for w in warns[:6]:
            rp.warn("%s/figures" % name, w)
    if not seen:
        rp.skip("figures", "no out/*/figures/index.json yet")


def check_figures_private(rp, out):
    """Runs the figure code in memory on a non-public copy of a real plot (see figures_private_probe.js)."""
    import json
    import subprocess
    lab = os.path.dirname(out)
    if not os.path.isfile(os.path.join(lab, "src", "figures.js")):
        rp.skip("figures for a non-public plot", "evidence-lab/src/figures.js does not exist")
        return
    cand = None
    for name in sorted(os.listdir(out)):
        p = os.path.join(out, name, "analysis.json")
        if os.path.isfile(p):
            try:
                an = report.load_json_strict(p)[0]
                if any(isinstance(f, dict) and f.get("used_by_rule") and f.get("offset_m") for f in an.get("fire_points") or []):
                    cand = os.path.join(out, name)
                    if an.get("rule", {}).get("result") == "burned":
                        break
            except Exception:  # noqa: BLE001
                pass
    if not cand:
        rp.skip("figures for a non-public plot", "no public plot with a counted fire point to derive the probe from")
        return
    node = subprocess.run(["bash", "-c", "source ~/.nvm/nvm.sh >/dev/null 2>&1 && nvm which 20"], capture_output=True, text=True).stdout.strip().splitlines()
    node = node[-1] if node and os.path.exists(node[-1]) else "node"
    pr = subprocess.run([node, os.path.join(HERE, "figures_private_probe.js"), lab, cand], capture_output=True, text=True, timeout=120)
    try:
        res = json.loads(pr.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        rp.fail("figures for a non-public plot: probe runs", (pr.stderr or pr.stdout)[-400:])
        return
    label = "figures can be drawn for a non-public plot with a fire point (probe: non-public copy of %s, in memory)" % os.path.basename(cand)
    rp.ok(res.get("ok") is True, label, "figures.js throws: %s" % res.get("threw"))
    if res.get("ok"):
        rp.ok(not res.get("leaks"), "figures of a non-public plot do not give the withheld offset back", "; ".join(res.get("leaks", [])[:4]))


def check_reid(rp, out, region, analyses):
    """Can a non-public plot be located by joining its fire points to public data?"""
    private = [(name, an) for name, an in analyses if isinstance(an, dict)
               and isinstance(an.get("plot"), dict) and isinstance(an["plot"].get("location"), dict)
               and an["plot"]["location"].get("public") is False]
    if not private:
        rp.skip("re-identification of non-public plots", "no non-public analysis in out/")
        return
    pts = find_points(region)[1] if region else []
    for name, an in private:
        fps = [f for f in an.get("fire_points") or [] if isinstance(f, dict)]
        published = [f for f in fps if f.get("offset_m") is not None or f.get("distance_m") is not None or f.get("rule_offset_m") is not None]
        rp.ok(not published, "%s: no offset from a fire point is published for a non-public plot" % name,
              "%d of %d fire point(s) carry offset_m, distance_m or rule_offset_m; with the public fire list that gives the plot centre" % (len(published), len(fps)))
        if not fps:
            rp.add("PASS", "%s: no fire point is published, nothing to join" % name)
            continue
        if not pts:
            rp.warn("%s: residual route" % name, "%d fire point(s) with date, time and radiative power; region.json is not available here to count unique matches" % len(fps))
            continue
        unique = 0
        for f in fps:
            m = [p for p in pts if p.get("date") == f.get("date") and is_num(p.get("frp_mw")) and is_num(f.get("frp_mw"))
                 and abs(p["frp_mw"] - f["frp_mw"]) < 1e-9 and p.get("time_utc", f.get("time_utc")) == f.get("time_utc")]
            if len(m) == 1:
                unique += 1
        rp.warn("%s: residual route (same class as the upstream evidence file)" % name,
                "%d of %d fire point(s) match exactly one public detection by date, time and radiative power. That places the plot "
                "centre inside the rule's 390 m square around that detection (a window of about 780 m), no closer. Positions are not "
                "computed or printed by this tool" % (unique, len(fps)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    a = ap.parse_args()
    rp = report.Report("evidence-out")
    out = os.path.abspath(a.out)
    if not os.path.isdir(out):
        rp.skip("evidence-lab/out", "directory not found: %s" % out)
        report.main_exit(rp.finish())
    check_index(rp, out)
    analyses = []
    for name in sorted(os.listdir(out)):
        p = os.path.join(out, name, "analysis.json")
        if os.path.isfile(p):
            analyses.append((name, check_analysis.check_file(rp, p, label="out/%s/analysis.json" % name)))
    if not analyses:
        rp.skip("out/<plot>/analysis.json", "none produced yet")
    region = check_region(rp, out)
    check_scan(rp, out)
    check_figures(rp, out)
    check_figures_private(rp, out)
    check_reid(rp, out, region, analyses)
    # nothing else in out/ may be a fixture or carry private coordinates
    for dirpath, _, files in os.walk(out):
        for fn in files:
            if fn.endswith(".json") and fn not in ("analysis.json", "index.json", "region.json", "scan-summary.json"):
                try:
                    doc = report.load_json_strict(os.path.join(dirpath, fn))[0]
                    if isinstance(doc, dict) and doc.get("fixture") is True:
                        rp.fail("out/%s is marked fixture: true" % os.path.relpath(os.path.join(dirpath, fn), out))
                except Exception as exc:  # noqa: BLE001
                    rp.warn("out/%s" % os.path.relpath(os.path.join(dirpath, fn), out), "unreadable JSON (%s)" % type(exc).__name__)
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
