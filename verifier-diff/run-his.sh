#!/bin/bash
# Runs the teammate's unchanged verifier/check.js on one plot file, INSIDE THE THROWAWAY COPY ONLY,
# and copies what it wrote (evidence.json, before.png, after.png) into verifier-diff/his/<id>/.
#
#   ./run-his.sh <plot-id>        the plot file is <testcopy>/diff-plots/<plot-id>.json
#
# check.js has no retry and no cache: a failed request ends the process. This script tries up to 6 times.
set -u
T="${TESTCOPY:-/tmp/fahsai-scratch/testcopy}"
R="$(cd "$(dirname "$0")" && pwd)"
id="$1"

case "$id" in village-a|village-b) echo "refusing id $id" >&2; exit 2;; esac
# the copy must be a separate clone, never one of our working trees
case "$(cd "$T" && pwd -P)" in
  */fahsai-build/wt-*|*/fahsai-build/upstream*) echo "refusing to run inside a working tree: $T" >&2; exit 2;;
esac
[ -f "$T/verifier/check.js" ] || { echo "no testcopy at $T" >&2; exit 2; }
[ -f "$T/diff-plots/$id.json" ] || { echo "no plot file $T/diff-plots/$id.json" >&2; exit 2; }

source ~/.nvm/nvm.sh >/dev/null 2>&1 && nvm use 26 >/dev/null 2>&1
mkdir -p "$R/his/$id" "$R/logs"
cd "$T" || exit 2
for try in 1 2 3 4 5 6; do
  start=$(date +%s)
  if node verifier/check.js "diff-plots/$id.json" > "$R/logs/$id.stdout.json" 2> "$R/logs/$id.try$try.stderr"; then
    cp "$T/evidence/$id/evidence.json" "$R/his/$id/evidence.json"
    for p in before.png after.png; do [ -f "$T/evidence/$id/$p" ] && cp "$T/evidence/$id/$p" "$R/his/$id/$p"; done
    echo "$id ok try=$try seconds=$(( $(date +%s) - start )) at=$(date -u +%FT%TZ)" | tee -a "$R/logs/runs.log"
    exit 0
  fi
  echo "$id FAILED try=$try seconds=$(( $(date +%s) - start )) at=$(date -u +%FT%TZ): $(tail -c 300 "$R/logs/$id.try$try.stderr" | tr '\n' ' ')" | tee -a "$R/logs/runs.log"
  sleep $(( try * 5 ))
done
exit 1
