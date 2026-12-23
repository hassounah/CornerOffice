import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useProfile } from './helpers/profile'
import { StateCacheService } from '../main/services/state-cache'

vi.mock('fs')
vi.mock('os', () => ({
  default: { homedir: () => '/home/test' },
  homedir: () => '/home/test',
}))

import fs from 'fs'

const mockFs = fs as unknown as Record<string, ReturnType<typeof vi.fn>>

function defaultSparkline(): number[] {
  return new Array(28).fill(0) as number[]
}

describe('StateCacheService', () => {
  let svc: StateCacheService

  beforeEach(() => {
    useProfile('/home/test')
    vi.clearAllMocks()
    svc = new StateCacheService()
    mockFs.existsSync = vi.fn().mockReturnValue(false)
    mockFs.readFileSync = vi.fn()
    mockFs.writeFileSync = vi.fn()
    mockFs.renameSync = vi.fn()
    mockFs.chmodSync = vi.fn()
  })

  describe('load', () => {
    it('returns default state when file does not exist', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(false)
      const state = svc.load()
      expect(state.version).toBe(1)
      expect(state.historyChecksums).toEqual({})
      expect(state).not.toHaveProperty('velocity')
      expect(state).not.toHaveProperty('streak')
      expect(state).not.toHaveProperty('workspaceLevels')
    })

    it('returns defaults on parse error', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      mockFs.readFileSync = vi.fn().mockReturnValue('not-json')
      const state = svc.load()
      expect(state.version).toBe(1)
    })

    it('returns defaults on schema validation failure', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify({ version: 1 }))
      const state = svc.load()
      expect(state.version).toBe(1)
    })

    it('returns defaults on version mismatch', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      const validState = {
        version: 99, // wrong version
        lastUpdated: new Date().toISOString(),
        historyChecksums: { a: 'x' },
        lastKnownHistoryEntries: {},
        eventFileOffsets: {},
        unacknowledgedAttentionEvents: {},
      }
      mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify(validState))
      const state = svc.load()
      expect(state.historyChecksums).toEqual({}) // reset to defaults
    })

    it('returns parsed state on valid data', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      const validState = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        historyChecksums: { 'my-project': 'abc' },
        lastKnownHistoryEntries: {},
        eventFileOffsets: {},
        unacknowledgedAttentionEvents: {},
        lastOsNotificationTimestamp: null,
      }
      mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify(validState))
      const state = svc.load()
      expect(state.historyChecksums).toEqual({ 'my-project': 'abc' })
    })

    // The legacy gamification keys of a v1 file are stripped on load and leave the disk on the next write.
    // pins removal of #0042, do not delete
    describe('a state.json written before #0042', () => {
      const legacyFile = (velocity: unknown = { current: 3, sparkline: defaultSparkline(), trend: 'up' }): Record<string, unknown> => ({
        version: 1,
        lastUpdated: '2026-01-01T00:00:00.000Z',
        velocity,
        streak: { currentDays: 5, lastShipDate: '2026-03-10' },
        workspaceLevels: { 'my-project': { xp: 1500, level: 3 } },
        historyChecksums: { 'my-project': 'abc' },
        lastKnownHistoryEntries: { 'my-project': [{ shippedDate: '2026-03-10', name: 'f', contentHash: 'h' }] },
        eventFileOffsets: { 'my-project': 42 },
        unacknowledgedAttentionEvents: { 'my-project': 2 },
        lastOsNotificationTimestamp: null,
      })

      it('keeps its maps, drops the legacy keys on load, and writes none of them back', () => {
        mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify(legacyFile()))
        const state = svc.load()
        expect(state.historyChecksums).toEqual({ 'my-project': 'abc' })
        expect(state.eventFileOffsets).toEqual({ 'my-project': 42 })
        expect(state.unacknowledgedAttentionEvents).toEqual({ 'my-project': 2 })
        expect(state.lastKnownHistoryEntries).toEqual({ 'my-project': [{ shippedDate: '2026-03-10', name: 'f', contentHash: 'h' }] })
        expect(state).not.toHaveProperty('velocity')
        expect(state).not.toHaveProperty('streak')
        expect(state).not.toHaveProperty('workspaceLevels')

        svc.updateField('eventFileOffsets', { 'my-project': 99 })
        svc.flush()
        const written = JSON.parse(String(mockFs.writeFileSync.mock.calls.at(-1)?.[1])) as Record<string, unknown>
        expect(written).not.toHaveProperty('velocity')
        expect(written).not.toHaveProperty('streak')
        expect(written).not.toHaveProperty('workspaceLevels')
        expect(written).toMatchObject({
          version: 1,
          historyChecksums: { 'my-project': 'abc' },
          lastKnownHistoryEntries: { 'my-project': [{ shippedDate: '2026-03-10', name: 'f', contentHash: 'h' }] },
          eventFileOffsets: { 'my-project': 99 },
          unacknowledgedAttentionEvents: { 'my-project': 2 },
        })
      })

      it('still loads with its maps intact when the legacy sparkline has the wrong length', () => {
        mockFs.readFileSync = vi.fn().mockReturnValue(
          JSON.stringify(legacyFile({ current: 3, sparkline: defaultSparkline().slice(1), trend: 'up' })),
        )
        const state = svc.load()
        expect(state.historyChecksums).toEqual({ 'my-project': 'abc' })
        expect(state.unacknowledgedAttentionEvents).toEqual({ 'my-project': 2 })
      })

      it('falls back to defaults when a surviving map is malformed', () => {
        mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify({ ...legacyFile(), historyChecksums: 'oops' }))
        const state = svc.load()
        expect(state.historyChecksums).toEqual({})
        expect(state.unacknowledgedAttentionEvents).toEqual({})
      })
    })
  })

  describe('updateField', () => {
    it('updates a field and schedules debounced save', () => {
      svc.load()
      svc.updateField('historyChecksums', { 'my-project': 'abc123' })
      const cache = svc.getCache()
      expect(cache.historyChecksums['my-project']).toBe('abc123')
    })
  })

  describe('unacknowledgedCount (Sec M5)', () => {
    function loadWith(counts: Record<string, number>): void {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      mockFs.readFileSync = vi.fn().mockReturnValue(
        JSON.stringify({
          version: 1,
          lastUpdated: new Date().toISOString(),
          historyChecksums: {},
          lastKnownHistoryEntries: {},
          eventFileOffsets: {},
          unacknowledgedAttentionEvents: counts,
          lastOsNotificationTimestamp: null,
        }),
      )
      svc.load()
    }

    it('returns the stored number for an own entry', () => {
      loadWith({ 'ws-a': 3 })
      expect(svc.unacknowledgedCount('ws-a')).toBe(3)
    })

    it('returns 0 for a missing id', () => {
      loadWith({})
      expect(svc.unacknowledgedCount('nope')).toBe(0)
    })

    it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('returns the default 0 for the inherited name %s', (id) => {
      loadWith({})
      expect(svc.unacknowledgedCount(id)).toBe(0)
    })

    it('counts an own `constructor` entry like any other id', () => {
      loadWith({ constructor: 2 })
      expect(svc.unacknowledgedCount('constructor')).toBe(2)
    })

    it('a `constructor` attention increment leaves numbers in state.json', () => {
      loadWith({})
      const next = svc.unacknowledgedCount('constructor') + 1
      svc.updateField('unacknowledgedAttentionEvents', { ...svc.getCache().unacknowledgedAttentionEvents, constructor: next })
      svc.flush()
      const written = JSON.parse(String(mockFs.writeFileSync.mock.calls.at(-1)?.[1])) as { unacknowledgedAttentionEvents: Record<string, unknown> }
      expect(written.unacknowledgedAttentionEvents.constructor).toBe(1)
      expect(Object.values(written.unacknowledgedAttentionEvents).every((v) => typeof v === 'number')).toBe(true)
    })
  })

  describe('reconcile', () => {
    it('returns slugs whose checksums differ from cached', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(true)
      const validState = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        historyChecksums: { 'workspace-a': 'hash1', 'workspace-b': 'hash2' },
        lastKnownHistoryEntries: {},
        eventFileOffsets: {},
        unacknowledgedAttentionEvents: {},
        lastOsNotificationTimestamp: null,
      }
      mockFs.readFileSync = vi.fn().mockReturnValue(JSON.stringify(validState))
      svc.load()
      // workspace-a hash changed, workspace-b same
      const stale = svc.reconcile({ 'workspace-a': 'newhash', 'workspace-b': 'hash2' })
      expect(stale).toContain('workspace-a')
      expect(stale).not.toContain('workspace-b')
    })

    it('treats `constructor` and `__proto__` as ordinary ids with nothing cached (Sec M5)', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(false)
      svc.load()
      const stale = svc.reconcile({ constructor: 'abc', __proto__: 'def' } as Record<string, string>)
      expect(stale).toContain('constructor')
    })

    it('returns all slugs when cache is empty', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(false)
      svc.load()
      const stale = svc.reconcile({ 'ws-1': 'abc', 'ws-2': 'def' })
      expect(stale).toContain('ws-1')
      expect(stale).toContain('ws-2')
    })
  })

  describe('flush', () => {
    it('writes under the active profile home (#0038)', () => {
      useProfile('/home/test', 'dev')
      svc.load()
      svc.flush()
      expect(mockFs.writeFileSync).toHaveBeenCalledWith(
        expect.stringMatching(/^\/home\/test\/\.corner-office\/profiles\/dev\/.*\.tmp$/),
        expect.any(String),
        expect.anything()
      )
    })

    it('writes to disk immediately', () => {
      mockFs.existsSync = vi.fn().mockReturnValue(false)
      svc.load()
      svc.flush()
      expect(mockFs.writeFileSync).toHaveBeenCalledWith(
        expect.stringContaining('.tmp'),
        expect.any(String),
        expect.objectContaining({ mode: 0o600 })
      )
    })
  })
})
