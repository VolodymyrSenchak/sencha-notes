#!/usr/bin/env bash
# Runs tests, type check, lint and a production build in parallel, and bundles the sync worker.
# Usage: check.sh [--extension]
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/../../.." || exit 1

mode=SITE
[ "${1:-}" = "--extension" ] && mode=EXTENSION

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

names=(test types lint build worker)
pids=()
CI=true npx react-scripts test >"$out/test.log" 2>&1 & pids+=($!)
npx tsc --noEmit -p . >"$out/types.log" 2>&1 & pids+=($!)
npx eslint --ext ts,tsx src >"$out/lint.log" 2>&1 & pids+=($!)
REACT_APP_MODE=$mode BUILD_PATH="$out/build" npx react-scripts build >"$out/build.log" 2>&1 & pids+=($!)
npx esbuild src/background/index.ts --bundle --outfile="$out/background.js" >"$out/worker.log" 2>&1 & pids+=($!)

failed=0
for i in "${!names[@]}"; do
  if wait "${pids[$i]}"; then
    echo "PASS ${names[$i]}"
  else
    failed=1
    echo "FAIL ${names[$i]}"
    tail -n 80 "$out/${names[$i]}.log"
  fi
done

grep -E "^Tests:" "$out/test.log"
grep -E "problems? \(" "$out/lint.log"
exit $failed
