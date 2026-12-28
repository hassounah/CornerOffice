# Corner Office

A desktop dashboard for the [Corner Office](https://github.com/hassounah/amerh) Claude Code plugin. Gives you a CEO-view over your workspaces, pipelines, sessions, and team activity — all from a single app.

Built for solo devs, indie hackers, and small team founders who run Claude Code as their engineering team.

## What It Does

- **Workspace discovery** — automatically finds all projects with `.rix/` directories and watches for changes in real time
- **Pipeline tracking** — see active, parked, and completed feature pipelines with gate progress (design, plan, implementation)
- **Session awareness** — live connection to Claude Code sessions via WebSocket channels, with permission request relay (approve/deny tool calls from the app)
- **In-app chat** — talk to Claude sessions directly from the workspace view
- **Terminal emulator** — embedded shell terminals powered by xterm.js and node-pty
- **Document viewer** — browse TRDs, plans, review reports, and other pipeline artifacts with full markdown rendering
- **Notifications** — OS-level and in-app notification system with tier-based filtering and quiet hours
- **Sandbox sessions** — run Claude Code unattended in a local Docker container, on its own git worktree, behind a DNS allowlist (see [Sandbox Sessions](#sandbox-sessions))
- **Two UI skins** — Office (clean dashboard) and Realm (medieval fantasy theme with a kingdom map, wizard's study, and character sprites)

## Screenshots

*Coming soon*

## Stack

| Layer | Technology |
|-------|-----------|
| Framework | Electron 44 |
| Frontend | React 19, React Router 8, Zustand 5 |
| Styling | Tailwind CSS 4, Outfit font |
| Terminal | xterm.js 6, node-pty 1.1 |
| Markdown | react-markdown 10, remark-gfm |
| Charts | Recharts 3 |
| Build | electron-vite 5, Vite 7 |
| Testing | Vitest 5, Testing Library, Playwright |
| Linting | ESLint 10 (flat config), TypeScript 6.0 |
| IPC validation | Zod 4 |

## Install

Download the package for your distro and CPU from the [latest release](https://github.com/hassounah/CornerOffice/releases/latest), then:

```bash
# Debian/Ubuntu (arm64.deb on ARM)
sudo apt install ./CornerOffice-<version>-amd64.deb

# Fedora/RHEL (aarch64.rpm on ARM)
sudo dnf install ./CornerOffice-<version>-x86_64.rpm
```

Each release also includes a `SHA256SUMS` file (`sha256sum -c SHA256SUMS --ignore-missing`).

## Requirements

- Node.js ^22.22.2 or ≥24.15 (24 recommended; `nvm install && nvm use`)
- pnpm 10.34.6, pinned via `packageManager`: run `corepack enable` once; don't use another pnpm major
- python3, make and g++ (node-pty is built from source on Linux)

## Getting Started

```bash
# Check Node, install dependencies, download Electron and build node-pty
make setup

# Check Node, rebuild native modules, then start in development mode (hot reload)
make dev
```

Unit tests (`pnpm test`) never download Electron.

`make dev` runs as the **profile** `dev`: its own data under `~/.corner-office/profiles/dev`, so it can run next to the installed app without touching it. It starts empty. Use `make dev PROFILE=` to run against your real data (`~/.corner-office`), see [Dev profiles](#dev-profiles).

### Setup troubleshooting

- `ERR_PNPM_BAD_PM_VERSION`, a verify-deps failure, or "Multiple versions of pnpm specified": run `corepack enable`, then rerun.
- `Error: python3 not found` (or make/g++) from `make rebuild-native`: install the build tools, for example `sudo apt-get install build-essential python3` or `sudo dnf install gcc-c++ make python3`.
- `Failed to load native module: pty.node`: run `make rebuild-native`.
- `make rebuild-native` fails while downloading the Electron headers: check your connection to electronjs.org and run it again.
- Dependency versions follow a manual guideline of preferring releases at least ~7 days old. An urgent security fix (for example Electron) may take the newest release directly.

### Dev profiles

A profile is a separate home for one running instance: its own config, state, window state, events, logs, Electron `userData` and single-instance lock. `make dev` uses the profile `dev` by default (`~/.corner-office/profiles/dev`); `make dev PROFILE=name` picks another; `make dev PROFILE=` (empty) runs the dev build against your real data and prints a loud banner. Profiles only work in unpackaged builds. Sandbox sessions are switched off in a profile, so it never touches the real app's containers or worktrees.

| Knob | Read by | Set by | Default |
| --- | --- | --- | --- |
| `PROFILE` | Makefile (host only; the launcher is fixed to `dev`) | you | `dev` |
| `DEBUG_PORT` | Makefile (host only; the launcher is fixed to 9222) | you | none |
| `CORNER_OFFICE_PROFILE` | app | Makefile, launcher | unset = default profile |
| `CORNER_OFFICE_DEBUG_PORT` | app | Makefile, launcher | unset (Chromium remote debugging stays off) |
| `CORNER_OFFICE_SANDBOX` | app, launcher | host app, when it creates a sandbox container | unset |
| `CORNER_OFFICE_CHANNEL_PORT` | launcher (stripped) | host app, when it creates a sandbox container | unset |

Both `CORNER_OFFICE_*` profile variables are ignored (with a warning on stderr) in packaged builds. An invalid value is fatal and the message names the variable.

- **First run:** an empty profile starts with no workspaces and shows the empty-workspaces prompt (Discover, Add folder, Create new). Settings and the workspace list live in the profile's config folder, `~/.corner-office/profiles/dev/electron/`. To start from your real settings, copy the files you want from `~/.config/corner-office/` into it (see [Where Corner Office keeps its files](#where-corner-office-keeps-its-files)).
- **Logs:** the default profile logs to `~/.config/corner-office/logs/main.log`; a named profile logs to `<profile home>/logs/main.log`.
- **Reset:** `rm -rf ~/.corner-office/profiles/dev`.
- **Events:** to exercise the activity feed, append one JSON line to a file under `<profile home>/events/<workspace-slug>/`, for example `echo '{"event":"SessionStart","sessionId":"s1","timestamp":"2026-01-01T00:00:00.000Z","workspace":"my-workspace"}' >> ~/.corner-office/profiles/dev/events/my-workspace/test.jsonl` (create the folder first). The accepted fields are defined in `src/main/services/event-parser.ts`.
- **Warning:** never run `make dev` or `pnpm` on the host inside `~/.corner-office/sandboxes/*`. That runs code written by the agent on your computer, outside the sandbox.

## Where Corner Office keeps its files

Corner Office splits what it stores into **config** (your settings and workspace list) and **data** (caches, events, sandbox state).

**Config folder:** `${XDG_CONFIG_HOME:-~/.config}/corner-office`. A dev profile uses `<profile home>/electron` instead, for example `~/.corner-office/profiles/dev/electron/`.

| File | Holds |
| --- | --- |
| `settings.json` | Company name, notifications, appearance, terminal, code explorer, realm (including which workspace is in which building), Discover exclusions |
| `workspaces.json` | Your workspace list: each workspace's folder, name and whether it is hidden |
| `sandbox.json` | Sandbox settings: toolchains, extra packages, the global allowlist, and per-workspace allowlists and ports |
| `session-defaults.json` | The last session choice (host or sandbox, agent) for each workspace |
| `window-state.json` | Window size and position |

Each of the first four files keeps a `.bak` copy. A file that cannot be read is kept next to it as `<file>.corrupt-<timestamp>` and replaced (from the backup when there is one), and Corner Office tells you which store it was, whether the backup was restored or the file was reset, what to do next, and the name of the kept copy. The notice stays until you dismiss it or restart. A file that fails to read because of a temporary error is not replaced: the notice says it could not be read just now, and it is tried again on its own.

If an old `~/.corner-office/config.json` is still there after an update, a one-time notice says your earlier workspace list and sandbox settings were not carried over (sandbox allowlists, ports and extra packages are back to safe defaults; add back only what you still need, in the Armory). Dismissing it is remembered.

**Data folder:** `~/.corner-office`. It holds `events/`, `sandbox/`, `sandboxes/`, `profiles/` and `state.json`. The old `~/.corner-office/config.json` is no longer read or written; it can be deleted.

- `XDG_CONFIG_HOME` must be an absolute path. A relative value is ignored and `~/.config` is used.
- **Do not run two instances with different `XDG_CONFIG_HOME` values.** Each would keep its own settings and workspace list, and they would still share the data folder (events, sandboxes), so they can disagree about what exists. Pick one value and keep it.
- The config folder must be a plain directory that you own. If it is a symlink, a file, or owned by someone else, Corner Office refuses to start and names the folder. Remove it, or point `XDG_CONFIG_HOME` somewhere else.
- Corner Office warns when Electron's data folder differs from the config folder (usually a changed `XDG_CONFIG_HOME`).

### Workspace errors

Failures from adding, creating, removing or scanning for workspaces show one of these messages. Nothing is changed when one is shown.

| Code | Message |
| --- | --- |
| `WORKSPACE_PATH_NOT_FOUND` | That folder doesn't exist anymore. |
| `WORKSPACE_NOT_A_DIRECTORY` | That's a file, not a folder. |
| `WORKSPACE_UNSAFE_ROOT` | Corner Office can't use your home folder or a folder above it. Pick a project folder. |
| `WORKSPACE_APP_FOLDER` | That folder holds Corner Office or Claude data. Pick a project folder. |
| `WORKSPACE_DUPLICATE` | Already added as `<name>`. |
| `WORKSPACE_EXISTS` | A folder with that name already exists here. |
| `WORKSPACE_NAME_INVALID` | Use letters, numbers, spaces, dots, dashes or underscores (up to 64), starting with a letter or number. |
| `WORKSPACE_BUSY_TERMINAL` | A session is running in this workspace. End it first. |
| `WORKSPACE_BUSY_SANDBOX` | Its sandbox is running. End the sandbox session first. |
| `WORKSPACE_LIMIT` | You've reached the limit of 500 workspaces. Remove some first. |
| `DISCOVERY_BUSY` | A scan is already running (the Discover dialog joins it instead of showing this). |
| `CONFIG_INVALID` | Corner Office refused to save an invalid change. Nothing was written. Please report this. |
| `CONFIG_WRITE_FAILED` | Couldn't save to `<config folder>` (for example `~/.config/corner-office`). Check that the folder is writable and the disk isn't full. |
| `VALIDATION_ERROR` | That input isn't valid. |
| any other error | Something went wrong. Nothing was changed. |
| `TIMEOUT` | That folder isn't responding. It may be on a slow or unmounted drive. |
| `NOT_READY` | Corner Office is still starting. Try again in a moment. |
| `NOT_FOUND` | That workspace isn't in your list any more. |

A registered workspace whose folder is missing, moved or unsafe stays in the list with a banner. It cannot open a terminal or the code explorer, and its sandbox cannot be started, recreated, handed off or deleted, until the folder is back. A session that is already running can still be ended.

At most 6 folder checks (running or stuck on a dead mount) happen at once. When a stuck mount holds all of them, the folders that could not be checked yet show **Not checked yet** instead of "not responding", and are checked automatically when a slot frees. A folder that last checked fine stays usable until its own check fails.

**Docs folder.** A workspace's docs come from its docs-root setting, else the absolute `docs_root` in `.rix/memory.md` (a relative one is ignored), else `<folder>/docs`. A docs folder that is, or leads into, one of the app's own folders (for example `~/.claude`) or your home folder is refused. The workspace then uses `<folder>/docs` if that is fine; if not, docs are off for it and the page says so. The path is checked again every time docs are read or written.

## Building

```bash
# Compile for production
make build

# Package for Linux
make package-deb      # .deb (Debian/Ubuntu)
make package-rpm      # .rpm (Fedora/RHEL)
make package-appimage # .AppImage (portable)
make dist             # all formats

# Single architecture (default builds every arch in electron-builder.yml)
make package-deb ARCH=x64
```

## Agents

Corner Office starts sessions with a coding agent. Three are supported:

| Agent | Install | Where it runs |
| --- | --- | --- |
| **Claude Code** | `claude` on your PATH (see Claude Code's own install guide) | host and sandbox |
| **Codex** | `pnpm add -g @openai/codex` (or any install that puts `codex` on your PATH) | host and sandbox |
| **Pi** | `pnpm add -g @earendil-works/pi-coding-agent`, or `curl -fsSL https://pi.dev/install.sh \| sh` (that installs into a folder sandbox sessions can change) | host and sandbox |

Start Session asks **Where** to run: **Host** means this computer (your own shell, your own `~/.claude`, `~/.codex` or `~/.pi`), and **Sandbox** means a Docker container. It shows an **Agent** row whenever more than one agent is available. An agent whose command isn't found on your PATH is labelled "(may not be installed)" and stays selectable: the check is advisory, because your shell may find it where the app can't. If a session exits with code 127 within ten seconds, the terminal shows a banner with the install command (with a copy button), **Retry** (start the same agent again) and **Change agent** (back to the chooser).

Your last choice is remembered per workspace (and as the default for new ones). If a remembered option isn't available any more, the chooser falls back and says what it changed. It never switches your agent silently. A host start of an agent whose command was not found on your PATH is not remembered, so a mistaken start doesn't become your default (if your shell finds the agent where the app can't, choose it again and it is remembered once the app can see it).

The sandbox's risks, and what the Codex and Pi guards do and don't cover, are under [Sandbox Sessions](#sandbox-sessions): see [Accepted risks](#accepted-risks) and [Quarantine, Delete and rollback](#quarantine-delete-and-rollback).

### Permission modes

| Agent · where | Modes (first is the default) | What they do |
| --- | --- | --- |
| Claude · host | Default, Auto | Default uses your Claude Code settings. Auto adds `--permission-mode auto`. |
| Claude · sandbox | Skip, Auto | Skip adds `--dangerously-skip-permissions`; the sandbox is the boundary. |
| Codex · host | Default, Auto | Default uses your Codex config (normally: ask before risky actions). Auto adds `--approve-for-me`. |
| Codex · sandbox | Skip | Skip adds `--dangerously-bypass-approvals-and-sandbox`; the container is the boundary. Codex's own sandbox can't run inside a container. |
| Pi · host | No approvals | Pi has no approval prompts: it runs tools without asking. Corner Office starts it in regular mode (`--tui-mode regular`) so you can scroll back. |
| Pi · sandbox | No approvals | The same: Pi runs tools without asking, inside the container. |

### Plugin status and chat

Settings shows one plugin row per agent. The Claude row is always there. The Codex and Pi rows appear only when that agent is found on your machine.

- **Pi's plugin** comes through Pi's Claude marketplace extension. Run the first block in a terminal, then the second inside Pi. This is for Pi on your computer: the sandbox image already has the plugin. `--partial` installs only the parts of the plugin that Pi supports.

  ```
  pi install npm:pi-subagents
  pi install npm:pi-mcp-adapter
  pi install npm:@quintinshaw/pi-dynamic-workflows
  pi install npm:pi-claude-marketplace
  ```

  ```
  /claude:plugin marketplace add hassounah/amerh
  /claude:plugin install --partial corner-office@amerh
  ```

  Attention alerts aren't available for Pi, because Pi never asks for approval.

- A Corner Office plugin for Codex isn't published yet. Without it Codex sessions work, but activity tracking and idle alerts are off for Codex: the session header and the workspace card say "Codex running · activity tracking off", and Corner Office doesn't report a session waiting on an approval prompt as idle.
- **Chat is not available for Codex sessions yet.** Chat and permission relay need a session channel, which only Claude Code has. The chat entry is disabled with the reason, and the session list is empty.

### Credentials in host sessions

Host sessions get a sanitized environment: provider keys such as `OPENAI_API_KEY` and the `CODEX_*` tokens are removed from what the app passes down, and re-added only for the agent that needs them. Your shell starts the agent with `--login -i`, so your shell's rc files (`.bashrc`, `.zshrc` and so on) can export those keys again inside the session. The app cannot prevent that. If you don't want an agent to see a key, don't export it from your rc files.

## Sandbox Sessions

A sandbox session runs your coding agent (Claude Code with `--dangerously-skip-permissions`, Codex with `--dangerously-bypass-approvals-and-sandbox`, or Pi, which has no approval prompts) inside a local Docker container, against a persistent git worktree of your workspace, behind a DNS-driven egress allowlist. Each workspace gets one container per agent (`co-sandbox-<workspace>` for Claude, `co-sandbox-<workspace>.codex` for Codex, `co-sandbox-<workspace>.pi` for Pi). Your main checkout is never mounted, so the agent works on its own branch and you review the result in the Code Explorer before merging.

### Requirements

- Linux with **Docker Engine 28 or newer**, and your user in the `docker` group (`sudo usermod -aG docker $USER`, then log in again).
- Rootless Docker and Podman are not supported in v1. The app shows the reason in Settings.
- The host `iptables` can use either backend. The image calls `iptables-nft` explicitly, and the container needs the `nf_tables`, `nft_compat` and `xt_set` kernel modules (present on current distro kernels).
- Run Claude Code on the host at least once, so `~/.claude` and `~/.claude.json` exist. Corner Office never creates them, and a sandbox is not eligible until both are there.
- For Codex in the sandbox: run Codex on the host at least once so `~/.codex` exists, set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml`, and sign in (`codex login`). Corner Office never creates `~/.codex` or signs you in. The Start Session chooser says which of these is missing. `~/.codex` must be on a case-sensitive filesystem, and no program may have a socket open inside it (stop it, then Start again).
- For Pi in the sandbox: run Pi on the host at least once so `~/.pi` exists, and sign in first (run Pi, then type `/login`), or add your models to `~/.pi/agent/models.json`. Keys that come from a command or your shell environment aren't passed to the sandbox. `~/.pi` must be on a case-sensitive filesystem, symlinks inside it are refused on purpose (replace them with real files or folders), and no program may have a socket open inside it (stop it, then Start again). Pi in the sandbox runs offline with the Pi and extensions that are baked into the image, so a new Pi or extension version arrives when you rebuild the image.
- The workspace must be a git repository with a base branch (for example `main`).
- A recent [Corner Office plugin](https://github.com/amerh/corner-office-plugin) for Claude Code, one that listens on `CORNER_OFFICE_CHANNEL_PORT` and honours `CORNER_OFFICE_SANDBOX=1`. Without it the terminal still works, but the badge shows "Channel: plugin update needed", and chat and permission relay are off for that session. Rix also runs in host mode instead of sandbox mode.

### First build

You can build the image in two places: in Settings, then Sandbox (in the Realm skin, open **The Armory**), or by choosing Sandbox in the Start Session chooser, which offers the build when the image is missing and shows its size, time and progress. The image is about 1.4 GB with every toolchain (larger now that Node.js is always included), the first build takes a few minutes, and it needs network access. Building never starts a session: when it finishes you get an "Image ready" notice, and you start the session yourself. Rebuild after changing the toolchains, which show as stale until you do. Containers created from an older image ask you to confirm a recreate, and show you what changed, before the next start.

### First-run prompts

The first sandbox session in a workspace asks you to trust the folder once, in the terminal. The answer is stored in the shared `~/.claude.json`, so it is a one-time step per workspace. It blocks an unattended first start.

### Dev app in a sandbox

To work on Corner Office itself inside a sandbox session, the agent can run the app headless and look at it over CDP on `127.0.0.1:9222` (inside the container only; nothing is published to the host).

One-time setup on the host. `make dev` prints the exact lines when something is missing:

1. Quit Corner Office and add the Electron runtime packages to the top level of `sandbox.json` in the config folder (`~/.config/corner-office/`): `"extraPackages": ["xvfb", "glib", ...]` (the full list is printed by `make dev`). Restart the app, then **Settings > Sandbox > Image: Rebuild** (this rebuilds the shared image for all workspaces).
2. Add `electronjs.org` and `release-assets.githubusercontent.com` to the workspace's sandbox allowlist.
3. Restart the session.

`extraPackages` (in `sandbox.json`) is a generic, currently config-only setting: any system packages from the Wolfi repo, installed as root at image build time and shared by all workspaces. Names must be lowercase package names (`a-z`, `0-9`, `+._-`); invalid entries are dropped with a warning, and the list is capped at 64.

Then, inside the sandbox session:

```bash
make dev                              # installs Electron on first use, starts Xvfb :99 and the dev app, waits for CDP on :9222
node scripts/co_dev_shot.mjs          # screenshot, path printed on stdout
node scripts/co_dev_shot.mjs --text   # the page text instead
make dev-stop
```

- **If it can't start**, `make dev` prints one checklist of host-side steps (the packages, the allowlist, a restart). Do only the lines it lists and relay it to the host verbatim.
- **Banner:** it shows the CDP address, the log paths and the screenshot and stop commands.
- **Profile:** the dev app runs as profile `dev`, with its data under `~/.corner-office/profiles/dev` inside the container. It is lost when the sandbox container is recreated.
- **Chromium's own sandbox is off, inside the container only** (`--noSandbox`, required because Docker's seccomp blocks user namespaces and setuid bits are stripped). The container itself is never relaxed.
- **Release note:** the Dockerfile changed, so every existing sandbox image shows as out of date and is rebuilt once.

### Troubleshooting

When a session fails to start or ends on its own, the app shows a short message. The details are in the app log, which is plain text:

- Linux: `~/.config/corner-office/logs/main.log` (the previous file is `main.old.log`).
- Sandbox lines start with `[sandbox-manager]`, `[sandbox-network]`, `[sandbox-worktree]`, `[sandbox-image]` or `[sandbox-spec]`. Lifecycle failures name the workspace, the step and the Docker cause (kind, exit code and the stderr tail), and a failed start also logs its result code, such as `FIREWALL_FAILED`.
- Settings → Sandbox shows the Docker state with a next step. After fixing it, press **Check again**.

### Models on your network

A sandbox agent can use a model served from your own network (for example Pi with a model on a GPU box), for every agent.

- **Use the hostname.** Point the agent at the LAN hostname of the server (`gpu-box.lan`), not `localhost` and not an IP address: inside the sandbox, `localhost` is the container itself, and the allowlist works by name. Names that end in `.local` don't resolve in the sandbox.
- **Bind the server to your LAN.** The server has to listen on your LAN interface, not only on `127.0.0.1`.
- **Allow the name.** The first time the agent tries it, the name appears under Blocked. Allow it there (or add it to the allowlist in Settings).
- **If a name you allowed still doesn't work, rebuild the sandbox image.** A container made from an older image can't accept private addresses for an allowed name. After the rebuild, confirm the recreate.

What this costs:

- **Allowing a name lets the sandbox reach whatever address it resolves to, including addresses on your network, on every port.** That includes your computer itself and the Docker bridge's gateway. Whoever controls that DNS name (your router, or the owner of a public name) can point it at any address on your network, so allow only names you control. This applies to every name you allow from Blocked or Settings, not only model servers: there is no separate switch for network access.
- **Don't allow wildcard-DNS services such as `nip.io`, or broad cloud suffixes.** They can point at any private address.
- **Link-local addresses stay blocked.** Addresses in `169.254.0.0/16`, which include the cloud metadata service at `169.254.169.254`, are never reachable, even when an allowed name resolves there. This does not cover everything: Alibaba Cloud's metadata service is at `100.100.100.200`, which is not blocked. Don't allow a name that resolves to it.
- **Built-in names are unchanged.** Names the app allows by default, and parents of them (such as `openai.com`), still can't resolve to private addresses.

### Accepted risks

A sandbox limits the damage an unattended agent can do. It is not a guarantee. These risks are accepted:

- `~/.claude` is mounted read-write. The agent can read and use your OAuth tokens, and could plant hooks or settings that run in your next host session.
- Allowlisted services can carry data out: GitHub, npm, PyPI and **`sentry.io`**, a general data-ingestion service. An allowlisted IP may also serve other hostnames (domain fronting, shared CDNs).
- Connections opened before you shrink the allowlist stay open until the session ends.
- **Unrestricted** network mode, chosen per session, removes the firewall.
- The agent can move or delete refs, and can delete or corrupt `.git/objects`, `packed-refs` and `logs/`, which loses unpushed history. The reflog recovers refs. It does not recover deleted objects.
- Files the agent writes on its branch (`package.json` scripts, `.husky/`, the Makefile, and the repository's own `.codex/` and `.claude/` config) only run on your host once you check out or merge that branch, so review before you merge.
- Don't run `git` or git-aware tools (including your editor's git integration) inside directories the agent writes to, such as the worktree's subfolders, `.rix` or the docs folder. A nested `.git` the agent plants there can make git run code (hooks, config) on your host.
- Events are labelled by where they were written. Each sandbox writes to its own events directory (`~/.corner-office/sandbox/<workspace>/events`), which the app watches separately from the host's `~/.corner-office/events`. Anything in the first is tagged Sandbox and anything in the second is tagged Host, whatever the event says about itself (including its `agent` field), so a sandbox agent can no longer pass its events off as host events.
  - History from before this change is the exception: in a workspace that has a sandbox, host-folder events older than the cutover (recorded once, as `eventsSplitAt` in `sandbox.json`) keep the old session-ID rule, so old sandbox events aren't relabelled as Host.
  - A sandbox container that kept running across the upgrade (only possible after a crash) still writes to the old host folder until it is recreated, so its events are labelled Host in the meantime.

Everything a sandbox sends to the app (chat, permission prompts, notifications, activity) is untrusted text and carries a persistent Sandbox tag.

#### Accepted risks: Codex in the sandbox

The Codex sandbox shares your real `~/.codex` (so you sign in once). That is convenient and it has these costs:

- **Your sign-in.** The agent in the sandbox can read, use and **edit** your Codex sign-in (`auth.json`). It can no longer replace it with a link or remove it, because the file is mounted on its own.
- **Your history.** It shares your Codex history, sessions and rollouts, and can read and change them.
- **Files that reach your computer.** The Codex queue, memories and thread index in `~/.codex` can be written by the sandbox agent and reach Codex sessions you run on your computer. This is the same class of risk as `~/.claude/projects` for Claude.
- **Plugin learning data.** A Codex container gets `~/.claude/homunculus` (the Corner Office plugin's learning data) when it is a real folder on your computer, and can read and change it. It gets nothing else from `~/.claude`.
- **Network.** The OpenAI hosts are on the allowlist for every sandbox session, Claude's included.
- **What the guard can and can't do.** A small guard moves files that Codex would load on your computer (`AGENTS.override.md`, `hooks.json`, `.env*`, `*.config.toml`, and symlinks at the top of `~/.codex`) out of the way. It is limited:
  - It checks only when a Codex sandbox session starts and stops. It looks at top-level names in `~/.codex`, plus symlinks (new or retargeted ones) up to four folders deep.
  - While a Codex sandbox is running, a file it plants can affect Codex sessions you start on your computer.
  - A symlink the sandbox plants inside `~/.codex/sessions/` can make Codex on your computer write to another file; it isn't checked. The same goes for `archived_sessions/`.
  - Links nested deeper than 4 folders inside `~/.codex` aren't checked. If the check hits its cap on entries, it still moves the links it found before the cap, any new top-level folder and the top-level entries, and then refuses the start with a "couldn't finish checking" notice.
  - It doesn't recheck the contents of a protected file that was there when the session started, because that file is mounted read-only. If you delete it on your computer just as the session starts, the sandbox could create it again unnoticed.
  - Files you create in `~/.codex` during a sandbox session may be moved to quarantine. The notice shows the exact `mv` command, with a copy button; review the file before you move it back.
- **The socket check is bounded.** Before a Codex sandbox starts, Corner Office looks for a socket in `~/.codex` that the container could use to reach a program on your computer. It looks only a couple of levels deep and examines a limited number of entries, so a socket hidden deeper, or in a very large folder, can be missed.
- **Future Codex versions.** A newer Codex may load files the guard doesn't know about. The image installs the latest Codex when it is built, but the guard's list of names is fixed in the app.

What stays protected: `config.toml` (the container gets a sanitized copy), `.env` (it reads as empty), plugins, skills, prompts, agents, `packages` (the Codex binaries), `AGENTS.md`, `rules` and the daemon directory are read-only or hidden from the container, and the container has no `~/.claude` except the Corner Office plugin's `homunculus` learning data, which it can read and change, and no GitHub credentials. `tmp`, `.tmp` and `shell_snapshots` are private to each sandbox (a per-workspace folder replaces them), so nothing the container writes there reaches Codex on your computer.

What stays writable from `~/.codex`: the sign-in (`auth.json`), `sessions/`, `archived_sessions/`, history, memories, the queue and thread index, and any other file or folder not listed above. That is the shared part described in the costs above.

If your host `codex` binary itself lives inside a folder the sandbox can write (for example under `~/.codex/packages`), the chooser warns you, shows the path and offers a reinstall command. It is a warning, not a block: with `packages` read-only in the sandbox the risk is lower, but a reinstall elsewhere removes it.

#### Accepted risks: Pi in the sandbox

The Pi sandbox shares your real `~/.pi` (so you sign in once) and runs Pi, with its extensions, from the image. It has these costs:

- **Your sign-in.** The agent in the sandbox can read, use and **edit** your Pi sign-in (`~/.pi/agent/auth.json`). It can no longer replace it with a link or remove it, because the file is mounted on its own.
- **Where Pi sends requests.** It can change where Pi on your computer sends requests. Don't run Pi on your computer while a sandbox session you don't trust is running.
- **Commands in your sign-in file.** A command it adds to your sign-in file during a session can run in Pi on your computer before the session ends. Corner Office moves such a file aside when the session ends and tells you to sign in again. If the sandbox deletes the file, Corner Office puts back an empty one, so Pi on your computer doesn't pick up an older sign-in file.
- **Model keys.** API keys in `~/.pi/agent/models.json` are readable in the sandbox. Keys that come from a command or your shell environment aren't passed in.
- **Packages that aren't pinned.** The image installs Pi itself and four extensions (`pi-subagents`, `pi-mcp-adapter`, `@quintinshaw/pi-dynamic-workflows` and `pi-claude-marketplace`) at their latest versions when it is built, and they run with your sign-in. Pi runs offline in the sandbox, so new versions arrive only when you rebuild the image.
- **Trust prompts don't cover merges.** Pi's trust prompt doesn't cover `.pi/claude-plugins.json`, `.mcp.json` or `.pi/mcp.json` in a branch you merge. Review them first.
- **The push block is best effort.** A small extension in the sandbox stops Pi from running `git push` and `gh pr create`, `gh pr merge` and `gh api`. A determined agent can get around it. The real protection is that the sandbox is not given your GitHub or SSH credentials, so a push has nothing to sign in with.
- **Files you create in `~/.pi` during a session.** Files Pi on your computer creates in `~/.pi` during a sandbox session (a first `pi install`, say) may be moved aside. The notice says where.
- **Codex's MCP config.** If your Pi MCP config imports Codex's, a Codex sandbox can't add servers to it any more.

What is read-only in the sandbox: in `~/.pi/agent`, your settings, models, MCP and keybinding files, trust and plugin lists, system prompt and `AGENTS` and `CLAUDE.md` files, and the `extensions`, `skills`, `prompts`, `themes`, `tools`, `bin`, `npm`, `git`, `agents`, `workflows` and `sessions` folders (and the other folders Pi keeps its packages in). In `~/.pi` itself (Pi also reads it as the project folder when you run it in your home folder): the same files and folders as in `~/.pi/agent`, except `sessions`. Pi in the sandbox keeps its own sessions per workspace, so your Pi history on your computer is not shared. `~/.pi` and `~/.pi/agent` can't be renamed or removed from inside the container. Pi on your computer also writes `pi-debug.log` and `crashes.json` in `~/.pi/agent` (both read-only in the sandbox) and uses `~/.pi/agent/tmp` (the sandbox gets its own empty one), so a link planted there can't redirect those writes.

What isn't covered:

- **A file removed while a session starts.** The guard trusts a protected file that was there when the session started, because it is mounted read-only. If you delete that file on your computer in the moment between the guard's check and the container starting, the sandbox could create it again, and the guard wouldn't notice. Don't delete files in `~/.pi` while a sandbox session is starting.
- **Files and folders that don't exist yet.** An entry on the lists above is read-only only if it already exists when the sandbox starts (in `~/.pi/agent`, the `extensions`, `skills`, `prompts`, `themes` and `sessions` folders are created first, so they always are). A new one made during a session is moved aside by the guard when the session stops.
- **The socket check is bounded.** Before a Pi sandbox starts, Corner Office looks for a socket in `~/.pi` that the container could use to reach a program on your computer. Each folder is checked on its own budget, and a read-only folder that has too many entries (such as `npm` or `git`) is skipped. Any other folder over its budget refuses the start.
- **Git or Docker installed under `~/.pi`.** Because `~/.pi` is writable from a sandbox, a `git` or `docker` binary that lives under it is refused for every agent, not only Pi.
- **What the guard can and can't do.** Like the Codex guard, it checks only when a Pi sandbox session starts and stops. It moves new files that Pi on your computer would load (the lists above, plus legacy `oauth.json`, `commands` and `hooks`) out of the way, and checks your sign-in file. While a Pi sandbox is running, a file it plants can affect Pi sessions you start on your computer.

#### Quarantine, Delete and rollback

- A file the guard moved is kept in `~/.corner-office/sandbox/<workspace>/codex-quarantine/`. The notice (it needs your attention, so it can't be turned off or silenced) names the file and the folder. **That folder is kept when you Delete the sandbox**, and the Delete confirmation names it (nothing is deleted without you). To remove it, run `rm -rf ~/.corner-office/sandbox/<workspace>/codex-quarantine` once you have looked at the contents.
- If Corner Office loses its record of `~/.codex`, it moves your own top-level `.env*`, `hooks.json`, `AGENTS.override.md`, `*.config.toml` and symlinks anywhere below `~/.codex` (not only top-level ones) into the quarantine folder (nothing is deleted), and Codex in the sandbox stays off until you review `~/.codex` and delete that workspace's sandbox. The "couldn't finish checking" notice gives the same remedy: Delete is the way back.
- Pi's guard keeps what it moved in `~/.corner-office/sandbox/<workspace>/pi-quarantine/`, with the same rules: the notice can't be turned off, Delete keeps the folder, and nothing is deleted. A moved sign-in file is not put back: sign in to Pi on your computer again. To remove the Pi container: `docker rm -f co-sandbox-<workspace>.pi`.
- To go back to Claude only, remove the Codex container: `docker rm co-sandbox-<workspace>.codex`. Older versions of Corner Office ignore it. The files Corner Office precreated in `~/.codex` are empty and harmless.

### Upgrading

The first sandbox start after this update asks for a one-time image rebuild of a few minutes. Node.js is now always included, so the image is larger. In Settings, the toolchain toggle is now "Package managers (pnpm, yarn)": Node.js 22 itself is always installed, because Pi needs it. LAN hostnames you allow now work in every agent's sandbox.

Existing Pi and Codex sandboxes ask for a one-time recreate (you confirm first), because the sign-in file is now mounted on its own.

Codex sandboxes get a one-time recreate (Corner Office asks you to confirm first): the Codex guard now also covers `~/.codex/config.json`, so one you already have becomes read-only inside the sandbox, and a new one made during a session is moved aside.

### Crash consistency

If Corner Office quits or crashes while a session runs, the container can outlive it. At the next launch, once Docker answers, the app stops any leftover sandbox container that has no session. If a stop can't be confirmed, the workspace shows "Still stopping, retrying." and stays blocked until it is. The worktree and branch are never touched by this.

### Manual cleanup

If the app can't clean up after itself, you can remove the leftovers by hand:

```bash
docker rm -f $(docker ps -aq --filter label=co.sandbox=1)
git -C <repo> worktree unlock ~/.corner-office/sandboxes/<ws>
git -C <repo> worktree remove --force ~/.corner-office/sandboxes/<ws>
docker rmi claude-sandbox:latest
rm -rf ~/.corner-office/sandbox
```

Branches and commits live in your repository and are not affected. Worktrees the app moved aside (`<ws>.broken-<timestamp>`) are never deleted automatically.

### Developer loop

You can iterate on the Dockerfile and the firewall without the app. These are the raw commands the app runs (argv arrays, no shell), with a reduced mount set. The app also layers read-only overlays on `.git` (hooks, config, modules, `HEAD`, `index` and the worktree pointer files) and mounts the events and channel-card directories. Those protect the host, not the image, so you don't need them to test the image or the firewall.

Run the commands from the repository root, because the paths below (`resources/sandbox/Dockerfile`) are relative to it. Use a container name the app doesn't own (`sbx-dev` below, not `co-sandbox-*`), so its reconcile on startup doesn't stop your container. Close the app, or keep it away from this workspace, while you work.

```bash
SLUG=myws
REPO=/path/to/repo
WT=$HOME/.corner-office/sandboxes/$SLUG
PORT=24680
IMG=claude-sandbox-dev:latest

# 1. Build (context is resources/sandbox in a checkout)
docker build --pull \
  --tag $IMG \
  --build-arg WITH_NODE=1 --build-arg WITH_GO=1 --build-arg WITH_BUILD=1 \
  --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) --build-arg AGENT_HOME=$HOME \
  --file resources/sandbox/Dockerfile resources/sandbox

# 2. A worktree to work in (detached at the base branch, as the app does it; the agent creates its own branch)
git -C $REPO worktree add --detach -- $WT main

# 3. Create the container
docker create --name sbx-dev --hostname sbx-dev --init \
  --user $(id -u):$(id -g) \
  --cap-add NET_ADMIN --cap-add NET_RAW \
  --security-opt no-new-privileges \
  --sysctl net.ipv4.ip_unprivileged_port_start=1024 \
  --tmpfs /run:rw,nosuid,nodev,noexec,mode=0755,size=4m \
  --publish 127.0.0.1:$PORT:$PORT \
  --env HOME=$HOME --env CORNER_OFFICE_SANDBOX=1 --env CORNER_OFFICE_CHANNEL_PORT=$PORT \
  --mount type=bind,source=$HOME/.claude,target=$HOME/.claude \
  --mount type=bind,source=$HOME/.claude.json,target=$HOME/.claude.json \
  --mount type=bind,source=$REPO/.git,target=$REPO/.git \
  --mount type=bind,source=$WT,target=$WT \
  --workdir $WT \
  $IMG

# 4. Start it
docker start sbx-dev

# 5. Firewall. This MUST run before claude. Domains go on stdin, one per line.
#    Keep api.anthropic.com in the list: the script's DNS self-check resolves it (exit 3 without it) and Claude needs it.
printf '%s\n' api.anthropic.com github.com registry.npmjs.org \
  | docker exec --interactive --user root \
      --env PATH=/usr/sbin:/usr/bin:/sbin:/bin --env HOME=/root \
      sbx-dev /opt/co-sandbox/init-firewall.sh allowlist

# 6. The session
docker exec --interactive --tty --user $(id -u):$(id -g) --workdir $WT \
  --env TERM=xterm-256color --env COLORTERM=truecolor --env LANG=C.UTF-8 \
  sbx-dev claude --dangerously-skip-permissions \
  --dangerously-load-development-channels plugin:corner-office@amerh --teammate-mode in-process

# Stop and remove
docker stop --time 10 sbx-dev
docker rm --force sbx-dev
```

> **Warning:** run `init-firewall.sh` (step 5) before `claude` (step 6) every time you start the container. If you skip it, the agent runs with **unrestricted network access**, and `--dangerously-skip-permissions` means nothing asks before it uses it. The firewall rules live in the container's network namespace and are lost when the container stops, so repeat step 5 after every `docker start`. Passing `open` instead of `allowlist` also disables the firewall.

To check the firewall by hand, run `docker exec sbx-dev curl -sS --max-time 5 https://example.org` after step 5. It should fail, while a listed domain such as `https://github.com` should connect.

## Testing

```bash
# Run all tests
make test

# Watch mode
pnpm test:watch

# With coverage (85% threshold enforced by pre-commit hook)
pnpm test:coverage

# E2E tests
pnpm test:e2e
```

The Docker suite needs a local Docker Engine and is skipped unless you ask for it:

```bash
CO_DOCKER_TESTS=1 pnpm test:docker
```

It takes about 6.5 minutes, builds the `claude-sandbox:test` image and removes it afterwards. Run one suite at a time, and avoid a busy machine.

The image build needs internet (pi.dev, npm and GitHub: the image installs Pi, its extensions and the Corner Office plugin). To run one file, name it:

```bash
CO_DOCKER_TESTS=1 pnpm test:docker src/__tests__/docker/pi.test.ts       # the image's Pi: about 2 minutes, mostly the build
CO_DOCKER_TESTS=1 pnpm test:docker src/__tests__/docker/firewall.test.ts
```

## Releases

Versioning is automated with [semantic-release](https://github.com/semantic-release/semantic-release). Every push to `main` runs the Release workflow, which reads the commits since the last `v*` tag and, if any warrant a release, tags `vX.Y.Z` and publishes a GitHub release with generated notes. Nothing is committed back to `main` (it only accepts pull requests), so the git tag is the source of truth for the version, not `package.json`. Each new release then runs the Package workflow, which builds `.deb` and `.rpm` packages for x64 and arm64 with `make package-deb package-rpm ARCH=<arch>` and attaches them to the release with a `SHA256SUMS` file. To (re)package an existing tag, run the Package workflow manually from the Actions tab.

Commit messages must follow [Conventional Commits](https://www.conventionalcommits.org/) (enforced locally by a commitlint `commit-msg` hook):

| Commit | Release |
|---|---|
| `fix(scope): ...` | patch (`0.2.18` → `0.2.19`) |
| `feat(scope): ...` | minor (`0.2.18` → `0.3.0`) |
| `feat!: ...` or a `BREAKING CHANGE:` footer | major |
| `chore`, `ci`, `docs`, `refactor`, `test`, ... | no release |

PRs are squash-merged, so the **PR title** becomes the commit on `main` and must follow the same format.

## Project Structure

```
src/
  main/              # Electron main process
    ipc/             #   IPC channel definitions and handlers
    services/        #   Workspace discovery, file watching, state, terminals, channels
    types/           #   Shared type definitions
  preload/           # Preload script (sandboxed bridge)
  renderer/          # React application
    components/
      channels/      #   Chat UI for Claude sessions
      dashboard/     #   Activity feed, workspace cards
      docviewer/     #   Markdown/YAML document viewer overlay
      icons/         #   SVG icon components
      layout/        #   App shell, sidebars, navigation
      notifications/ #   Notification panels
      realm/         #   Medieval fantasy UI skin
      settings/      #   Settings panels, plugin status
      shared/        #   Reusable UI primitives
      ship/          #   Classic ship celebration overlay
      terminal/      #   xterm.js terminal overlay
      workspace/     #   Workspace detail views
    stores/          #   Zustand state stores
docs/                # Pipeline documents (TODO, IN_PROGRESS, DONE)
.rix/                # Rix dev manager state (pipelines, memory, history)
assets/              # App icons and images
```

## How It Works

Corner Office reads the `.rix/` directory and `docs/` structure that the Corner Office plugin maintains in each workspace. It discovers workspaces by scanning `~/.claude/projects/` for directories containing `.rix/memory.md`.

Live session data comes through the Claude Code Channels API — the plugin exposes a WebSocket server per session, and the app connects to relay events, chat messages, and permission requests.

All IPC between main and renderer processes is validated with Zod schemas. The preload script whitelists specific channels for security.

## Plugin

This app is the companion to the [Corner Office plugin for Claude Code](https://github.com/amerh/corner-office-plugin). The plugin handles the Claude Code side (pipeline management, event emission, session channels) while this app provides the visual dashboard.

## License

MIT
