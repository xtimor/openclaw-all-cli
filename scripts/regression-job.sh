#!/usr/bin/env bash
# The tier step of .github/workflows/regression.yml (jobs `tier` and `live`, epic-regression-gate tickets 4, 4.5 and
# 4.10): one regression tier on one OpenClaw version, as CI runs it.
#
#   scripts/regression-job.sh gateway|ui|live
#
# Reads the step's env: OPENCLAW (the resolved version), RESULT (the result file, relative to the checkout), REQUESTS
# (the version's requests, joined with ", "), TGZ_DIR (optional: a folder that holds exactly one packed .tgz to test),
# FORCE_RED (true: fail on purpose after the tier ran), TURN_CAP (live only, default 400), GITHUB_OUTPUT (optional).
# Runs `scripts/regression.sh <tier> --openclaw $OPENCLAW --result $RESULT [--turn-cap N] [--tgz <file>]`, its output also
# in .regression/logs/tier.log, and exits with that script's own code (not tee's). Then: no result file means an `error`
# result; a result that is passed or failed (the tier ran, so Node and OpenClaw are complete and worth caching) writes
# `setup=done` to GITHUB_OUTPUT; FORCE_RED marks the result failed and exits 1; the result gets `requests`.
# Exit 2: usage.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

tier="${1:-}"
case "$tier" in
  gateway | ui | live) ;;
  *)
    echo "usage: scripts/regression-job.sh gateway|ui|live (env: OPENCLAW, RESULT, REQUESTS, TGZ_DIR, FORCE_RED, TURN_CAP)" >&2
    exit 2
    ;;
esac
if [ -z "${OPENCLAW:-}" ] || [ -z "${RESULT:-}" ]; then
  echo "scripts/regression-job.sh: OPENCLAW and RESULT must be set" >&2
  exit 2
fi

mkdir -p .regression/logs
args=("$tier" --openclaw "$OPENCLAW" --result "$RESULT")
if [ "$tier" = live ]; then
  args+=(--turn-cap "${TURN_CAP:-400}")
fi
if [ -n "${TGZ_DIR:-}" ]; then
  shopt -s nullglob
  tgz=("$TGZ_DIR"/*.tgz)
  shopt -u nullglob
  if [ "${#tgz[@]}" -ne 1 ]; then
    echo "::error title=Regression tgz::the artifact must hold exactly one .tgz, found ${#tgz[@]}"
    exit 1
  fi
  args+=(--tgz "${tgz[0]}")
fi

# The script's own exit code, not tee's, with or without pipefail.
set +e
scripts/regression.sh "${args[@]}" 2>&1 | tee .regression/logs/tier.log
status="${PIPESTATUS[0]}"
set -e

if [ ! -f "$RESULT" ]; then
  if [ "$tier" = live ]; then
    jq -n --arg v "$OPENCLAW" '{version: $v, tier: "live", result: "error", failed: []}' >"$RESULT"
  else
    jq -n --arg v "$OPENCLAW" '{version: $v, result: "error", failed: []}' >"$RESULT"
  fi
fi
if jq -e '.result == "passed" or .result == "failed"' "$RESULT" >/dev/null && [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "setup=done" >>"$GITHUB_OUTPUT"
fi
if [ "${FORCE_RED:-false}" = true ]; then
  echo "::warning title=Regression::force_red: this version fails on purpose"
  jq '.result = "failed" | .failed += ["force_red: failed on purpose (workflow_dispatch input)"]' "$RESULT" >"$RESULT.tmp"
  mv "$RESULT.tmp" "$RESULT"
  status=1
fi
jq --arg r "${REQUESTS:-}" '.requests = ($r | split(", "))' "$RESULT" >"$RESULT.tmp"
mv "$RESULT.tmp" "$RESULT"
exit "$status"
