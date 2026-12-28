#!/usr/bin/env bash
# Spike S3 (0043 pi-agent): do the corner-office hooks fire under Pi?
# Reads only ~/.corner-office/events/<workspace-dir-name>/*.jsonl.
# Usage: scripts/spikes/co_pi_s3_check.sh <workspace-dir-name>
#   e.g. scripts/spikes/co_pi_s3_check.sh CornerOffice
set -u

events_root="$HOME/.corner-office/events"
max_age_s=600

if [ $# -lt 1 ] || [ -z "$1" ]; then
  echo "usage: $0 <workspace-dir-name>"
  echo "  Reads the newest events file under: $events_root/<workspace-dir-name>/"
  echo "  Run it right after a Pi session (prompt, then /quit) in that workspace."
  exit 2
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "jq is required but not found on PATH"
  exit 2
fi

ws="$1"
dir="$events_root/$ws"
if [ ! -d "$dir" ]; then
  echo "FAIL: no events directory at $dir"
  exit 1
fi

# Newest live file (rotated *.jsonl.N backups are ignored).
newest=""
newest_mtime=0
for f in "$dir"/*.jsonl; do
  [ -f "$f" ] || continue
  m="$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")"
  if [ "$m" -gt "$newest_mtime" ]; then newest_mtime="$m"; newest="$f"; fi
done
if [ -z "$newest" ]; then
  echo "FAIL: no .jsonl events file in $dir"
  exit 1
fi

age=$(( $(date +%s) - newest_mtime ))
echo "events file: $newest"
echo "age: ${age}s (modified $(date -d "@$newest_mtime" 2>/dev/null || date -r "$newest_mtime"))"
if [ "$age" -gt "$max_age_s" ]; then
  echo "FAIL: stale feed (older than 10 minutes); run a fresh Pi session and retry"
  exit 1
fi

echo
echo "last 20 events:"
jq -c '{event, tool_name, sessionId, workspace, cwd}' "$newest" | tail -n 20

fail=0
echo
for ev in SessionStart PreToolUse PostToolUse Stop SessionEnd; do
  if [ -n "$(jq -r --arg ev "$ev" 'select(.event == $ev) | .event' "$newest" | head -n 1)" ]; then
    echo "PASS (a): $ev present"
  else
    echo "FAIL (a): $ev missing"
    fail=1
  fi
done

workspaces="$(jq -r '.workspace // empty' "$newest" | sort -u)"
sessions="$(jq -r '.sessionId // empty' "$newest" | sort -u)"
if [ "$workspaces" = "$ws" ]; then
  echo "PASS (b): workspace is stable and equals '$ws'"
else
  echo "FAIL (b): workspace values: [$(echo "$workspaces" | tr '\n' ' ')] expected '$ws'"
  fail=1
fi
if [ -n "$sessions" ] && [ "$(echo "$sessions" | wc -l)" -eq 1 ]; then
  echo "PASS (b): sessionId is stable ($sessions)"
else
  echo "FAIL (b): sessionId missing or not stable: [$(echo "$sessions" | tr '\n' ' ')]"
  fail=1
fi

echo
echo "Still check by eye: (c) the activity feed shows the session labelled Host; (d) no 'failed schema validation' warning."
if [ "$fail" -eq 0 ]; then echo "S3 (a)+(b): PASS"; else echo "S3 (a)+(b): FAIL"; fi
exit "$fail"
