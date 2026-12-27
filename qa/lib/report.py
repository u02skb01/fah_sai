"""Tiny result collector shared by the QA tools."""
import json
import math
import os
import sys
import time

QA = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
BUILD = os.path.normpath(os.path.join(QA, "..", ".."))
OUT = os.path.join(QA, ".out")


class Report:
    def __init__(self, name):
        self.name = name
        self.rows = []          # (status, check, detail)
        self.t0 = time.time()

    def add(self, status, check, detail=""):
        self.rows.append((status, check, str(detail)))
        print("  %-5s %s%s" % (status, check, (" :: " + str(detail)[:600]) if detail else ""), flush=True)

    def ok(self, cond, check, detail="", warn=False):
        """PASS if cond, else FAIL (or WARN)."""
        self.add("PASS" if cond else ("WARN" if warn else "FAIL"), check, "" if cond else detail)
        return bool(cond)

    def fail(self, check, detail=""):
        self.add("FAIL", check, detail)

    def warn(self, check, detail=""):
        self.add("WARN", check, detail)

    def info(self, check, detail=""):
        self.add("INFO", check, detail)

    def skip(self, check, detail=""):
        self.add("SKIP", check, detail)

    def counts(self):
        c = {}
        for s, _, _ in self.rows:
            c[s] = c.get(s, 0) + 1
        return c

    def finish(self):
        c = self.counts()
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, self.name + ".json"), "w") as fh:
            json.dump({"tool": self.name, "finished": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                       "counts": c, "rows": self.rows}, fh, indent=1)
        print("== %s: %s" % (self.name, ", ".join("%d %s" % (v, k) for k, v in sorted(c.items())) or "no checks"), flush=True)
        if c.get("FAIL"):
            return 1
        if not c.get("PASS") and not c.get("WARN"):
            return 3        # nothing could be checked
        return 0


class NonFinite(Exception):
    pass


def load_json_strict(path):
    """json.load that rejects NaN / Infinity tokens and duplicate keys."""
    def bad_const(tok):
        raise NonFinite("non-finite number token %s" % tok)

    def pairs(items):
        d = {}
        for k, v in items:
            if k in d:
                raise ValueError("duplicate key %r" % k)
            d[k] = v
        return d

    with open(path, "rb") as fh:
        raw = fh.read()
    return json.loads(raw.decode("utf-8"), parse_constant=bad_const, object_pairs_hook=pairs), raw


def walk(v, path=""):
    """Yield (json-pointer, value) for every node."""
    yield path, v
    if isinstance(v, dict):
        for k, sub in v.items():
            yield from walk(sub, path + "/" + str(k))
    elif isinstance(v, list):
        for i, sub in enumerate(v):
            yield from walk(sub, "%s/%d" % (path, i))


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def main_exit(code):
    sys.stdout.flush()
    sys.exit(code)
