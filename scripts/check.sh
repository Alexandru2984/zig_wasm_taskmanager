#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> Checking that smoke tests refuse the live service"
bash scripts/smoke_target_test.sh

echo "==> Checking formatting"
zig fmt --check build.zig src frontend/src

echo "==> Building"
zig build

echo "==> Running unit tests"
zig build test

if [[ "${RUN_SMOKE:-0}" == "1" ]]; then
  echo "==> Running smoke tests"
  ./scripts/smoke_test.sh "${BASE_URL:?RUN_SMOKE=1 needs the BASE_URL of a test instance}"
else
  echo "==> Skipping smoke tests (set RUN_SMOKE=1 to enable)"
fi
