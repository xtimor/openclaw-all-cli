#!/usr/bin/env bash
# Runs a command under a watchdog (backlog 48): the live tier's Vitest run, from scripts/regression.sh.
#
#   scripts/run-bounded.sh <budget-seconds> <grace-seconds> <end-marker-file> <reason-file> -- <command> [args...]
#
# The command runs in the background with OAC_BOUNDED_RUN=<a tag unique to this run> in its environment. It is stopped
# when it still runs <budget-seconds> after it started, or <grace-seconds> after <end-marker-file> appeared (the run
# ended and wrote its last file, but the process does not exit: release dry run 46632584605 hung 29 minutes there,
# held by a mock server a failed test left running). Stopping means SIGTERM, then SIGKILL after 5 s, to the command,
# its descendants and, where /proc exists, every process whose environment holds the tag (a Gateway in its own process
# group, also once its parent is gone). The same sweep runs after a command that exited by itself, so nothing it left
# runs on. When it stopped the command, it writes the reason (one line) to <reason-file> and exits non-zero; otherwise
# it exits with the command's own code. Exit 2: usage.
set -uo pipefail

if [ $# -lt 6 ] || [ "$5" != "--" ] || ! [[ "$1" =~ ^[1-9][0-9]*$ ]] || ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
  sed -n '2,13p' "${BASH_SOURCE[0]}" >&2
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

# SIGTERM, then SIGKILL after 5 s, to `$1` and its descendants (when given) and to every process tagged with this run.
stop_run() {
  local pids=() env pid alive _
  if [ -n "${1:-}" ]; then
    # shellcheck disable=SC2207 # process IDs: digits only.
    pids=($(process_tree "$1"))
  fi
  if [ -d /proc ]; then
    for env in /proc/[0-9]*/environ; do
      if grep -qzxF "OAC_BOUNDED_RUN=$TAG" "$env" 2>/dev/null; then
        pid="${env#/proc/}"
        pids+=("${pid%/environ}")
      fi
    done
  fi
  [ "${#pids[@]}" -gt 0 ] || return 0
  echo "run-bounded: stopping ${#pids[@]} processes of the run: ${pids[*]}" >&2
  kill -TERM "${pids[@]}" 2>/dev/null
  for _ in 1 2 3 4 5; do
    alive=0
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then alive=1; fi
    done
    [ "$alive" -eq 1 ] || return 0
    sleep 1
  done
  kill -KILL "${pids[@]}" 2>/dev/null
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
