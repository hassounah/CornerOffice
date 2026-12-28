import fs from 'fs'
import path from 'path'
import { parse, stringify } from 'smol-toml'
import type { AgentConfigResult, AgentReadiness } from '../handler'
import type { SandboxPaths } from '../../services/sandbox-paths'
import { MAX_FILE_SIZE, readRegularFileCappedSync } from '../../services/safe-fs'
import { coHomeDisplay } from '../../services/app-home'
import {
  couldNotCreate,
  ensureDir,
  ensureFile,
  entryState,
  findHostSocket as findSocketInHome,
  homeIsCaseInsensitive,
  homeIsRealDir,
  invalid,
  preexistingNameSetFiles,
  problemDetail,
  verifyMountSources,
  writeOwnedFile,
  type Kind,
} from '../home-mount'
import { CODEX_DESCRIPTOR } from './descriptor'

// Re-exported: `codex/guard.ts` imports it from here.
export { writeOwnedFile }

// ---------------------------------------------------------------------------
// codex/sandbox-config.ts — what Codex in the sandbox is given of `~/.codex`
// (#0037 TRD §4.9.2-§4.9.5, D7, D8, D20, D25, SH-4, SM-1, SM-8). `H` is
// `~/.codex`; `S` is the workspace's state dir, `~/.corner-office/sandbox/<slug>`.
//
// Everything here is as the app user: entries are created with O_EXCL and never
// overwritten, nothing follows a symlink, and `H` itself is never created. Fixed
// copy only: a message names a file, never its contents.
// ---------------------------------------------------------------------------

/** The sign-in file in `H`: mounted on its own when it exists (never created here). */
const AUTH_FILE = 'auth.json'
/** Mount targets in `H`, precreated empty when absent. */
const HOST_FILES = ['.env', 'AGENTS.md', 'config.toml'] as const
/** `H` entries that are mounted read-only over themselves from the host: the code, prompts and instructions Codex loads. `packages` holds the standalone Codex binaries and the daemon package. */
const HOST_READONLY_ENTRIES = ['plugins', 'skills', 'prompts', 'agents', 'packages', 'AGENTS.md'] as const

/**
 * Directories of `H` that the container gets a per-workspace copy of instead (name in `H` -> dir in `S`). The one
 * list behind the mounts, the precreate, the cleanup and the socket walk. `tmp` holds the `arg0` PATH dirs and
 * `.tmp` the curated plugin clone: both feed code the host's Codex runs.
 */
const CODEX_SHADOWS = [
  { name: 'rules', dir: 'codex-rules', readonly: true },
  { name: 'app-server-daemon', dir: 'codex-daemon', readonly: true },
  { name: 'log', dir: 'codex-log', readonly: false },
  { name: 'tmp', dir: 'codex-tmp', readonly: false },
  { name: '.tmp', dir: 'codex-dottmp', readonly: false },
  { name: 'shell_snapshots', dir: 'codex-shell-snapshots', readonly: false },
] as const

/** Directories in `H` mounted read-only or shadowed, precreated 0700 when absent. */
const HOST_DIRS = [...HOST_READONLY_ENTRIES.filter((name) => name !== 'AGENTS.md'), ...CODEX_SHADOWS.map((shadow) => shadow.name)]

const STATE_FILES = ['codex-config.toml', 'codex-env'] as const
const STATE_DIRS = [...CODEX_SHADOWS.map((shadow) => shadow.dir), 'codex-sqlite', 'codex-quarantine']

/** Top-level keys of the host `config.toml` the sandbox keeps (everything else, and every other key, is dropped). */
const CARRIED_KEYS = ['model', 'model_provider', 'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity', 'features', 'tui', 'plugins'] as const
/** The only `model_providers.<id>` sub-keys carried: no headers, tokens, query params or `auth`. */
const PROVIDER_KEYS = ['name', 'base_url', 'wire_api', 'env_key', 'request_max_retries', 'stream_max_retries', 'stream_idle_timeout_ms'] as const

/** Defense in depth behind "no forge credentials" (§4.9.4). */
const PUSH_GUARD_RULES = [
  '# Written by Corner Office. Codex in the sandbox may not publish work.',
  'prefix_rule(pattern = ["git", "push"], decision = "forbidden", justification = "Corner Office sandbox: push from your own terminal.")',
  'prefix_rule(pattern = ["gh", "pr", "create"], decision = "forbidden", justification = "Corner Office sandbox: no forge access.")',
  'prefix_rule(pattern = ["gh", "pr", "merge"], decision = "forbidden", justification = "Corner Office sandbox: no forge access.")',
  'prefix_rule(pattern = ["gh", "api"], decision = "forbidden", justification = "Corner Office sandbox: no forge access.")',
  '',
].join('\n')

/** Top-level entries of `H` the socket walk does not look into: shadowed (`app-server-daemon`, `log`) or session data. */
export const SOCKET_WALK_SKIP = new Set<string>(['sessions', 'archived_sessions', ...CODEX_SHADOWS.map((shadow) => shadow.name)])

// `fs.constants` is read inside the functions, never at import (see home-mount.ts): several suites mock `fs`.

/** The per-workspace state dir `S` and the entries Codex's sandbox gets from it. */
export function codexStatePaths(paths: SandboxPaths, slug: string) {
  const state = path.join(paths.sandboxStateRoot, slug)
  return {
    state,
    configOverlay: path.join(state, 'codex-config.toml'),
    env: path.join(state, 'codex-env'),
    rulesDir: path.join(state, 'codex-rules'),
    rulesFile: path.join(state, 'codex-rules', 'corner-office.rules'),
    daemon: path.join(state, 'codex-daemon'),
    log: path.join(state, 'codex-log'),
    sqlite: path.join(state, 'codex-sqlite'),
    quarantine: path.join(state, 'codex-quarantine'),
  }
}

/**
 * The quarantine folder as the user sees it, when it exists and holds something (Delete keeps it: the confirm says
 * so). `null` otherwise. Pure: an lstat and a listing, never a write.
 */
export function codexQuarantineFolder(paths: SandboxPaths, slug: string): string | null {
  const dir = codexStatePaths(paths, slug).quarantine
  try {
    if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length === 0) return null
  } catch {
    return null
  }
  return `${coHomeDisplay()}/sandbox/${slug}/${path.basename(dir)}`
}

/** Mount targets and shadow roots in `H`. A no-op when `H` is not a real directory: `H` itself is never created. */
export function precreateCodexHome(paths: SandboxPaths): AgentConfigResult {
  if (!homeIsRealDir(paths.codexDir)) return { ok: true }
  for (const name of HOST_FILES) {
    const result = ensureFile(path.join(paths.codexDir, name), 0o600, `~/.codex/${name}`)
    if (!result.ok) return result
  }
  for (const name of HOST_DIRS) {
    const result = ensureDir(path.join(paths.codexDir, name), 0o700, `~/.codex/${name}`)
    if (!result.ok) return result
  }
  return { ok: true }
}

/** The per-workspace state `S`: overlay and env sources, the push-guard rules, and the shadow/sqlite/quarantine dirs. */
export function precreateCodexState(paths: SandboxPaths, slug: string): AgentConfigResult {
  const s = codexStatePaths(paths, slug)
  const stateWhere = `${coHomeDisplay()}/sandbox/${slug}`
  const where = (name: string): string => `${stateWhere}/${name}`
  try {
    fs.mkdirSync(s.state, { recursive: true, mode: 0o700 })
  } catch {
    return couldNotCreate(stateWhere)
  }
  const stateState = entryState(s.state, 'dir')
  if (stateState === 'symlink' || stateState === 'wrong-type') return invalid(problemDetail(stateWhere, stateState, 'dir'))

  for (const name of STATE_FILES) {
    const result = ensureFile(path.join(s.state, name), 0o600, where(name))
    if (!result.ok) return result
  }
  for (const name of STATE_DIRS) {
    const result = ensureDir(path.join(s.state, name), 0o700, where(name))
    if (!result.ok) return result
  }
  return writeOwnedFile(s.rulesFile, PUSH_GUARD_RULES, 0o600, where('codex-rules/corner-office.rules'))
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/** Pure: the sandbox's `config.toml` from the host's parsed one. The app keys are written last, so they win. */
export function buildOverlay(host: Record<string, unknown>, workTree: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of CARRIED_KEYS) if (host[key] !== undefined) out[key] = host[key]

  if (isTable(host.model_providers)) {
    const providers: Record<string, unknown> = {}
    for (const [id, provider] of Object.entries(host.model_providers)) {
      if (!isTable(provider)) continue
      const kept: Record<string, unknown> = {}
      for (const key of PROVIDER_KEYS) if (isScalar(provider[key])) kept[key] = provider[key]
      if (Object.keys(kept).length > 0) providers[id] = kept
    }
    if (Object.keys(providers).length > 0) out.model_providers = providers
  }

  out.cli_auth_credentials_store = 'file'
  out.check_for_update_on_startup = false
  out.features = { ...(isTable(out.features) ? out.features : {}), daemon_auto_start: false }
  out.projects = { [workTree]: { trust_level: 'trusted' } }
  return out
}

type HostConfig = { ok: true; value: Record<string, unknown> } | Extract<AgentConfigResult, { ok: false }>

/** The host `config.toml`, capped at 2 MB; a missing file reads as empty. Invalid TOML blocks Codex starts only. */
function readHostConfig(paths: SandboxPaths): HostConfig {
  const file = path.join(paths.codexDir, 'config.toml')
  const read = readRegularFileCappedSync(file, MAX_FILE_SIZE)
  if (read === null) return { ok: true, value: {} }
  if (read.size > MAX_FILE_SIZE) return invalid("~/.codex/config.toml is too large to copy into the sandbox. Make it smaller, then Start again.")
  try {
    return { ok: true, value: parse(read.buf.toString('utf8')) }
  } catch {
    return invalid("~/.codex/config.toml isn't valid TOML. Fix or remove it, then Start again.")
  }
}

/** Writes `S/codex-config.toml` from the host config on every prepare. */
export function writeOverlay(paths: SandboxPaths, slug: string, workTree: string): AgentConfigResult {
  const host = readHostConfig(paths)
  if (!host.ok) return host
  const overlay = stringify(buildOverlay(host.value, workTree))
  return writeOwnedFile(codexStatePaths(paths, slug).configOverlay, overlay, 0o600, `${coHomeDisplay()}/sandbox/${slug}/codex-config.toml`)
}

/**
 * A socket inside `H` that Codex in the sandbox could use to run commands on the host (D20). A bounded lstat
 * walk: depth <= 2, <= 5,000 entries, skipping the shadowed and session directories. Returns the relative path
 * of the first socket, or `null`. Overflow is logged and not a refusal (a documented residual).
 */
export function findHostSocket(home: string): string | null {
  return findSocketInHome(home, SOCKET_WALK_SKIP, '[codex-sandbox-config]')
}

/** Refuses a host with a socket in `H` outside the shadowed directories. */
export function refuseHostSockets(paths: SandboxPaths): AgentConfigResult {
  if (!homeIsRealDir(paths.codexDir)) return { ok: true }
  const socket = findHostSocket(paths.codexDir)
  if (socket === null) return { ok: true }
  return invalid(
    `~/.codex/${socket} is a socket that Codex in the sandbox could use to run commands on your computer. Stop the program that created it, then Start again.`,
  )
}

/** `prepare('plan')` for Codex: precreate `H` and `S`, refuse sockets, write the overlay. The first problem stops it. */
export function prepareCodexConfig(paths: SandboxPaths, slug: string, workTree: string): AgentConfigResult {
  if (!homeIsRealDir(paths.codexDir)) return invalid(CODEX_DESCRIPTOR.copy.readiness['never-run'].message)
  for (const step of [
    () => precreateCodexHome(paths),
    () => verifyCodexMountSources(paths.codexDir),
    () =>
      homeIsCaseInsensitive(paths.codexDir, 'config.toml')
        ? invalid('Codex in the sandbox needs ~/.codex on a case-sensitive filesystem.')
        : ({ ok: true } as const),
    () => precreateCodexState(paths, slug),
    () => refuseHostSockets(paths),
    () => writeOverlay(paths, slug, workTree),
  ]) {
    const result = step()
    if (!result.ok) return result
  }
  return { ok: true }
}

/** Is a precreated or mounted entry of `H` a symlink or the wrong type? Missing entries are fine: precreate makes them. */
function homeEntryBroken(paths: SandboxPaths): boolean {
  const broken = (name: string, kind: Kind): boolean => {
    const state = entryState(path.join(paths.codexDir, name), kind)
    return state === 'symlink' || state === 'wrong-type'
  }
  return HOST_FILES.some((name) => broken(name, 'file')) || HOST_DIRS.some((name) => broken(name, 'dir'))
}

/** The sign-in store the host config asks for; `null` when it says nothing or can't be read. */
function authStore(paths: SandboxPaths): unknown {
  const read = readRegularFileCappedSync(path.join(paths.codexDir, 'config.toml'), MAX_FILE_SIZE)
  if (read === null || read.size > MAX_FILE_SIZE) return null
  try {
    return parse(read.buf.toString('utf8')).cli_auth_credentials_store ?? null
  } catch {
    return null
  }
}

export const GUARD_BASELINE_FILE = 'codex-guard-baseline.json'
/**
 * Written the first time a guard opens for a workspace and removed only by Delete (with the baseline). Its presence
 * with no readable baseline means the baseline was lost or damaged, which the guard must not mistake for a first run.
 */
export const GUARD_ACTIVE_FILE = 'codex-guard-active'

/**
 * What the host's Codex would load, or run, if the sandbox created it. A `.config.toml` of any other prefix, but never
 * `config.toml` itself. Matched on the NFC-normalized, lowercased name: a case-insensitive filesystem (macOS APFS) would
 * load `agents.OVERRIDE.md` too. Shared by the guard (D9) and the mounts (pre-existing matches are mounted read-only).
 * `config.json` is here for Pi on the host: its MCP adapter imports `~/.codex/config.json` (#0043 SEC-P10).
 */
export function inGuardNameSet(name: string): boolean {
  const n = name.normalize('NFC').toLowerCase()
  return n === 'agents.override.md' || n === 'hooks.json' || n === 'config.json' || n.startsWith('.env') || (n.endsWith('.config.toml') && n !== 'config.toml')
}

/**
 * Codex's mounts (TRD §4.9.2): `H` read-write, then read-only overlays, shadows and the sqlite home on top.
 *
 *  - ro: the overlay over `config.toml`, the empty `S/codex-env` over `.env`, the code/prompt entries (including
 *    `packages`), and every pre-existing name-set file (decision 15), which the container can then not modify;
 *  - ro shadows: `rules` (push guard) and `app-server-daemon` (empty, D20);
 *  - rw shadows: `log`, `tmp`, `.tmp` and `shell_snapshots`; rw: `S/codex-sqlite`, at the same path as `CODEX_SQLITE_HOME` (D25).
 *
 * Only regular files are mounted over themselves: a symlink is the guard's business, never a mount source.
 */
export function codexMounts(paths: SandboxPaths, slug: string): { source: string; target: string; readonly: boolean }[] {
  const s = codexStatePaths(paths, slug)
  const h = (name: string): string => path.join(paths.codexDir, name)
  const mounts = [
    { source: paths.codexDir, target: paths.codexDir, readonly: false },
    // The sign-in as a file mount of its own: Codex can write it in place, but the container can't replace or unlink it
    // (a link would make the host's Codex write its credentials elsewhere). Absent: no mount, readiness asks to sign in.
    ...(entryState(h(AUTH_FILE), 'file') === 'ok' ? [{ source: h(AUTH_FILE), target: h(AUTH_FILE), readonly: false }] : []),
    { source: s.configOverlay, target: h('config.toml'), readonly: true },
    { source: s.env, target: h('.env'), readonly: true },
    ...HOST_READONLY_ENTRIES.map((name) => ({ source: h(name), target: h(name), readonly: true })),
    ...CODEX_SHADOWS.map((shadow) => ({ source: path.join(s.state, shadow.dir), target: h(shadow.name), readonly: shadow.readonly })),
    { source: s.sqlite, target: s.sqlite, readonly: false },
  ]
  // Defense in depth behind prepare: never hand a symlink or wrong-type entry to a mount (assertMountSafe also refuses it).
  const verified = verifyCodexMountSources(paths.codexDir)
  if (!verified.ok) throw new Error(verified.detail)
  const taken = new Set(mounts.map((m) => m.target))
  for (const name of preexistingNameSetFiles(paths.codexDir, inGuardNameSet)) {
    if (!taken.has(h(name))) mounts.push({ source: h(name), target: h(name), readonly: true })
  }
  return mounts
}

/**
 * Fail closed: every entry mounted read-only from the host, and every pre-existing guarded file, must be the right
 * type and not a symlink (SM-1). A planted or user-made symlink would be followed by the host's Codex and could
 * not be pinned read-only by a bind mount of the link itself.
 */
function verifyCodexMountSources(home: string): AgentConfigResult {
  return verifyMountSources(
    home,
    '~/.codex',
    [
      ...HOST_READONLY_ENTRIES.map((name) => ({ name, kind: name === 'AGENTS.md' ? ('file' as const) : ('dir' as const) })),
      { name: AUTH_FILE, kind: 'file' as const },
    ],
    inGuardNameSet,
  )
}

/** Removes the workspace's Codex state, without following a link. `codex-quarantine` is kept: "nothing was deleted" must stay true. */
export function clearCodexState(paths: SandboxPaths, slug: string, keepBaseline = false): void {
  const s = codexStatePaths(paths, slug)
  const targets = [s.configOverlay, s.env, s.sqlite, ...CODEX_SHADOWS.map((shadow) => path.join(s.state, shadow.dir))]
  if (!keepBaseline) targets.push(path.join(s.state, GUARD_BASELINE_FILE), path.join(s.state, GUARD_ACTIVE_FILE))
  for (const target of targets) {
    fs.rmSync(target, { recursive: true, force: true }) // rmSync removes a symlink itself and never descends through it
  }
}

/** Pure (lstat and one capped read, no writes): can Codex start in the sandbox? Codes key `descriptor.copy.readiness`. */
export function codexReadiness(paths: SandboxPaths): AgentReadiness {
  if (!homeIsRealDir(paths.codexDir)) return { ok: false, code: 'never-run' }
  const store = authStore(paths)
  if (store !== null && store !== 'file') return { ok: false, code: 'keyring' }
  if (entryState(path.join(paths.codexDir, AUTH_FILE), 'file') !== 'ok') return { ok: false, code: 'not-signed-in' }
  if (homeEntryBroken(paths)) return { ok: false, code: 'config-invalid' }
  return { ok: true }
}
