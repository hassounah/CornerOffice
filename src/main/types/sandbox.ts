// ---------------------------------------------------------------------------
// types/sandbox.ts — sandbox-session response and delegate types (TRD
// §3.13.3), plus the Gate 2 additions from §14.5 and Appendix C (plan step
// 1.4). Data shapes only, no behaviour and no Node imports, so this file can
// be imported from main, preload or renderer code alike.
// ---------------------------------------------------------------------------

import type { AgentId } from '../agents/descriptors'

export type DockerState =
  | 'ok'
  | 'not-installed'
  | 'daemon-down'
  | 'no-permission'
  | 'rootless-unsupported'
  | 'podman-unsupported'
  | 'too-old'
  | 'unsupported-daemon'

export interface SandboxEnvironment {
  docker: DockerState
  dockerVersion: string | null
  image: { state: 'absent' | 'building' | 'ready' | 'stale' | 'failed'; builtAt: string | null; sizeBytes: number | null }
}

/**
 * §3.11 eligibility reason codes, plus a Gate 2 addition:
 *  - `sandbox-disabled`: the §6.3 kill switch. §3.11 had copy for this
 *    ("Sandbox is disabled in this build") but no code (Appendix C item 13);
 *    checked first, ahead of every other reason.
 * These describe the workspace and the host's Docker only. Whether an agent's
 * own home is ready (for Claude: `~/.claude` and `~/.claude.json` present and
 * real, #0037 D6) is `SandboxStatus.agentReadiness`, per agent.
 * The check order itself lives in `SandboxManager.getEligibility` (step 3.4),
 * not in this type.
 */
export type EligibilityReason =
  | 'sandbox-disabled'
  | 'docker-not-installed'
  | 'docker-daemon-down'
  | 'docker-no-permission'
  | 'docker-rootless'
  | 'docker-podman'
  | 'docker-too-old'
  | 'docker-unsupported-daemon'
  | 'repo-unsafe'
  | 'not-git'
  | 'git-dir-not-directory'
  | 'unsupported-name'
  | 'unsafe-path'
  | 'git-config-unsafe'
  | 'no-base-branch'
  | 'docs-root-unsafe'
  | 'inside-sandboxes-root'

export type SessionState = 'idle' | 'preparing' | 'running' | 'ending' | 'stop-unconfirmed'

/** Non-blocking chooser warnings (§3.11), shown alongside an eligible workspace. */
export type EligibilityWarning = 'base-not-main' | 'docs-root-missing' | 'docs-root-untrusted' | 'image-stale'

export interface RecreatePlan {
  /**
   * `new-container` (TRD §14.5 #3): no container exists yet and the mount
   * plan has a mount sourced from `memory.md`, so the user confirms before
   * that mount is created.
   */
  reason: 'image' | 'mount-plan' | 'port' | 'new-container'
  /** Echoed back as `confirmedSpecHash` — ties a recreate to the plan the user actually saw. */
  specHash: string
  newHostMounts: { path: string; readonly: boolean; source: 'settings' | 'memory.md' | 'app' }[]
  removedHostMounts: string[]
  /** Which agent's container the plan is for. Always set by main. */
  agentId: AgentId
}

/** A plan as the container check builds it; the manager adds the agent when it stores and reports it. */
export type RecreatePlanBody = Omit<RecreatePlan, 'agentId'>

export interface SandboxStatus {
  workspaceSlug: string
  eligibility:
    | { ok: true; baseBranch: string; warnings: EligibilityWarning[] }
    | { ok: false; reason: EligibilityReason }
  /** Container or worktree present. */
  exists: boolean
  /** The aggregate over `containers`: running if any is, else stopped if any is, else unknown if any is, else absent. */
  container: 'absent' | 'stopped' | 'running' | 'unknown'
  /** One container per agent (D22), keyed by agent id. Always set by main. */
  containers: Record<string, 'absent' | 'stopped' | 'running' | 'unknown'>
  /**
   * Per agent: `null` when it can start in the sandbox, else the handler's readiness `code`, which keys
   * `descriptor.copy.readiness` (the one source of the message, UX-M8). Always set by main.
   */
  agentReadiness: Record<string, { code: string } | null>
  worktree: 'absent' | 'ready' | 'missing' | 'corrupt'
  session: {
    state: SessionState
    /** The agent of the current session; `null` when there is none. */
    agentId: AgentId | null
    permissionMode: 'skip' | 'auto' | null
    networkMode: 'allowlist' | 'open' | null
    lastExit: { kind: 'unexpected'; reason: 'docker-unavailable' | 'exited'; at: string } | null
  }
  git: { branch: string | null; headShort: string | null; ahead: number; dirtyCount: number; base: string } | null
  recreatePending: boolean
  /** Non-null => the next start returns `RECREATE_REQUIRED`. The last-started agent's plan, kept for compatibility; see `recreatePlans`. */
  recreatePlan: RecreatePlan | null
  /** Every agent's pending plan, each tagged with its `agentId`. Always set by main. */
  recreatePlans: RecreatePlan[]
  /**
   * `unavailable` (TRD §14.5 #5, SEC-H4): this workspace's sandbox channel
   * card was rejected (for example a `shortId`/filename mismatch).
   */
  channel: 'connected' | 'connecting' | 'plugin-outdated' | 'none' | 'unavailable'
  /**
   * The outcome of the last live firewall update (§3.8.3). `failed` means the previous rules are still active;
   * `null` or absent means there has been no update to report.
   */
  liveUpdate?: 'ok' | 'failed' | null
}

/** `unmergedBranches.length > 0` drives the chooser/badge dot. */
export interface SandboxSummary {
  exists: boolean
  running: boolean
  unmergedBranches: string[]
}

export type StartResult =
  | { ok: true; workspaceSlug: string; kind: 'sandbox' }
  | {
      ok: false
      code:
        | 'NOT_ELIGIBLE'
        | 'SESSION_EXISTS'
        | 'SESSION_ENDING'
        | 'IMAGE_MISSING'
        | 'RECREATE_REQUIRED'
        | 'WORKTREE_FAILED'
        | 'CONTAINER_FAILED'
        | 'PORT_CONFLICT'
        | 'DOCKER_UNAVAILABLE'
        | 'FIREWALL_FAILED'
        | 'SPAWN_FAILED'
      /** Fixed copy, never raw stderr. */
      detail: string | null
    }
  /** The agent's config under its home couldn't be prepared. `detail` is fixed copy built by the handler. */
  | { ok: false; code: 'AGENT_CONFIG_INVALID'; detail: string | null; agentId: AgentId }
  /** The agent isn't ready to run in the sandbox yet; `readiness` keys `descriptor.copy.readiness`. */
  | { ok: false; code: 'AGENT_NOT_READY'; detail: null; agentId: AgentId; readiness: string }

export type HandOffResult =
  | { ok: true }
  | { ok: false; code: 'DIRTY'; dirtyCount: number }
  | { ok: false; code: 'NOT_ON_BRANCH' | 'NO_WORKTREE' | 'LOCKED' | 'SESSION_ENDING' }

export interface DeletePreview {
  sessionRunning: boolean
  dirtyCount: number
  unmergedBranches: string[]
  /** Quarantine folders (user-visible paths) that hold files and are kept by Delete. */
  quarantineFolders: string[]
}

export type DeleteResult = { ok: true } | { ok: false; code: 'SESSION_RUNNING' | 'DIRTY_NOT_ACKNOWLEDGED' | 'FAILED' }

export type RecreateResult =
  | { ok: true }
  | { ok: false; code: 'SESSION_RUNNING' | 'PLAN_CHANGED' | 'FAILED' | 'DOCKER_UNAVAILABLE' }
  /** `detail` is fixed copy built by the agent's handler, never a raw path or file content. */
  | { ok: false; code: 'AGENT_CONFIG_INVALID'; detail: string | null; agentId: AgentId }

/** `sandbox:buildImage` outcome. `detail` is fixed copy, never raw docker output. */
export type BuildImageResult =
  | { ok: true }
  | { ok: false; cancelled: boolean; detail: string | null; failedPackages: string[] }

export interface PackageSuggestion {
  name: string
  /** Set when the suggestion came from a command the package provides (`cmd:<command>`). */
  command: string | null
}

/** `fetch-failed`: the server couldn't be reached; `bad-index`: a download arrived but couldn't be used. */
export type PackageIndexFailure = 'fetch-failed' | 'bad-index' | 'unsupported-arch'

export type PackageLookupResult =
  | { status: 'found'; name: string }
  | { status: 'suggestions'; suggestions: PackageSuggestion[] }
  /** Only when there is no usable cache. */
  | { status: 'unavailable'; reason: PackageIndexFailure }

export interface PackageIndexInfo {
  /** ISO time of the cached index; null means no cache. */
  fetchedAt: string | null
  packageCount: number | null
}

export type PackageIndexRefreshResult =
  | ({ ok: true } & PackageIndexInfo)
  /** The previous cache, if any, stays in use. */
  | { ok: false; reason: PackageIndexFailure }

export interface SandboxSettingsView {
  /** python/uv/bun are locked on (D4) — only these three are user-toggleable. */
  toolchains: { node: boolean; go: boolean; buildBase: boolean }
  defaultAllowlist: readonly string[]
  globalAllowlist: string[]
  workspaceAllowlists: Record<string, string[]>
  extraPackages: string[]
}

export interface BlockedEntry {
  domain: string
  count: number
  firstSeen: string
  lastSeen: string
}

/**
 * What the sandbox subsystem asks the notification service to raise (TRD
 * §3.8.2, §3.12, UX-H1). Structured, never free text: the copy is fixed in
 * `NotificationService.notifySandbox`, so nothing agent-chosen (a domain, a
 * stderr line) can reach a notification.
 */
export type SandboxNotice =
  | { kind: 'blocked'; slug: string }
  | { kind: 'unexpected-exit'; slug: string; reason: 'docker-unavailable' | 'exited'; exitCode: number | null }
  | { kind: 'container-recreated'; slug: string }
  /** `slug` is the workspace whose Start asked for the build, or null when none is known. */
  | { kind: 'image-ready'; slug: string | null }
  /**
   * The agent's guard moved `count` new files out of its home (D9). `file` is the original name when exactly one moved
   * and the name is plain; `destination` is where that one went. Both are null for several. `commandKey` is set when one
   * of them is the sign-in file, moved because it held a command the host's agent would run (Pi, #0043 SEC-P5).
   */
  | {
      kind: 'agent-files-quarantined'
      slug: string
      agentId: AgentId
      count: number
      file: string | null
      destination: string | null
      commandKey?: true
      /** Pi's sign-in file was deleted and an empty one put back; `count` then counts only the other files moved (may be 0). */
      authRecreated?: true
      /** The folder the handler keeps its quarantine in, as the user sees it: named when several files went there (`destination` is null). */
      folder?: string | null
      /** A folder of the agent's home was replaced while the session was open and was moved aside whole. */
      pinBroken?: true
    }
  /**
   * The agent's guard could not finish checking its home. Nothing was deleted. The cause picks the sentence: `lostBaseline`
   * (its record was lost), `pinBroken` (a folder was replaced), `checkFailed` (the sign-in file check could not run);
   * none of them is too much to check at once.
   */
  | { kind: 'agent-guard-incomplete'; slug: string; agentId: AgentId; lostBaseline?: boolean; pinBroken?: true; checkFailed?: true }

// ── Push payloads ───────────────────────────────────────────────────────────

/** `workspaceSlug: null` means the environment, image or settings changed (not a single workspace). */
export interface SandboxChangedPush {
  workspaceSlug: string | null
}

export interface BuildProgressPush {
  line: string
  phase: 'running' | 'done' | 'failed' | 'cancelled'
  /** Set on the `failed` push: the configured packages the build could not install. */
  failedPackages?: string[]
}

export interface BlockedPush {
  workspaceSlug: string
  entries: BlockedEntry[]
}

/**
 * What `SandboxManager` implements for `terminal-manager` (plan step 1.4),
 * so 3.8 (terminal-manager) and 3.4–3.7 (the manager itself) can be built
 * against this contract in parallel, instead of against each other's
 * implementation.
 */
export interface SandboxSessionDelegate {
  /**
   * True while a sandbox session for `slug` is preparing, running or ending.
   * Guards a host `terminal:spawn` for the same workspace from starting
   * mid-lifecycle (Appendix C item 8).
   */
  isBusy(slug: string): boolean
  /**
   * Ends a running sandbox session for `slug` (routed from `terminal:kill`,
   * §3.12). Resolves once the container is confirmed stopped.
   */
  endSession(slug: string): Promise<void>
  /**
   * Stops the sandbox session for `slug` during app quit, bounded by the
   * quit budget (TRD §14.5 #4).
   */
  stopForQuit(slug: string): Promise<void>
  /**
   * The sandbox pty exited. Runs `ending` if it wasn't already underway,
   * and surfaces a notification when the exit was unexpected.
   */
  onPtyExit(slug: string, exitCode: number | null): void
}
