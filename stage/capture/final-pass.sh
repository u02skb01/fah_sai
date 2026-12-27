#!/usr/bin/env bash
# The whole last round in one go (about 30 minutes, most of it waiting for the replay bridge):
#   1. wait for a marker file of the page (or a deadline),
#   2. full pictures and checks in WebKit and in Chromium, side by side,
#   3. Chromium with the sans font forced to Arial, Arial 3% wider and Verdana: pictures, then the
#      honesty, layout and state-layout checks,
#   4. when the replay bridge on port 8806 has run 30 minutes: both recordings in WebKit, played to
#      the end in WebKit (and copied to handoff/video/) and in Chromium,
#   5. the picture-by-picture comparisons.
#
#   ./final-pass.sh [marker file] [deadline as HH:MM, today]
#
# Start the replay bridge first (the command is at the top of run-all.sh). Nothing here starts or stops it.
set -u
cd "$(dirname "$0")" || exit 1
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; nvm use 20 >/dev/null 2>&1 || true; fi
marker="${1:-}"
deadline="${2:-}"
mkdir -p out/logs
say() { echo "[$(date '+%H:%M:%S')] $*"; }

if [ -n "$marker" ]; then
  limit=0
  [ -n "$deadline" ] && limit=$(date -j -f "%Y-%m-%d %H:%M:%S" "$(date '+%Y-%m-%d') $deadline:00" +%s)
  while [ ! -e "$marker" ]; do
    if [ "$limit" -gt 0 ] && [ "$(date +%s)" -ge "$limit" ]; then say "deadline $deadline reached without $marker: running on the page as it is"; break; fi
    sleep 5
  done
  [ -e "$marker" ] && say "found $marker"
fi

rm -rf out/shots out/shots-chromium* out/compare-* out/video
rm -f out/checks/results*.txt out/checks/results*.json

say "WebKit and Chromium: pictures and checks"
( node shots.mjs >out/logs/final-shots-webkit.log 2>&1; echo "shots exit $?" >>out/logs/final-shots-webkit.log
  node checks.mjs >out/logs/final-checks-webkit.log 2>&1; echo "checks exit $?" >>out/logs/final-checks-webkit.log ) &
( node shots.mjs --engine chromium >out/logs/final-shots-chromium.log 2>&1; echo "shots exit $?" >>out/logs/final-shots-chromium.log
  node checks.mjs --engine chromium >out/logs/final-checks-chromium.log 2>&1; echo "checks exit $?" >>out/logs/final-checks-chromium.log ) &
wait
tail -1 out/logs/final-shots-webkit.log out/logs/final-checks-webkit.log out/logs/final-shots-chromium.log out/logs/final-checks-chromium.log

for font in arial arial+3 verdana; do
  name="${font/+/-plus-}"
  say "Chromium with $font"
  node shots.mjs --engine chromium --font "$font" --sizes 1920x1080 >"out/logs/final-shots-chromium-$name.log" 2>&1; echo "shots exit $?" >>"out/logs/final-shots-chromium-$name.log"
  node checks.mjs --engine chromium --font "$font" --only honesty,layout,statelayout >"out/logs/final-checks-chromium-$name.log" 2>&1; echo "checks exit $?" >>"out/logs/final-checks-chromium-$name.log"
  tail -1 "out/logs/final-shots-chromium-$name.log" "out/logs/final-checks-chromium-$name.log"
done

say "waiting for the replay bridge on 8806 to have run 30 minutes"
while :; do
  up=$(curl -s -m 2 http://127.0.0.1:8806/api/health | python3 -c "import sys,json; print(json.load(sys.stdin)['uptime_s'])" 2>/dev/null)
  [ -z "${up:-}" ] && { say "no replay bridge on 8806: record.mjs will start its own, and the replay trend will be short"; break; }
  [ "$up" -ge 1815 ] && break
  sleep 5
done
say "recording (replay bridge uptime ${up:-none} s)"
node record.mjs >out/logs/final-record.log 2>&1; echo "record exit $?" >>out/logs/final-record.log
node finish-video.mjs >out/logs/final-finish-webkit.log 2>&1; echo "finish exit $?" >>out/logs/final-finish-webkit.log
node finish-video.mjs --engine chromium >out/logs/final-finish-chromium.log 2>&1; echo "finish exit $?" >>out/logs/final-finish-chromium.log
tail -1 out/logs/final-record.log out/logs/final-finish-webkit.log out/logs/final-finish-chromium.log

say "comparisons"
node compare.mjs --with chromium >out/logs/final-compare-chromium.log 2>&1
for name in arial arial-plus-3 verdana; do node compare.mjs --with "chromium-$name" --base chromium --states recorded >"out/logs/final-compare-$name.log" 2>&1; done
say "done"
