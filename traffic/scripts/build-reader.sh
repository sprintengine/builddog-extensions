#!/bin/sh
# Builds extension/bin/traffic-log from a checkout of https://github.com/sprintengine/traffic.
#   scripts/build-reader.sh <checkout> [folder for the build files]
set -e
out="$(cd "$(dirname "$0")/.." && pwd)/extension/bin"
cd "$1"
scratch="${2:-.build}"
swift build -c release --product traffic-log --scratch-path "$scratch"
mkdir -p "$out"
rm -f "$out/traffic-log"
cp "$scratch/release/traffic-log" "$out/traffic-log"
strip -x "$out/traffic-log"
codesign --force --sign - "$out/traffic-log"
git rev-parse HEAD
