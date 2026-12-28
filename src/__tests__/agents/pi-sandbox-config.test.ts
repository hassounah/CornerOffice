import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import {
  PI_AGENT_READONLY,
  PI_HOME_READONLY,
  PI_HOST_DIRS,
  clearPiState,
  piImageAgentDir,
  piLaunch,
  piMounts,
  piQuarantineFolder,
  piReadiness,
  piStatePaths,
  precreatePiHome,
  precreatePiState,
  preparePiConfig,
  refusePiHostSockets,
} from '../../main/agents/pi/sandbox-config'
import { PI_DESCRIPTOR } from '../../main/agents/pi/descriptor'
import { sandboxPaths } from '../../main/services/sandbox-paths'
import type { SandboxPaths } from '../../main/services/sandbox-paths'

// ---------------------------------------------------------------------------
// pi/sandbox-config.ts (#0043 C3, TRD §4.4): readiness, prepare, mounts, launch and cleanup against a real temp
// home. Never the real ~/.pi.
// ---------------------------------------------------------------------------

const SLUG = 'ws'
const roots: string[] = []
let home: string
let paths: SandboxPaths

function mkHome(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-pi-')))
  roots.push(dir)
  return dir
}

const inAgent = (...parts: string[]): string => path.join(paths.piAgentDir, ...parts)

function writeAgent(name: string, content = ''): void {
  fs.mkdirSync(path.dirname(inAgent(name)), { recursive: true })
  fs.writeFileSync(inAgent(name), content)
}

/** A host that has run Pi: `~/.pi/agent` exists. Not signed in yet. */
function ranHost(): void {
  fs.mkdirSync(paths.piAgentDir, { recursive: true })
}

/** A signed-in host: one credential in auth.json. */
function signedInHost(): void {
  ranHost()
  writeAgent('auth.json', JSON.stringify({ anthropic: { type: 'api_key', key: 'literal' } }))
}

beforeEach(() => {
  home = mkHome()
  paths = sandboxPaths(home)
})

afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})

const mode = (p: string): number => fs.statSync(p).mode & 0o777

describe('lists', () => {
  it('has no duplicates, includes models-store.json and sessions, and every host dir is read-only', () => {
    expect(new Set(PI_AGENT_READONLY).size).toBe(PI_AGENT_READONLY.length)
    expect(PI_AGENT_READONLY).toContain('models-store.json')
    expect(PI_HOST_DIRS).toContain('sessions')
    for (const name of PI_HOST_DIRS) expect(PI_AGENT_READONLY).toContain(name)
    expect(PI_AGENT_READONLY).not.toContain('auth.json')
  })

  it('protects the same config and code names in ~/.pi as in ~/.pi/agent (it doubles as a project .pi)', () => {
    expect(PI_HOME_READONLY).toEqual(PI_AGENT_READONLY.filter((name) => name !== 'sessions'))
    for (const name of ['hooks', 'commands', 'tools', 'claude-plugins.json', 'CLAUDE.md', 'AGENTS.override.md', 'models.json']) {
      expect(PI_HOME_READONLY).toContain(name)
    }
    expect(PI_HOME_READONLY).not.toContain('auth.json')
    expect(PI_HOME_READONLY).not.toContain('agent')
    expect(PI_HOME_READONLY).not.toContain('sessions')
  })
})

describe('piStatePaths and piQuarantineFolder', () => {
  it('derives the per-workspace names', () => {
    const s = piStatePaths(paths, SLUG)
    expect(s.sessions).toBe(path.join(s.state, 'pi-sessions'))
    expect(s.quarantine).toBe(path.join(s.state, 'pi-quarantine'))
    expect(path.basename(s.baseline)).toBe('pi-guard-baseline.json')
    expect(path.basename(s.active)).toBe('pi-guard-active')
  })

  it('is null when absent or empty, and the user-visible path once it holds something', () => {
    expect(piQuarantineFolder(paths, SLUG)).toBeNull()
    const dir = piStatePaths(paths, SLUG).quarantine
    fs.mkdirSync(dir, { recursive: true })
    expect(piQuarantineFolder(paths, SLUG)).toBeNull()
    fs.writeFileSync(path.join(dir, 'settings.json-1'), 'x')
    expect(piQuarantineFolder(paths, SLUG)).toMatch(/\/sandbox\/ws\/pi-quarantine$/)
  })
})

describe('piReadiness', () => {
  it('is never-run when ~/.pi or ~/.pi/agent is missing or a symlink', () => {
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'never-run' })
    fs.mkdirSync(paths.piHome)
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'never-run' })
    fs.mkdirSync(path.join(home, 'elsewhere'))
    fs.symlinkSync(path.join(home, 'elsewhere'), paths.piAgentDir)
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'never-run' })
  })

  it('is not-signed-in for a missing or empty auth.json without models.json', () => {
    ranHost()
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'not-signed-in' })
    writeAgent('auth.json', '{}')
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'not-signed-in' })
  })

  it('is ok with {} plus models.json, or with one credential', () => {
    ranHost()
    writeAgent('auth.json', '{}')
    writeAgent('models.json', '{}')
    expect(piReadiness(paths)).toEqual({ ok: true })
    fs.rmSync(inAgent('models.json'))
    writeAgent('auth.json', '{"p":{"type":"oauth"}}')
    expect(piReadiness(paths)).toEqual({ ok: true })
  })

  it('is ok with a BOM before the JSON', () => {
    ranHost()
    writeAgent('auth.json', '\uFEFF{"p":{}}')
    expect(piReadiness(paths)).toEqual({ ok: true })
  })

  it.each([
    ['an oversized auth.json', 'x'.repeat(3 * 1024 * 1024)],
    ['an auth.json that is not JSON', 'not json'],
    ['an auth.json that is an array', '[1,2]'],
    ['an auth.json that is null', 'null'],
  ])('is not-signed-in without throwing for %s', (_name, content) => {
    ranHost()
    writeAgent('auth.json', content)
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'not-signed-in' })
  })

  it('is config-invalid for a symlinked settings.json, even when signed in', () => {
    signedInHost()
    fs.writeFileSync(path.join(home, 'real.json'), '{}')
    fs.symlinkSync(path.join(home, 'real.json'), inAgent('settings.json'))
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'config-invalid' })
  })

  it('is config-invalid for a symlinked auth.json, a wrong-type entry or a bad ~/.pi entry', () => {
    ranHost()
    fs.writeFileSync(path.join(home, 'real.json'), '{"p":{}}')
    fs.symlinkSync(path.join(home, 'real.json'), inAgent('auth.json'))
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'config-invalid' })
    fs.rmSync(inAgent('auth.json'))

    signedInHost()
    fs.mkdirSync(inAgent('mcp.json'))
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'config-invalid' })
    fs.rmSync(inAgent('mcp.json'), { recursive: true })

    fs.mkdirSync(path.join(home, 'x'))
    fs.symlinkSync(path.join(home, 'x'), path.join(paths.piHome, 'agents'))
    expect(piReadiness(paths)).toEqual({ ok: false, code: 'config-invalid' })
  })

  it('writes nothing', () => {
    signedInHost()
    const before = fs.readdirSync(paths.piAgentDir).sort()
    piReadiness(paths)
    expect(fs.readdirSync(paths.piAgentDir).sort()).toEqual(before)
  })
})

describe('precreatePiHome', () => {
  it('is a no-op when ~/.pi/agent is not a real dir, and never creates it', () => {
    expect(precreatePiHome(paths)).toEqual({ ok: true })
    expect(fs.existsSync(paths.piHome)).toBe(false)
  })

  it('creates the host dirs 0700 (including sessions) and auth.json as {} 0600 when absent', () => {
    ranHost()
    expect(precreatePiHome(paths)).toEqual({ ok: true })
    for (const name of PI_HOST_DIRS) expect(mode(inAgent(name))).toBe(0o700)
    expect(fs.readFileSync(inAgent('auth.json'), 'utf8').trim()).toBe('{}')
    expect(mode(inAgent('auth.json'))).toBe(0o600)
  })

  it('creates tmp 0700, and pi-debug.log and crashes.json empty 0600, when absent', () => {
    ranHost()
    expect(precreatePiHome(paths)).toEqual({ ok: true })
    expect(mode(inAgent('tmp'))).toBe(0o700)
    for (const name of ['pi-debug.log', 'crashes.json']) {
      expect(fs.readFileSync(inAgent(name), 'utf8')).toBe('')
      expect(mode(inAgent(name))).toBe(0o600)
    }
  })

  it('keeps existing contents of pi-debug.log and refuses a symlinked tmp, pi-debug.log or crashes.json', () => {
    ranHost()
    fs.writeFileSync(inAgent('pi-debug.log'), 'kept')
    expect(precreatePiHome(paths)).toEqual({ ok: true })
    expect(fs.readFileSync(inAgent('pi-debug.log'), 'utf8')).toBe('kept')

    const target = path.join(home, 'elsewhere')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'f'), 'x')
    for (const [name, link] of [['tmp', target], ['crashes.json', path.join(target, 'f')], ['pi-debug.log', path.join(target, 'f')]] as const) {
      const file = inAgent(name)
      fs.rmSync(file, { recursive: true, force: true })
      fs.symlinkSync(link, file)
      expect(precreatePiHome(paths)).toMatchObject({ ok: false, detail: expect.stringContaining(`~/.pi/agent/${name}`) })
      expect(piReadiness(paths)).toEqual({ ok: false, code: 'config-invalid' })
      fs.rmSync(file)
      if (name === 'tmp') fs.mkdirSync(file)
      else fs.writeFileSync(file, '')
    }
  })

  it('never overwrites an existing auth.json or a user dir', () => {
    signedInHost()
    fs.mkdirSync(inAgent('skills'), { mode: 0o755 })
    fs.writeFileSync(path.join(inAgent('skills'), 'mine'), 'x')
    const before = fs.readFileSync(inAgent('auth.json'), 'utf8')
    expect(precreatePiHome(paths)).toEqual({ ok: true })
    expect(fs.readFileSync(inAgent('auth.json'), 'utf8')).toBe(before)
    expect(fs.existsSync(path.join(inAgent('skills'), 'mine'))).toBe(true)
  })

  it('names the symlinked entry in the refusal', () => {
    ranHost()
    fs.mkdirSync(path.join(home, 'x'))
    fs.symlinkSync(path.join(home, 'x'), inAgent('extensions'))
    expect(precreatePiHome(paths)).toEqual({
      ok: false,
      detail: '~/.pi/agent/extensions is a symbolic link. Replace it with a real file or folder, then Start again.',
    })
  })

  it('refuses a symlinked auth.json instead of writing through it', () => {
    ranHost()
    fs.symlinkSync(path.join(home, 'nowhere.json'), inAgent('auth.json'))
    const result = precreatePiHome(paths)
    expect(result.ok === false && result.detail).toContain('~/.pi/agent/auth.json is a symbolic link')
    expect(fs.existsSync(path.join(home, 'nowhere.json'))).toBe(false)
  })

  it('refuses a read-only agent dir with the could-not-create copy', () => {
    ranHost()
    fs.chmodSync(paths.piAgentDir, 0o500)
    try {
      const result = precreatePiHome(paths)
      expect(result.ok === false && result.detail).toContain("couldn't be created")
    } finally {
      fs.chmodSync(paths.piAgentDir, 0o700)
    }
  })
})

describe('precreatePiState', () => {
  it('creates S/pi-sessions and S/pi-quarantine 0700', () => {
    expect(precreatePiState(paths, SLUG)).toEqual({ ok: true })
    const s = piStatePaths(paths, SLUG)
    expect(mode(s.sessions)).toBe(0o700)
    expect(mode(s.tmp)).toBe(0o700)
    expect(mode(s.quarantine)).toBe(0o700)
    expect(precreatePiState(paths, SLUG)).toEqual({ ok: true })
  })

  it('refuses a symlinked state dir or a symlinked sessions dir', () => {
    const s = piStatePaths(paths, SLUG)
    fs.mkdirSync(path.dirname(s.state), { recursive: true })
    fs.mkdirSync(path.join(home, 'x'))
    fs.symlinkSync(path.join(home, 'x'), s.state)
    expect(precreatePiState(paths, SLUG).ok).toBe(false)
    fs.rmSync(s.state)
    fs.mkdirSync(s.state)
    fs.symlinkSync(path.join(home, 'x'), s.sessions)
    expect(precreatePiState(paths, SLUG).ok).toBe(false)
  })

  it('refuses a symlinked state root or a symlinked parent, and creates nothing through it', () => {
    fs.mkdirSync(path.join(home, 'elsewhere'))
    fs.mkdirSync(path.dirname(paths.sandboxStateRoot), { recursive: true })
    fs.symlinkSync(path.join(home, 'elsewhere'), paths.sandboxStateRoot)
    const result = precreatePiState(paths, SLUG)
    expect(result.ok === false && result.detail).toContain('/sandbox is a symbolic link')
    expect(fs.readdirSync(path.join(home, 'elsewhere'))).toEqual([])

    fs.rmSync(paths.sandboxStateRoot)
    const parent = path.dirname(paths.sandboxStateRoot)
    fs.rmSync(parent, { recursive: true })
    fs.symlinkSync(path.join(home, 'elsewhere'), parent)
    const viaParent = precreatePiState(paths, SLUG)
    expect(viaParent.ok).toBe(false)
    expect(fs.readdirSync(path.join(home, 'elsewhere'))).toEqual([])
  })

  it('reports could-not-create when the state root is unwritable', () => {
    fs.mkdirSync(paths.sandboxStateRoot, { recursive: true })
    fs.chmodSync(paths.sandboxStateRoot, 0o500)
    try {
      const result = precreatePiState(paths, SLUG)
      expect(result.ok === false && result.detail).toContain("couldn't be created")
    } finally {
      fs.chmodSync(paths.sandboxStateRoot, 0o700)
    }
  })
})

describe('refusePiHostSockets', () => {
  async function withSocket(sock: string, fn: () => void): Promise<void> {
    fs.mkdirSync(path.dirname(sock), { recursive: true })
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(sock, resolve))
    try {
      fn()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }

  it('is ok without sockets and when the homes are not real dirs', () => {
    expect(refusePiHostSockets(paths)).toEqual({ ok: true })
    signedInHost()
    expect(refusePiHostSockets(paths)).toEqual({ ok: true })
  })

  it('refuses a socket under ~/.pi/agent/x/ naming ~/.pi/agent/<rel>', async () => {
    signedInHost()
    await withSocket(inAgent('x', 's.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agent/x/s.sock is a socket')
    })
  })

  it('does not look in ~/.pi/agent/tmp, which the container never sees (shadowed)', async () => {
    signedInHost()
    await withSocket(inAgent('tmp', 's.sock'), () => {
      expect(refusePiHostSockets(paths)).toEqual({ ok: true })
    })
  })

  it('refuses a socket under ~/.pi/agents/ naming ~/.pi/<rel>', async () => {
    signedInHost()
    await withSocket(path.join(paths.piHome, 'agents', 's.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agents/s.sock is a socket')
    })
  })

  it('a big read-only dir (npm/) goes over its own budget without hiding a socket in a sibling, and is skipped', async () => {
    signedInHost()
    fs.mkdirSync(inAgent('npm', 'node_modules'), { recursive: true })
    for (let i = 0; i < 5_200; i++) fs.mkdirSync(inAgent('npm', 'node_modules', `pkg${i}`))
    expect(refusePiHostSockets(paths)).toEqual({ ok: true })
    await withSocket(inAgent('x', 's.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agent/x/s.sock is a socket')
    })
  })

  it('a big dir that is not mounted read-only refuses the start, with copy that names it', () => {
    signedInHost()
    fs.mkdirSync(inAgent('cache'))
    for (let i = 0; i < 5_200; i++) fs.mkdirSync(inAgent('cache', `d${i}`))
    expect(refusePiHostSockets(paths)).toEqual({
      ok: false,
      detail: '~/.pi/agent/cache has too many files for Corner Office to check for sockets. Remove some of them, then Start again.',
    })
  })

  it('a socket at the top level of ~/.pi/agent is refused', async () => {
    signedInHost()
    await withSocket(inAgent('top.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agent/top.sock is a socket')
    })
  })

  it('a big sessions/ (one level deep, a larger budget) still finds a socket one level down', async () => {
    signedInHost()
    for (let i = 0; i < 6_000; i++) fs.mkdirSync(inAgent('sessions', `s${i}`), { recursive: true })
    expect(refusePiHostSockets(paths)).toEqual({ ok: true })
    await withSocket(inAgent('sessions', 's5', 'x.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agent/sessions/s5/x.sock is a socket')
    })
  })

  it('also looks inside sessions/ (a socket stays connectable through a read-only mount)', async () => {
    signedInHost()
    await withSocket(inAgent('sessions', 's.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok === false && result.detail).toContain('~/.pi/agent/sessions/s.sock is a socket')
    })
    await withSocket(inAgent('sessions', 'proj', 't.sock'), () => {
      const result = refusePiHostSockets(paths)
      expect(result.ok).toBe(false)
    })
  })
})

describe('preparePiConfig', () => {
  it('refuses with the never-run copy when ~/.pi/agent is not a real dir, creating nothing', () => {
    expect(preparePiConfig(paths, SLUG)).toEqual({ ok: false, detail: PI_DESCRIPTOR.copy.readiness['never-run'].message })
    expect(fs.existsSync(paths.piHome)).toBe(false)
  })

  it('precreates the host dirs, auth.json and the state in one go', () => {
    signedInHost()
    expect(preparePiConfig(paths, SLUG)).toEqual({ ok: true })
    for (const name of PI_HOST_DIRS) expect(fs.statSync(inAgent(name)).isDirectory()).toBe(true)
    expect(fs.statSync(piStatePaths(paths, SLUG).sessions).isDirectory()).toBe(true)
  })

  it('stops at the first problem: a symlinked list entry is refused naming ~/.pi/agent/<name>', () => {
    signedInHost()
    fs.writeFileSync(path.join(home, 'real.json'), '{}')
    fs.symlinkSync(path.join(home, 'real.json'), inAgent('settings.json'))
    expect(preparePiConfig(paths, SLUG)).toEqual({
      ok: false,
      detail: '~/.pi/agent/settings.json is a symbolic link. Replace it with a real file or folder, then Start again.',
    })
    expect(fs.existsSync(piStatePaths(paths, SLUG).sessions)).toBe(false)
  })

  it('refuses a symlinked ~/.pi/agents naming ~/.pi/agents', () => {
    signedInHost()
    fs.mkdirSync(path.join(home, 'x'))
    fs.symlinkSync(path.join(home, 'x'), path.join(paths.piHome, 'agents'))
    const result = preparePiConfig(paths, SLUG)
    expect(result.ok === false && result.detail).toContain('~/.pi/agents is a symbolic link')
  })

  it('refuses a case-insensitive home', () => {
    signedInHost()
    // The upper-cased probe name reports the same inode, as it would on a case-insensitive filesystem.
    fs.mkdirSync(inAgent('extensions'))
    const real = fs.statSync(inAgent('extensions'))
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike) => {
      const target = String(p).endsWith(`${path.sep}EXTENSIONS`) ? inAgent('extensions') : p
      return Object.assign(Object.create(fs.Stats.prototype), fs.statSync(target), { ino: real.ino, dev: real.dev })
    }) as unknown as typeof fs.lstatSync)
    try {
      expect(preparePiConfig(paths, SLUG)).toEqual({ ok: false, detail: 'Pi in the sandbox needs ~/.pi on a case-sensitive filesystem.' })
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses a socket in ~/.pi', async () => {
    signedInHost()
    fs.mkdirSync(path.join(paths.piHome, 'agents'))
    const sock = path.join(paths.piHome, 'agents', 's.sock')
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(sock, resolve))
    try {
      const result = preparePiConfig(paths, SLUG)
      expect(result.ok === false && result.detail).toContain('~/.pi/agents/s.sock is a socket')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('piMounts', () => {
  const summary = (mounts: readonly { target: string; readonly: boolean }[]): Record<string, boolean> =>
    Object.fromEntries(mounts.map((m) => [path.relative(home, m.target), m.readonly]))

  it('mounts ~/.pi rw, then ~/.pi/agent rw over itself, then the read-only overlays, then the sessions dir (SEC-P1)', () => {
    signedInHost()
    expect(preparePiConfig(paths, SLUG)).toEqual({ ok: true })
    const mounts = piMounts(paths, SLUG)
    expect(mounts[0]).toEqual({ source: paths.piHome, target: paths.piHome, readonly: false })
    expect(mounts[1]).toEqual({ source: paths.piAgentDir, target: paths.piAgentDir, readonly: false })
    // auth.json is the one rw file mount, straight after `H` and before the read-only overlays (H1).
    expect(mounts[2]).toEqual({ source: inAgent('auth.json'), target: inAgent('auth.json'), readonly: false })
    expect(mounts.slice(3, -2).every((m) => m.readonly)).toBe(true)
    // The host-written files are read-only mounts; `H/tmp` is the per-workspace shadow (rw), just before the sessions dir.
    const targets = mounts.map((m) => m.target)
    expect(targets).toEqual(expect.arrayContaining([inAgent('pi-debug.log'), inAgent('crashes.json')]))
    expect(mounts.find((m) => m.target === inAgent('pi-debug.log'))?.readonly).toBe(true)
    expect(mounts.find((m) => m.target === inAgent('crashes.json'))?.readonly).toBe(true)
    expect(mounts[mounts.length - 2]).toEqual({ source: piStatePaths(paths, SLUG).tmp, target: inAgent('tmp'), readonly: false })
    expect(mounts[mounts.length - 1]).toEqual({
      source: piStatePaths(paths, SLUG).sessions,
      target: piStatePaths(paths, SLUG).sessions,
      readonly: false,
    })
    // Every mount is over itself, except the tmp shadow.
    for (const m of mounts.slice(2, -2)) expect(m.source).toBe(m.target)
    expect(new Set(mounts.map((m) => m.target)).size).toBe(mounts.length)
  })

  it('skips the auth.json mount when the file is absent, and never creates it', () => {
    ranHost()
    preparePiConfig(paths, SLUG)
    fs.rmSync(inAgent('auth.json'))
    expect(piMounts(paths, SLUG).map((m) => m.target)).not.toContain(inAgent('auth.json'))
    expect(fs.existsSync(inAgent('auth.json'))).toBe(false)
  })

  it('refuses a symlinked auth.json at prepare, and throws at mounts if it became one after', () => {
    signedInHost()
    preparePiConfig(paths, SLUG)
    fs.rmSync(inAgent('auth.json'))
    fs.writeFileSync(path.join(home, 'tok'), '{}')
    fs.symlinkSync(path.join(home, 'tok'), inAgent('auth.json'))
    expect(() => piMounts(paths, SLUG)).toThrow('~/.pi/agent/auth.json is a symbolic link')
  })

  it('always overlays the precreated host dirs, including sessions, and only existing optional entries', () => {
    signedInHost()
    preparePiConfig(paths, SLUG)
    const mounts = summary(piMounts(paths, SLUG))
    for (const name of PI_HOST_DIRS) expect(mounts[`.pi/agent/${name}`]).toBe(true)
    expect(mounts['.pi/agent/models.json']).toBeUndefined()
    expect(mounts['.pi/agent/models-store.json']).toBeUndefined()
    expect(mounts['.pi/agents']).toBeUndefined()
  })

  it('overlays models.json and models-store.json read-only when they exist on the host', () => {
    signedInHost()
    writeAgent('models.json', '{}')
    writeAgent('models-store.json', '{}')
    writeAgent('mcp.json', '{}')
    fs.mkdirSync(path.join(paths.piHome, 'workflows'))
    fs.mkdirSync(inAgent('pi-claude-marketplace'))
    preparePiConfig(paths, SLUG)
    const mounts = summary(piMounts(paths, SLUG))
    for (const name of ['models.json', 'models-store.json', 'mcp.json', 'pi-claude-marketplace']) expect(mounts[`.pi/agent/${name}`]).toBe(true)
    expect(mounts['.pi/workflows']).toBe(true)
    expect(mounts['.pi/.pi']).toBeUndefined()
  })

  it('throws when an overlay source became a symlink after prepare', () => {
    signedInHost()
    preparePiConfig(paths, SLUG)
    fs.rmSync(inAgent('skills'), { recursive: true })
    fs.mkdirSync(path.join(home, 'x'))
    fs.symlinkSync(path.join(home, 'x'), inAgent('skills'))
    expect(() => piMounts(paths, SLUG)).toThrow('~/.pi/agent/skills is a symbolic link')
  })
})

describe('piLaunch', () => {
  it('points Pi at the image agent dir, offline, with the per-workspace sessions dir and the push guard', () => {
    const launch = piLaunch(paths, SLUG)
    expect(piImageAgentDir(paths)).toBe(path.join(home, '.local', 'share', 'pi', 'agent'))
    expect(launch.env).toEqual([
      `PI_CODING_AGENT_DIR=${path.join(home, '.local', 'share', 'pi', 'agent')}`,
      'PI_OFFLINE=1',
      `PI_CODING_AGENT_SESSION_DIR=${piStatePaths(paths, SLUG).sessions}`,
    ])
    expect(launch.argv).toEqual(['pi', '--tui-mode', 'regular', '--approve', '-e', '/opt/co-sandbox/co-pi-push-guard.ts'])
  })
})

describe('clearPiState', () => {
  it('removes sessions and the guard files, keeps the quarantine, and never follows a link', () => {
    const s = piStatePaths(paths, SLUG)
    fs.mkdirSync(s.sessions, { recursive: true })
    fs.writeFileSync(path.join(s.sessions, 'a.jsonl'), 'x')
    fs.mkdirSync(s.tmp)
    fs.writeFileSync(path.join(s.tmp, 't'), 'x')
    fs.mkdirSync(s.quarantine)
    fs.writeFileSync(path.join(s.quarantine, 'kept'), 'x')
    fs.writeFileSync(s.baseline, '{}')
    fs.writeFileSync(s.active, '')

    clearPiState(paths, SLUG, true)
    expect(fs.existsSync(s.sessions)).toBe(false)
    expect(fs.existsSync(s.tmp)).toBe(false)
    expect(fs.existsSync(s.baseline)).toBe(true)

    clearPiState(paths, SLUG)
    expect(fs.existsSync(s.baseline)).toBe(false)
    expect(fs.existsSync(s.active)).toBe(false)
    expect(fs.existsSync(path.join(s.quarantine, 'kept'))).toBe(true)

    const outside = path.join(home, 'outside')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'precious'), 'x')
    fs.symlinkSync(outside, s.sessions)
    clearPiState(paths, SLUG)
    expect(fs.existsSync(s.sessions)).toBe(false)
    expect(fs.existsSync(path.join(outside, 'precious'))).toBe(true)
  })
})
