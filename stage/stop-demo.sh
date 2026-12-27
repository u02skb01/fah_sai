#!/usr/bin/env bash
# Stop what ./run-demo.sh started, and nothing else: only the process ids it
# recorded, and only if they are still the programs it started.

STAGE_DIR="$(cd "$(dirname "$0")" && pwd)"
RUN_DIR="$STAGE_DIR/.run"

stop_one() {
  local name="$1" pidfile="$2" expect="$3" pid cmd
  [ -f "$pidfile" ] || { echo "$name: not started by run-demo.sh, left alone."; return; }
  pid="$(tr -cd '0-9' <"$pidfile")"
  rm -f "$pidfile"
  [ -n "$pid" ] || return
  cmd="$(ps -p "$pid" -o command= 2>/dev/null)"
  if [ -z "$cmd" ]; then
    echo "$name: already stopped."
  elif printf '%s' "$cmd" | grep -qF "$expect"; then
    kill "$pid" 2>/dev/null && echo "$name: stopped (pid $pid)."
  else
    echo "$name: pid $pid now belongs to another program, left alone."
  fi
}

stop_one "Stage server" "$RUN_DIR/serve.pid" "serve.mjs"
stop_one "Station bridge" "$RUN_DIR/bridge.pid" "src/server.js"
