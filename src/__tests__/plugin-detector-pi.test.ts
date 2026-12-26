import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron-log/main', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { CODEX_MANIFESTS, EMIT_ACTIVITY_FILE, PluginDetectorService, piCandidates } from '../main/services/plugin-detector'

// ---------------------------------------------------------------------------
// Pi plugin detection (#0043 A2, TRD P13) on a real temp home: the marketplace clone plus the installed hooks file.
// ---------------------------------------------------------------------------

let home: string

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-pi-plugin-')))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  const agent = path.join(home, '.pi', 'agent')
  if (fs.existsSync(agent)) fs.chmodSync(agent, 0o755)
  fs.rmSync(home, { recursive: true, force: true })
})

const market = (...parts: string[]): string => path.join(home, '.pi', 'agent', 'pi-claude-marketplace', ...parts)
const plugin = (...parts: string[]): string => market('sources', 'amerh', 'plugins', 'corner-office', ...parts)

function write(file: string, content = ''): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

const clone = (): void => write(plugin(EMIT_ACTIVITY_FILE), '#!/usr/bin/env python3\n')
const hooks = (): void => write(market('hooks', 'corner-office', 'hooks.json'), '{}')

describe('piCandidates', () => {
  it('points at the marketplace sources dir', () => {
    expect(piCandidates('/h')).toEqual([{ root: '/h/.pi/agent/pi-claude-marketplace/sources', segments: ['*', 'plugins', 'corner-office'] }])
  })
})

describe('PluginDetectorService.getPiStatus', () => {
  const service = new PluginDetectorService()

  it('is installed when the clone and the hooks file both exist', async () => {
    clone()
    hooks()
    expect(await service.getPiStatus()).toMatchObject({ installed: true, meetsMinimumVersion: true, pluginPath: plugin(), eventsEnabled: false })
  })

  it('is not installed on an empty home', async () => {
    expect(await service.getPiStatus()).toEqual({ installed: false, meetsMinimumVersion: false, eventsEnabled: false })
  })

  it('is not installed when only cloned (no hooks file)', async () => {
    clone()
    expect(await service.getPiStatus()).toMatchObject({ installed: false })
  })

  it('is not installed when only the hooks file exists', async () => {
    hooks()
    expect(await service.getPiStatus()).toMatchObject({ installed: false })
  })

  it('is not installed when the hooks file is a symlink', async () => {
    clone()
    write(path.join(home, 'elsewhere.json'), '{}')
    fs.mkdirSync(market('hooks', 'corner-office'), { recursive: true })
    fs.symlinkSync(path.join(home, 'elsewhere.json'), market('hooks', 'corner-office', 'hooks.json'))
    expect(await service.getPiStatus()).toMatchObject({ installed: false })
  })

  it('does not follow a symlinked plugin dir', async () => {
    write(path.join(home, 'real', EMIT_ACTIVITY_FILE))
    fs.mkdirSync(market('sources', 'amerh', 'plugins'), { recursive: true })
    fs.symlinkSync(path.join(home, 'real'), plugin())
    hooks()
    expect(await service.getPiStatus()).toMatchObject({ installed: false })
  })

  it('accepts a manifest-only clone named corner-office', async () => {
    write(plugin(CODEX_MANIFESTS[1]), JSON.stringify({ name: 'corner-office', version: '1.2.3' }))
    hooks()
    expect(await service.getPiStatus()).toMatchObject({ installed: true, version: '1.2.3' })
  })

  it('rejects a manifest with the wrong name', async () => {
    write(plugin(CODEX_MANIFESTS[1]), JSON.stringify({ name: 'other' }))
    hooks()
    expect(await service.getPiStatus()).toMatchObject({ installed: false })
  })

  it('is not installed (no throw) when the root is unreadable', async () => {
    clone()
    hooks()
    fs.chmodSync(path.join(home, '.pi', 'agent'), 0o000)
    await expect(service.getPiStatus()).resolves.toMatchObject({ installed: false })
  })

  it('never throws, even when the home lookup fails', async () => {
    vi.spyOn(os, 'homedir').mockImplementation(() => {
      throw new Error('boom')
    })
    expect(await service.getPiStatus()).toEqual({ installed: false, meetsMinimumVersion: false, eventsEnabled: false })
  })
})
