import React from 'react'
import { useLocation } from 'react-router'
import { useSettingsStore } from '../../stores/settings-store'
import { guardAction } from '../../hooks/useUnsavedGuard'

// ---------------------------------------------------------------------------
// TopBar — minimal, transparent, no visual weight
// ---------------------------------------------------------------------------

export function TopBar(): React.ReactElement {
  const location = useLocation()
  const isDashboard = location.pathname === '/'

  const companyName = useSettingsStore((s) => s.config?.companyName ?? '')
  const currentRealm = useSettingsStore((s) => s.config?.realm)

  return (
    <header
      className="flex items-center justify-between px-5 h-12 shrink-0 border-b border-white/[0.04]"
      role="banner"
    >
      {/* Left: breadcrumb-like context */}
      <span className="text-[13px] text-co-text-muted font-medium">
        {isDashboard ? 'Overview' : companyName || 'Corner Office'}
      </span>

      {/* Right: realm toggle */}
      <div className="flex items-center gap-4 ml-auto">
        {/* Realm toggle — guarded if a document is being edited (§17 R9) */}
        <button
          type="button"
          title="Switch to CornerRealm (medieval UI)"
          aria-label="Switch to CornerRealm (medieval UI)"
          className="flex items-center justify-center w-7 h-7 rounded text-co-text-muted hover:text-co-text-primary hover:bg-white/[0.06] transition-colors"
          onClick={() => {
            const switchRealm = () => {
              void useSettingsStore.getState().updateConfig({
                realm: { ...(currentRealm ?? { enabled: false, mapping: [], shipCelebration: 'townSquare' as const }), enabled: true },
              })
            }
            // Skin switch checks every dirty source, not just the doc viewer (§D-1).
            guardAction(switchRealm)
          }}
        >
          {/* Castle / crown icon */}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M2 13V7l2-2 2 2V5l2-2 2 2V5l2-2 2 2v6H2zm0 1h12v1H2v-1z" />
          </svg>
        </button>
      </div>
    </header>
  )
}
