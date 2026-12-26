#!/usr/bin/env bash
# Spike S1 (0043 pi-agent): image build mechanics.
# Builds the throwaway spike image, probes it, then prints the size and cold build
# time of resources/sandbox/Dockerfile with WITH_NODE=0 and WITH_NODE=1.
# Never mounts the host $HOME and never passes provider keys into `docker run`.
# Usage: scripts/spikes/co_pi_s1_image.sh
set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tag_suffix="$$-$(date +%s)"
spike_tag="co-pi-s1-spike:${tag_suffix}"
size_tags=()

cleanup() {
  docker rmi -f "$spike_tag" "${size_tags[@]}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1; then
  echo "docker not found: S1 not run" >&2
  exit 2
fi

echo "== build spike image ($spike_tag)"
if ! docker build --no-cache -f "$root/scripts/spikes/co_pi_s1.Dockerfile" -t "$spike_tag" "$root/scripts/spikes"; then
  echo "FAIL: spike image build failed (see the first failing RUN above)"
  exit 1
fi

# Run one probe in a clean container. No mounts, no -e.
probe() {
  local name="$1" cmd="$2" out rc
  out="$(docker run --rm "$spike_tag" bash -c "$cmd" 2>&1)"
  rc=$?
  echo "== probe: $name (exit $rc)"
  echo "$out"
  return $rc
}

fail=0
probe "node -v" 'node -v' || fail=1
probe "node >= 22.19" 'node -e "const [a,b]=process.versions.node.split(\".\").map(Number); process.exit(a>22||(a===22&&b>=19)?0:1)"' || fail=1
probe "command -v pi" 'command -v pi' || fail=1
probe "pi list" 'export PI_CODING_AGENT_DIR="$HOME/.local/share/pi/agent"; pi list' || fail=1
probe "pi list shows four" 'export PI_CODING_AGENT_DIR="$HOME/.local/share/pi/agent"; o=$(pi list); for p in pi-subagents pi-mcp-adapter pi-dynamic-workflows pi-claude-marketplace; do echo "$o" | grep -q "$p" || { echo "missing: $p"; exit 1; }; done' || fail=1
probe "find ~/.pi (expect empty/absent)" 'if [ -e "$HOME/.pi" ]; then find "$HOME/.pi"; echo "FOUND under ~/.pi"; exit 1; else echo "absent"; fi' || fail=1
probe "agent dir contents" 'find "$HOME/.local/share/pi/agent" -maxdepth 2 | head -40' || true

if [ "${S1_SKIP_SIZES:-0}" = 1 ]; then
  if [ "$fail" -eq 0 ]; then echo "S1 PASS (sizes skipped)"; else echo "S1 FAIL"; fi
  exit "$fail"
fi

echo
echo "== image size and cold build time of resources/sandbox/Dockerfile"
uid="$(id -u)"; gid="$(id -g)"
for with_node in 0 1; do
  t="co-pi-s1-size:${tag_suffix}-n${with_node}"
  size_tags+=("$t")
  start=$(date +%s)
  if docker build --no-cache -f "$root/resources/sandbox/Dockerfile" \
      --build-arg "WITH_NODE=${with_node}" --build-arg "AGENT_UID=${uid}" \
      --build-arg "AGENT_GID=${gid}" --build-arg "AGENT_HOME=/home/agent" \
      -t "$t" "$root/resources/sandbox" >/dev/null 2>&1; then
    end=$(date +%s)
    bytes="$(docker image inspect -f '{{.Size}}' "$t")"
    echo "WITH_NODE=${with_node}: size=$((bytes / 1024 / 1024)) MiB build=$((end - start))s"
  else
    echo "WITH_NODE=${with_node}: build FAILED"
    fail=1
  fi
done

if [ "$fail" -eq 0 ]; then echo "S1 PASS"; else echo "S1 FAIL"; fi
exit "$fail"
