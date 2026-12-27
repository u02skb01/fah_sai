#!/bin/sh
# Host tests for the Arduino-free parts of the station firmware. No framework, no hardware.
# Usage: ./run-tests.sh           (the binary goes to $TMPDIR, nothing is left in the sketch)
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="${FAHSAI_TEST_OUT:-${TMPDIR:-/tmp}/fahsai_station_tests.$$}"
trap 'rm -f "$out"' EXIT
"${CXX:-clang++}" -std=c++17 -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wno-sign-conversion \
  -fsanitize=address,undefined -fno-sanitize-recover=undefined -g -O1 \
  -o "$out" \
  "$here/test_station.cpp" "$here/../m702.cpp" "$here/../proto.cpp" "$here/../station.cpp" "$here/../netstate.cpp"
"$out"
