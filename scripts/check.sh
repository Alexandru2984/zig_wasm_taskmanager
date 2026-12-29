#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> Checking that smoke tests refuse the live service"
bash scripts/smoke_target_test.sh

echo "==> Checking that every API route is documented"
missing=0
while read -r route; do
  grep -q "^  $route:" docs/openapi.yaml || { echo "docs/openapi.yaml has no $route"; missing=1; }
done < <(grep -rhoE 'eql\(u8, path, "/api/[^"]+"' src | grep -oE '/api/[^"]+' | sort -u)
[[ "$missing" == 0 ]]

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
