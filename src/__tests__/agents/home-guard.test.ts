import { describe, it, expect, vi } from 'vitest'
import path from 'path'

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { codexGuardConfig } from '../../main/agents/codex/guard'
import { GUARD_ACTIVE_FILE, GUARD_BASELINE_FILE, SOCKET_WALK_SKIP, codexStatePaths, inGuardNameSet } from '../../main/agents/codex/sandbox-config'
import type { SandboxPaths } from '../../main/services/sandbox-paths'

// ---------------------------------------------------------------------------
// Codex's config for the shared guard engine. The engine itself is exercised
// end to end by codex-guard.test.ts against a real temp home.
// ---------------------------------------------------------------------------

const paths = { codexDir: '/h/.codex', sandboxStateRoot: '/h/.corner-office/sandbox' } as SandboxPaths

describe('codexGuardConfig', () => {
  const cfg = codexGuardConfig(paths, 'ws')

  it('has one root whose walkSkip is exactly SOCKET_WALK_SKIP (SEC-P18)', () => {
    expect(cfg.roots).toHaveLength(1)
    expect(cfg.roots[0].walkSkip).toBe(SOCKET_WALK_SKIP)
  })

  it('keeps the old walk caps and name set', () => {
    const [root] = cfg.roots
    expect(root.walkMaxEntries).toBe(20_000)
    expect(root.walkMaxDepth).toBe(4)
    expect(root.dir).toBe('/h/.codex')
    expect(root.display).toBe('~/.codex')
    expect(root.inNameSet).toBe(inGuardNameSet)
  })

  it('points the state at the workspace state dir and the codex file names', () => {
    const s = codexStatePaths(paths, 'ws')
    expect(cfg.state).toEqual({ dir: s.state, baselineFile: GUARD_BASELINE_FILE, activeFile: GUARD_ACTIVE_FILE, quarantineDir: s.quarantine })
    expect(path.basename(cfg.state.quarantineDir)).toBe('codex-quarantine')
  })

  it('keeps the existing strings', () => {
    expect(cfg.logTag).toBe('[codex-guard]')
    expect(cfg.homeName).toBe('Codex home')
    expect(cfg.openRefused).toBe("Corner Office couldn't check ~/.codex before starting, so nothing was started.")
  })
})
