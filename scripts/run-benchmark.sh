#!/usr/bin/env bash
# Run the full benchmark in the background with timestamped logs.
# Keeps a Mac awake with caffeinate when available.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build >/dev/null
mkdir -p data
WAKE=()
if command -v caffeinate >/dev/null; then WAKE=(caffeinate -is); fi
nohup ${WAKE[@]+"${WAKE[@]}"} node dist/cli.js benchmark "$@" > data/benchmark-stdout.log 2>&1 &
echo "started benchmark (pid $!); follow with: tail -f data/benchmark.log"
