import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { RealmConfig } from '@main/types/config'

// ---------------------------------------------------------------------------
// RealmExitButton — one click from the Realm back to the office UI
// ---------------------------------------------------------------------------

const mockUpdateConfig = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

const mockSettingsStore = vi.hoisted(() => ({
  config: null as { realm?: RealmConfig } | null,
  updateConfig: mockUpdateConfig,
}))

vi.mock('../../../renderer/stores/settings-store', () => ({
  useSettingsStore: Object.assign(
    vi.fn((selector: (s: typeof mockSettingsStore) => unknown) => selector(mockSettingsStore)),
    { getState: () => mockSettingsStore },
  ),
}))

import { RealmExitButton } from '../../../renderer/components/realm/RealmExitButton'
import { registerDirtySource, useGuardDialogStore } from '../../../renderer/stores/dirty-registry'

const LABEL = 'Switch to Corner Office (classic UI)'

describe('RealmExitButton', () => {
  beforeEach(() => {
    mockUpdateConfig.mockClear()
    mockSettingsStore.config = {
      realm: {
        enabled: true,
        mapping: [{ location: 'castle', workspaceSlug: 'api' }],
        shipCelebration: 'off',
        villagerDensity: 'high',
      } as RealmConfig,
    }
  })

  afterEach(() => {
    useGuardDialogStore.setState({ open: false, pendingAction: null, scope: undefined })
  })

  it('renders a visible, labelled button', () => {
    render(<RealmExitButton />)
    const button = screen.getByRole('button', { name: LABEL })
    expect(button).toHaveTextContent('Office view')
  })

  it('turns the realm off in one click and keeps the rest of the realm config', () => {
    render(<RealmExitButton />)
    fireEvent.click(screen.getByRole('button', { name: LABEL }))
    expect(mockUpdateConfig).toHaveBeenCalledTimes(1)
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      realm: {
        enabled: false,
        mapping: [{ location: 'castle', workspaceSlug: 'api' }],
        shipCelebration: 'off',
        villagerDensity: 'high',
      },
    })
  })

  it('still turns the realm off when the config has no realm section yet', () => {
    mockSettingsStore.config = {}
    render(<RealmExitButton />)
    fireEvent.click(screen.getByRole('button', { name: LABEL }))
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      realm: { enabled: false, mapping: [], shipCelebration: 'townSquare' },
    })
  })

  it('is blocked by any dirty source (skin switch scope is "all", like the TopBar toggle)', () => {
    const unregister = registerDirtySource({ id: 'not-docviewer', isDirty: () => true, discard: vi.fn() })
    try {
      render(<RealmExitButton />)
      fireEvent.click(screen.getByRole('button', { name: LABEL }))
      expect(mockUpdateConfig).not.toHaveBeenCalled()
      expect(useGuardDialogStore.getState().open).toBe(true)
    } finally {
      unregister()
    }
  })
})
