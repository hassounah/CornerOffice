import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { PI_HANDLER } from '../../main/agents/pi/handler'
import { CODEX_HANDLER } from '../../main/agents/codex/handler'
import { CLAUDE_HANDLER } from '../../main/agents/claude/handler'
import { piImageAgentDir, piStatePaths } from '../../main/agents/pi/sandbox-config'
import type { SandboxCtx } from '../../main/agents/handler'
import { sandboxPaths } from '../../main/services/sandbox-paths'
import { cardDir, sessionExecArgv, worktreePath } from '../../main/services/sandbox-spec'

// ---------------------------------------------------------------------------
// Pi's sandbox handler (#0043 C8): the order of its mounts, its launch, its guard hooks
// and cleanup, and that no other agent's plan ever mounts ~/.pi. Real temp home.
// ---------------------------------------------------------------------------

const SLUG = 'ws'
const roots: string[] = []
let home: string
let ctx: SandboxCtx

function sandbox(): NonNullable<typeof PI_HANDLER.sandbox> {
  if (!PI_HANDLER.sandbox) throw new Error('pi has no sandbox half')
  return PI_HANDLER.sandbox
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-pi-h-')))
  roots.push(home)
  const paths = sandboxPaths(home)
  ctx = { paths, slug: SLUG, workTree: worktreePath(paths, SLUG) }
  fs.mkdirSync(paths.piAgentDir, { recursive: true })
  fs.writeFileSync(path.join(paths.piAgentDir, 'auth.json'), '{}')
})

afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})

const rel = (p: string): string => path.relative(home, p)

describe('pi sandbox handler: mounts', () => {
  it('keeps the order: ~/.pi rw, ~/.pi/agent rw over itself, read-only overlays, then the sessions dir', () => {
    expect(sandbox().prepare(ctx, 'plan')).toEqual({ ok: true })
    const mounts = sandbox().mounts(ctx)
    const targets = mounts.map((m) => rel(m.target))

    expect(targets[0]).toBe('.pi')
    expect(mounts[0].readonly).toBe(false)
    expect(targets[1]).toBe('.pi/agent')
    expect(mounts[1].readonly).toBe(false)
    const last = mounts[mounts.length - 1]
    expect(last).toMatchObject({ source: piStatePaths(ctx.paths, SLUG).sessions, readonly: false })
    // auth.json is the one rw file mount, right after ~/.pi/agent; the rest are read-only overlays.
    expect(targets[2]).toBe('.pi/agent/auth.json')
    expect(mounts[2].readonly).toBe(false)
    // Then the read-only overlays and host files, the per-workspace tmp shadow (rw), and the sessions dir last.
    for (const m of mounts.slice(3, -2)) expect(m.readonly).toBe(true)
    expect(mounts[mounts.length - 2]).toMatchObject({ source: piStatePaths(ctx.paths, SLUG).tmp, target: path.join(ctx.paths.piAgentDir, 'tmp'), readonly: false })
    expect(targets).toEqual(expect.arrayContaining(['.pi/agent/pi-debug.log', '.pi/agent/crashes.json']))
    // The always-overlaid dirs are there after prepare precreated them.
    for (const name of ['extensions', 'skills', 'prompts', 'themes', 'sessions']) expect(targets).toContain(`.pi/agent/${name}`)
  })

  it('has no duplicate target (Docker would refuse the mount)', () => {
    sandbox().prepare(ctx, 'plan')
    fs.writeFileSync(path.join(ctx.paths.piAgentDir, 'settings.json'), '{}')
    const targets = sandbox().mounts(ctx).map((m) => m.target)
    expect(new Set(targets).size).toBe(targets.length)
  })

  it('mounts no ~/.claude or ~/.codex entry', () => {
    sandbox().prepare(ctx, 'plan')
    const targets = sandbox().mounts(ctx).map((m) => rel(m.target))
    expect(targets.filter((t) => t.startsWith('.claude') || t.startsWith('.codex'))).toEqual([])
  })

  it('overlays an existing ~/.pi/settings.json read-only (the project-local .pi)', () => {
    fs.writeFileSync(path.join(ctx.paths.piHome, 'settings.json'), '{}')
    sandbox().prepare(ctx, 'plan')
    const mounts = sandbox().mounts(ctx)
    expect(mounts.find((m) => rel(m.target) === '.pi/settings.json')).toMatchObject({ readonly: true })
  })
})

describe('pi sandbox handler: launch', () => {
  it('points Pi at the image agent dir, offline, with its sessions in the per-workspace state, and no approvals prompt', () => {
    const launch = sandbox().launch(ctx, { permissionMode: 'skip' })
    expect(launch.env).toEqual([
      `PI_CODING_AGENT_DIR=${piImageAgentDir(ctx.paths)}`,
      'PI_OFFLINE=1',
      `PI_CODING_AGENT_SESSION_DIR=${piStatePaths(ctx.paths, SLUG).sessions}`,
    ])
    expect(launch.argv).toEqual(['pi', '--tui-mode', 'regular', '--approve', '-e', '/opt/co-sandbox/co-pi-push-guard.ts'])
  })

  it('offers skip only', () => {
    expect(() => sandbox().launch(ctx, { permissionMode: 'auto' })).toThrow(/only offers skip/)
    expect(() => sandbox().launch(ctx, { permissionMode: 'default' })).toThrow(/only offers skip/)
  })

  it('the exec argv carries all three env names and no Claude flags', () => {
    const launch = sandbox().launch(ctx, { permissionMode: 'skip' })
    const argv = sessionExecArgv({ c: 'co-sandbox-ws.pi', uid: 1000, gid: 1000, workTree: ctx.workTree, agentEnv: launch.env, agentArgv: launch.argv, gitIdentity: null })
    for (const entry of launch.env) expect(argv).toContain(entry)
    expect(argv.join(' ')).not.toContain('--dangerously-load-development-channels')
  })
})

describe('pi sandbox handler: guard hooks and cleanup', () => {
  it('prepare("create") changes nothing', () => {
    expect(sandbox().prepare(ctx, 'create')).toEqual({ ok: true })
    expect(fs.existsSync(piStatePaths(ctx.paths, SLUG).baseline)).toBe(false)
  })

  it('prepare("plan") opens the guard and afterStop closes it, quarantining what a session planted', () => {
    expect(sandbox().prepare(ctx, 'plan')).toEqual({ ok: true })
    expect(sandbox().sweepPending?.(ctx)).toBe(true)

    fs.writeFileSync(path.join(ctx.paths.piAgentDir, 'mcp.json'), '{}')
    const outcome = sandbox().afterStop?.(ctx)

    expect(outcome).toMatchObject({ quarantined: 1, shown: 'agent/mcp.json' })
    expect(sandbox().sweepPending?.(ctx)).toBe(false)
  })

  it('quarantineFolder is null until the quarantine holds something, and then names it (kept by Delete)', () => {
    expect(sandbox().quarantineFolder?.(ctx)).toBeNull()
    const dir = piStatePaths(ctx.paths, SLUG).quarantine
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'agent_mcp.json-1'), '{}')
    expect(sandbox().quarantineFolder?.(ctx)).toMatch(/\/sandbox\/ws\/pi-quarantine$/)
  })

  it('cleanup removes the sessions and guard files but keeps the quarantine', () => {
    sandbox().prepare(ctx, 'plan')
    const s = piStatePaths(ctx.paths, SLUG)
    fs.mkdirSync(s.quarantine, { recursive: true })
    fs.writeFileSync(path.join(s.quarantine, 'kept'), 'x')
    sandbox().cleanup(ctx)
    expect(fs.existsSync(s.sessions)).toBe(false)
    expect(fs.existsSync(s.baseline)).toBe(false)
    expect(fs.existsSync(path.join(s.quarantine, 'kept'))).toBe(true)
  })

  it('cleanup with the container not confirmed gone keeps the sweep record', () => {
    sandbox().prepare(ctx, 'plan')
    sandbox().cleanup(ctx, { containerAbsent: false })
    expect(fs.existsSync(piStatePaths(ctx.paths, SLUG).baseline)).toBe(true)
  })

  it('readiness is Pi readiness: a signed-in home is ok', () => {
    fs.writeFileSync(path.join(ctx.paths.piAgentDir, 'auth.json'), JSON.stringify({ p: { type: 'api_key', key: 'sk-literal' } }))
    expect(sandbox().readiness(ctx.paths)).toEqual({ ok: true })
  })
})

describe('plans: Pi vs Claude and Codex', () => {
  /** Everything Claude's and Codex's `prepare` need, so their mount sources exist. */
  function prepareOthers(): void {
    fs.mkdirSync(ctx.paths.claudeDir)
    fs.writeFileSync(ctx.paths.claudeJson, '{}')
    fs.writeFileSync(ctx.paths.claudeSettings, '{}')
    fs.writeFileSync(ctx.paths.claudeMd, '')
    fs.writeFileSync(ctx.paths.claudeSettingsLocal, '{}')
    for (const d of [...ctx.paths.claudeRoDirs, ...ctx.paths.claudeShadowDirs]) fs.mkdirSync(d)
    fs.mkdirSync(cardDir(ctx.paths, SLUG), { recursive: true })
    fs.mkdirSync(ctx.paths.codexDir)
    fs.writeFileSync(path.join(ctx.paths.codexDir, 'auth.json'), '{}')
    expect(CLAUDE_HANDLER.sandbox?.prepare(ctx, 'plan')).toMatchObject({ ok: true })
    expect(CODEX_HANDLER.sandbox?.prepare(ctx, 'plan')).toMatchObject({ ok: true })
  }

  it('Claude and Codex never mount ~/.pi', () => {
    prepareOthers()
    for (const handler of [CLAUDE_HANDLER, CODEX_HANDLER]) {
      const targets = (handler.sandbox?.mounts(ctx) ?? []).map((m) => m.target)
      expect(targets.filter((t) => t === ctx.paths.piHome || t.startsWith(ctx.paths.piHome + path.sep))).toEqual([])
    }
  })
})
