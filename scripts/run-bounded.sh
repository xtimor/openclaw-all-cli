#!/usr/bin/env bash
# Runs a command under a watchdog (backlog 48): the live tier's Vitest run, from scripts/regression.sh.
#
#   scripts/run-bounded.sh <budget-seconds> <grace-seconds> <end-marker-file> <reason-file> -- <command> [args...]
#
# The command runs in the background with OAC_BOUNDED_RUN=<a tag unique to this run> in its environment. It is stopped
# when it still runs <budget-seconds> after it started, or <grace-seconds> after <end-marker-file> appeared (the run
# ended and wrote its last file, but the process does not exit: release dry run 46632584605 hung 29 minutes there,
# held by a mock server a failed test left running). Stopping means SIGTERM, then SIGKILL after 5 s, to the command,
# every process whose environment holds the tag (where /proc exists: Linux, so CI; a Gateway in its own process group,
# also once its parent is gone), the descendants of all of them, and the process group each leads. The same sweep runs
# after a command that exited by itself; without /proc (macOS) it then finds nothing, since the command is gone, and an
# orphaned process of the run is not stopped. When it stopped the command, it writes the reason (one line) to
# <reason-file> and exits non-zero; otherwise it exits with the command's own code. Exit 2: usage.
set -uo pipefail

if [ $# -lt 6 ] || [ "$5" != "--" ] || ! [[ "$1" =~ ^[1-9][0-9]*$ ]] || ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
  sed -n '2,14p' "${BASH_SOURCE[0]}" >&2
  exit 2
fi
budget="$1"
grace="$2"
marker="$3"
reason_file="$4"
shift 5
rm -f "$reason_file"

TAG="$$-$RANDOM$RANDOM-$(date +%s)"

# `$1` and its descendants, deepest first.
process_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do process_tree "$child"; done
  echo "$1"
}

# Every process of the run, once each: `$1` (when given), every process tagged with this run (where /proc exists),
# and the descendants of both (a tagged process can start children without the tag).
run_pids() {
  local roots=() env pid found
  declare -A seen=()
  if [ -n "${1:-}" ]; then roots+=("$1"); fi
  if [ -d /proc ]; then
    for env in /proc/[0-9]*/environ; do
      if grep -qzxF "OAC_BOUNDED_RUN=$TAG" "$env" 2>/dev/null; then
        pid="${env#/proc/}"
        roots+=("${pid%/environ}")
      fi
    done
  fi
  for pid in "${roots[@]}"; do
    for found in $(process_tree "$pid"); do
      if [ "$found" != "$$" ] && [ -z "${seen[$found]:-}" ]; then
        seen[$found]=1
        echo "$found"
      fi
    done
  done
}

# Signal `$1` to each pid after it, and to the process group of each pid that leads its own (the live harness starts a
# Gateway detached: its group holds what it started), never to this script's own group.
signal_run() {
  local signal="$1" pid pgid own
  shift
  own="$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ')"
  for pid in "$@"; do
    pgid="$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ')"
    if [ -n "$pgid" ] && [ "$pgid" = "$pid" ] && [ "$pgid" != "$own" ]; then kill "-$signal" -- "-$pid" 2>/dev/null; fi
    kill "-$signal" "$pid" 2>/dev/null
  done
}

# SIGTERM, then SIGKILL after 5 s, to every process of the run (`run_pids`) and the groups they lead.
stop_run() {
  local pids alive pid _
  # shellcheck disable=SC2207 # process IDs: digits only.
  pids=($(run_pids "${1:-}"))
  [ "${#pids[@]}" -gt 0 ] || return 0
  echo "run-bounded: stopping ${#pids[@]} processes of the run: ${pids[*]}" >&2
  signal_run TERM "${pids[@]}"
  for _ in 1 2 3 4 5; do
    alive=0
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then alive=1; fi
    done
    [ "$alive" -eq 1 ] || return 0
    sleep 1
  done
  signal_run KILL "${pids[@]}"
  return 0
}

OAC_BOUNDED_RUN="$TAG" "$@" &
pid=$!
start="$SECONDS"
ended=""
stopped=""
while kill -0 "$pid" 2>/dev/null; do
  if [ -z "$ended" ] && [ -e "$marker" ]; then ended="$SECONDS"; fi
  if [ -n "$ended" ] && [ $((SECONDS - ended)) -ge "$grace" ]; then
    stopped="did not exit within $grace s after the run ended (a process a test left running?): stopped"
  elif [ $((SECONDS - start)) -ge "$budget" ]; then
    stopped="still running after its budget of $budget s: stopped"
  fi
  [ -z "$stopped" ] || break
  sleep 1
done
if [ -n "$stopped" ]; then
  echo "run-bounded: the command $stopped" >&2
  stop_run "$pid"
fi
wait "$pid"
status=$?
# What the run left behind, such as a Gateway in its own process group: nothing of it runs on.
stop_run
if [ -n "$stopped" ]; then
  printf '%s\n' "$stopped" >"$reason_file"
  [ "$status" -ne 0 ] || status=1
fi
exit "$status"
