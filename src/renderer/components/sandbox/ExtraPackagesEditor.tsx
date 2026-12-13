import React, { useEffect, useId, useRef, useState } from 'react'
import type { PackageSuggestion } from '@main/types/sandbox'
import { useRelativeTime } from '../../hooks/useRelativeTime'
import { useSandboxStore } from '../../stores/sandbox-store'
import { MAX_EXTRA_PACKAGES, checkPackageDraft, isPrivilegeToolPackage } from '../../utils/extra-packages'
import type { DraftProblem } from '../../utils/extra-packages'
import { DisabledReason } from '../shared/DisabledReason'

// ---------------------------------------------------------------------------
// ExtraPackagesEditor — the chip list over `sandbox.extraPackages` (#0041,
// TRD §3.6), modelled on AllowlistEditor. Skin-agnostic logic: `skin` picks
// the chrome only. Controlled: the caller owns `entries` and receives
// `onAdd`/`onRemove`, which resolve false when the save failed; `onAdd` only
// ever gets a name the main process found in the Wolfi index (an exact match
// or a picked suggestion). Reads the package-index slices of the sandbox store.
//
// Enter looks the name up in main. Nothing is added while the lookup runs, and
// a response for an older draft is dropped (request counter). With no cached
// package list and no network the add is refused (D5).
// ---------------------------------------------------------------------------

export interface ExtraPackagesEditorProps {
  entries: readonly string[]
  /** Resolves true once saved, false when the save failed. */
  onAdd: (name: string) => Promise<boolean>
  /** Resolves true once saved, false when the save failed. */
  onRemove: (name: string) => Promise<boolean>
  skin?: 'office' | 'realm'
}

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#c9a84c]'

const REALM_INPUT_STYLE: React.CSSProperties = {
  background: 'rgba(10,6,2,0.6)',
  border: '1px solid rgba(201,168,76,0.4)',
  color: '#e8dcc8',
  fontFamily: 'serif',
}
const REALM_INPUT_INVALID_STYLE: React.CSSProperties = { ...REALM_INPUT_STYLE, border: '1px solid #e05c5c' }
const REALM_CHIP_STYLE: React.CSSProperties = {
  background: 'rgba(30,20,10,0.6)',
  border: '1px solid rgba(201,168,76,0.3)',
  color: '#e8dcc8',
  fontFamily: 'serif',
}
const REALM_BUTTON_STYLE: React.CSSProperties = {
  background: 'rgba(201,168,76,0.15)',
  border: '1px solid #c9a84c',
  color: '#c9a84c',
  borderRadius: 3,
  padding: '4px 12px',
  fontFamily: 'serif',
}

const OFFICE_BUTTON_CLASS =
  'px-3 py-1.5 rounded bg-co-bg-tertiary border border-white/[0.04] text-sm text-co-text-secondary hover:text-co-text-primary transition-colors'

const PROBLEM_COPY: Record<Exclude<DraftProblem, null>, string> = {
  syntax: 'Not a valid package name: lowercase letters, digits and + . _ - only.',
  duplicate: 'Already in the list.',
  full: `The list is full (${MAX_EXTRA_PACKAGES} packages).`,
}

const HELPER_COPY = 'Wolfi (apk) package names, installed into the image when it is built.'
const DOWNLOADING_COPY = 'Downloading the Wolfi package list (about 7 MB)…'
const LOOKING_UP_COPY = 'Looking up…'

type Unavailable = 'fetch-failed' | 'bad-index' | 'unsupported-arch' | 'unreachable'

const UNAVAILABLE_COPY: Record<Unavailable, string> = {
  'fetch-failed':
    "Couldn't download the Wolfi package list, so the name can't be checked and wasn't added. Building the image needs the same server, so check your connection and try again.",
  'bad-index':
    "The Wolfi package list was downloaded but couldn't be read, so the name wasn't added. Try Refresh package list later; if it keeps failing, please report it.",
  'unsupported-arch': "Package lookup isn't available on this computer's architecture, so packages can't be added from the app.",
  unreachable: "Package lookup isn't available right now, so the name wasn't added. Try again in a moment.",
}

const addedCopy = (name: string): string => `Added ${name}. Rebuild the image (Image section above) to install it.`
const removedCopy = (name: string): string => `Removed ${name}. Rebuild the image (Image section above) to apply the change.`
const saveFailedCopy = (name: string): string => `Couldn't save the change to ${name}. Try again.`

interface SuggestionState {
  query: string
  items: PackageSuggestion[]
}

export function ExtraPackagesEditor({ entries, onAdd, onRemove, skin = 'office' }: ExtraPackagesEditorProps): React.ReactElement {
  const lookupPackage = useSandboxStore((s) => s.lookupPackage)
  const refreshPackageIndex = useSandboxStore((s) => s.refreshPackageIndex)
  const packageIndex = useSandboxStore((s) => s.packageIndex)

  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [suggestions, setSuggestions] = useState<SuggestionState | null>(null)
  const [unavailable, setUnavailable] = useState<Unavailable | null>(null)
  const [pickProblem, setPickProblem] = useState<Exclude<DraftProblem, null> | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [refreshedCount, setRefreshedCount] = useState<number | null>(null)
  // The result of the last save: a rebuild reminder on success, the failed name otherwise.
  const [saveNote, setSaveNote] = useState<{ ok: boolean; text: string } | null>(null)
  const requestRef = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  // The latest entries, for rechecking after an await: the list may have changed during the lookup.
  const entriesRef = useRef(entries)
  useEffect(() => {
    entriesRef.current = entries
  }, [entries])

  const errorId = useId()
  const isRealm = skin === 'realm'
  const age = useRelativeTime(packageIndex?.fetchedAt ?? null)

  const { normalized, problem } = checkPackageDraft(draft, entries)
  const hasInput = normalized !== ''
  const invalid = problem !== null
  const addBlockedReason = !hasInput ? 'Type a package name first.' : problem ? PROBLEM_COPY[problem] : pending ? LOOKING_UP_COPY : null
  const privilegeNames = entries.filter(isPrivilegeToolPackage)
  const hasList = packageIndex?.fetchedAt != null
  // `null` means the info has not arrived yet: unknown, not "no cache".
  const knownNoList = packageIndex !== null && packageIndex.fetchedAt === null

  function clearResults(): void {
    setSuggestions(null)
    setUnavailable(null)
    setPickProblem(null)
  }

  function handleChange(value: string): void {
    requestRef.current += 1 // drop any lookup still in flight for the old draft
    setPending(false)
    setDraft(value)
    clearResults()
    setSaveNote(null)
  }

  async function commit(): Promise<void> {
    if (!hasInput || invalid || pending) return
    const request = ++requestRef.current
    clearResults()
    setPending(true)
    try {
      const result = await lookupPackage(normalized)
      if (request !== requestRef.current) return
      if (result.status === 'found') {
        const recheck = checkPackageDraft(result.name, entriesRef.current)
        if (recheck.problem === 'duplicate' || recheck.problem === 'full') {
          setPickProblem(recheck.problem)
        } else {
          await save(result.name, 'add')
        }
      } else if (result.status === 'suggestions') {
        setSuggestions({ query: draft.trim(), items: result.suggestions })
      } else {
        setUnavailable(result.reason)
      }
    } catch {
      if (request === requestRef.current) setUnavailable('unreachable')
    } finally {
      if (request === requestRef.current) setPending(false)
    }
  }

  /** Saves one change; the draft is cleared only once an add is saved, so a failed save loses nothing. */
  async function save(name: string, kind: 'add' | 'remove'): Promise<void> {
    setSaveNote(null)
    const ok = await (kind === 'add' ? onAdd(name) : onRemove(name))
    if (!ok) {
      setSaveNote({ ok: false, text: saveFailedCopy(name) })
      return
    }
    if (kind === 'add') setDraft('')
    setSaveNote({ ok: true, text: kind === 'add' ? addedCopy(name) : removedCopy(name) })
  }

  async function pick(name: string): Promise<void> {
    const check = checkPackageDraft(name, entriesRef.current)
    if (check.problem === 'duplicate' || check.problem === 'full') {
      setPickProblem(check.problem)
      return
    }
    requestRef.current += 1
    clearResults()
    inputRef.current?.focus() // the clicked suggestion unmounts; keep focus in the editor
    await save(name, 'add')
  }

  async function remove(name: string): Promise<void> {
    inputRef.current?.focus() // the clicked chip unmounts
    await save(name, 'remove')
  }

  async function refresh(): Promise<void> {
    if (refreshing) return
    setRefreshing(true)
    setRefreshFailed(false)
    setRefreshedCount(null)
    try {
      const result = await refreshPackageIndex()
      if (result.ok) setRefreshedCount(result.packageCount)
      else setRefreshFailed(true)
    } catch {
      setRefreshFailed(true)
    } finally {
      setRefreshing(false)
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter') {
      e.preventDefault()
      void commit()
    }
  }

  const mutedProps = (): { className?: string; style?: React.CSSProperties } =>
    isRealm ? { style: { color: '#a8916a', fontSize: 12, marginTop: 6, fontFamily: 'serif' } } : { className: 'text-xs text-co-text-muted mt-1.5' }
  const errorProps = (): { className?: string; style?: React.CSSProperties } =>
    isRealm ? { style: { color: '#e05c5c', fontSize: 12, marginTop: 4, fontFamily: 'serif' } } : { className: 'text-xs text-red-400 mt-1' }
  const warnProps = (): { className?: string; style?: React.CSSProperties } =>
    isRealm ? { style: { color: '#e0b45c', fontSize: 12, marginTop: 6, fontFamily: 'serif' } } : { className: 'text-xs text-amber-400 mt-1.5' }

  const buttonStyle = (blocked: boolean): React.CSSProperties | undefined =>
    isRealm ? { ...REALM_BUTTON_STYLE, cursor: blocked ? 'not-allowed' : 'pointer', opacity: blocked ? 0.5 : 1 } : undefined
  const buttonClass = (blocked: boolean): string => (isRealm ? FOCUS : `${FOCUS} ${OFFICE_BUTTON_CLASS} ${blocked ? 'opacity-50 cursor-not-allowed' : ''}`)

  const pendingText = pending ? (knownNoList ? DOWNLOADING_COPY : LOOKING_UP_COPY) : ''
  const sortedEntries = [...entries].sort()

  return (
    <div>
      <p {...mutedProps()}>{HELPER_COPY}</p>

      {sortedEntries.length > 0 && (
        <ul
          aria-label="Extra packages"
          className={isRealm ? undefined : 'flex flex-wrap gap-1.5 mb-3 list-none p-0'}
          style={isRealm ? { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, listStyle: 'none', padding: 0 } : undefined}
        >
          {sortedEntries.map((entry) => (
            <li
              key={entry}
              className={isRealm ? undefined : 'inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-co-bg-tertiary border border-white/[0.04] text-co-text-secondary'}
              style={isRealm ? { ...REALM_CHIP_STYLE, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, padding: '2px 8px', borderRadius: 999 } : undefined}
            >
              {entry}
              <button
                type="button"
                aria-label={`Remove ${entry}`}
                onClick={() => void remove(entry)}
                className={isRealm ? FOCUS : `${FOCUS} text-co-text-muted hover:text-co-text-secondary transition-colors`}
                style={isRealm ? { color: '#c9a84c', background: 'transparent', border: 'none', cursor: 'pointer' } : undefined}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className={isRealm ? undefined : 'flex gap-2 max-w-sm'} style={isRealm ? { display: 'flex', gap: 8, maxWidth: 384 } : undefined}>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="e.g. postgresql-16-client"
          aria-label="Add a system package"
          aria-invalid={invalid ? 'true' : 'false'}
          aria-describedby={invalid ? errorId : undefined}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={isRealm ? FOCUS : [
            'flex-1 px-3 py-1.5 rounded bg-co-bg-tertiary border text-sm text-co-text-primary',
            'focus:outline-none focus:border-co-accent placeholder:text-co-text-muted',
            invalid ? 'border-red-500' : 'border-white/[0.04]',
          ].join(' ')}
          style={isRealm ? (invalid ? REALM_INPUT_INVALID_STYLE : REALM_INPUT_STYLE) : undefined}
        />
        <DisabledReason reason={addBlockedReason} skin={skin}>
          {(props) => (
            <button
              type="button"
              onClick={() => void commit()}
              className={buttonClass(addBlockedReason !== null)}
              style={buttonStyle(addBlockedReason !== null)}
              {...props}
            >
              Add
            </button>
          )}
        </DisabledReason>
      </div>

      {problem && (
        <p id={errorId} role="alert" {...errorProps()}>
          {PROBLEM_COPY[problem]}
        </p>
      )}

      <p aria-live="polite" {...mutedProps()}>
        {pendingText}
      </p>

      {unavailable && (
        <p role="alert" {...errorProps()}>
          {UNAVAILABLE_COPY[unavailable]}
        </p>
      )}

      {/* Always mounted so screen readers announce the results when they appear. */}
      <div role="status" aria-label="Package lookup">
      {suggestions && suggestions.items.length > 0 && (
        <div>
          <p {...mutedProps()}>{`No package named "${suggestions.query}". Did you mean:`}</p>
          <div
            className={isRealm ? undefined : 'flex flex-wrap gap-1.5 mt-1.5'}
            style={isRealm ? { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } : undefined}
          >
            {suggestions.items.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => void pick(s.name)}
                className={isRealm ? FOCUS : `${FOCUS} ${OFFICE_BUTTON_CLASS} text-xs`}
                style={isRealm ? { ...REALM_BUTTON_STYLE, fontSize: 12, cursor: 'pointer' } : undefined}
              >
                {s.name}
                {s.command !== null && (
                  <>
                    {' '}
                    <span style={{ opacity: 0.7 }}>{`provides ${s.command}`}</span>
                  </>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {suggestions && suggestions.items.length === 0 && (
        <p {...mutedProps()}>{`No Wolfi package named "${suggestions.query}". Check the spelling, or refresh the package list.`}</p>
      )}

      {pickProblem && <p {...errorProps()}>{PROBLEM_COPY[pickProblem]}</p>}
      {saveNote && <p {...(saveNote.ok ? mutedProps() : errorProps())}>{saveNote.text}</p>}
      </div>

      {/* Always mounted: the warning is the only guard behind allowing privilege tools, so it must be announced. */}
      <div role="status" aria-label="Package warnings">
        {privilegeNames.length > 0 && (
          <p {...warnProps()}>
            {`${privilegeNames.join(', ')} won't work in the sandbox: setuid bits are removed and the container gets no extra privileges. Add the specific tools you need (for example postgresql-16-client) instead.`}
          </p>
        )}
      </div>

      <div
        className={isRealm ? undefined : 'flex items-center gap-3 mt-3'}
        style={isRealm ? { display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 } : undefined}
      >
        <span
          className={isRealm ? undefined : 'text-xs text-co-text-muted'}
          style={isRealm ? { color: '#a8916a', fontSize: 12, fontFamily: 'serif' } : undefined}
        >
          {hasList ? `Package list updated ${age}` : knownNoList ? 'Package list not downloaded yet' : ''}
        </span>
        <DisabledReason reason={refreshing ? 'Refreshing…' : null} skin={skin}>
          {(props) => (
            <button
              type="button"
              onClick={() => void refresh()}
              className={buttonClass(refreshing)}
              style={buttonStyle(refreshing)}
              {...props}
            >
              Refresh package list
            </button>
          )}
        </DisabledReason>
      </div>
      <p aria-live="polite" {...mutedProps()}>
        {refreshing
          ? 'Refreshing the package list…'
          : refreshedCount !== null
            ? `Package list refreshed (${refreshedCount.toLocaleString('en-US')} packages).`
            : ''}
      </p>
      {refreshFailed && (
        <p role="alert" {...errorProps()}>
          {hasList ? "Couldn't refresh the package list. The previous list is still used." : "Couldn't refresh the package list. Try again later."}
        </p>
      )}
    </div>
  )
}
