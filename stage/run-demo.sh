#!/usr/bin/env bash
# Start the Fah Sai stage: the page server, the station bridge if none is
# answering, and the browser. Safe to run twice: it reuses what is running.
#
#   ./run-demo.sh                 open the stage
#   ./run-demo.sh '?autoplay=1'   open it with URL parameters
#   ./run-demo.sh --no-open       start the servers only
#
# ./stop-demo.sh stops only what this script started.

STAGE_DIR="$(cd "$(dirname "$0")" && pwd)"
RUN_DIR="$STAGE_DIR/.run"
PORT="${STAGE_PORT:-4173}"
BRIDGE_DIR="${FAHSAI_BRIDGE_DIR:-$STAGE_DIR/../station/bridge}"
BRIDGE_PORT="${FAHSAI_BRIDGE_PORT:-8787}"
BRIDGE_URL="http://127.0.0.1:$BRIDGE_PORT"
OPEN=1
QUERY=""
for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN=0 ;;
    \?*) QUERY="$arg" ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

mkdir -p "$RUN_DIR"

# Node 20 through nvm when it is installed; otherwise whatever node is on the PATH.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
  nvm use 20 >/dev/null 2>&1 || true
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install Node 20 and run this again." >&2
  exit 1
fi

ping_stage() {
  curl -s -m 2 "http://127.0.0.1:$PORT/__stage/ping" 2>/dev/null
}

# 1. The page server.
PING="$(ping_stage)"
if printf '%s' "$PING" | grep -q '"stage":true'; then
  if printf '%s' "$PING" | grep -qF "\"root\":\"$STAGE_DIR\""; then
    echo "Stage server already running on port $PORT."
  else
    echo "Port $PORT is serving a different copy of the stage. Stop it first, or set STAGE_PORT." >&2
    exit 1
  fi
elif curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
  echo "Port $PORT is in use by another program. Stop it first, or set STAGE_PORT." >&2
  exit 1
else
  nohup node "$STAGE_DIR/serve.mjs" --port "$PORT" >"$RUN_DIR/serve.log" 2>&1 &
  echo $! >"$RUN_DIR/serve.pid"
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    ping_stage | grep -q '"stage":true' && break
    sleep 0.25
  done
  if ! ping_stage | grep -q '"stage":true'; then
    echo "The stage server did not start. See $RUN_DIR/serve.log" >&2
    rm -f "$RUN_DIR/serve.pid"
    exit 1
  fi
  echo "Stage server started on port $PORT."
fi

# 2. The station bridge, only if nothing answers on its port.
# The caller can choose the bridge's arguments; by default it never scans the network.
read -r -a BRIDGE_ARGS <<<"${FAHSAI_BRIDGE_ARGS:---no-scan}"
if [ "$BRIDGE_PORT" != "8787" ]; then
  BRIDGE_ARGS+=(--http-port "$BRIDGE_PORT")
  [ -n "$QUERY" ] || QUERY="?station=$BRIDGE_URL"
fi
if curl -s -m 2 -o /dev/null "$BRIDGE_URL/api/health" 2>/dev/null; then
  echo "Station bridge already answering on port $BRIDGE_PORT."
elif [ -d "$BRIDGE_DIR" ]; then
  (
    cd "$BRIDGE_DIR" || exit 1
    nohup node src/server.js "${BRIDGE_ARGS[@]}" >"$RUN_DIR/bridge.log" 2>&1 &
    echo $! >"$RUN_DIR/bridge.pid"
  )
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    curl -s -m 1 -o /dev/null "$BRIDGE_URL/api/health" 2>/dev/null && break
    sleep 0.25
  done
  if curl -s -m 1 -o /dev/null "$BRIDGE_URL/api/health" 2>/dev/null; then
    echo "Station bridge started."
  else
    echo "Station bridge did not start (see $RUN_DIR/bridge.log). The stage will show the recording."
    rm -f "$RUN_DIR/bridge.pid"
  fi
fi

URL="http://127.0.0.1:$PORT/$QUERY"
echo "$URL"
if [ "$OPEN" = "1" ]; then
  open "$URL" 2>/dev/null || echo "Open $URL in the browser."
fi
