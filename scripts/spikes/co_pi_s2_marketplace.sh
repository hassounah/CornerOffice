#!/usr/bin/env bash
# Spike S2 (0043 pi-agent): non-interactive marketplace and plugin install (TRD 6.3, plan 0.2).
# Docker only (SEC-P6). Everything runs in throwaway containers built from the S1 image, with a scratch HOME and a
# scratch PI_CODING_AGENT_DIR under /tmp/s2. The host $HOME is never mounted and no provider key is passed with -e.
#
#   Phase 1 (default network): install the four packages per route, Route 1 (desired state, three triggers),
#           Route 2 (marketplace add + install --partial), then `docker commit` the layer.
#   Phase 2 (--network none, PI_OFFLINE=1): offline load and its time, extension load errors, symlinked
#           auth.json / models.json, a dangling auth.json link, `pi --approve` + trust.json (SEC-P9), and which
#           extension writes missions/ and pi-subagents/.
#
# Usage: scripts/spikes/co_pi_s2_marketplace.sh
# Prints findings; paste them into spikes.md. Throwaway containers and images are removed on exit.
set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
suffix="$$-$(date +%s)"
base_tag="co-pi-s2-base:${suffix}"
layer_tag="co-pi-s2-layer:${suffix}"
c1="co-pi-s2-p1-${suffix}"

cleanup() {
  docker rm -f "$c1" >/dev/null 2>&1 || true
  docker rmi -f "$layer_tag" "$base_tag" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1; then
  echo "docker not found: S2 not run (B3 then uses Route 1; the B4 CI run is S2's first real run)" >&2
  exit 2
fi

echo "== build the S1 base image ($base_tag)"
docker build -q -f "$root/scripts/spikes/co_pi_s1.Dockerfile" -t "$base_tag" "$root/scripts/spikes" >/dev/null || {
  echo "FAIL: the S1 image did not build"
  exit 1
}

# ---------------------------------------------------------------------------
# Phase 1: network on. The script body is read from stdin; nothing from the host is mounted.
# ---------------------------------------------------------------------------
echo
echo "== phase 1 (network on): install, Route 1, Route 2"
docker run --name "$c1" -i "$base_tag" bash -s <<'PHASE1'
S=/tmp/s2
export HOME="$S/home"
mkdir -p "$HOME"
PKGS="pi-subagents pi-mcp-adapter @quintinshaw/pi-dynamic-workflows pi-claude-marketplace"
DESIRED='{"schemaVersion":1,"marketplaces":{"amerh":{"source":"hassounah/amerh","autoupdate":false}},"plugins":{"corner-office@amerh":{}}}'

fresh() { # fresh <dir>: an empty agent dir with the four packages
  export PI_CODING_AGENT_DIR="$1"
  mkdir -p "$1"
  for p in $PKGS; do
    pi install "npm:$p" >/dev/null 2>&1 || echo "  install failed: $p"
  done
}

assert() { # assert <dir> <label>: the S2 step 4 file assertions
  local d="$1" ok=0
  echo "  -- assertions after: $2"
  for f in \
    "$d/pi-claude-marketplace/hooks/corner-office/hooks.json" \
    "$d/pi-claude-marketplace/sources/amerh/plugins/corner-office/scripts/hooks/emit_activity.py"; do
    if [ -f "$f" ]; then echo "    ok      ${f#$d/}"; else echo "    MISSING ${f#$d/}"; ok=1; fi
  done
  if ls "$d"/agents/*corner-office* >/dev/null 2>&1; then echo "    ok      agents/*corner-office*: $(ls "$d"/agents | grep corner-office | tr '\n' ' ')"; else echo "    MISSING agents/*corner-office*"; fi
  if [ -f "$d/mcp.json" ]; then echo "    ok      mcp.json ($(wc -c <"$d/mcp.json") bytes)"; else echo "    MISSING mcp.json (may be expected: corner-office may ship no MCP servers)"; fi
  return $ok
}

echo "--- Route 1 (desired state)"
R1="$S/r1"; fresh "$R1"
printf '%s\n' "$DESIRED" >"$R1/claude-plugins.json"
cd "$S" || exit 1
R1_WIN=""
for trigger in "a:pi --list-models" "b:pi --print --no-session /claude:plugin list" "c:timeout 90 pi --print --no-session hi"; do
  label="${trigger%%:*}"; cmd="${trigger#*:}"
  echo "  trigger ($label): $cmd"
  start=$(date +%s); out="$($cmd </dev/null 2>&1)"; rc=$?; end=$(date +%s)
  echo "$out" | head -8 | sed 's/^/    | /'
  echo "  exit $rc in $((end - start))s"
  if assert "$R1" "trigger ($label)"; then R1_WIN="${R1_WIN:-$label}"; fi
done
echo "  Route 1 first succeeded after trigger: ${R1_WIN:-none}"
echo "  claude-plugins.json after Route 1:"; sed 's/^/    | /' "$R1/claude-plugins.json" 2>&1

echo "--- Route 2 (marketplace add + install --partial)"
R2="$S/r2"; fresh "$R2"
cd "$S" || exit 1
for cmd in "/claude:plugin marketplace add hassounah/amerh" "/claude:plugin install --partial corner-office@amerh"; do
  echo "  pi --print --no-session \"$cmd\""
  start=$(date +%s); out="$(pi --print --no-session "$cmd" </dev/null 2>&1)"; rc=$?; end=$(date +%s)
  echo "$out" | head -8 | sed 's/^/    | /'
  echo "  exit $rc in $((end - start))s"
done
R2_OK=1; assert "$R2" "Route 2" && R2_OK=0
echo "  claude-plugins.json after Route 2:"; sed 's/^/    | /' "$R2/claude-plugins.json" 2>&1

if [ -n "$R1_WIN" ]; then echo "$R1" >"$S/winner"; echo "WINNER: Route 1 (trigger $R1_WIN)";
elif [ "$R2_OK" = 0 ]; then echo "$R2" >"$S/winner"; echo "WINNER: Route 2";
else echo "NO ROUTE WORKED: drive the install through pi --mode rpc and re-plan Phase B"; echo "$R1" >"$S/winner"; fi
echo "--- anything under ~/.pi after phase 1?"
if [ -e "$HOME/.pi" ]; then find "$HOME/.pi"; else echo "  absent"; fi
PHASE1
p1=$?
echo "phase 1 exit: $p1"
docker commit "$c1" "$layer_tag" >/dev/null || { echo "FAIL: docker commit"; exit 1; }

# ---------------------------------------------------------------------------
# Phase 2: --network none on the committed layer.
# ---------------------------------------------------------------------------
echo
echo "== phase 2 (--network none, PI_OFFLINE=1)"
docker run --rm -i --network none "$layer_tag" bash -s <<'PHASE2'
S=/tmp/s2
export HOME="$S/home"
W="$(cat "$S/winner")"
export PI_CODING_AGENT_DIR="$W"
export PI_OFFLINE=1
cd "$S" || exit 1
echo "winner dir: $W"

echo "--- step 5/6: offline load, time and extension load errors"
for cmd in "pi --list-models" "pi --print --no-session /claude:plugin list"; do
  # busybox `date` has no %N; bash's EPOCHREALTIME is seconds.microseconds.
  start=${EPOCHREALTIME/./}; out="$($cmd </dev/null 2>&1)"; rc=$?; end=${EPOCHREALTIME/./}
  echo "  $cmd -> exit $rc in $(((end - start) / 1000)) ms"
  echo "$out" | head -12 | sed 's/^/    | /'
done
echo "  extension errors/warnings mentioning load, error or fail:"
{ pi --list-models </dev/null 2>&1; pi --print --no-session "/claude:plugin list" </dev/null 2>&1; } | grep -i -E "error|fail|cannot|ENOTFOUND|ECONN|EAI_AGAIN" | sort -u | sed 's/^/    | /' || true

echo "--- step 7: symlinked auth.json / models.json"
H="$S/hostside"; rm -rf "$H"; mkdir -p "$H"
printf '{}\n' >"$H/auth.json"
printf '%s\n' '{"providers":{"s2test":{"baseUrl":"http://127.0.0.1:9/v1","api":"openai-completions","apiKey":"s2-not-a-key","models":[{"id":"s2-test-model"}]}}}' >"$H/models.json"
L="$S/linked"; rm -rf "$L"; cp -a "$W" "$L"
rm -f "$L/auth.json" "$L/models.json"
ln -s "$H/auth.json" "$L/auth.json"; ln -s "$H/models.json" "$L/models.json"
export PI_CODING_AGENT_DIR="$L"
before="$(cd "$H" && ls -A | sort | tr '\n' ' ')"
pi --list-models </dev/null 2>&1 | grep -i s2-test-model | sed 's/^/    | /' || echo "    models.json NOT picked up through the link"
pi --print --no-session "/claude:plugin list" </dev/null >/dev/null 2>&1
after="$(cd "$H" && ls -A | sort | tr '\n' ' ')"
echo "  hostside before: $before"
echo "  hostside after : $after"
echo "  links still links: $(test -L "$L/auth.json" && echo auth-yes || echo auth-NO) $(test -L "$L/models.json" && echo models-yes || echo models-NO)"
echo "  hostside tree:"; find "$H" | sed 's/^/    | /'

echo "--- BE-10: dangling auth.json link (no target file, directory exists)"
D="$S/dangling"; rm -rf "$D" "$S/hs2"; mkdir -p "$S/hs2"; cp -a "$W" "$D"
rm -f "$D/auth.json"; ln -s "$S/hs2/auth.json" "$D/auth.json"
export PI_CODING_AGENT_DIR="$D"
pi --list-models </dev/null >/dev/null 2>&1
pi --print --no-session "/claude:plugin list" </dev/null >/dev/null 2>&1
echo "  target created through the link by a plain startup: $(test -f "$S/hs2/auth.json" && echo yes || echo no)"
echo "  hs2 tree:"; find "$S/hs2" | sed 's/^/    | /'
echo "  is the link still a link: $(test -L "$D/auth.json" && echo yes || echo NO)"
echo "  proper-lockfile on a dangling link (what an auth write does):"
lockmod="$(find "$W/install" "$W/npm" -type d -name proper-lockfile 2>/dev/null | head -1)"
if [ -n "$lockmod" ]; then
  rm -rf "$S/hs3"; mkdir -p "$S/hs3"; ln -s "$S/hs3/auth.json" "$S/lk-auth.json"
  node -e "
    const lf = require('$lockmod');
    lf.lock('$S/lk-auth.json', { realpath: false }).then(async (rel) => {
      console.log('    locked (realpath:false); lock dir:', require('fs').readdirSync('$S').filter(n => n.includes('lk-auth')).join(' '), '| in hs3:', require('fs').readdirSync('$S/hs3').join(' ') || '(empty)');
      await rel();
    }).catch((e) => console.log('    lock failed (realpath:false):', e.code || e.message));
  " 2>&1 | sed 's/^/    /'
  node -e "
    const lf = require('$lockmod');
    lf.lock('$S/lk-auth.json').then(async (rel) => { console.log('    locked (default realpath)'); await rel(); }).catch((e) => console.log('    lock failed (default realpath):', e.code || e.message));
  " 2>&1 | sed 's/^/    /'
else
  echo "    proper-lockfile not found under the agent dir; not tested"
fi

echo "--- SEC-P9: pi --approve and trust.json"
export PI_CODING_AGENT_DIR="$W"
P="$S/proj"; rm -rf "$P"; mkdir -p "$P/.pi/skills/x"
printf '{}\n' >"$P/.pi/settings.json"
printf -- '---\nname: x\ndescription: x\n---\nx\n' >"$P/.pi/skills/x/SKILL.md"
printf '{"schemaVersion":1,"marketplaces":{},"plugins":{}}\n' >"$P/.pi/claude-plugins.json"
cd "$P" || exit 1
echo "  trust.json before: $(test -e "$HOME/.pi/agent/trust.json" && echo present || echo absent)"
pi --approve --print --no-session "/claude:plugin list" </dev/null >/dev/null 2>&1
echo "  after pi --approve: $(test -e "$HOME/.pi/agent/trust.json" && echo present || echo absent)"
[ -e "$HOME/.pi/agent/trust.json" ] && sed 's/^/    | /' "$HOME/.pi/agent/trust.json"
echo "  tree under \$HOME/.pi:"; (find "$HOME/.pi" 2>/dev/null || echo "(absent)") | sed 's/^/    | /'
echo "  read-only precreated empty valid trust.json:"
rm -rf "$HOME/.pi"; mkdir -p "$HOME/.pi/agent"; printf '{}\n' >"$HOME/.pi/agent/trust.json"; chmod 0444 "$HOME/.pi/agent/trust.json"; chmod 0555 "$HOME/.pi/agent"
for flags in "--approve" ""; do
  out="$(pi $flags --print --no-session "/claude:plugin list" </dev/null 2>&1)"; rc=$?
  echo "  pi $flags (trust.json read-only): exit $rc; lines mentioning EROFS/EACCES/EPERM/stack:"
  echo "$out" | grep -i -E "EROFS|EACCES|EPERM|read-only|at .*\(.*:[0-9]+:[0-9]+\)" | head -5 | sed 's/^/    | /'
done
chmod 0755 "$HOME/.pi/agent"; chmod 0644 "$HOME/.pi/agent/trust.json"

echo "--- who writes missions/ and pi-subagents/"
cd "$S" || exit 1
export PI_CODING_AGENT_DIR="$W"
echo "  in the winner dir after all loads: $(ls -d "$W"/missions "$W"/pi-subagents 2>/dev/null | tr '\n' ' ')"
echo "  source references:"
grep -r -l -E "['\"/]missions['\"/]|['\"/]pi-subagents['\"/]" "$W/npm/node_modules" --include=*.ts --include=*.js --exclude-dir=node_modules -s 2>/dev/null | head -8 | sed "s#^$W/npm/node_modules/##; s/^/    | /"
grep -r -l -E "missions" "$W/npm/node_modules"/*/ -s --include=*.ts --include=*.js 2>/dev/null | sed "s#^$W/npm/node_modules/##" | cut -d/ -f1 | sort | uniq -c | sed 's/^/    | refs to "missions": /'
echo "  (an extension is the writer when the dir appears only after loading with just that extension: bisect below)"
for pkg in pi-subagents pi-mcp-adapter pi-dynamic-workflows pi-claude-marketplace; do
  B="$S/bisect-$pkg"; rm -rf "$B"; mkdir -p "$B"; export PI_CODING_AGENT_DIR="$B"
  case "$pkg" in pi-dynamic-workflows) spec="@quintinshaw/pi-dynamic-workflows" ;; *) spec="$pkg" ;; esac
  PI_OFFLINE=0 pi install "npm:$spec" >/dev/null 2>&1 || true
  pi --list-models </dev/null >/dev/null 2>&1; pi --print --no-session "hello" </dev/null >/dev/null 2>&1
  echo "  only $pkg: $(ls -d "$B"/missions "$B"/pi-subagents 2>/dev/null | sed "s#$B/##" | tr '\n' ' ')(none = neither dir)"
done

echo "--- step 8: entry counts of the in-image I/{npm,git,extensions} (BE-1)"
for d in npm git extensions; do
  p="$W/$d"; if [ -d "$p" ]; then echo "  $d: $(find "$p" | wc -l) entries"; else echo "  $d: absent"; fi
done
echo "  whole agent dir: $(find "$W" | wc -l) entries"
echo "--- anything under ~/.pi (the real, non-scratch location)?"
echo "  /home/agent/.pi: $(test -e /home/agent/.pi && echo PRESENT || echo absent)"
PHASE2
echo "phase 2 exit: $?"
echo
echo "S2 done. Paste the output into spikes.md (S2 section)."
