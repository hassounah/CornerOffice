import { describe, it, expect, vi } from 'vitest'

vi.mock('electron-log/main', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

const { getPiStatus } = vi.hoisted(() => ({
  getPiStatus: vi.fn().mockResolvedValue({ installed: true, meetsMinimumVersion: true, eventsEnabled: false }),
}))
vi.mock('../../main/services/plugin-detector', () => ({ pluginDetectorService: { getPiStatus } }))

import { PI_HANDLER } from '../../main/agents/pi/handler'
import { getHandler } from '../../main/agents/registry'

describe('pi host handler', () => {
  it('is registered', () => {
    expect(getHandler('pi')).toBe(PI_HANDLER)
  })

  it('default argv starts Pi in regular mode', () => {
    expect(PI_HANDLER.host.argv({ permissionMode: 'default' })).toEqual(['pi', '--tui-mode', 'regular'])
  })

  it.each(['auto', 'skip'] as const)('rejects %s on the host', (permissionMode) => {
    expect(() => PI_HANDLER.host.argv({ permissionMode })).toThrow(/no .* permission mode/)
  })

  it('passes no provider keys through', () => {
    expect([...(PI_HANDLER.host.envAllow ?? [])]).toEqual([])
  })

  it('has a sandbox half with the guard hooks', () => {
    const s = PI_HANDLER.sandbox
    expect(s).toBeDefined()
    for (const hook of ['readiness', 'prepare', 'mounts', 'launch', 'cleanup', 'afterStop', 'quarantineFolder', 'sweepPending'] as const) {
      expect(typeof s?.[hook]).toBe('function')
    }
  })

  it('reads its plugin status from the shared detector', async () => {
    await expect(PI_HANDLER.plugin?.detect()).resolves.toMatchObject({ installed: true })
    expect(getPiStatus).toHaveBeenCalled()
  })
})
