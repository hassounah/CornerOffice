import React, { useCallback, useEffect, useState } from 'react'
import { MINIMUM_PLUGIN_VERSION } from '@main/types/channels'
import type { PluginStatus as PluginStatusType } from '@main/types/channels'
import { unwrapIpc } from '../../utils/ipc'
import { isFoundOnHost } from '../../utils/host-availability'
import { AGENT_DESCRIPTORS, LEGACY_AGENT_ID } from '@main/agents/descriptors'
import type { AgentDescriptor } from '@main/agents/types'
import { CopyCommand } from '../sandbox/CopyCommand'

const COPY_BUTTON_CLASS =
  'ml-1 px-2 py-0.5 rounded-md text-xs font-medium bg-stone-800/60 border border-stone-700/40 text-co-text-secondary hover:text-co-text-primary transition-colors'

const NOT_INSTALLED: PluginStatusType = { installed: false, meetsMinimumVersion: false, eventsEnabled: false }

type BadgeStyle = { wrapper: string; dot: string; label: string }

const PLUGIN_BADGE_STYLES: Record<'green' | 'yellow' | 'gray', BadgeStyle> = {
  green: {
    wrapper: 'bg-green-900/40 text-green-300',
    dot: 'bg-green-400',
    label: 'Installed',
  },
  yellow: {
    wrapper: 'bg-amber-900/40 text-amber-300',
    dot: 'bg-amber-400',
    label: 'Update required',
  },
  gray: {
    wrapper: 'bg-stone-800/60 text-stone-400',
    dot: 'bg-stone-500',
    label: 'Not installed',
  },
}

/** Neutral, not a warning: nothing is wrong, the plugin does not exist yet. */
const UNPUBLISHED_BADGE_STYLE: BadgeStyle = {
  wrapper: 'bg-stone-800/60 text-stone-300',
  dot: 'bg-stone-500',
  label: 'Not available yet',
}

const EVENTS_BADGE_STYLES: Record<'green' | 'orange', BadgeStyle> = {
  green: {
    wrapper: 'bg-green-900/40 text-green-300',
    dot: 'bg-green-400',
    label: 'Active',
  },
  orange: {
    wrapper: 'bg-orange-900/40 text-orange-300',
    dot: 'bg-orange-400',
    label: 'Hooks not installed',
  },
}

function pluginBadgeVariant(status: PluginStatusType): 'green' | 'yellow' | 'gray' {
  if (!status.installed) return 'gray'
  if (!status.meetsMinimumVersion) return 'yellow'
  return 'green'
}

function eventsBadgeVariant(status: PluginStatusType): 'green' | 'orange' {
  return status.eventsEnabled ? 'green' : 'orange'
}

type HostAvailability = Record<string, string>

interface LoadedStatuses {
  statuses: Record<string, PluginStatusType>
  /** `null` when the PATH check failed: then no other agent's row is shown. */
  availability: HostAvailability | null
}

async function loadStatuses(): Promise<LoadedStatuses> {
  const statuses = unwrapIpc(await window.cornerOffice.plugin.getStatus())
  try {
    return { statuses, availability: unwrapIpc(await window.cornerOffice.agents.getHostAvailability()) }
  } catch {
    return { statuses, availability: null }
  }
}

/** One row for an agent other than Claude: shown only when the agent is found on the host, because the plugin is only useful then. */
export function AgentPluginRow({ descriptor, status }: { descriptor: AgentDescriptor; status: PluginStatusType }): React.ReactElement {
  const headingId = `plugin-row-${descriptor.id}`
  const note = descriptor.plugin?.note
  const installGroups = descriptor.plugin?.installGroups
  // An agent with no published plugin has nothing to install: "Not installed" would promise a remedy that does not exist.
  const unpublished = !status.installed && descriptor.plugin?.installCommands.length === 0 && !installGroups
  const styles = unpublished ? UNPUBLISHED_BADGE_STYLE : PLUGIN_BADGE_STYLES[pluginBadgeVariant(status)]
  return (
    <div className="mb-4" role="group" aria-labelledby={headingId} data-testid={`plugin-row-${descriptor.id}`}>
      <h4 id={headingId} className="text-sm font-semibold text-co-text-secondary mb-1">
        {descriptor.displayName} plugin
      </h4>
      <span
        className={`inline-flex items-center gap-1.5 text-sm font-medium px-2.5 py-1 rounded-full ${styles.wrapper}`}
        aria-label={`${descriptor.displayName} plugin status: ${styles.label}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} aria-hidden="true" />
        {styles.label}
      </span>
      {status.installed && status.version && <span className="ml-3 text-sm text-co-text-muted">v{status.version}</span>}
      {note && <p className="text-sm text-co-text-muted mt-2">{note}</p>}
      {!status.installed && (
        <div className="mt-2">
          <p className="text-sm text-co-text-muted">
            No Corner Office plugin for {descriptor.displayName} found. Sessions work, but activity tracking{note ? ' is' : ' and idle alerts are'} off for{' '}
            {descriptor.displayName}.
          </p>
          {descriptor.plugin && <p className="text-sm text-co-text-muted mt-1">{descriptor.plugin.nextStep}</p>}
          {installGroups
            ? installGroups.map((group) => {
                const text = group.commands.join('\n')
                return (
                  <div key={group.label} className="mt-2">
                    <p className="text-sm text-co-text-secondary">{group.label}</p>
                    <pre
                      aria-label={group.label}
                      className="block font-mono text-sm text-amber-300 bg-black/30 rounded px-2 py-1.5 mt-1 whitespace-pre-wrap"
                    >
                      {text}
                    </pre>
                    <CopyCommand command={text} label={`${group.label} commands`} showCommand={false} buttonClass={COPY_BUTTON_CLASS} />
                  </div>
                )
              })
            : descriptor.plugin?.installCommands.map((command) => (
                <code key={command} className="block font-mono text-sm text-amber-300 bg-black/30 rounded px-2 py-1.5 mt-1.5">
                  {command}
                </code>
              ))}
        </div>
      )}
    </div>
  )
}

/**
 * Displays the Corner Office Claude Code plugin installation status.
 * Shows a badge with install guidance and a Refresh button.
 */
export function PluginStatus(): React.ReactElement {
  const [status, setStatus] = useState<PluginStatusType | null>(null)
  const [others, setOthers] = useState<LoadedStatuses | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [hooksLoading, setHooksLoading] = useState(false)
  const [hooksError, setHooksError] = useState<string | null>(null)

  const fetchStatus = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const loaded = await loadStatuses()
      setStatus(loaded.statuses[LEGACY_AGENT_ID] ?? null)
      setOthers(loaded)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  // Initial load: state is only set from promise callbacks, and only while mounted.
  useEffect(() => {
    let active = true
    loadStatuses()
      .then((loaded) => {
        if (!active) return
        setStatus(loaded.statuses[LEGACY_AGENT_ID] ?? null)
        setOthers(loaded)
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const handleInstallHooks = useCallback(async () => {
    setHooksLoading(true)
    setHooksError(null)
    try {
      const response = await window.cornerOffice.plugin.installHooks()
      unwrapIpc(response)
      await fetchStatus()
    } catch (e) {
      setHooksError(e instanceof Error ? e.message : String(e))
    } finally {
      setHooksLoading(false)
    }
  }, [fetchStatus])

  const handleUninstallHooks = useCallback(async () => {
    setHooksLoading(true)
    setHooksError(null)
    try {
      const response = await window.cornerOffice.plugin.uninstallHooks()
      unwrapIpc(response)
      await fetchStatus()
    } catch (e) {
      setHooksError(e instanceof Error ? e.message : String(e))
    } finally {
      setHooksLoading(false)
    }
  }, [fetchStatus])

  const pluginVariant = status ? pluginBadgeVariant(status) : 'gray'
  const pluginStyles = PLUGIN_BADGE_STYLES[pluginVariant]

  const showHooksSection = status?.installed && status.meetsMinimumVersion

  const otherAgentRows = loading
    ? []
    : AGENT_DESCRIPTORS.filter((d) => d.id !== LEGACY_AGENT_ID && d.plugin !== null && isFoundOnHost(others?.availability?.[d.id]))

  return (
    <section aria-labelledby="plugin-status-heading">
      <h3 id="plugin-status-heading" className="text-base font-semibold text-co-text-primary mb-1">
        Claude Code Plugin
      </h3>
      <p className="text-sm text-co-text-muted mb-4 max-w-lg">
        Corner Office requires the{' '}
        <code className="font-mono text-co-text-secondary">corner-office</code> plugin to receive
        real-time events from Claude Code sessions.
      </p>

      {/* Status badge */}
      <div className="flex items-center gap-3 mb-4">
        {loading ? (
          <span className="text-sm text-co-text-muted">Checking…</span>
        ) : error ? (
          <span className="text-sm text-red-400" role="alert">{error}</span>
        ) : status ? (
          <span
            className={`inline-flex items-center gap-1.5 text-sm font-medium px-2.5 py-1 rounded-full ${pluginStyles.wrapper}`}
            aria-label={`Plugin status: ${pluginStyles.label}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${pluginStyles.dot}`} aria-hidden="true" />
            {pluginStyles.label}
          </span>
        ) : null}

        {status?.installed && status.version && (
          <span className="text-sm text-co-text-muted">v{status.version}</span>
        )}
      </div>

      {/* Version mismatch message */}
      {status?.installed && !status.meetsMinimumVersion && status.version && (
        <p className="text-sm text-amber-400/80 mb-4">
          Version {status.version} installed. Version {MINIMUM_PLUGIN_VERSION} required.
        </p>
      )}

      {/* Onboarding / install instructions */}
      {!status?.installed && !loading && (
        <div className="mb-4 rounded-md bg-stone-900/60 border border-stone-700/40 p-3">
          <p className="text-sm text-co-text-muted mb-2">Install via the Claude Code CLI:</p>
          <code className="block font-mono text-sm text-amber-300 bg-black/30 rounded px-2 py-1.5 mb-1.5">
            claude plugin marketplace add hassounah/amerh
          </code>
          <code className="block font-mono text-sm text-amber-300 bg-black/30 rounded px-2 py-1.5">
            claude plugin install corner-office@amerh
          </code>
        </div>
      )}

      {/* Event hooks section — only shown when plugin installed and meets minimum version */}
      {showHooksSection && status && (
        <div className="mb-4" role="group" aria-labelledby="event-hooks-heading">
          <h4 id="event-hooks-heading" className="text-sm font-semibold text-co-text-secondary mb-1">
            Event Hooks
          </h4>
          <p className="text-sm text-co-text-muted mb-2">
            {status.eventsEnabled
              ? 'Real-time activity from Claude Code sessions is active.'
              : 'Enable event hooks to receive real-time activity from Claude Code sessions.'}
          </p>

          {/* Events status badge */}
          <div className="flex items-center gap-3 mb-2">
            {(() => {
              const eventsVariant = eventsBadgeVariant(status)
              const eventsStyles = EVENTS_BADGE_STYLES[eventsVariant]
              return (
                <span
                  className={`inline-flex items-center gap-1.5 text-sm font-medium px-2.5 py-1 rounded-full ${eventsStyles.wrapper}`}
                  aria-label={`Events status: ${eventsStyles.label}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${eventsStyles.dot}`} aria-hidden="true" />
                  {eventsStyles.label}
                </span>
              )
            })()}
          </div>

          <div className="flex items-center gap-2">
            {status.eventsEnabled ? (
              <button
                type="button"
                onClick={() => void handleUninstallHooks()}
                disabled={hooksLoading}
                aria-busy={hooksLoading}
                aria-label="Uninstall event hooks"
                className="px-3 py-1.5 rounded-md text-sm font-medium bg-stone-800/60 border border-stone-700/40 text-co-text-secondary hover:text-co-text-primary disabled:opacity-50 transition-colors"
              >
                {hooksLoading ? 'Uninstalling…' : 'Uninstall Hooks'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleInstallHooks()}
                disabled={hooksLoading}
                aria-busy={hooksLoading}
                aria-label="Install event hooks"
                className="px-3 py-1.5 rounded-md text-sm font-medium bg-stone-800/60 border border-stone-700/40 text-co-text-secondary hover:text-co-text-primary disabled:opacity-50 transition-colors"
              >
                {hooksLoading ? 'Installing…' : 'Install Hooks'}
              </button>
            )}
          </div>
          {hooksError && (
            <p className="text-sm text-red-400 mt-2" role="alert">{hooksError}</p>
          )}
        </div>
      )}

      {/* Other agents' plugins: a row only for an agent that has a plugin and is found on this machine. */}
      {otherAgentRows.map((descriptor) => (
        <AgentPluginRow key={descriptor.id} descriptor={descriptor} status={others?.statuses[descriptor.id] ?? NOT_INSTALLED} />
      ))}

      {/* Refresh button */}
      <button
        type="button"
        onClick={() => void fetchStatus()}
        disabled={loading}
        aria-busy={loading}
        className="px-3 py-1.5 rounded-md text-sm font-medium bg-stone-800/60 border border-stone-700/40 text-co-text-secondary hover:text-co-text-primary disabled:opacity-50 transition-colors"
      >
        {loading ? 'Checking…' : 'Refresh'}
      </button>
    </section>
  )
}
