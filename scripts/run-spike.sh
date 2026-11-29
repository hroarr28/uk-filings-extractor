#!/bin/bash
# Scanned-accounts spike. Run from the repo root after `npm run build`, e.g.
#   nohup caffeinate -is scripts/run-spike.sh > data/spike-chain-stdout.log 2>&1 &
set -e
cd "$(dirname "$0")/.."
node dist/cli.js spike-find --want 64 --max-queries 800
node dist/cli.js spike-prepare
node dist/cli.js spike-run --model gemma4:31b --mode vision --pages multi
node dist/cli.js spike-run --model gemma4:31b --mode ocr --pages multi
node scripts/spike-report.mjs
