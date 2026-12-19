import React from 'react'
import { useSettingsStore } from '../../stores/settings-store'
import { guardAction } from '../../hooks/useUnsavedGuard'

// ---------------------------------------------------------------------------
// RealmExitButton — one click back to the office UI, the mirror of the TopBar's realm toggle. Always visible in the
// bottom-left of the Kingdom Map; RealmShell puts it inside the map container, so it goes inert with the map while an
// overlay is open.
// ---------------------------------------------------------------------------

export function RealmExitButton(): React.ReactElement {
  const currentRealm = useSettingsStore((s) => s.config?.realm)

  const handleClick = () => {
    const leaveRealm = () => {
      void useSettingsStore.getState().updateConfig({
        realm: { ...(currentRealm ?? { enabled: true, mapping: [], shipCelebration: 'townSquare' as const }), enabled: false },
      })
    }
    // Skin switch checks every dirty source, not just the doc viewer (§D-1), same as the TopBar toggle.
    guardAction(leaveRealm)
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title="Switch to Corner Office (classic UI)"
      aria-label="Switch to Corner Office (classic UI)"
      className="absolute bottom-4 left-4 z-[5] flex items-center gap-2 py-1.5 px-3 rounded text-sm transition-opacity hover:opacity-90"
      style={{
        background: 'rgba(30, 20, 10, 0.85)',
        border: '1px solid rgba(201, 168, 76, 0.5)',
        color: '#e8d5a3',
        fontFamily: 'serif',
        textShadow: '0 1px 3px rgba(0,0,0,0.9)',
      }}
    >
      {/* Office / desk icon */}
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M2 3h12v8H2V3zm1 1v6h10V4H3zm2 8h6v1H5v-1z" />
      </svg>
      <span>Office view</span>
    </button>
  )
}
