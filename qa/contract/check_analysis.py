#!/usr/bin/env python3
"""Check an evidence-lab analysis.json (fahsai.analysis/1) against the documented
shape: planning/CODEX_B_SATELLITE.md section 2 and 05_SHARED_INTERFACES.md section 4.

  check_analysis.py <analysis.json> [--private-plot <plot.json>] [--allow-fixture]

Checks: required keys and types, enumerations, scenes cover used and unused and
agree with the quality counts, every images[].file exists with a matching
SHA-256, every number is finite, internal consistency of the rule trace, and
(the important one) no coordinate, bounding box or scene footprint anywhere in
the file when plot.location.public is false.

If the private plot file is available (--private-plot, or
<worktree>/data/private/<plot id>.json), its coordinates are searched for in
the output. Private coordinates are never printed by this tool.
"""
import argparse
import datetime
import hashlib
import math
import os
import re
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
import report   # noqa: E402
from report import is_num, walk  # noqa: E402

CONSTANTS = {"halfWidthM": 200, "fireRadiusM": 390, "scarDrop": 0.27, "scarMaxAfter": 0.1, "scarShare": 0.2,
             "minClearShare": 0.8, "minImages": 6, "maxGapDays": 35, "matchDays": 20}
RESULTS = {"burned", "clean", "unclear"}
UNCLEAR = {"fire_no_scar", "scar_no_fire", "too_few_images", "scar_without_matching_fire"}
EXCLUDED = {"cloud_in_plot", "outside_tile", "read_error"}
WARNING_CODES = {"fire_pixel_larger_than_plot", "no_clear_image_within_days_of_fire", "long_gap", "few_clear_images",
                 "scar_share_near_threshold", "picked_as_clear_example", "plot_is_point_not_boundary"}
IMAGE_KINDS = {"truecolor", "falsecolor", "nbr", "dnbr"}
REPRO = {"match", "mismatch", "not_attempted"}
HEX64 = re.compile(r"^0x[0-9a-f]{64}$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")

# Key names that carry a location. Matched case-insensitively on the whole key
# or as a token of it (split on _ : - . and camelCase).
LOC_KEYS = {"lon", "lat", "lng", "latitude", "longitude", "lonlat", "latlon", "latlng", "bbox", "box",
            "utm", "easting", "northing", "geometry", "footprint", "coordinates", "coords", "centroid",
            "transform", "geotransform", "mgrs", "epsg", "wkt", "geojson", "polygon", "x", "y"}
# Keys the contract itself defines and that are relative, so allowed when private.
ALLOWED_KEYS = {"offset_m", "east", "north", "distance_m", "extent_m", "pixel_m", "size_m", "halfWidthM",
                "fireRadiusM", "scan_km", "track_km", "plot_outline"}


def tokens(key):
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", key)
    return [t for t in re.split(r"[^A-Za-z0-9]+", s.lower()) if t]


def parse_date(s):
    try:
        return datetime.date.fromisoformat(s)
    except (ValueError, TypeError):
        return None


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return "0x" + h.hexdigest()


def png_info(path):
    """Return (width, height, [text chunk types]) or None if not a PNG."""
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos = 8
    w = h = None
    text = []
    while pos + 8 <= len(data):
        ln, typ = struct.unpack(">I4s", data[pos:pos + 8])
        if typ == b"IHDR":
            w, h = struct.unpack(">II", data[pos + 8:pos + 16])
        if typ in (b"tEXt", b"iTXt", b"zTXt", b"eXIf"):
            text.append(typ.decode())
        pos += 12 + ln
    return w, h, text


def latlon_to_utm47(lon, lat):
    """WGS84 -> UTM zone 47N (central meridian 99E). Used only to look for leaks."""
    a, f = 6378137.0, 1 / 298.257223563
    k0, lon0 = 0.9996, math.radians(99.0)
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi, lam = math.radians(lat), math.radians(lon)
    n = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    t = math.tan(phi) ** 2
    c = ep2 * math.cos(phi) ** 2
    aa = math.cos(phi) * (lam - lon0)
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    x = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * aa ** 5 / 120) + 500000.0
    y = k0 * (m + n * math.tan(phi) * (aa ** 2 / 2 + (5 - t + 9 * c + 4 * c ** 2) * aa ** 4 / 24
                                       + (61 - 58 * t + t ** 2 + 600 * c - 330 * ep2) * aa ** 6 / 720))
    return x, y


class Checker:
    def __init__(self, rp, path, doc, raw, label):
        self.rp, self.path, self.doc, self.raw, self.label = rp, path, doc, raw, label
        self.dir = os.path.dirname(os.path.abspath(path))
        self.errs = []
        self.warns = []

    def e(self, msg):
        self.errs.append(msg)

    def w(self, msg):
        self.warns.append(msg)

    # -- typed getters: record an error and return None when wrong
    def get(self, obj, key, kind, where, nullable=False, enum=None):
        if not isinstance(obj, dict) or key not in obj:
            self.e("%s: missing key %r" % (where, key))
            return None
        v = obj[key]
        if v is None:
            if not nullable:
                self.e("%s/%s: null (a number that was NaN in JavaScript serialises as null)" % (where, key))
            return None
        ok = {"str": isinstance(v, str), "num": is_num(v), "int": is_num(v) and float(v).is_integer(),
              "bool": isinstance(v, bool), "list": isinstance(v, list), "obj": isinstance(v, dict),
              "date": isinstance(v, str) and bool(DATE.match(v)) and parse_date(v) is not None,
              "datetime": isinstance(v, str) and bool(DATETIME.match(v)),
              "hex": isinstance(v, str) and bool(HEX64.match(v)), "any": True}[kind]
        if not ok:
            self.e("%s/%s: expected %s, got %r" % (where, key, kind, v if not isinstance(v, (dict, list)) else type(v).__name__))
            return None
        if enum is not None and v not in enum:
            self.e("%s/%s: %r not in %s" % (where, key, v, sorted(enum)))
            return None
        return v

    def run(self, private_plot, allow_fixture, repo_root):
        d = self.doc
        if not isinstance(d, dict):
            self.e("top level is not an object")
            return
        expected_top = ["schema", "fixture", "generated_at", "generator", "plot", "onchain_evidence", "rule", "scenes",
                        "pair", "fire_points", "quality", "images", "sources", "limits"]
        for k in expected_top:
            if k not in d:
                self.e("missing top-level key %r" % k)
        for k in d:
            if k not in expected_top and k not in ("pair_series", "fire_point_pairs"):   # listed in the handoff, section 6
                self.w("top-level key %r is not in the documented shape" % k)
        if d.get("schema") != "fahsai.analysis/1":
            self.e("schema is %r, expected 'fahsai.analysis/1'" % d.get("schema"))
        fx = self.get(d, "fixture", "bool", "")
        if fx is True and not allow_fixture:
            self.e("fixture is true: a fixture must not sit in out/ or be shown as a result")
        self.get(d, "generated_at", "datetime", "")
        gen = self.get(d, "generator", "obj", "")
        if gen is not None:
            for k in ("package", "version", "git", "node"):
                self.get(gen, k, "str", "/generator")

        # numbers finite everywhere
        for ptr, v in walk(d):
            if isinstance(v, float) and not math.isfinite(v):
                self.e("%s: non-finite number" % ptr)

        public = self.plot(d.get("plot"))
        self.onchain(d.get("onchain_evidence"), repo_root)
        consts, result, trace = self.rule(d.get("rule"))
        scenes = self.scenes(d.get("scenes"))
        pair = self.pair(d.get("pair"), scenes, trace, result)
        fps = self.fire_points(d.get("fire_points"), d.get("plot"), public)
        self.quality(d.get("quality"), scenes, pair, fps)
        self.images(d.get("images"), public, pair)
        self.sources(d.get("sources"), d.get("limits"))
        if public is False:
            self.privacy(private_plot)
        elif public is True and isinstance(d.get("plot"), dict) and d["plot"].get("id") in ("village-a", "village-b"):
            self.e("plot %r is published with public coordinates; Village A and B locations stay private" % d["plot"].get("id"))

    def plot(self, p):
        if not isinstance(p, dict):
            self.e("/plot: missing or not an object")
            return None
        self.get(p, "id", "str", "/plot")
        self.get(p, "name", "str", "/plot")
        if p.get("participants") != "invented":
            self.e("/plot/participants must be 'invented', got %r" % p.get("participants"))
        if isinstance(p.get("name"), str) and "invented" not in p["name"].lower() and "no village" not in p["name"].lower():
            self.w("/plot/name %r says neither 'invented' nor 'no village'" % p["name"])
        season = self.get(p, "season", "obj", "/plot")
        if season is not None:
            s, e = self.get(season, "start", "date", "/plot/season"), self.get(season, "end", "date", "/plot/season")
            if s and e and not s < e:
                self.e("/plot/season: start is not before end")
        size = self.get(p, "size_m", "num", "/plot")
        if size is not None and size != 400:
            self.w("/plot/size_m is %r; the rule uses a 400 m square" % size)
        loc = self.get(p, "location", "obj", "/plot")
        if loc is None:
            return None
        public = self.get(loc, "public", "bool", "/plot/location")
        if public is False and set(loc) != {"public"}:
            self.e("/plot/location: public is false but extra keys are present: %s" % sorted(set(loc) - {"public"}))
        if public is True:
            for k in ("lon", "lat"):
                self.get(loc, k, "num", "/plot/location")
            v = self.get(loc, "bbox_lonlat", "list", "/plot/location")
            if v is not None and not (len(v) == 4 and all(is_num(x) for x in v)):
                self.e("/plot/location/bbox_lonlat: expected four numbers")
            for k in ("utm_zone", "box_utm"):      # internal contract (CODEX_B section 2); the dashboard handoff does not show them
                if k not in loc:
                    self.w("/plot/location/%s is missing (CODEX_B_SATELLITE.md lists it for public plots)" % k)
        return public

    def onchain(self, o, repo_root):
        if o is None:
            if "onchain_evidence" in self.doc and isinstance(self.doc.get("plot"), dict) \
                    and self.doc["plot"].get("id") in ("village-a", "village-b"):
                self.e("/onchain_evidence is null for %s, which has a chain record" % self.doc["plot"]["id"])
            return
        if not isinstance(o, dict):
            self.e("/onchain_evidence: expected object or null")
            return
        path = self.get(o, "path", "str", "/onchain_evidence")
        sha = self.get(o, "sha256", "hex", "/onchain_evidence")
        rep = self.get(o, "reproduced", "obj", "/onchain_evidence")
        if rep is not None:
            st = self.get(rep, "status", "str", "/onchain_evidence/reproduced", enum=REPRO)
            diffs = rep.get("differences")
            if not isinstance(diffs, list):
                self.e("/onchain_evidence/reproduced/differences: expected a list")
            elif st == "mismatch" and not diffs:
                self.e("/onchain_evidence/reproduced: status mismatch but no differences listed")
            elif st == "match" and diffs:
                self.e("/onchain_evidence/reproduced: status match but differences are listed")
            if st == "mismatch":
                self.w("on-chain evidence was NOT reproduced (status mismatch): must be reported, not smoothed over")
        if path and sha and repo_root:
            if os.path.isabs(path) or ".." in path.split("/"):
                self.e("/onchain_evidence/path must be relative to the repository root: %r" % path)
            else:
                full = os.path.join(repo_root, path)
                if not os.path.isfile(full):
                    self.e("/onchain_evidence/path %r does not exist in the repository" % path)
                elif sha256_file(full) != sha:
                    self.e("/onchain_evidence/sha256 does not match the committed file %r" % path)

    def rule(self, r):
        if not isinstance(r, dict):
            self.e("/rule: missing or not an object")
            return None, None, {}
        consts = self.get(r, "constants", "obj", "/rule")
        if consts is not None:
            for k, want in CONSTANTS.items():
                v = self.get(consts, k, "num", "/rule/constants")
                if v is not None and abs(v - want) > 1e-12:
                    self.e("/rule/constants/%s is %r, the documented rule says %r" % (k, v, want))
            for k in consts:
                if k not in CONSTANTS:
                    self.w("/rule/constants/%s is not a documented constant" % k)
        result = self.get(r, "result", "str", "/rule", enum=RESULTS)
        ft = self.get(r, "fire_test", "str", "/rule")
        if ft is not None and ft != "square_max_offset":
            self.e("/rule/fire_test is %r; the rule's test is 'square_max_offset' (the larger of the east and north offsets)" % ft)
        trace = {}
        tr = self.get(r, "trace", "list", "/rule")
        for i, t in enumerate(tr or []):
            where = "/rule/trace/%d" % i
            if not isinstance(t, dict):
                self.e(where + ": not an object")
                continue
            name = self.get(t, "test", "str", where)
            val = self.get(t, "value", "num", where)
            thr = self.get(t, "threshold", "num", where)
            ps = self.get(t, "pass", "bool", where)
            if name:
                trace[name] = t
            if None not in (name, val, thr, ps) and name in ("enough_images", "scar_share", "fire_point_match"):
                if ps != (val >= thr):
                    self.e("%s: %s value %r threshold %r but pass=%r" % (where, name, val, thr, ps))
        if tr is not None and not tr:
            self.e("/rule/trace is empty")
        if "unclear_reason" not in r:
            self.e("/rule: missing key 'unclear_reason'")
        else:
            ur = r["unclear_reason"]
            if ur is not None and ur not in UNCLEAR:
                self.e("/rule/unclear_reason %r not in %s" % (ur, sorted(UNCLEAR)))
            if result == "unclear" and ur is None:
                self.e("/rule: result is unclear but unclear_reason is null")
            if result in ("burned", "clean") and ur is not None:
                self.e("/rule: result is %s but unclear_reason is %r" % (result, ur))
        # the trace must support the result
        def passed(n):
            return trace.get(n, {}).get("pass")
        if result == "burned" and (passed("scar_share") is False or passed("fire_point_match") is False):
            self.e("/rule: result burned but the trace shows a failed scar or fire test")
        if result == "clean" and (passed("enough_images") is False or passed("scar_share") is True):
            self.e("/rule: result clean but the trace disagrees")
        return consts, result, trace

    def scenes(self, sc):
        if not isinstance(sc, list):
            self.e("/scenes: missing or not a list")
            return None
        ids = set()
        for i, s in enumerate(sc):
            where = "/scenes/%d" % i
            if not isinstance(s, dict):
                self.e(where + ": not an object")
                continue
            sid = self.get(s, "id", "str", where)
            if sid in ids:
                self.e("%s: duplicate scene id %r" % (where, sid))
            ids.add(sid)
            date = self.get(s, "date", "date", where)
            if sid and date:
                m = re.search(r"_(\d{8})_", sid)
                if m and m.group(1) != date.replace("-", ""):
                    self.e("%s: date %s disagrees with scene id %s" % (where, date, sid))
            cc = self.get(s, "cloud_cover_pct", "num", where)
            if cc is not None and not 0 <= cc <= 100:
                self.e("%s/cloud_cover_pct out of 0..100: %r" % (where, cc))
            used = self.get(s, "used", "bool", where)
            cs = self.get(s, "clear_share", "num", where, nullable=(used is False))
            if cs is not None and not 0 <= cs <= 1:
                self.e("%s/clear_share out of 0..1: %r" % (where, cs))
            if "excluded_reason" not in s:
                self.e(where + ": missing key 'excluded_reason'")
            else:
                er = s["excluded_reason"]
                if used is True and er is not None:
                    self.e("%s: used but excluded_reason is %r" % (where, er))
                if used is False and er not in EXCLUDED:
                    self.e("%s: not used, excluded_reason %r not in %s" % (where, er, sorted(EXCLUDED)))
                if used is True and cs is not None and cs < CONSTANTS["minClearShare"]:
                    self.e("%s: used with clear_share %r below 0.8" % (where, cs))
                if used is False and er == "cloud_in_plot" and cs is not None and cs >= CONSTANTS["minClearShare"]:
                    self.e("%s: excluded for cloud with clear_share %r at or above 0.8" % (where, cs))
            nbr = self.get(s, "nbr", "obj", where, nullable=(used is False))
            if nbr is not None:
                vals = [self.get(nbr, k, "num", where + "/nbr", nullable=(used is False)) for k in ("mean", "median", "p10", "p90")]
                if all(v is not None for v in vals):
                    if any(not -1 <= v <= 1 for v in vals):
                        self.e("%s/nbr: value outside -1..1" % where)
                    if not vals[2] <= vals[1] <= vals[3]:
                        self.e("%s/nbr: p10 <= median <= p90 does not hold" % where)
        if sc and all(isinstance(s, dict) and s.get("used") is True for s in sc):
            self.w("/scenes lists only used scenes: confirm that excluded scenes are really listed (the search uses cloud cover under 40%, so some exclusions are expected)")
        dates = [s.get("date") for s in sc if isinstance(s, dict) and s.get("used") is True]
        if len(dates) != len(set(dates)):
            self.e("/scenes: more than one used scene on the same day (the rule uses one per day)")
        return sc

    def pair(self, p, scenes, trace, result):
        if p is None:
            if "pair" not in self.doc:
                return None
            if result == "burned":
                self.e("/pair is null but the result is burned")
            return None
        if not isinstance(p, dict):
            self.e("/pair: expected object or null")
            return None
        b, a = self.get(p, "before", "date", "/pair"), self.get(p, "after", "date", "/pair")
        gap = self.get(p, "gap_days", "num", "/pair")
        if b and a:
            real = (parse_date(a) - parse_date(b)).days
            if real <= 0:
                self.e("/pair: after is not later than before")
            if gap is not None and gap != real:
                self.e("/pair/gap_days is %r but the dates are %d days apart" % (gap, real))
            if real > CONSTANTS["maxGapDays"]:
                self.e("/pair: %d days apart, the rule allows at most 35" % real)
            if scenes:
                used = {s.get("date") for s in scenes if isinstance(s, dict) and s.get("used") is True}
                for name, dte in (("before", b), ("after", a)):
                    if dte not in used:
                        self.e("/pair/%s %s is not the date of a used scene" % (name, dte))
        dn = self.get(p, "dnbr", "obj", "/pair")
        if dn is not None:
            for k in ("mean", "median"):
                self.get(dn, k, "num", "/pair/dnbr")
            share = self.get(dn, "share_rule", "num", "/pair/dnbr")
            if share is not None and not 0 <= share <= 1:
                self.e("/pair/dnbr/share_rule out of 0..1")
            ts = trace.get("scar_share", {}).get("value") if trace else None
            if share is not None and is_num(ts) and abs(share - ts) > 1e-9:
                self.e("/pair/dnbr/share_rule %r differs from the rule trace scar_share %r" % (share, ts))
            h = self.get(dn, "histogram", "obj", "/pair/dnbr")
            if h is not None:
                edges, counts = self.get(h, "edges", "list", "/pair/dnbr/histogram"), self.get(h, "counts", "list", "/pair/dnbr/histogram")
                if edges is not None and counts is not None:
                    if not all(is_num(x) for x in edges) or sorted(edges) != edges or len(set(edges)) != len(edges):
                        self.e("/pair/dnbr/histogram/edges must be strictly ascending numbers")
                    if not all(is_num(x) and x >= 0 and float(x).is_integer() for x in counts):
                        self.e("/pair/dnbr/histogram/counts must be non-negative integers")
                    elif len(counts) != len(edges) - 1:
                        self.e("/pair/dnbr/histogram: %d counts for %d edges" % (len(counts), len(edges)))
                    elif sum(counts) > 400:
                        self.w("/pair/dnbr/histogram counts sum to %d; a 400 m plot on a 20 m grid has 400 pixels" % sum(counts))
                    elif sum(counts) == 0:
                        self.e("/pair/dnbr/histogram is empty")
        return p

    def fire_points(self, fps, plot, public):
        if not isinstance(fps, list):
            self.e("/fire_points: missing or not a list")
            return None
        season = (plot or {}).get("season") if isinstance(plot, dict) else None
        for i, f in enumerate(fps):
            where = "/fire_points/%d" % i
            if not isinstance(f, dict):
                self.e(where + ": not an object")
                continue
            self.get(f, "source", "str", where)
            used = self.get(f, "used_by_rule", "bool", where)
            date = self.get(f, "date", "date", where)
            t = self.get(f, "time_utc", "str", where)
            if t is not None and not re.match(r"^([01]\d|2[0-3])[0-5]\d$", t):
                self.e("%s/time_utc %r is not HHMM" % (where, t))
            self.get(f, "confidence", "str", where)
            self.get(f, "frp_mw", "num", where)
            for k in ("scan_km", "track_km"):
                v = self.get(f, k, "num", where)
                if v is not None and not 0.2 <= v <= 5:
                    self.w("%s/%s = %r km is not a plausible fire pixel size" % (where, k, v))
            withheld = public is False
            off = self.get(f, "offset_m", "obj", where, nullable=withheld)
            dist = self.get(f, "distance_m", "num", where, nullable=withheld)
            roff = self.get(f, "rule_offset_m", "num", where, nullable=withheld)
            if withheld:
                # contract of 26 Dec: a non-public plot publishes no offset from a listed fire point
                for k in ("offset_m", "distance_m", "rule_offset_m"):
                    if f.get(k) is not None:
                        self.e("PRIVACY %s/%s is published for a non-public plot: with the public fire list it gives the plot centre" % (where, k))
                if f.get("offset_withheld") is not True:
                    self.e("%s: non-public plot, offset_withheld must be true" % where)
                if used is False:
                    self.e("PRIVACY %s: a detection the rule did not count is listed for a non-public plot (context detections help to locate it)" % where)
            if off is not None:
                e_, n_ = self.get(off, "east", "num", where + "/offset_m"), self.get(off, "north", "num", where + "/offset_m")
                if None not in (e_, n_, dist) and abs(math.hypot(e_, n_) - dist) > 2:
                    self.w("%s: distance_m %r does not match the offset (%.0f m)" % (where, dist, math.hypot(e_, n_)))
                if None not in (e_, n_, roff) and abs(max(abs(e_), abs(n_)) - roff) > 1.5:
                    self.e("%s: rule_offset_m %r is not the larger of the east and north offsets (%r, %r)" % (where, roff, e_, n_))
                if None not in (e_, n_) and used is not None and f.get("source") == "VIIRS S-NPP" and date and isinstance(season, dict) \
                        and isinstance(season.get("start"), str) and season["start"] <= date <= str(season.get("end")):
                    inside = (roff if roff is not None else max(abs(e_), abs(n_))) <= CONSTANTS["fireRadiusM"]
                    if used != inside:
                        self.e("%s: used_by_rule is %r but the rule offset is %s the 390 m square" % (where, used, "inside" if inside else "outside"))
            if used is True and f.get("source") != "VIIRS S-NPP":
                self.e("%s: used_by_rule with source %r; the rule uses VIIRS S-NPP only" % (where, f.get("source")))
            if used is True and date and isinstance(season, dict) and parse_date(season.get("start")) and parse_date(season.get("end")):
                if not season["start"] <= date <= season["end"]:
                    self.e("%s: used_by_rule but dated outside the season" % where)
        return fps

    def quality(self, q, scenes, pair, fps):
        if not isinstance(q, dict):
            self.e("/quality: missing or not an object")
            return
        found = self.get(q, "scenes_found", "int", "/quality")
        used = self.get(q, "scenes_used", "int", "/quality")
        cloud = self.get(q, "excluded_cloud", "int", "/quality")
        gap = self.get(q, "max_gap_days", "num", "/quality", nullable=True)
        unc_start = self.get(q, "uncovered_at_season_start_days", "num", "/quality", nullable=True)
        unc_end = self.get(q, "uncovered_at_season_end_days", "num", "/quality", nullable=True)
        longest = self.get(q, "longest_uncovered_days", "num", "/quality", nullable=True)
        lu = self.get(q, "longest_uncovered", "obj", "/quality", nullable=True)
        if lu is not None:
            self.get(lu, "from", "date", "/quality/longest_uncovered")
            self.get(lu, "to", "date", "/quality/longest_uncovered")
            self.get(lu, "kind", "str", "/quality/longest_uncovered")
            a_, b_ = parse_date(lu.get("from")), parse_date(lu.get("to"))
            if a_ and b_ and longest is not None and (b_ - a_).days != longest:
                self.e("/quality/longest_uncovered runs %d days but longest_uncovered_days is %r" % ((b_ - a_).days, longest))
        if scenes is not None:
            n_used = sum(1 for s in scenes if isinstance(s, dict) and s.get("used") is True)
            n_cloud = sum(1 for s in scenes if isinstance(s, dict) and s.get("excluded_reason") == "cloud_in_plot")
            if found is not None and found != len(scenes):
                self.e("/quality/scenes_found is %r but /scenes lists %d: scenes must cover used and unused" % (found, len(scenes)))
            if used is not None and used != n_used:
                self.e("/quality/scenes_used is %r but %d scenes are marked used" % (used, n_used))
            if cloud is not None and cloud != n_cloud:
                self.e("/quality/excluded_cloud is %r but %d scenes carry cloud_in_plot" % (cloud, n_cloud))
            tr = (self.doc.get("rule") or {}).get("trace") if isinstance(self.doc.get("rule"), dict) else None
            for t in tr or []:
                if isinstance(t, dict) and t.get("test") == "enough_images" and is_num(t.get("value")) and t["value"] != n_used:
                    self.e("/rule/trace enough_images value %r but %d scenes are marked used" % (t["value"], n_used))
            ds = sorted(parse_date(s["date"]) for s in scenes if isinstance(s, dict) and s.get("used") is True and parse_date(s.get("date")))
            season = (self.doc.get("plot") or {}).get("season") if isinstance(self.doc.get("plot"), dict) else None
            s0 = parse_date(season.get("start")) if isinstance(season, dict) else None
            s1 = parse_date(season.get("end")) if isinstance(season, dict) else None
            if len(ds) >= 2 and gap is not None:
                inner = max((b - a).days for a, b in zip(ds, ds[1:]))
                if gap != inner:
                    self.e("/quality/max_gap_days is %r but the longest gap between two used images is %d days" % (gap, inner))
            if ds and s0 and s1:
                want_start, want_end = max(0, (ds[0] - s0).days), max(0, (s1 - ds[-1]).days)
                if unc_start is not None and unc_start != want_start:
                    self.e("/quality/uncovered_at_season_start_days is %r, the first used image is %d days into the season" % (unc_start, want_start))
                if unc_end is not None and unc_end != want_end:
                    self.e("/quality/uncovered_at_season_end_days is %r, the last used image is %d days before the season ends" % (unc_end, want_end))
            if None not in (gap, unc_start, unc_end, longest) and longest != max(gap, unc_start, unc_end):
                self.e("/quality/longest_uncovered_days is %r, not the largest of %r, %r and %r" % (longest, gap, unc_start, unc_end))
        ws = self.get(q, "warnings", "list", "/quality")
        codes = []
        for i, w in enumerate(ws or []):
            where = "/quality/warnings/%d" % i
            if not isinstance(w, dict):
                self.e(where + ": not an object")
                continue
            c = self.get(w, "code", "str", where, enum=WARNING_CODES)
            txt = self.get(w, "text", "str", where)
            if txt is not None and len(txt.strip()) < 10:
                self.e(where + "/text is too short to be a plain-language warning")
            codes.append(c)
        if ws is not None:
            if "plot_is_point_not_boundary" not in codes:
                self.e("/quality/warnings: plot_is_point_not_boundary must always be present")
            share = None
            if isinstance(pair, dict) and isinstance(pair.get("dnbr"), dict) and is_num(pair["dnbr"].get("share_rule")):
                share = pair["dnbr"]["share_rule"]
            if share is not None:
                near = abs(share - CONSTANTS["scarShare"]) <= 0.1 + 1e-12
                if near != ("scar_share_near_threshold" in codes):
                    self.e("/quality/warnings: scar share %r, scar_share_near_threshold %s" % (share, "missing" if near else "emitted without its condition"))
            lg = [w for w in ws if isinstance(w, dict) and w.get("code") == "long_gap"]
            lg_days = max([w["days"] for w in lg if is_num(w.get("days"))], default=None)
            if longest is not None and (longest > 15) != bool(lg):
                self.e("/quality/warnings: longest_uncovered_days is %r, long_gap %s" % (longest, "missing" if longest > 15 else "emitted without its condition"))
            if lg_days is not None and longest is not None and lg_days != longest:
                self.e("/quality/warnings: the long_gap warning says %r days but longest_uncovered_days is %r" % (lg_days, longest))
            for w in lg:
                if longest is not None and isinstance(w.get("text"), str) and str(int(longest)) not in w["text"]:
                    self.e("/quality/warnings: the long_gap text does not quote longest_uncovered_days (%r)" % longest)
            if "fire_pixel_larger_than_plot" in codes and not fps:
                self.e("/quality/warnings: fire_pixel_larger_than_plot emitted with no fire point")
            if "no_clear_image_within_days_of_fire" in codes and not fps:
                self.e("/quality/warnings: no_clear_image_within_days_of_fire emitted with no fire point")
            pid = (self.doc.get("plot") or {}).get("id") if isinstance(self.doc.get("plot"), dict) else None
            if pid in ("village-a", "village-b") and "picked_as_clear_example" not in codes:
                self.w("/quality/warnings: picked_as_clear_example is expected for %s (set from the plot file's flag)" % pid)

    def images(self, imgs, public, pair):
        if not isinstance(imgs, list):
            self.e("/images: missing or not a list")
            return
        seen = set()
        for i, im in enumerate(imgs):
            where = "/images/%d" % i
            if not isinstance(im, dict):
                self.e(where + ": not an object")
                continue
            kind = self.get(im, "kind", "str", where, enum=IMAGE_KINDS)
            date = self.get(im, "date", "date", where)
            if "date_b" not in im:
                self.e(where + ": missing key 'date_b'")
            elif im["date_b"] is not None and not (isinstance(im["date_b"], str) and DATE.match(im["date_b"])):
                self.e(where + "/date_b: expected a date or null")
            elif kind == "dnbr" and im["date_b"] is None:
                self.e(where + ": a dnbr image needs both dates")
            fn = self.get(im, "file", "str", where)
            sha = self.get(im, "sha256", "hex", where)
            self.get(im, "bands", "str", where)
            px = self.get(im, "pixel_m", "num", where)
            scale = self.get(im, "scale", "num", where)
            ext = self.get(im, "extent_m", "num", where)
            self.get(im, "plot_outline", "bool", where)
            if "legend" not in im:
                self.e(where + ": missing key 'legend'")
            elif kind in ("falsecolor", "nbr", "dnbr") and im["legend"] is None:
                self.w("%s: %s image has no legend (the fixed stretch or ramp should be recorded)" % (where, kind))
            if public is True and "bbox_lonlat" not in im:
                self.e(where + ": public plot, but the image has no bbox_lonlat")
            if fn:
                if os.path.isabs(fn) or "/" in fn or "\\" in fn or fn in seen:
                    self.e("%s/file %r must be a unique file name next to analysis.json" % (where, fn))
                    continue
                seen.add(fn)
                full = os.path.join(self.dir, fn)
                if not os.path.isfile(full):
                    self.e("%s/file %r does not exist" % (where, fn))
                    continue
                if sha and sha256_file(full) != sha:
                    self.e("%s: SHA-256 of %r does not match" % (where, fn))
                info = png_info(full)
                if info is None:
                    self.e("%s: %r is not a PNG" % (where, fn))
                else:
                    w_, h_, text = info
                    if None not in (px, scale, ext) and px > 0:
                        want = ext / px * scale
                        if abs(w_ - want) > 1 or abs(h_ - want) > 1:
                            self.w("%s: %r is %dx%d px, extent/pixel*scale gives %g" % (where, fn, w_, h_, want))
                    if text and public is False:
                        self.w("%s: %r carries metadata chunks %s; check they hold no location" % (where, fn, text))
                if kind and date and not (kind in fn and date in fn):
                    self.w("%s: file name %r does not carry its kind and date" % (where, fn))
        if isinstance(pair, dict) and pair.get("before") and pair.get("after"):
            have = {(im.get("kind"), im.get("date")) for im in imgs if isinstance(im, dict)}
            for kind in ("truecolor", "falsecolor", "nbr"):
                for dte in (pair["before"], pair["after"]):
                    if (kind, dte) not in have:
                        self.w("/images: no %s chip for pair date %s" % (kind, dte))
            if not any(im.get("kind") == "dnbr" for im in imgs if isinstance(im, dict)):
                self.w("/images: no dnbr chip for the pair")
        # image entries outside /images (for example under fire_point_pairs): same file and hash rules
        for ptr, v in walk(self.doc):
            if isinstance(v, dict) and isinstance(v.get("file"), str) and isinstance(v.get("sha256"), str) and not ptr.startswith("/images/"):
                fn = v["file"]
                full = os.path.join(self.dir, fn)
                if "/" in fn or not os.path.isfile(full):
                    self.e("%s/file %r does not exist next to analysis.json" % (ptr, fn))
                elif sha256_file(full) != v["sha256"]:
                    self.e("%s: SHA-256 of %r does not match" % (ptr, fn))
                else:
                    seen.add(fn)
                if public is True and "bbox_lonlat" not in v and fn.lower().endswith(".png"):
                    self.e("%s: public plot, but the image has no bbox_lonlat" % ptr)
        for fn in sorted(os.listdir(self.dir)):
            if fn.lower().endswith(".png") and fn not in seen:
                self.w("PNG %r sits next to analysis.json but no entry in the file records its hash" % fn)

    def sources(self, src, limits):
        if not isinstance(src, list) or not src:
            self.e("/sources: missing or empty")
        else:
            for i, s in enumerate(src):
                where = "/sources/%d" % i
                if not isinstance(s, dict):
                    self.e(where + ": not an object")
                    continue
                self.get(s, "name", "str", where)
                u = self.get(s, "url", "str", where)
                if u and not u.startswith("https://"):
                    self.w("%s/url is not https: %r" % (where, u))
                self.get(s, "retrieved_at", "datetime", where)
                self.get(s, "sha256", "hex", where, nullable=True)
        if not isinstance(limits, list) or not limits:
            self.e("/limits: missing or empty")
        elif not all(isinstance(x, str) and len(x.strip()) >= 15 for x in limits):
            self.e("/limits: every entry must be a plain sentence")

    # ---------------------------------------------------------------- privacy
    def privacy(self, private_plot):
        """plot.location.public is false: nothing in the file may locate the plot."""
        d = self.doc
        for ptr, v in walk(d):
            key = ptr.rsplit("/", 1)[-1] if ptr else ""
            if key and not key.isdigit() and key not in ALLOWED_KEYS:
                tk = tokens(key)
                hit = [t for t in tk if t in LOC_KEYS]
                if hit and not (ptr == "/plot/location"):
                    self.e("PRIVACY %s: location-like key %r in a non-public analysis" % (ptr, key))
            if isinstance(v, list) and len(v) in (2, 4) and all(is_num(x) for x in v):
                lonlike = any(90 <= x <= 110 for x in v)
                latlike = any(5 <= x <= 25 and abs(x - round(x)) > 1e-9 for x in v)
                utmlike = any(100000 <= abs(x) <= 10000000 for x in v)
                if (lonlike and latlike) or utmlike:
                    self.e("PRIVACY %s: array looks like a coordinate pair or bounding box" % ptr)
            if is_num(v) and not isinstance(v, bool):
                if 1000000 <= abs(v) <= 10000000 and not key.endswith(("bytes", "size", "count")):
                    self.e("PRIVACY %s: number in the UTM northing range" % ptr)
                elif 97 <= v <= 106 and abs(v * 1000 - round(v * 1000)) > 1e-7:
                    self.w("PRIVACY %s: number looks like a Thai longitude with more than three decimals" % ptr)
            if isinstance(v, str):
                if re.search(r"\b(9[7-9]|10[0-5])\.\d{3,}\b", v) and re.search(r"\b(1\d|20|[5-9])\.\d{3,}\b", v):
                    self.e("PRIVACY %s: string holds what looks like a longitude and a latitude" % ptr)
                if re.search(r"\b(bbox|intersects|POINT ?\(|POLYGON ?\()", v):
                    self.e("PRIVACY %s: string holds a spatial query or geometry" % ptr)
        # scene ids carry the 100 km MGRS tile; the documented example does the same.
        tiles = set()
        for s in d.get("scenes") or []:
            if isinstance(s, dict) and isinstance(s.get("id"), str):
                m = re.match(r"^S2[A-D]_(\d{2}[A-Z]{3})_", s["id"])
                if m:
                    tiles.add(m.group(1))
        if tiles:
            self.rp.info("%s: scene ids name the 100 km tile(s) %s (allowed by the documented example; coarse location only)"
                         % (self.label, ",".join(sorted(tiles))))
        # exact check against the private file, when we have it
        if private_plot and os.path.isfile(private_plot):
            try:
                pp, _ = report.load_json_strict(private_plot)
                lon, lat = float(pp["lon"]), float(pp["lat"])
            except Exception as exc:  # noqa: BLE001
                self.w("could not read the private plot file for the leak check (%s)" % type(exc).__name__)
                return
            x, y = latlon_to_utm47(lon, lat)
            leaks = 0
            for ptr, v in walk(d):
                if is_num(v) and not isinstance(v, bool):
                    if abs(v - lon) < 0.02 or (abs(v - lat) < 0.02 and abs(v - round(v, 1)) > 1e-9) \
                            or abs(v - x) < 3000 or abs(v - y) < 3000:
                        leaks += 1
                        self.e("PRIVACY %s: number within 0.02 degrees or 3 km of the private plot position (value withheld)" % ptr)
            text = self.raw.decode("utf-8", "replace")
            for val in (lon, lat):
                for nd in (2, 3):
                    s = ("%.6f" % val)[: ("%.6f" % val).index(".") + nd + 1]
                    if re.search(r"(?<![\d.])" + re.escape(s) + r"\d*", text) and nd == 3:
                        leaks += 1
                        self.e("PRIVACY: the private coordinate appears in the file text to three decimals (value withheld)")
            self.rp.info("%s: compared against the private plot file: %d leak(s)" % (self.label, leaks))
        else:
            self.rp.info("%s: private plot file not available, privacy check is by key names and number patterns only" % self.label)


def check_file(rp, path, private_plot=None, allow_fixture=False, label=None):
    label = label or os.path.relpath(path, report.BUILD)
    try:
        doc, raw = report.load_json_strict(path)
    except Exception as exc:  # noqa: BLE001
        rp.fail("%s parses as strict JSON" % label, "%s: %s" % (type(exc).__name__, exc))
        return None
    # repository root = first parent that has an evidence/ directory
    root = os.path.dirname(os.path.abspath(path))
    while root != "/" and not os.path.isdir(os.path.join(root, "evidence")):
        root = os.path.dirname(root)
    if private_plot is None and isinstance(doc, dict) and isinstance(doc.get("plot"), dict):
        cand = os.path.join(root, "data", "private", "%s.json" % doc["plot"].get("id"))
        private_plot = cand if os.path.isfile(cand) else None
    ck = Checker(rp, path, doc, raw, label)
    ck.run(private_plot, allow_fixture, root if root != "/" else None)
    priv = [e for e in ck.errs if e.startswith("PRIVACY")]
    other = [e for e in ck.errs if not e.startswith("PRIVACY")]
    rp.ok(not other, "%s: shape, enumerations, hashes, consistency" % label, " | ".join(other[:12]) + (" | +%d more" % (len(other) - 12) if len(other) > 12 else ""))
    public = isinstance(doc, dict) and isinstance(doc.get("plot"), dict) and isinstance(doc["plot"].get("location"), dict) and doc["plot"]["location"].get("public")
    if public is False:
        rp.ok(not priv, "%s: no coordinate, box or footprint in a non-public analysis" % label, " | ".join(priv[:12]))
    elif priv:
        rp.fail("%s: privacy" % label, " | ".join(priv[:12]))
    for w in ck.warns[:20]:
        rp.warn(label, w)
    return doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--private-plot")
    ap.add_argument("--allow-fixture", action="store_true")
    a = ap.parse_args()
    rp = report.Report("analysis-contract")
    for f in a.files:
        if not os.path.isfile(f):
            rp.skip(f, "file not found")
            continue
        check_file(rp, f, a.private_plot, a.allow_fixture)
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
