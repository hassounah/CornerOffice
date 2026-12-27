FROM cgr.dev/chainguard/wolfi-base
ARG WITH_NODE=1
ARG WITH_GO=1
ARG WITH_BUILD=1
ARG AGENT_UID
ARG AGENT_GID
ARG AGENT_HOME
# Node.js and npm are Pi's runtime, so they are always installed (Pi needs Node >= 22.19); WITH_NODE only adds corepack.
RUN apk add --no-cache bash git curl ca-certificates iptables ipset bind-tools ripgrep fd jq gh libstdc++ \
      procps dnsmasq python-3.12 uv bun nodejs-22 npm \
 && if [ "$WITH_NODE" = 1 ];  then apk add --no-cache corepack && corepack enable; fi \
 && if [ "$WITH_GO" = 1 ];    then apk add --no-cache go; fi \
 && if [ "$WITH_BUILD" = 1 ]; then apk add --no-cache build-base; fi
COPY co-entrypoint.sh init-firewall.sh dnsmasq-base.conf co-pi-push-guard.ts /opt/co-sandbox/
RUN chmod 0755 /opt/co-sandbox/co-entrypoint.sh /opt/co-sandbox/init-firewall.sh \
 && chmod 0644 /opt/co-sandbox/dnsmasq-base.conf /opt/co-sandbox/co-pi-push-guard.ts && chown -R root:root /opt/co-sandbox \
 && addgroup -S codns && adduser -S -D -H -G codns codns \
 && mkdir -p /var/log/co-dns && chown codns:codns /var/log/co-dns \
 && (awk -F: -v g="$AGENT_GID" '$3==g{f=1} END{exit !f}' /etc/group || addgroup -g "$AGENT_GID" agent) \
 && adduser -D -u "$AGENT_UID" -G "$(awk -F: -v g="$AGENT_GID" '$3==g{print $1; exit}' /etc/group)" -h "$AGENT_HOME" agent \
 && mkdir -p "$AGENT_HOME/.corner-office/sandboxes" "$AGENT_HOME/.corner-office/events" \
 && chown -R "$AGENT_UID:$AGENT_GID" "$AGENT_HOME/.corner-office" && chmod -R 0755 "$AGENT_HOME/.corner-office" \
 && { find / -xdev -perm /6000 -type f -exec chmod a-s {} + || true; }
# Extra packages from sandbox.extraPackages; setuid stripped again.
ARG EXTRA_PACKAGES=""
RUN if [ -n "$EXTRA_PACKAGES" ]; then apk add --no-cache $EXTRA_PACKAGES \
      && { find / -xdev -perm /6000 -type f -exec chmod a-s {} + || true; }; fi
USER agent
ENV HOME=${AGENT_HOME} PATH=${AGENT_HOME}/.local/bin:${AGENT_HOME}/.local/share/pi/agent/bin:/usr/local/bin:/usr/bin:/bin \
    DISABLE_AUTOUPDATER=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN curl -fsSL https://claude.ai/install.sh | bash
# Codex packages go under ~/.local/share/codex, not ~/.codex: a Codex container mounts the host ~/.codex over that path.
RUN curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_HOME="$HOME/.local/share/codex" CODEX_NON_INTERACTIVE=1 sh
# Pi's whole agent dir goes under ~/.local/share/pi/agent, not ~/.pi/agent: a Pi container mounts the host ~/.pi over that
# path (#0043). Only the sign-in and models files point back at the host, as symlinks. install.sh is downloaded and then run,
# not piped: `curl | sh </dev/null` gives sh an empty script (exit 0, nothing installed). Its launcher lands in
# $PI_CODING_AGENT_DIR/bin, which is on PATH above. The plugin comes in through Pi's own non-interactive commands (spike S2, Route 2).
RUN export PI_CODING_AGENT_DIR="$HOME/.local/share/pi/agent" TERM=dumb \
 && { curl -fsSL -o /tmp/pi-install.sh https://pi.dev/install.sh || { echo "co-sandbox: could not download the Pi installer from pi.dev" >&2; exit 1; }; } \
 && { sh /tmp/pi-install.sh </dev/null || { echo "co-sandbox: the Pi installer failed" >&2; exit 1; }; } \
 && rm -f /tmp/pi-install.sh \
 && { command -v pi >/dev/null || { echo "co-sandbox: pi is not on PATH after the Pi installer" >&2; exit 1; }; } \
 && { pi install npm:pi-subagents || { echo "co-sandbox: pi install npm:pi-subagents failed" >&2; exit 1; }; } \
 && { pi install npm:pi-mcp-adapter || { echo "co-sandbox: pi install npm:pi-mcp-adapter failed" >&2; exit 1; }; } \
 && { pi install npm:@quintinshaw/pi-dynamic-workflows || { echo "co-sandbox: pi install npm:@quintinshaw/pi-dynamic-workflows failed" >&2; exit 1; }; } \
 && { pi install npm:pi-claude-marketplace || { echo "co-sandbox: pi install npm:pi-claude-marketplace failed" >&2; exit 1; }; } \
 && { pi --print --no-session "/claude:plugin marketplace add hassounah/amerh" >/dev/null 2>&1 \
      || { echo "co-sandbox: adding the amerh marketplace to Pi failed" >&2; exit 1; }; } \
 && { pi --print --no-session "/claude:plugin install --partial corner-office@amerh" >/dev/null 2>&1 \
      || { echo "co-sandbox: installing the corner-office plugin into Pi failed" >&2; exit 1; }; } \
 && rm -f "$PI_CODING_AGENT_DIR/auth.json" "$PI_CODING_AGENT_DIR/models.json" \
 && ln -s "$HOME/.pi/agent/auth.json" "$PI_CODING_AGENT_DIR/auth.json" \
 && ln -s "$HOME/.pi/agent/models.json" "$PI_CODING_AGENT_DIR/models.json" \
 && { test -f "$PI_CODING_AGENT_DIR/pi-claude-marketplace/hooks/corner-office/hooks.json" \
      || { echo "co-sandbox: corner-office plugin hooks file missing after the marketplace install" >&2; exit 1; }; } \
 && { test -f "$PI_CODING_AGENT_DIR/pi-claude-marketplace/sources/amerh/plugins/corner-office/scripts/hooks/emit_activity.py" \
      || { echo "co-sandbox: corner-office plugin scripts missing from the amerh marketplace clone" >&2; exit 1; }; } \
 && { test -L "$PI_CODING_AGENT_DIR/auth.json" \
      || { echo "co-sandbox: the Pi auth.json link to the host sign-in is missing" >&2; exit 1; }; } \
 && { test ! -e "$HOME/.pi" \
      || { echo "co-sandbox: the Pi install created $HOME/.pi (it must stay under the agent dir)" >&2; exit 1; }; }
ENTRYPOINT ["/opt/co-sandbox/co-entrypoint.sh"]
