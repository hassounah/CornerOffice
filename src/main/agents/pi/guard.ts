import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import log from 'electron-log/main'
import type { AgentConfigResult, QuarantineOutcome } from '../handler'
import type { SandboxPaths } from '../../services/sandbox-paths'
import { readRegularFileCappedSync } from '../../services/safe-fs'
import { cleanupGuard, closeGuard, guardIsOpen, openGuard, type GuardConfig, type GuardRunOptions } from '../home-guard'
import { PI_AGENT_READONLY, PI_HOME_READONLY, PI_TMP, clearPiState, piStatePaths, preparePiConfig } from './sandbox-config'

// ---------------------------------------------------------------------------
// pi/guard.ts — Pi's config for the shared guard engine (home-guard.ts; #0043 TRD §4.6).
// Pi in the sandbox can write `~/.pi` (`P`) and `~/.pi/agent` (`H`), and host Pi would load or
// run some of what it writes. After a session the guard moves such NEW entries into
// `S/pi-quarantine`. Two roots, both pinned. One agent-specific rule: `H/auth.json` may not gain
// a command or template key, or an `env` map, that host Pi would run (SEC-P2, SEC-P3).
// ---------------------------------------------------------------------------

const WALK_MAX_ENTRIES = 20_000
const WALK_MAX_DEPTH = 4
/** Pi reads `auth.json` with no cap, so a file the guard can't read whole is itself a violation (SEC-P2). */
const AUTH_READ_CAP = 1024 * 1024

const OPEN_REFUSED = "Corner Office couldn't check ~/.pi before starting, so nothing was started."
const OVERFLOW_REFUSED = "~/.pi has too many files for Corner Office to check. Remove packages you don't use from ~/.pi/agent, then Start again."

const lower = (names: readonly string[]): ReadonlySet<string> => new Set(names.map((n) => n.normalize('NFC').toLowerCase()))
const matcher = (set: ReadonlySet<string>) => (name: string): boolean => set.has(name.normalize('NFC').toLowerCase())

/**
 * `P`: the read-only entries Pi loads. `agent` is NOT in the name set: on a lost baseline the sweep starts from no names,
 * and `agent` would be moved as "new", taking the user's whole `~/.pi/agent`. A replaced `agent` is caught by the root
 * pin instead, which moves it whole.
 */
const HOME_NAMES = lower(PI_HOME_READONLY)
/** `P`'s link walk does not enter `agent` (it is walked as its own root) or the read-only entries. Exact names: they are directories. */
const HOME_WALK_SKIP: ReadonlySet<string> = new Set([...PI_HOME_READONLY, 'agent'])
/** `H`'s link walk enters only what is rw to the container and outside the list (BE-1). */
/** The list entries, plus `tmp`: the container gets its own (`S/pi-tmp`), so the host's is not the session's to change. */
const AGENT_WALK_SKIP: ReadonlySet<string> = new Set([...PI_AGENT_READONLY, PI_TMP])
/** `H`: everything host Pi loads. `sessions` is host Pi's own history (the container writes elsewhere). `trust.json` stays in (SEC-P9). */
const AGENT_NAMES = lower(PI_AGENT_READONLY.filter((name) => name !== 'sessions'))

// ── The auth.json check ─────────────────────────────────────────────────────

/** Per provider: the hash of a command or template key, and the hash of an `env` map. Hashes only, never the values. */
type AuthItem = { key?: string; env?: string; oauth?: string; proxy?: string; url?: true; badHost?: true }
type AuthRecord = Record<string, AuthItem>

/** The fields of an OAuth entry that change on every refresh. */
const TOKEN_FIELDS: ReadonlySet<string> = new Set(['access', 'refresh', 'expires'])
/** GitHub Copilot tokens carry the API host they talk to: `...;proxy-ep=host;...`. */
const PROXY_EP = /proxy-ep=([^;]+)/
/** A host with anything outside this set (whitespace included) may be read differently by Pi: always a violation. */
const BAD_HOST_CHARS = /[^a-z0-9.-]/
const TRUSTED_PROXY = /^proxy\.(?:[a-z0-9-]+\.)*githubcopilot\.com$/
const URL_LIKE = /^\s*https?:\/\//i

/** Any string, at any depth, that looks like a URL. */
function hasUrl(value: unknown): boolean {
  if (typeof value === 'string') return URL_LIKE.test(value)
  if (Array.isArray(value)) return value.some(hasUrl)
  if (isRecord(value)) return Object.values(value).some(hasUrl)
  return false
}

const sha256 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Canonical JSON: object keys sorted, so the same map always hashes the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** A key host Pi would run: a shell command (`!cmd`) or a template (`$VAR`). */
const isCommandKey = (key: string): boolean => key.startsWith('!') || key.includes('$')

/** The ids in a log line are bounded and quoted (SEC-P17). */
const logId = (id: string): string => JSON.stringify(id.slice(0, 100))

type AuthRead = { kind: 'oversized' } | { kind: 'unreadable' } | { kind: 'ok'; record: AuthRecord }

/** Reads `auth.json` the way Pi does (BOM stripped, `JSON.parse`), through a capped read that never follows a link. */
function readAuth(file: string): AuthRead {
  const read = readRegularFileCappedSync(file, AUTH_READ_CAP)
  if (read === null) return { kind: 'unreadable' }
  if (read.size > AUTH_READ_CAP) return { kind: 'oversized' }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.buf.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    return { kind: 'unreadable' }
  }
  if (!isRecord(parsed)) return { kind: 'unreadable' }
  const record: AuthRecord = Object.create(null)
  for (const [id, entry] of Object.entries(parsed)) {
    if (!isRecord(entry)) continue
    const item: AuthItem = {}
    if (entry.type === 'api_key') {
      if (typeof entry.key === 'string' && isCommandKey(entry.key)) item.key = sha256(entry.key)
      if (entry.env !== undefined) item.env = sha256(canonical(entry.env))
    } else {
      // An OAuth-style entry: everything except the tokens that refresh (endpoint fields such as `enterpriseUrl` decide where tokens go).
      const rest: Record<string, unknown> = {}
      for (const [field, value] of Object.entries(entry)) if (!TOKEN_FIELDS.has(field)) rest[field] = value
      item.oauth = sha256(canonical(rest))
      const host = typeof entry.access === 'string' ? PROXY_EP.exec(entry.access)?.[1] : undefined
      const lowerHost = host?.toLowerCase()
      if (lowerHost !== undefined) item.proxy = sha256(lowerHost)
      // A new entry may only talk to a GitHub Copilot proxy host.
      if (lowerHost !== undefined && BAD_HOST_CHARS.test(lowerHost)) item.badHost = true
      if ('enterpriseUrl' in rest || hasUrl(rest) || (lowerHost !== undefined && !TRUSTED_PROXY.test(lowerHost))) item.url = true
    }
    if (Object.keys(item).length > 0) record[id] = item
  }
  return { kind: 'ok', record }
}

/** The recorded value for one provider, or `{}` when the baseline holds none (or something that isn't a record). */
function recordedFor(base: unknown, id: string): { key?: unknown; env?: unknown; oauth?: unknown; proxy?: unknown } {
  if (!isRecord(base) || !Object.hasOwn(base, id)) return {}
  const entry = base[id]
  return isRecord(entry) ? entry : {}
}

const AUTH_CHECK = {
  root: 1,
  name: 'auth.json',
  baseline(file: string): unknown {
    const read = readAuth(file)
    if (read.kind === 'unreadable') log.warn('[pi-guard] auth-unreadable at open')
    return read.kind === 'ok' ? read.record : {}
  },
  violated(file: string, base: unknown): boolean {
    // Never follow a link: anything but a plain file (link, directory, FIFO...) is a violation (SEC-P2).
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(file)
    } catch {
      return false
    }
    if (!stat.isFile()) {
      log.warn('[pi-guard] auth-not-regular')
      return true
    }
    const read = readAuth(file)
    if (read.kind === 'oversized') {
      log.warn('[pi-guard] auth-oversized')
      return true
    }
    if (read.kind === 'unreadable') {
      // Pi parses the file the same way, so it can't load or run anything from it either.
      log.warn('[pi-guard] auth-unreadable')
      return false
    }
    let violated = false
    for (const [id, now] of Object.entries(read.record)) {
      const was = recordedFor(base, id)
      const command = (now.key !== undefined && was.key !== now.key) || (now.env !== undefined && was.env !== now.env)
      // An existing OAuth entry may refresh its tokens but not change anything else; a new one may not point anywhere.
      const oauth =
        now.oauth !== undefined &&
        (now.badHost === true || (was.oauth !== undefined ? was.oauth !== now.oauth || was.proxy !== now.proxy : now.url === true))
      if (command || oauth) {
        log.warn(`[pi-guard] ${command ? 'auth-command-key' : 'auth-oauth-endpoint'} ${logId(id)}`)
        violated = true
      }
    }
    return violated
  },
}

// ── The config ──────────────────────────────────────────────────────────────

/** Exported for the tests that pin the roots, the name sets and the walk rule. */
export function piGuardConfig(paths: SandboxPaths, slug: string): GuardConfig {
  const s = piStatePaths(paths, slug)
  return {
    slug,
    roots: [
      // `P`'s link walk enters only what is rw to the container and outside the name set; `agent` is walked as its own root.
      {
        dir: paths.piHome,
        display: '~/.pi',
        label: '~/.pi',
        inNameSet: matcher(HOME_NAMES),
        walkSkip: HOME_WALK_SKIP,
        walkMaxEntries: WALK_MAX_ENTRIES,
        walkMaxDepth: WALK_MAX_DEPTH,
      },
      // `label` is the prefix of a quarantined name and of the name shown to the user: `agent_settings.json`, `agent/settings.json`.
      // Every list entry is skipped (BE-1): ro mounts were verified at plan time, and a new list entry is moved whole.
      {
        dir: paths.piAgentDir,
        display: '~/.pi/agent',
        label: 'agent',
        inNameSet: matcher(AGENT_NAMES),
        walkSkip: AGENT_WALK_SKIP,
        walkMaxEntries: WALK_MAX_ENTRIES,
        walkMaxDepth: WALK_MAX_DEPTH,
      },
    ],
    state: { dir: s.state, baselineFile: path.basename(s.baseline), activeFile: path.basename(s.active), quarantineDir: s.quarantine },
    logTag: '[pi-guard]',
    agentName: 'Pi',
    homeName: 'Pi home',
    openRefused: OPEN_REFUSED,
    overflowRefused: OVERFLOW_REFUSED,
    pinRoots: true,
    checkFile: AUTH_CHECK,
    clearState: (keepBaseline) => clearPiState(paths, slug, keepBaseline),
  }
}

export function openPiGuard(paths: SandboxPaths, slug: string, now: number = Date.now(), opts: GuardRunOptions = {}): AgentConfigResult {
  return openGuard(piGuardConfig(paths, slug), now, opts)
}

const AUTH_FILE = 'auth.json'
const missing = (file: string): boolean => {
  try {
    fs.lstatSync(file)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** Whether the open baseline records `auth.json` as there at open. Anything unreadable counts as "no". */
function authWasThere(paths: SandboxPaths, slug: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(piStatePaths(paths, slug).baseline, 'utf8'))
    if (!isRecord(parsed) || parsed.state !== 'open' || !Array.isArray(parsed.more) || !isRecord(parsed.more[0])) return false
    const names = parsed.more[0].names
    return Array.isArray(names) && names.includes(AUTH_FILE)
  } catch {
    return false
  }
}

/** Puts an empty `auth.json` back (O_EXCL, 0600, never over an existing entry and never a directory). False when it could not. */
function recreateAuthFile(file: string, slug: string): boolean {
  try {
    const fd = fs.openSync(file, 'wx', 0o600)
    try {
      fs.writeSync(fd, '{}')
    } finally {
      fs.closeSync(fd)
    }
    return true
  } catch (err) {
    log.warn(`[pi-guard] could not recreate auth.json for ${slug}: ${String(err)}`)
    return false
  }
}

/**
 * Host Pi migrates legacy files (oauth.json, settings apiKeys) into `auth.json` when it is ABSENT. A session that deleted
 * it is answered with an empty one (O_EXCL, 0600), so nothing is migrated, and the user is told to sign in again.
 */
export function closePiGuard(paths: SandboxPaths, slug: string, now: number = Date.now(), opts: GuardRunOptions = {}): QuarantineOutcome {
  const file = path.join(paths.piAgentDir, AUTH_FILE)
  const hadAuth = authWasThere(paths, slug)
  const deleted = hadAuth && missing(file)
  const outcome = closeGuard(piGuardConfig(paths, slug), now, opts)
  if (!hadAuth || !missing(file)) return outcome
  if (!recreateAuthFile(file, slug)) return deleted ? { ...outcome, incomplete: true } : outcome
  if (!deleted) return outcome
  log.warn('[pi-guard] auth-deleted')
  return { ...outcome, authRecreated: true }
}

/** Pure: a session ended without its closing sweep, or its baseline was lost. Reconcile then runs `closePiGuard` once the container is down. */
export function piGuardIsOpen(paths: SandboxPaths, slug: string): boolean {
  return guardIsOpen(piGuardConfig(paths, slug))
}

export function cleanupPiSession(paths: SandboxPaths, slug: string, containerAbsent = true, opts: GuardRunOptions = {}): void {
  cleanupGuard(piGuardConfig(paths, slug), containerAbsent, opts)
}

/** `prepare('plan')` for Pi: the config, then the guard's open. The guard is last so its baseline includes what precreate added. */
export function preparePiSession(paths: SandboxPaths, slug: string, opts: GuardRunOptions = {}): AgentConfigResult {
  const config = preparePiConfig(paths, slug)
  if (!config.ok) return config
  const opened = openPiGuard(paths, slug, Date.now(), opts)
  if (!opened.ok) return opened
  // The open sweep may have moved `auth.json` aside (a command key left by a missed stop). The mounts need the file, so
  // put `{}` back, and open again so the baseline records it (the close then answers a later delete).
  const file = path.join(paths.piAgentDir, AUTH_FILE)
  if (!missing(file)) return opened
  if (!recreateAuthFile(file, slug)) return { ok: false, detail: OPEN_REFUSED, ...(opened.quarantine ? { quarantine: opened.quarantine } : {}) }
  const reopened = openPiGuard(paths, slug, Date.now(), opts)
  if (!reopened.ok) return reopened.quarantine || !opened.quarantine ? reopened : { ...reopened, quarantine: opened.quarantine }
  return opened
}
