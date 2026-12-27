import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useSessionAgent } from '../../renderer/hooks/useSessionAgent'
import { useTerminalStore } from '../../renderer/stores/terminal-store'

// ---------------------------------------------------------------------------
// useSessionAgent: "activity tracking off" (#0037 C6) and the sandbox-image
// exception (#0043 C6): a plugin baked into the image is there whatever the host has.
// ---------------------------------------------------------------------------

const getStatus = vi.fn()
const MISSING = { installed: false, meetsMinimumVersion: false, eventsEnabled: false }

function startSession(agent: string, kind: 'host' | 'sandbox'): void {
  useTerminalStore.setState({ sessions: { ws: 'running' }, sessionAgent: { ws: agent }, sessionKind: { ws: kind } } as never)
}

beforeEach(() => {
  getStatus.mockReset()
  getStatus.mockResolvedValue({ data: { claude: MISSING, codex: MISSING, pi: MISSING }, error: null })
  Object.defineProperty(window, 'cornerOffice', { value: { plugin: { getStatus } }, writable: true, configurable: true })
  useTerminalStore.setState({ sessions: {}, sessionAgent: {}, sessionKind: {} } as never)
})

describe('useSessionAgent activity tracking', () => {
  it('reports tracking off for a host session whose plugin is missing', async () => {
    startSession('pi', 'host')
    const { result } = renderHook(() => useSessionAgent('ws'))
    await waitFor(() => expect(result.current.activityTrackingOffLabel).toBe('Pi running · activity tracking off'))
    expect(result.current.activityTrackingOffReason).toContain('Corner Office plugin')
  })

  it('shows no label, and makes no lookup, for a sandbox session of an agent whose plugin is in the image', async () => {
    startSession('pi', 'sandbox')
    const { result } = renderHook(() => useSessionAgent('ws'))
    expect(result.current.live).toBe(true)
    expect(result.current.activityTrackingOffLabel).toBeNull()
    expect(result.current.activityTrackingOffReason).toBeNull()
    await Promise.resolve()
    expect(getStatus).not.toHaveBeenCalled()
  })

  it('still reports tracking off for a sandbox session of an agent whose plugin is not in the image', async () => {
    startSession('codex', 'sandbox')
    const { result } = renderHook(() => useSessionAgent('ws'))
    await waitFor(() => expect(result.current.activityTrackingOffLabel).toBe('Codex running · activity tracking off'))
  })

  it('has no label for Claude, which defines no no-activity state', async () => {
    startSession('claude', 'host')
    const { result } = renderHook(() => useSessionAgent('ws'))
    await Promise.resolve()
    expect(result.current.activityTrackingOffLabel).toBeNull()
    expect(getStatus).not.toHaveBeenCalled()
  })
})
