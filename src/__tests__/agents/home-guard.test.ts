import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { codexGuardConfig } from '../../main/agents/codex/guard'
import { cleanupGuard, closeGuard, guardIsOpen, openGuard } from '../../main/agents/home-guard'
import type { GuardConfig } from '../../main/agents/home-guard'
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

  it('leaves the multi-root options unset, so Codex behaves as before', () => {
    expect(cfg.pinRoots).toBeUndefined()
    expect(cfg.checkFile).toBeUndefined()
    expect(cfg.overflowRefused).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// The engine with a fake two-root config (`P` and its nested `H`, as Pi has) on a real temp dir: both roots in one
// close, root prefixes, pins, baseline validation (SEC-P16), the one file check and the overflow message.
// ---------------------------------------------------------------------------

const NOW = 1_700_000_000_000
const OPEN_REFUSED = 'open refused'
const OVERFLOW_REFUSED = 'too many files'

describe('home guard engine: several roots', () => {
  let tmp: string
  let p: string
  let h: string
  let stateDir: string

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-home-guard-')))
    p = path.join(tmp, 'p')
    h = path.join(p, 'agent')
    stateDir = path.join(tmp, 'state')
    fs.mkdirSync(h, { recursive: true })
    fs.mkdirSync(path.join(stateDir, 'quarantine'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const baselineFile = (): string => path.join(stateDir, 'baseline.json')
  const readJson = (): Record<string, unknown> => JSON.parse(fs.readFileSync(baselineFile(), 'utf8'))
  const writeJson = (value: unknown): void => fs.writeFileSync(baselineFile(), JSON.stringify(value))
  const quarantined = (): string[] => fs.readdirSync(path.join(stateDir, 'quarantine')).sort()

  function config(extra: Partial<GuardConfig> = {}, caps = { entries: 1000, depth: 4 }): GuardConfig {
    return {
      slug: 'ws',
      roots: [
        {
          dir: p,
          display: '~/.pi',
          label: 'pi',
          inNameSet: (name) => name === 'agents',
          walkSkip: new Set(['agent']),
          walkMaxEntries: caps.entries,
          walkMaxDepth: caps.depth,
        },
        {
          dir: h,
          display: '~/.pi/agent',
          label: 'agent',
          inNameSet: (name) => name === 'settings.json' || name === 'trust.json',
          walkSkip: new Set(['sessions']),
          walkMaxEntries: caps.entries,
          walkMaxDepth: caps.depth,
        },
      ],
      state: { dir: stateDir, baselineFile: 'baseline.json', activeFile: 'active', quarantineDir: path.join(stateDir, 'quarantine') },
      logTag: '[test-guard]',
      agentName: 'Test',
      homeName: 'Test home',
      openRefused: OPEN_REFUSED,
      clearState: () => undefined,
      ...extra,
    }
  }

  /** A fake sign-in check: a `!cmd` marker in auth.json is a command key; one that was there at open is not a violation. */
  const authCheck = (root = 1) => ({
    root,
    name: 'auth.json',
    baseline: (file: string) => ({ hadCommand: fs.readFileSync(file, 'utf8').includes('!cmd') }),
    violated: (file: string, base: unknown) => fs.readFileSync(file, 'utf8').includes('!cmd') && !(base as { hadCommand?: boolean }).hadCommand,
  })

  it('checks both roots in one close and prefixes names from the second root', () => {
    const cfg = config()
    expect(openGuard(cfg, NOW)).toEqual({ ok: true })
    fs.writeFileSync(path.join(h, 'settings.json'), 'planted')
    fs.mkdirSync(path.join(p, 'agents'))

    const outcome = closeGuard(cfg, NOW)

    expect(outcome).toEqual({ quarantined: 2, shown: null, destination: '~/.corner-office/sandbox/ws/quarantine/' })
    expect(quarantined()).toEqual([`agent_settings.json-${NOW}`, `agents-${NOW}`].sort())
  })

  it('shows a second-root name as <label>/<name> with the flattened destination', () => {
    const cfg = config()
    openGuard(cfg, NOW)
    fs.writeFileSync(path.join(h, 'trust.json'), 'planted')

    expect(closeGuard(cfg, NOW)).toEqual({
      quarantined: 1,
      shown: 'agent/trust.json',
      destination: `~/.corner-office/sandbox/ws/quarantine/agent_trust.json-${NOW}`,
    })
  })

  it('does not enter the nested root from the first root, so a nested link is moved once, from its own root', () => {
    const cfg = config()
    openGuard(cfg, NOW)
    fs.mkdirSync(path.join(h, 'sub'))
    fs.symlinkSync(tmp, path.join(h, 'sub', 'evil'))

    const outcome = closeGuard(cfg, NOW)

    expect(outcome.quarantined).toBe(1)
    expect(quarantined()).toEqual([`agent_sub_evil-${NOW}`])
  })

  it('leaves pre-existing and unlisted entries alone in both roots', () => {
    fs.writeFileSync(path.join(h, 'settings.json'), 'mine')
    const cfg = config()
    openGuard(cfg, NOW)
    fs.writeFileSync(path.join(h, 'crashes.json'), 'host made it')
    expect(closeGuard(cfg, NOW)).toEqual({ quarantined: 0, shown: null, destination: null })
    expect(fs.readFileSync(path.join(h, 'settings.json'), 'utf8')).toBe('mine')
    expect(fs.existsSync(path.join(h, 'crashes.json'))).toBe(true)
  })

  it('records roots 1..N-1 in `more`, and the pins and checks only when configured', () => {
    openGuard(config(), NOW)
    const plain = readJson()
    expect(plain.more).toHaveLength(1)
    expect(plain.pins).toBeUndefined()
    expect(plain.checks).toBeUndefined()

    fs.rmSync(baselineFile())
    fs.rmSync(path.join(stateDir, 'active'))
    openGuard(config({ pinRoots: true, checkFile: authCheck() }), NOW)
    const full = readJson()
    expect(full.pins).toHaveLength(2)
    expect(full.checks).toEqual({})
  })

  it('writes a one-root baseline with exactly the keys it always had (Codex stays byte-identical)', () => {
    const cfg = config()
    const one: GuardConfig = { ...cfg, roots: [cfg.roots[0]] }
    openGuard(one, NOW)
    expect(Object.keys(readJson())).toEqual(['state', 'names', 'kinds', 'links'])
  })

  describe('baseline validation (SEC-P16)', () => {
    const lostBaseline = (cfg: GuardConfig) => {
      writeJson({ ...readJson(), state: 'open' })
      expect(guardIsOpen(cfg)).toBe(true)
      return closeGuard(cfg, NOW)
    }

    it.each([
      ['a `more` of the wrong length', (b: Record<string, unknown>) => ({ ...b, more: [] })],
      ['a missing `more`', (b: Record<string, unknown>) => ({ ...b, more: undefined })],
      ['a malformed `more` element', (b: Record<string, unknown>) => ({ ...b, more: [{ names: 'nope' }] })],
      ['a `more` that is not a list', (b: Record<string, unknown>) => ({ ...b, more: {} })],
      ['malformed `pins`', (b: Record<string, unknown>) => ({ ...b, pins: [{ dev: 'x', ino: 1 }, { dev: 1, ino: 2 }] })],
      ['`pins` of the wrong length', (b: Record<string, unknown>) => ({ ...b, pins: [{ dev: 1, ino: 2 }] })],
      ['missing `pins`', (b: Record<string, unknown>) => ({ ...b, pins: undefined })],
    ])('%s reads as a lost baseline, and the sweep is incomplete', (_name, damage) => {
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      writeJson(damage(readJson()))
      fs.writeFileSync(path.join(h, 'settings.json'), 'planted')

      const outcome = lostBaseline(cfg)

      expect(outcome).toMatchObject({ incomplete: true, lostBaseline: true })
      expect(fs.existsSync(path.join(h, 'settings.json'))).toBe(false)
    })

    it('a missing or malformed `checks` starts the check from empty: the user\'s own command key is quarantined once', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{"!cmd":1}')
      const cfg = config({ checkFile: authCheck() })
      openGuard(cfg, NOW)
      expect(readJson().checks).toEqual({ hadCommand: true })

      for (const checks of [undefined, 'junk', [1]]) {
        fs.writeFileSync(path.join(h, 'auth.json'), '{"!cmd":1}')
        writeJson({ ...readJson(), state: 'open', checks })
        const outcome = closeGuard(cfg, NOW)
        expect(outcome).toMatchObject({ quarantined: 1, commandKey: true })
        expect(outcome.incomplete).toBeUndefined()
        expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(false)
        quarantined().forEach((n) => fs.rmSync(path.join(stateDir, 'quarantine', n)))
      }
    })
  })

  describe('the file check', () => {
    it('quarantines a new command key and sets commandKey; a pre-existing one and a literal one are not violations', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{"a":"literal"}')
      const cfg = config({ checkFile: authCheck() })
      openGuard(cfg, NOW)

      fs.writeFileSync(path.join(h, 'auth.json'), '{"a":"literal","b":"x"}')
      expect(closeGuard(cfg, NOW)).toEqual({ quarantined: 0, shown: null, destination: null })

      openGuard(cfg, NOW)
      fs.writeFileSync(path.join(h, 'auth.json'), '{"a":"!cmd"}')
      expect(closeGuard(cfg, NOW)).toEqual({
        quarantined: 1,
        shown: 'agent/auth.json',
        destination: `~/.corner-office/sandbox/ws/quarantine/agent_auth.json-${NOW}`,
        commandKey: true,
      })
      expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(false)
    })

    it('does not flag a command key that was already there at open', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{"a":"!cmd"}')
      const cfg = config({ checkFile: authCheck() })
      openGuard(cfg, NOW)
      expect(closeGuard(cfg, NOW)).toEqual({ quarantined: 0, shown: null, destination: null })
      expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(true)
    })

    it('against a lost baseline it runs with an empty baseline', () => {
      const cfg = config({ checkFile: authCheck() })
      openGuard(cfg, NOW)
      fs.writeFileSync(path.join(h, 'auth.json'), '{"a":"!cmd"}')
      fs.rmSync(baselineFile())
      expect(closeGuard(cfg, NOW)).toMatchObject({ quarantined: 1, commandKey: true, incomplete: true, lostBaseline: true })
    })

    it('does nothing when the file is absent', () => {
      const cfg = config({ checkFile: authCheck() })
      openGuard(cfg, NOW)
      expect(closeGuard(cfg, NOW)).toEqual({ quarantined: 0, shown: null, destination: null })
    })

    it('a check that throws is not clean: the close is incomplete and stays open, and the next open refuses; the file is not moved', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{}')
      const throwing = config({
        checkFile: {
          ...authCheck(),
          violated: () => {
            throw new Error('boom')
          },
        },
      })
      openGuard(throwing, NOW)

      const closed = closeGuard(throwing, NOW)

      expect(closed).toMatchObject({ quarantined: 0, incomplete: true })
      expect(closed.commandKey).toBeUndefined()
      expect(closed.lostBaseline).toBeUndefined()
      expect(readJson().state).toBe('open')
      expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(true)
      expect(openGuard(throwing, NOW)).toMatchObject({ ok: false, detail: OPEN_REFUSED })
    })

    it('can check a file in the first root', () => {
      const cfg = config({ checkFile: authCheck(0) })
      openGuard(cfg, NOW)
      fs.writeFileSync(path.join(p, 'auth.json'), '!cmd')
      expect(closeGuard(cfg, NOW)).toMatchObject({ quarantined: 1, shown: 'auth.json', commandKey: true })
    })
  })

  describe('root pins (SEC-P1)', () => {
    it('a replaced nested root (new inode, same names, a planted file) is quarantined whole and the outcome is incomplete', () => {
      fs.writeFileSync(path.join(h, 'keep.json'), 'mine')
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      fs.renameSync(h, path.join(tmp, 'old-agent'))
      fs.mkdirSync(h)
      fs.writeFileSync(path.join(h, 'keep.json'), 'same name')
      fs.writeFileSync(path.join(h, 'settings.json'), 'planted')

      const outcome = closeGuard(cfg, NOW)

      expect(outcome).toMatchObject({ quarantined: 1, incomplete: true })
      expect(outcome.lostBaseline).toBeUndefined()
      expect(quarantined()).toEqual([`agent-${NOW}`])
      expect(fs.existsSync(h)).toBe(false)
      // Still open: the next prepare checks again.
      expect(readJson().state).toBe('open')
    })

    it('a replaced first root is not swept by path: incomplete, nothing moved, nothing under it touched', () => {
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      fs.renameSync(p, path.join(tmp, 'old-p'))
      fs.mkdirSync(h, { recursive: true })
      fs.mkdirSync(path.join(p, 'agents'))
      fs.writeFileSync(path.join(h, 'settings.json'), 'planted')

      const outcome = closeGuard(cfg, NOW)

      expect(outcome).toMatchObject({ quarantined: 0, incomplete: true })
      expect(quarantined()).toEqual([])
      expect(fs.existsSync(path.join(p, 'agents'))).toBe(true)
      expect(fs.existsSync(path.join(h, 'settings.json'))).toBe(true)
    })

    it('a missing nested root is incomplete and moves nothing', () => {
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      fs.rmSync(h, { recursive: true })
      expect(closeGuard(cfg, NOW)).toMatchObject({ quarantined: 0, incomplete: true })
    })

    it('unchanged pins sweep as usual', () => {
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      fs.writeFileSync(path.join(h, 'settings.json'), 'planted')
      expect(closeGuard(cfg, NOW)).toMatchObject({ quarantined: 1, shown: 'agent/settings.json' })
    })

    it('a root pinned config opens refused when the open sweep is incomplete', () => {
      const cfg = config({ pinRoots: true })
      openGuard(cfg, NOW)
      fs.renameSync(h, path.join(tmp, 'old-agent'))
      fs.mkdirSync(h)
      const result = openGuard(cfg, NOW)
      expect(result).toMatchObject({ ok: false, detail: OPEN_REFUSED })
    })
  })

  describe('Delete recovery and a failed check (cleanupGuard)', () => {
    const throwingCheck = () => ({
      ...authCheck(),
      violated: (): boolean => {
        throw new Error('boom')
      },
    })

    it('a pin mismatch alone: Delete resets the state, the moved root stays quarantined, and the next open re-pins', () => {
      const clearState = vi.fn()
      const cfg = config({ pinRoots: true, clearState })
      openGuard(cfg, NOW)
      fs.renameSync(h, path.join(tmp, 'old-agent'))
      fs.mkdirSync(h)
      fs.writeFileSync(path.join(h, 'settings.json'), 'planted')

      cleanupGuard(cfg)

      expect(clearState).toHaveBeenCalledWith(false)
      expect(quarantined()).toHaveLength(1)
      expect(quarantined()[0]).toMatch(/^agent-\d+$/)
      // The state really went (the fake clearState only records it); what the next prepare does with no baseline is a first run.
      fs.rmSync(baselineFile())
      fs.rmSync(path.join(stateDir, 'active'), { force: true })
      fs.mkdirSync(h)
      expect(openGuard(cfg, NOW)).toEqual({ ok: true })
      expect(readJson().pins).toHaveLength(2)
    })

    it('a replaced first root also recovers on Delete, and nothing under it is touched', () => {
      const clearState = vi.fn()
      const cfg = config({ pinRoots: true, clearState })
      openGuard(cfg, NOW)
      fs.renameSync(p, path.join(tmp, 'old-p'))
      fs.mkdirSync(h, { recursive: true })

      cleanupGuard(cfg)

      expect(clearState).toHaveBeenCalledWith(false)
      expect(fs.existsSync(h)).toBe(true)
    })

    it('a pin mismatch with a walk over its bounds is not recoverable: the state is kept', () => {
      const clearState = vi.fn()
      const cfg = config({ pinRoots: true, clearState }, { entries: 5, depth: 4 })
      openGuard(config({ pinRoots: true }), NOW)
      for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(p, `f${i}`), '')
      fs.renameSync(h, path.join(tmp, 'old-agent'))
      fs.mkdirSync(h)

      cleanupGuard(cfg)

      expect(clearState).toHaveBeenCalledWith(true)
    })

    it('a check that failed sets checkFailed, does not move the file, and Delete keeps the state', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{}')
      const clearState = vi.fn()
      const cfg = config({ checkFile: throwingCheck(), clearState })
      openGuard(cfg, NOW)

      const closed = closeGuard(cfg, NOW)
      expect(closed).toMatchObject({ incomplete: true, checkFailed: true, quarantined: 0 })
      expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(true)

      cleanupGuard(cfg)
      expect(clearState).toHaveBeenCalledWith(true)
      expect(fs.existsSync(path.join(h, 'auth.json'))).toBe(true)
    })

    it('a failed check on top of a lost baseline is not blessed by Delete either', () => {
      fs.writeFileSync(path.join(h, 'auth.json'), '{}')
      const clearState = vi.fn()
      const cfg = config({ checkFile: throwingCheck(), clearState })
      openGuard(cfg, NOW)
      fs.rmSync(baselineFile())

      cleanupGuard(cfg)

      expect(clearState).toHaveBeenCalledWith(true)
    })

    it('a lost baseline alone still resets on Delete, and checkFailed is absent from a clean outcome', () => {
      const clearState = vi.fn()
      const cfg = config({ clearState })
      openGuard(cfg, NOW)
      fs.rmSync(baselineFile())
      cleanupGuard(cfg)
      expect(clearState).toHaveBeenCalledWith(false)

      const clean = config()
      openGuard(clean, NOW)
      expect(closeGuard(clean, NOW).checkFailed).toBeUndefined()
    })

    it('placeholder maps have no prototype: names like toString and constructor are not "known" links', () => {
      const cfg = config()
      openGuard(cfg, NOW)
      fs.rmSync(baselineFile())
      fs.symlinkSync('/nonexistent-target', path.join(p, 'constructor'))
      fs.symlinkSync('/nonexistent-target', path.join(h, 'toString'))

      closeGuard(cfg, NOW)

      expect(fs.existsSync(path.join(p, 'constructor'))).toBe(false)
      expect(fs.existsSync(path.join(h, 'toString'))).toBe(false)
      expect(quarantined()).toHaveLength(2)
    })
  })

  describe('per-root caps and the overflow message (BE-1)', () => {
    function crowd(): void {
      for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(h, `f${i}`), '')
    }

    it('refuses with the overflow copy when a walk is over its bounds and the config has one', () => {
      crowd()
      const result = openGuard(config({ overflowRefused: OVERFLOW_REFUSED }, { entries: 5, depth: 4 }), NOW)
      expect(result).toMatchObject({ ok: false, detail: OVERFLOW_REFUSED })
    })

    it('falls back to openRefused when the config has no overflow copy', () => {
      crowd()
      expect(openGuard(config({}, { entries: 5, depth: 4 }), NOW)).toMatchObject({ ok: false, detail: OPEN_REFUSED })
    })

    it('uses the overflow copy for an open sweep that went over its bounds, too', () => {
      const roomy = config({ overflowRefused: OVERFLOW_REFUSED })
      openGuard(roomy, NOW)
      crowd()
      const result = openGuard(config({ overflowRefused: OVERFLOW_REFUSED }, { entries: 5, depth: 4 }), NOW)
      expect(result).toMatchObject({ ok: false, detail: OVERFLOW_REFUSED, quarantine: { incomplete: true, overflowed: true } })
    })

    it('a cap hit in the second root does not make the first root\'s new directories look hidden', () => {
      const cfg = config({}, { entries: 5, depth: 4 })
      fs.writeFileSync(path.join(h, 'a'), '')
      openGuard(cfg, NOW)
      crowd()
      fs.mkdirSync(path.join(p, 'newdir'))
      closeGuard(cfg, NOW)
      expect(fs.existsSync(path.join(p, 'newdir'))).toBe(true)
    })
  })
})
