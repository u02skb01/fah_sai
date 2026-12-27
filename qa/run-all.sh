#!/usr/bin/env bash
# Fah Sai QA: run every check whose target exists and print a pass/fail table.
#
#   qa/run-all.sh            everything (about 5 minutes)
#   qa/run-all.sh --quick    skip the long bridge runs (the pty and tcp sequences take about 3 minutes)
#
# Writes only under qa/.out/. Every bridge it starts gets --port <pty> or --tcp, its own
# --http-port and its own --data-dir: no serial auto-discovery, no real serial device, never
# port 8787, never station/data. It stops only processes it started, by process id. No git
# command that changes state. Simulator traffic is fixture-marked test data, not a measurement.
# The last step only reads the live bridge on http://127.0.0.1:8787 (GET requests).
set -u
QA="$(cd "$(dirname "$0")" && pwd)"
BUILD="$(cd "$QA/../.." && pwd)"
STATION="$BUILD/wt-station/station"
EVIDENCE_OUT="$BUILD/wt-evidence/evidence-lab/out"
QUICK=0
[ "${1:-}" = "--quick" ] && QUICK=1

mkdir -p "$QA/.out"
rm -f "$QA"/.out/*.json
LOG="$QA/.out/run-all.log"
: > "$LOG"

run() {  # run <label> <command...>
  local label="$1"; shift
  echo "===== $label" | tee -a "$LOG"
  "$@" 2>&1 | tee -a "$LOG"
}

run "QA self-test (checkers catch planted defects)"   python3 "$QA/contract/selftest.py"
run "Repo guard (frozen upstream paths)"              python3 "$QA/contract/repo_guard.py" "$BUILD/wt-station" "$BUILD/wt-evidence" "$BUILD/wt-dashboard" "$BUILD/wt-integration"

TELEM=()
[ -e "$STATION/bridge/samples/sample-telemetry.ndjson" ] && TELEM+=("$STATION/bridge/samples/sample-telemetry.ndjson")
for f in "$STATION"/data/*.ndjson; do [ -e "$f" ] && TELEM+=("$f"); done   # read-only: the real log
run "Telemetry records against the shared schema"     python3 "$QA/contract/validate_telemetry.py" --semantics-warn "$BUILD/shared/fixtures/telemetry-record.dev-fixture.json" "${TELEM[@]}"

run "Differential decoder test"                       python3 "$QA/diff/diff_decoders.py" --station-dir "$STATION"

if [ "$QUICK" = 1 ]; then
  run "Bridge end to end (tcp, main sequence only)"   python3 "$QA/e2e/bridge_e2e.py" --transport tcp --quick --bridge-dir "$STATION/bridge"
else
  run "Bridge end to end (pty and tcp)"               python3 "$QA/e2e/bridge_e2e.py" --transport both --bridge-dir "$STATION/bridge"
fi
run "Virtual device (real firmware logic) to bridge"  python3 "$QA/vdev/vdev_e2e.py" --station-dir "$STATION"
run "Mock, API samples, review request"               python3 "$QA/contract/check_mock.py" --bridge-dir "$STATION/bridge"
run "Dashboard handoff: bridge responses and CORS"    python3 "$QA/contract/check_handoff.py" --only bridge --bridge-dir "$STATION/bridge"
run "Evidence files (internal contract)"              python3 "$QA/contract/check_evidence_out.py" "$EVIDENCE_OUT"
run "Dashboard handoff: evidence files"               python3 "$QA/contract/check_handoff.py" --only evidence --evidence-out "$EVIDENCE_OUT"
run "Live bridge on port 8787 (read-only)"            python3 "$QA/contract/check_live_bridge.py"

echo
python3 - "$QA/.out" <<'EOF' | tee -a "$LOG"
import glob, json, os, sys
order = ["qa-selftest", "repo-guard", "telemetry-contract", "decoder-diff", "bridge-e2e", "virtual-device", "mock-and-samples",
         "handoff-bridge", "evidence-out", "handoff-evidence", "live-bridge"]
rows, worst = [], 0
for name in order:
    p = os.path.join(sys.argv[1], name + ".json")
    if not os.path.exists(p):
        rows.append((name, "-", "-", "-", "-", "DID NOT RUN")); worst = 1; continue
    c = json.load(open(p))["counts"]
    res = "FAIL" if c.get("FAIL") else ("not present yet" if not c.get("PASS") and not c.get("WARN") else "pass")
    worst = max(worst, 1 if c.get("FAIL") else 0)
    rows.append((name, c.get("PASS", 0), c.get("FAIL", 0), c.get("WARN", 0), c.get("SKIP", 0), res))
print("%-20s %5s %5s %5s %5s  %s" % ("target", "PASS", "FAIL", "WARN", "SKIP", "result"))
for r in rows:
    print("%-20s %5s %5s %5s %5s  %s" % r)
print()
for name in order:
    p = os.path.join(sys.argv[1], name + ".json")
    if os.path.exists(p):
        for st, check, detail in json.load(open(p))["rows"]:
            if st == "FAIL":
                print("FAIL [%s] %s%s" % (name, check, (" :: " + detail[:300]) if detail else ""))
print("\nfull log: %s" % os.path.join(sys.argv[1], "run-all.log"))
sys.exit(worst)
EOF
exit "${PIPESTATUS[0]}"
