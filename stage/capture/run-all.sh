#!/usr/bin/env bash
# Screenshots, checks and the two recordings, in that order (about 8 minutes).
# For a full half-hour trend in the replay recording, leave a replay of the genuine
# recording running on port 8806 for 30 minutes first (record.mjs finds it by itself):
#   (cd ../../../wt-station/station/bridge && node tools/replay.js ../data/telemetry-20261226.ndjson --http-port 8806 --loop)
#
#   ./run-all.sh              everything
#   ./run-all.sh shots        only one step: shots | checks | record | finish
#                             (finish = finish-video.mjs: play both recordings to the end in WebKit,
#                              then copy them to handoff/video/; not part of the default run)
#   STAGE_URL=http://127.0.0.1:4173/ ./run-all.sh    against a server that is already running
#   CAPTURE_ARGS="--engine chromium" ./run-all.sh shots checks     the same in Chromium (out/shots-chromium/,
#                             out/checks/results-chromium.txt); add "--font arial" to force another sans font.
#                             Recording and the playback-and-copy step are always WebKit.
#   node compare.mjs --with chromium                               picture by picture, WebKit against Chromium
#
# By default the scripts start their own copy of stage/serve.mjs on port 4273 and
# stop it again. They start their own replay / simulator / stand-in on ports
# 8801 to 8804 and 9911 and stop them by process id. The bridge on 8787 is only read.
set -u
cd "$(dirname "$0")" || exit 1
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; nvm use 20 >/dev/null 2>&1 || true; fi
[ -d node_modules/playwright ] || { echo "Run once: npm install && npx playwright install webkit" >&2; exit 1; }

steps="${*:-shots checks record}"
mkdir -p out/logs
status=0
summary=""
for step in $steps; do
  case "$step" in shots|checks|record) script="$step.mjs" ;; finish) script="finish-video.mjs" ;; *) echo "unknown step: $step" >&2; exit 2 ;; esac
  echo
  echo "=================== $step  ($(date '+%H:%M:%S')) ==================="
  extra=""; case "$step" in shots|checks) extra="${CAPTURE_ARGS:-}" ;; esac
  # shellcheck disable=SC2086
  node "$script" $extra 2>&1 | tee "out/logs/run-$step.log"
  code=${PIPESTATUS[0]}
  summary="$summary$(printf '%-7s exit %s' "$step" "$code")"$'\n'
  [ "$code" -eq 0 ] || status=1
done
echo
echo "=================== summary ($(date '+%H:%M:%S')) ==================="
printf '%s' "$summary"
echo "contact sheet : $(pwd)/out/shots/index.html"
echo "check table   : $(pwd)/out/checks/results.txt"
echo "videos        : $(pwd)/out/video/"
exit $status
