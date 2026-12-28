# Agents

Each coding agent Corner Office can launch is an `AgentHandler`: a pure
descriptor (`<id>/descriptor.ts`, safe to import from the renderer) plus a main
process handler (`<id>/handler.ts`). The registry is static; there is no
runtime plugin loading.

## Layout

| File | Role |
| --- | --- |
| `types.ts`, `descriptors.ts` | Pure shared types and `AGENT_DESCRIPTORS`; derives `AgentId`, `AGENT_IDS`, `getDescriptor` |
| `handler.ts` | `AgentHandler`, `defineAgent`, `assertArgvToken`, `assertAgentEnvName` |
| `registry.ts` | `HANDLERS`, `getHandler`, `AGENT_SECRET_KEYS` |
| `home-guard.ts` | The after-stop guard engine shared by agents whose sandbox can write a host home (baseline, sweep, quarantine) |
| `home-mount.ts` | Agent-neutral helpers for mounting an agent's home: entry checks, `O_EXCL` precreate, owned-file writes, mount-source check, socket walk |
| `<id>/descriptor.ts` | Names, capabilities, permission modes, `homeEntries`, user-facing copy |
| `<id>/handler.ts` | Host argv, optional env re-admission, optional sandbox and plugin parts |

## Adding an agent

An agent is one folder and two registry lines, plus this checklist. Steps 1-2 are the folder and the lines; steps 3-8
are edits to shared files that no registry can derive: each is data (an allowlist, an enum, a pin, a test expectation),
and each one needs a human, or a security review, to say yes.

1. Create `src/main/agents/<id>/descriptor.ts` and `<id>/handler.ts` (via `defineAgent`).
2. Register it with two lines: one in `AGENT_DESCRIPTORS` (`descriptors.ts`) and one in `HANDLERS` (`registry.ts`). The compiler enforces the second.
3. New secret env keys the agent needs: add them to `ENV_DENYLIST` in `src/main/services/env-policy.ts`, then list them in the handler's `host.envAllow`. `NODE_OPTIONS`, `LD_PRELOAD` and `ELECTRON_*` can never be re-admitted.
4. New hook names the agent emits: extend the hook enum in `event-parser`.
5. New network endpoints for the sandbox: add the hosts to `DEFAULT_ALLOWLIST`.
6. A sandbox handler needs an install step in the `Dockerfile`. Agents install the latest version at build time; nothing is pinned. The image's agent list (`IMAGE_AGENTS`) follows the registry on its own.
7. Update the expected derived hidden-segment allowlist in `src/__tests__/sandbox-paths.test.ts` (the `hiddenHomeSegments()` assertion; a security review reads that diff), and run `pnpm vitest run src/__tests__/sandbox-phase-a-golden.test.ts`: the golden fixture for Claude must not change.
8. Run `pnpm vitest run src/__tests__/agents/contract.test.ts`, then add agent-specific tests.

9. Re-check the read-only lists (the mounted `~/.pi` entries and the guard's name set) per Pi major version: a new Pi may load or write files they don't cover. The Docker test commands are in the Docker tests section.

An agent with a plugin sets `plugin` in its descriptor: `installCommands` and `nextStep` are required. Optional: `inSandboxImage` (the plugin is baked into the sandbox image, so there is no per-session install there), `installGroups` (labelled command groups such as "In a terminal" and "Inside Pi", shown instead of `installCommands`) and `note` (one line under the status badge in both states).

`defineAgent` fails at module load with a message naming the agent and the fix
when the descriptor and handler disagree (for example sandbox modes without a
`sandbox` handler, or a host argv token containing shell metacharacters).

## Docker tests

The image and container checks are opt-in and skipped without Docker:

```bash
CO_DOCKER_TESTS=1 pnpm test:docker src/__tests__/docker/image.test.ts src/__tests__/docker/pi.test.ts src/__tests__/docker/codex.test.ts
CO_DOCKER_TESTS=1 pnpm test:docker src/__tests__/docker/firewall.test.ts
```

- The image build needs internet (pi.dev, npm, GitHub). `pi.test.ts` takes about 2 minutes, almost all of it the build.
- A failing build prints `co-sandbox: <reason>`: that line names the step (the Pi installer, a package, the marketplace, the plugin, a missing file).
- The weekly `sandbox-image.yml` run catches upstream drift. A failure emails the repo owner (GitHub's default for scheduled workflows), and it means an upstream Pi or package release broke the build, not your change.
- `createPiRig` in `src/__tests__/docker/helpers.ts` makes a Pi container the way production does (for the container tests).

## Worked example: Codex

Codex is the smallest real agent, and the one to copy first. An agent starts host-only; the sandbox half is a second step.

**Host half**

- `codex/descriptor.ts`: host modes `[default, auto]`, no channels, and copy for "not found", the first-run notes, "activity tracking off" and the four readiness codes.
- `codex/handler.ts`: argv `codex --no-alt-screen --no-daemon [--approve-for-me]`, `envAllow` of `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN`.
- Registered with one line in `descriptors.ts` and one in `registry.ts`.

**Sandbox half** (what a sandbox agent that shares a host home must bring)

- The descriptor lists a sandbox mode (`skip`) and `homeEntries: ['.codex']`; the contract test then requires `handler.sandbox`, and the derived hidden-segment allowlist (a security-review diff) gains `.codex`.
- `codex/sandbox-config.ts`: precreate (`O_EXCL`, no symlinks, `~/.codex` itself never created), a sanitized `config.toml` overlay, per-sandbox shadows for `rules`, `app-server-daemon`, `log`, `tmp`, `.tmp` and `shell_snapshots` (one `CODEX_SHADOWS` list drives mounts, precreate and cleanup), `packages` mounted read-only, a per-sandbox sqlite home, socket refusal and the readiness codes.
- `codex/guard.ts`: the host's Codex loads some files the sandbox could plant, so a sweep moves new ones into `codex-quarantine` after every confirmed stop (`prepare` opens a persisted baseline, `afterStop` closes it).
- `codex/handler.ts`: `mounts` (read-write home, read-only overlays and every pre-existing guarded file), `launch` (the sqlite home env, no daemon, no approvals: the container is the boundary), `cleanup` (never follows a link, keeps the quarantine) and `afterStop`.
- Isolation: a Codex container gets nothing of `~/.claude` except the shared `homunculus` subtree (a neutral mount, only when it is a real directory), and a Claude container gets nothing of `~/.codex`. The contract test checks this for every agent.
- Also: the latest-at-build install in the Dockerfile, and the agent's hosts in `DEFAULT_ALLOWLIST` (`api.openai.com`, `chatgpt.com`, `auth.openai.com`).

Pi follows the same shape. `pi/guard.ts` is a thin wrapper over the `home-guard.ts` engine, and its mount helpers come from `home-mount.ts`.
