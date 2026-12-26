# Spike S1 (0043 pi-agent): can Pi be installed non-interactively in a wolfi-base image?
# Throwaway; deleted in B3. Mirrors TRD 6.2 steps 1-3.
FROM cgr.dev/chainguard/wolfi-base
RUN apk add --no-cache bash git curl ca-certificates libstdc++ nodejs-22 npm fd \
 && node -v \
 && adduser -D -u 1000 agent
USER agent
ENV HOME=/home/agent TERM=dumb PI_CODING_AGENT_DIR=/home/agent/.local/share/pi/agent \
    PATH=/home/agent/.local/share/pi/agent/bin:/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin
# Step 2: upstream installer, no TTY, agent dir outside ~/.pi.
# S1 finding: `curl | sh </dev/null` makes sh read an EMPTY script from /dev/null (exit 0, nothing installed),
# so the script is downloaded first. The launcher lands in $PI_CODING_AGENT_DIR/bin, not ~/.local/bin.
RUN curl -fsSL -o /tmp/pi-install.sh https://pi.dev/install.sh \
 && sh /tmp/pi-install.sh </dev/null \
 && rm -f /tmp/pi-install.sh
# Step 3: the four extensions.
RUN export PI_CODING_AGENT_DIR="$HOME/.local/share/pi/agent" \
 && pi install npm:pi-subagents \
 && pi install npm:pi-mcp-adapter \
 && pi install npm:@quintinshaw/pi-dynamic-workflows \
 && pi install npm:pi-claude-marketplace
