#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

BASE_SAMPLES="${BASE_SAMPLES:-500000}"
BUY_SAMPLES="${BUY_SAMPLES:-200000}"
FEATURES="${FEATURES:-1000000}"
ORIGINAL="${ORIGINAL:-/home/stager/Work/reelwin/math-sdk/games/slotgame-1/library/publish_files}"
if [[ -n "${POKIE_CLI:-}" ]]; then
    read -r -a POKIE <<< "$POKIE_CLI"
else
    POKIE=(npx --no-install pokie)
fi

node src/engine-selfcheck.mjs
node src/generate.mjs --base-samples="$BASE_SAMPLES" --buy-samples="$BUY_SAMPLES" --out=out
node src/compare.mjs --port=out/stake --features="$FEATURES" --out=out/report
"${POKIE[@]}" report out/stake --format json > out/pokie-report.json
rm -f out/pokie-diff.json
NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=512}" \
    "${POKIE[@]}" diff "$ORIGINAL" out/stake --format json --out out/pokie-diff.json > out/pokie-diff.stdout 2>&1
echo "Verification complete: out/report.md, out/pokie-report.json, out/pokie-diff.json"
