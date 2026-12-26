import type { AgentConfigResult, QuarantineOutcome } from '../handler'
import type { SandboxPaths } from '../../services/sandbox-paths'
import { cleanupGuard, closeGuard, guardIsOpen, openGuard, type GuardConfig } from '../home-guard'
import { GUARD_ACTIVE_FILE, GUARD_BASELINE_FILE, SOCKET_WALK_SKIP, clearCodexState, codexStatePaths, inGuardNameSet, prepareCodexConfig } from './sandbox-config'

// ---------------------------------------------------------------------------
// codex/guard.ts — Codex's config for the shared guard engine (home-guard.ts;
// #0037 D9, TRD D24 narrowed, §4.9.6). Codex in the sandbox can write `~/.codex`,
// and the host's Codex would load some of what it writes. After a session the guard
// moves such NEW top-level entries into `S/codex-quarantine`.
// ---------------------------------------------------------------------------

export { GUARD_BASELINE_FILE, inGuardNameSet }

/** Today's walk bounds, kept as they were before the engine was shared. */
const CODEX_WALK_MAX_ENTRIES = 20_000
const CODEX_WALK_MAX_DEPTH = 4

const OPEN_REFUSED = "Corner Office couldn't check ~/.codex before starting, so nothing was started."

/** Exported for the test that pins Codex's root to `SOCKET_WALK_SKIP` and the old caps. */
export function codexGuardConfig(paths: SandboxPaths, slug: string): GuardConfig {
  const s = codexStatePaths(paths, slug)
  return {
    slug,
    roots: [
      {
        dir: paths.codexDir,
        display: '~/.codex',
        label: 'codex',
        inNameSet: inGuardNameSet,
        walkSkip: SOCKET_WALK_SKIP,
        walkMaxEntries: CODEX_WALK_MAX_ENTRIES,
        walkMaxDepth: CODEX_WALK_MAX_DEPTH,
      },
    ],
    state: { dir: s.state, baselineFile: GUARD_BASELINE_FILE, activeFile: GUARD_ACTIVE_FILE, quarantineDir: s.quarantine },
    logTag: '[codex-guard]',
    agentName: 'Codex',
    homeName: 'Codex home',
    openRefused: OPEN_REFUSED,
    clearState: (keepBaseline) => clearCodexState(paths, slug, keepBaseline),
  }
}

export function openCodexGuard(paths: SandboxPaths, slug: string, now: number = Date.now()): AgentConfigResult {
  return openGuard(codexGuardConfig(paths, slug), now)
}

export function closeCodexGuard(paths: SandboxPaths, slug: string, now: number = Date.now()): QuarantineOutcome {
  return closeGuard(codexGuardConfig(paths, slug), now)
}

/** Pure: a session ended without its closing sweep, or its baseline was lost. Reconcile then runs `closeCodexGuard` once the container is down. */
export function codexGuardIsOpen(paths: SandboxPaths, slug: string): boolean {
  return guardIsOpen(codexGuardConfig(paths, slug))
}

export function cleanupCodexSession(paths: SandboxPaths, slug: string, containerAbsent = true): void {
  cleanupGuard(codexGuardConfig(paths, slug), containerAbsent)
}

/** `prepare('plan')` for Codex: the config (D8), then the guard's open. The guard is last so its baseline includes what precreate added. */
export function prepareCodexSession(paths: SandboxPaths, slug: string, workTree: string): AgentConfigResult {
  const config = prepareCodexConfig(paths, slug, workTree)
  return config.ok ? openCodexGuard(paths, slug) : config
}
