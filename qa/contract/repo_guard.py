#!/usr/bin/env python3
"""Repo guard: fail if a frozen upstream path differs from origin/main in a worktree.

  repo_guard.py <worktree> [<worktree> ...]

Uses read-only git commands only (rev-parse, diff --name-status, ls-files) and
sets GIT_OPTIONAL_LOCKS=0 so that it never takes the index lock while other
sessions work in the same repository. Frozen paths: 05_SHARED_INTERFACES.md
section 8.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "lib"))
import report  # noqa: E402

FROZEN_DIRS = ["evidence", "docs", "contracts", "scripts", "test", "verifier", "deployments"]
FROZEN_FILES = ["package.json", "package-lock.json", "README.md", "HANDOFF.md"]
BASE = "origin/main"
EXPECTED_BASE = "1b1f6f8"


def git(wt, *args):
    env = dict(os.environ, GIT_OPTIONAL_LOCKS="0")
    p = subprocess.run(["git", "-C", wt, "--no-pager"] + list(args), capture_output=True, text=True, env=env)
    return p.returncode, p.stdout, p.stderr.strip()


def guard(rp, wt):
    name = os.path.basename(os.path.normpath(wt))
    rc, out, err = git(wt, "rev-parse", "--short=7", BASE)
    if rc != 0:
        rp.fail("%s: origin/main resolves" % name, err)
        return
    base = out.strip()
    if base != EXPECTED_BASE:
        rp.warn("%s: origin/main is %s, the planning documents were written against %s" % (name, base, EXPECTED_BASE))
    for label, paths in (("frozen directories", FROZEN_DIRS), ("frozen root files", FROZEN_FILES)):
        problems = []
        # tracked files: working tree (committed or not) against origin/main
        rc, out, err = git(wt, "diff", "--name-status", "--no-renames", BASE, "--", *paths)
        if rc != 0:
            rp.fail("%s: git diff on %s" % (name, label), err)
            continue
        problems += ["changed " + line.replace("\t", " ") for line in out.splitlines() if line.strip()]
        # files git does not track: untracked, and ignored but present
        rc, out, err = git(wt, "ls-files", "--others", "--exclude-standard", "--", *paths)
        problems += ["untracked " + line for line in out.splitlines() if line.strip()]
        rc, out2, err = git(wt, "ls-files", "--others", "--ignored", "--exclude-standard", "--", *paths)
        ignored = [line for line in out2.splitlines() if line.strip()]
        rp.ok(not problems, "%s: %s identical to origin/main (%s)" % (name, label, base),
              "%d difference(s): %s" % (len(problems), "; ".join(problems[:15])))
        if ignored:
            rp.warn("%s: %d ignored file(s) inside %s" % (name, len(ignored), label), "; ".join(ignored[:8]))


def main():
    rp = report.Report("repo-guard")
    wts = sys.argv[1:]
    if not wts:
        print(__doc__)
        sys.exit(2)
    for wt in wts:
        if not os.path.exists(os.path.join(wt, ".git")):
            rp.skip(wt, "not a git worktree")
            continue
        guard(rp, wt)
    report.main_exit(rp.finish())


if __name__ == "__main__":
    main()
