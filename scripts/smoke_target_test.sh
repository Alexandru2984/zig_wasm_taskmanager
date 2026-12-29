#!/usr/bin/env bash
# The smoke suite writes to its target. Without an explicit, isolated target it
# must stop before the first request. curl is a stand-in that records any call.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
printf '#!/bin/sh\necho call >>"%s/calls"\n' "$scratch" >"$scratch/curl"
chmod +x "$scratch/curl"
export PATH="$scratch:$PATH"

for target in "" http://127.0.0.1:9000 http://localhost:9000 https://task.micutu.com http://127.0.0.1:19000@task.micutu.com; do
    code=0
    env -u SMOKE_PRODUCTION ./scripts/smoke_test.sh ${target:+"$target"} >/dev/null 2>&1 || code=$?
    [[ $code == 2 && ! -e "$scratch/calls" ]] || { echo "not refused: '${target:-no target}'" >&2; exit 1; }
done
code=0
# shellcheck disable=SC2016 # the inner shell expands it
env -u BASE_URL RUN_SMOKE=1 bash -c 'eval "$(sed -n "/RUN_SMOKE/,\$p" scripts/check.sh)"' >/dev/null 2>&1 || code=$?
[[ $code != 0 && ! -e "$scratch/calls" ]] || { echo "check.sh ran the smoke tests without a target" >&2; exit 1; }

# An isolated target is still accepted.
./scripts/smoke_test.sh http://127.0.0.1:19000 >/dev/null 2>&1 || true
[[ -e "$scratch/calls" ]] || { echo "an isolated target was refused" >&2; exit 1; }
echo "smoke target checks passed"
