import fs from 'fs'
import path from 'path'
import type { AgentConfigResult, AgentMountSpec, AgentReadiness } from '../handler'
import type { SandboxPaths } from '../../services/sandbox-paths'
import { MAX_FILE_SIZE, readRegularFileCappedSync } from '../../services/safe-fs'
import { coHomeDisplay } from '../../services/app-home'
import {
  couldNotCreate,
  ensureDir,
  ensureFile,
  entryState,
  homeIsCaseInsensitive,
  homeIsRealDir,
  invalid,
  problemDetail,
  verifyMountSources,
  walkHostSockets,
  type Kind,
} from '../home-mount'
import { PI_DESCRIPTOR } from './descriptor'

// ---------------------------------------------------------------------------
// pi/sandbox-config.ts — what Pi in the sandbox is given of `~/.pi` (#0043 TRD §4.4). `P` is `~/.pi`; `H` is
// `~/.pi/agent`; `S` is the workspace's state dir, `~/.corner-office/sandbox/<slug>`; `I` is the image's own agent dir.
//
// Everything here is as the app user: entries are created with O_EXCL and never overwritten, nothing follows a
// symlink, and `P` and `H` themselves are never created. Fixed copy only: a message names a file, never its contents.
// ---------------------------------------------------------------------------

/**
 * What host Pi (or its extensions) loads as code, config or instructions. Shared by `H` and `P`, so the two lists
 * cannot drift apart: `P` doubles as a project-local `.pi` when host Pi starts in the home dir.
 */
const PI_CONFIG_AND_CODE = [
  // config and instructions
  'settings.json',
  'models.json',
  'models-store.json',
  'mcp.json',
  'mcp-auth.json',
  'keybindings.json',
  'trust.json',
  'claude-plugins.json',
  'SYSTEM.md',
  'APPEND_SYSTEM.md',
  'AGENTS.md',
  'AGENTS.override.md',
  'CLAUDE.md',
  // legacy files host Pi migrates or reads at startup (oauth.json and settings apiKeys merge into auth.json, commands/ becomes prompts/)
  'oauth.json',
  'commands',
  'hooks',
  // code, binaries, resources and extension state
  'extensions',
  'skills',
  'prompts',
  'themes',
  'tools',
  'bin',
  'install',
  'npm',
  'git',
  'agents',
  'workflows',
  'missions',
  'pi-claude-marketplace',
  'pi-subagents',
] as const

/** Entries of `H` mounted read-only over themselves when they exist. */
export const PI_AGENT_READONLY = [
  ...PI_CONFIG_AND_CODE,
  // history host Pi resumes from: the container writes to `S/pi-sessions` instead
  'sessions',
] as const

/** Entries of `P` (outside the agent dir) mounted read-only when they exist, and quarantined when new. */
export const PI_HOME_READONLY = PI_CONFIG_AND_CODE

/** Dirs of `H` precreated 0700 when absent, so they are always mounted read-only (Codex does the same for plugins/skills/prompts/agents). */
export const PI_HOST_DIRS = ['extensions', 'skills', 'prompts', 'themes', 'sessions'] as const

/**
 * Files of `H` that host Pi writes (a debug log and a crash record): precreated 0600 when absent and mounted read-only,
 * so a link planted in the container can't make host Pi write through it. Container Pi writes to `I`, so it never needs them.
 */
const PI_HOST_FILES = ['pi-debug.log', 'crashes.json'] as const

/** `H/tmp` is host Pi's scratch dir: the container gets its own per-workspace one (`S/pi-tmp`) over it. */
export const PI_TMP = 'tmp'

/** The sign-in file in `H`: mounted on its own, read-write, so the container can edit it but not replace or unlink it. */
const AUTH_FILE = 'auth.json'

const ENTRY_LABEL_HOME = '~/.pi'
const ENTRY_LABEL_AGENT = '~/.pi/agent'

/** `.json` and `.md` entries are files, the rest are directories. */
const kindOf = (name: string): Kind => (name.endsWith('.json') || name.endsWith('.md') ? 'file' : 'dir')
const withKinds = (names: readonly string[]): { name: string; kind: Kind }[] => names.map((name) => ({ name, kind: kindOf(name) }))

/** The image's own agent dir (`I`): Pi, its extensions and the Corner Office plugin live here, outside `~/.pi`. */
export const piImageAgentDir = (paths: SandboxPaths): string => path.join(path.dirname(paths.piHome), '.local', 'share', 'pi', 'agent')

/** The per-workspace state dir `S` and the entries Pi's sandbox gets from it. */
export function piStatePaths(paths: SandboxPaths, slug: string) {
  const state = path.join(paths.sandboxStateRoot, slug)
  return {
    state,
    sessions: path.join(state, 'pi-sessions'),
    tmp: path.join(state, 'pi-tmp'),
    quarantine: path.join(state, 'pi-quarantine'),
    baseline: path.join(state, 'pi-guard-baseline.json'),
    active: path.join(state, 'pi-guard-active'),
  }
}

/** The quarantine folder as the user sees it, when it exists and holds something (Delete keeps it). `null` otherwise. Pure. */
export function piQuarantineFolder(paths: SandboxPaths, slug: string): string | null {
  const dir = piStatePaths(paths, slug).quarantine
  try {
    if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length === 0) return null
  } catch {
    return null
  }
  return `${coHomeDisplay()}/sandbox/${slug}/${path.basename(dir)}`
}

/** `P` and `H` are both real directories (a symlink is not): the only case in which anything under them is touched. */
function homesAreReal(paths: SandboxPaths): boolean {
  return homeIsRealDir(paths.piHome) && homeIsRealDir(paths.piAgentDir)
}

/**
 * `H/auth.json` is a symlink target in the image. When it is absent, create it as `{}` (O_EXCL, 0600, never over an
 * existing entry) so the image's link never dangles; `{}` has no keys, so readiness is unaffected (BE-10).
 */
function ensureAuthFile(paths: SandboxPaths): AgentConfigResult {
  const file = path.join(paths.piAgentDir, 'auth.json')
  const where = `${ENTRY_LABEL_AGENT}/auth.json`
  try {
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants
    const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    try {
      fs.writeSync(fd, '{}\n')
    } finally {
      fs.closeSync(fd)
    }
    return { ok: true }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return couldNotCreate(where)
  }
  const state = entryState(file, 'file')
  return state === 'ok' ? { ok: true } : state === 'missing' ? couldNotCreate(where) : invalid(problemDetail(where, state, 'file'))
}

/** Dirs of `H` that are always mounted (read-only, or the `tmp` shadow) and the two host-written files, precreated when absent; then `auth.json` when absent. */
export function precreatePiHome(paths: SandboxPaths): AgentConfigResult {
  if (!homesAreReal(paths)) return { ok: true }
  for (const name of [...PI_HOST_DIRS, PI_TMP]) {
    const result = ensureDir(path.join(paths.piAgentDir, name), 0o700, `${ENTRY_LABEL_AGENT}/${name}`)
    if (!result.ok) return result
  }
  for (const name of PI_HOST_FILES) {
    const result = ensureFile(path.join(paths.piAgentDir, name), 0o600, `${ENTRY_LABEL_AGENT}/${name}`)
    if (!result.ok) return result
  }
  return ensureAuthFile(paths)
}

/** The per-workspace state `S`: the sessions dir and the quarantine dir. */
export function precreatePiState(paths: SandboxPaths, slug: string): AgentConfigResult {
  const s = piStatePaths(paths, slug)
  const stateWhere = `${coHomeDisplay()}/sandbox/${slug}`
  // `mkdirSync({recursive})` follows a link, so the state root and its parent must not be one (a missing one is created below).
  for (const dir of [path.dirname(paths.sandboxStateRoot), paths.sandboxStateRoot]) {
    const state = entryState(dir, 'dir')
    if (state === 'symlink' || state === 'wrong-type') {
      return invalid(problemDetail(dir === paths.sandboxStateRoot ? `${coHomeDisplay()}/sandbox` : coHomeDisplay(), state, 'dir'))
    }
  }
  try {
    fs.mkdirSync(s.state, { recursive: true, mode: 0o700 })
  } catch {
    return couldNotCreate(stateWhere)
  }
  const stateState = entryState(s.state, 'dir')
  if (stateState === 'symlink' || stateState === 'wrong-type') return invalid(problemDetail(stateWhere, stateState, 'dir'))
  for (const target of [s.sessions, s.tmp, s.quarantine]) {
    const result = ensureDir(target, 0o700, `${stateWhere}/${path.basename(target)}`)
    if (!result.ok) return result
  }
  return { ok: true }
}

/** Every existing read-only entry of `P` and `H` has the right type and is not a symlink (SM-1). */
function verifyPiMountSources(paths: SandboxPaths): AgentConfigResult {
  const home = verifyMountSources(paths.piHome, ENTRY_LABEL_HOME, withKinds(PI_HOME_READONLY))
  if (!home.ok) return home
  // `auth.json` is a file mount of its own, so it must be a regular file too (H1).
  return verifyMountSources(paths.piAgentDir, ENTRY_LABEL_AGENT, [
    ...withKinds([...PI_AGENT_READONLY, AUTH_FILE]),
    ...PI_HOST_FILES.map((name) => ({ name, kind: 'file' as const })),
    { name: PI_TMP, kind: 'dir' as const },
  ])
}

/** `sessions/` can hold thousands of files: it is walked one level deep, with a larger budget. */
const SESSIONS_SOCKET_BOUNDS = { maxDepth: 1, maxEntries: 20_000 }

/**
 * One root of the socket check: a socket at its top level, then each directory under it walked on its own budget, so
 * one big directory (`npm/`, `git/`, `sessions/`) can't use up the budget and hide a socket in a sibling. A directory
 * that goes over its budget is skipped when it is mounted read-only (`readonlyNames`: image-owned or package dirs);
 * otherwise the start is refused, because nothing about it is known.
 */
function socketInRoot(dir: string, label: string, skip: ReadonlySet<string>, readonlyNames: ReadonlySet<string>): AgentConfigResult {
  const tag = '[pi-sandbox-config]'
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return { ok: true }
  }
  const socketRefusal = (where: string): AgentConfigResult =>
    invalid(`${where} is a socket that Pi in the sandbox could use to run commands on your computer. Stop the program that created it, then Start again.`)
  for (const entry of entries) {
    if (entry.isSocket()) return socketRefusal(`${label}/${entry.name}`)
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || skip.has(entry.name)) continue
    const bounds = label === ENTRY_LABEL_AGENT && entry.name === 'sessions' ? SESSIONS_SOCKET_BOUNDS : {}
    const found = walkHostSockets(path.join(dir, entry.name), new Set(), tag, bounds)
    if (found.socket !== null) return socketRefusal(`${label}/${entry.name}/${found.socket}`)
    if (found.overflow && !readonlyNames.has(entry.name)) {
      return invalid(`${label}/${entry.name} has too many files for Corner Office to check for sockets. Remove some of them, then Start again.`)
    }
  }
  return { ok: true }
}

/**
 * Refuses a host with a socket under `H` or under `P` (outside `agent`, which the first root covers). `sessions` is
 * walked too: it is mounted read-only, but a socket stays connectable through a read-only bind mount.
 */
export function refusePiHostSockets(paths: SandboxPaths): AgentConfigResult {
  if (!homesAreReal(paths)) return { ok: true }
  // `tmp` is shadowed in the container, so a socket in it is out of reach and a big one needn't refuse the start.
  const inAgent = socketInRoot(paths.piAgentDir, ENTRY_LABEL_AGENT, new Set([PI_TMP]), new Set(PI_AGENT_READONLY))
  if (!inAgent.ok) return inAgent
  return socketInRoot(paths.piHome, ENTRY_LABEL_HOME, new Set(['agent']), new Set(PI_HOME_READONLY))
}

/** `prepare('plan')` for Pi, steps 1-6 (the guard, step 7, is opened by the caller). The first problem stops it. */
export function preparePiConfig(paths: SandboxPaths, slug: string): AgentConfigResult {
  if (!homesAreReal(paths)) return invalid(PI_DESCRIPTOR.copy.readiness['never-run'].message)
  for (const step of [
    () => precreatePiHome(paths),
    () => verifyPiMountSources(paths),
    () =>
      homeIsCaseInsensitive(paths.piAgentDir, 'extensions')
        ? invalid('Pi in the sandbox needs ~/.pi on a case-sensitive filesystem.')
        : ({ ok: true } as const),
    () => precreatePiState(paths, slug),
    () => refusePiHostSockets(paths),
  ]) {
    const result = step()
    if (!result.ok) return result
  }
  return { ok: true }
}

/** Is an existing read-only entry of `P` or `H`, or `auth.json`, a symlink or the wrong type? Missing entries are fine. */
function homeEntryBroken(paths: SandboxPaths): boolean {
  const broken = (dir: string, name: string): boolean => {
    const state = entryState(path.join(dir, name), kindOf(name))
    return state === 'symlink' || state === 'wrong-type'
  }
  return (
    broken(paths.piAgentDir, 'auth.json') ||
    PI_HOST_FILES.some((name) => broken(paths.piAgentDir, name)) ||
    broken(paths.piAgentDir, PI_TMP) ||
    PI_AGENT_READONLY.some((name) => broken(paths.piAgentDir, name)) ||
    PI_HOME_READONLY.some((name) => broken(paths.piHome, name))
  )
}

/** The number of top-level keys in `H/auth.json`: a capped read, only the count is used. Unreadable, oversized or not an object is 0. Never throws. */
function authKeyCount(paths: SandboxPaths): number {
  try {
    const read = readRegularFileCappedSync(path.join(paths.piAgentDir, 'auth.json'), MAX_FILE_SIZE)
    if (read === null || read.size > MAX_FILE_SIZE) return 0
    const parsed: unknown = JSON.parse(read.buf.toString('utf8').replace(/^\uFEFF/, ''))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.keys(parsed).length : 0
  } catch {
    return 0
  }
}

/** Pure (lstat and one capped read, no writes): can Pi start in the sandbox? Codes key `descriptor.copy.readiness`. */
export function piReadiness(paths: SandboxPaths): AgentReadiness {
  if (!homesAreReal(paths)) return { ok: false, code: 'never-run' }
  if (homeEntryBroken(paths)) return { ok: false, code: 'config-invalid' }
  const hasModels = entryState(path.join(paths.piAgentDir, 'models.json'), 'file') === 'ok'
  if (authKeyCount(paths) === 0 && !hasModels) return { ok: false, code: 'not-signed-in' }
  return { ok: true }
}

/**
 * Pi's mounts (TRD §4.4), in this exact order (SEC-P1): `P` read-write, then `H` read-write over itself (so `H` is a
 * mountpoint the container can't rename or remove), then `H/auth.json` read-write as a file, then the read-only overlays, then the per-workspace sessions dir.
 * Existing entries only, except the precreated dirs, which are always overlaid. A symlink is never a mount source.
 */
export function piMounts(paths: SandboxPaths, slug: string): AgentMountSpec[] {
  const s = piStatePaths(paths, slug)
  const exists = (dir: string, name: string): boolean => entryState(path.join(dir, name), kindOf(name)) !== 'missing'
  const mounts: AgentMountSpec[] = [
    { source: paths.piHome, target: paths.piHome, readonly: false },
    { source: paths.piAgentDir, target: paths.piAgentDir, readonly: false },
  ]
  // A file mount of its own: the container can write the sign-in in place, but can't `ln -sf` or `rm` it (the host's Pi
  // would otherwise write its credentials through a planted link). Missing: no mount, and the sign-in check says so.
  const authFile = path.join(paths.piAgentDir, AUTH_FILE)
  if (entryState(authFile, 'file') === 'ok') mounts.push({ source: authFile, target: authFile, readonly: false })
  for (const name of PI_HOME_READONLY) {
    if (exists(paths.piHome, name)) mounts.push({ source: path.join(paths.piHome, name), target: path.join(paths.piHome, name), readonly: true })
  }
  const always = new Set<string>(PI_HOST_DIRS)
  for (const name of PI_AGENT_READONLY) {
    if (always.has(name) || exists(paths.piAgentDir, name)) {
      mounts.push({ source: path.join(paths.piAgentDir, name), target: path.join(paths.piAgentDir, name), readonly: true })
    }
  }
  // The host-written files read-only, and a per-workspace scratch dir over `H/tmp` (as Codex does for its `tmp`).
  for (const name of PI_HOST_FILES) {
    mounts.push({ source: path.join(paths.piAgentDir, name), target: path.join(paths.piAgentDir, name), readonly: true })
  }
  mounts.push({ source: s.tmp, target: path.join(paths.piAgentDir, PI_TMP), readonly: false })
  mounts.push({ source: s.sessions, target: s.sessions, readonly: false })
  // Defense in depth behind prepare: never hand a symlink or wrong-type entry to a mount.
  const verified = verifyPiMountSources(paths)
  if (!verified.ok) throw new Error(verified.detail)
  return mounts
}

/** Env and argv for the container's Pi (`skip` is the only sandbox mode). */
export function piLaunch(paths: SandboxPaths, slug: string): { env: string[]; argv: string[] } {
  return {
    env: [`PI_CODING_AGENT_DIR=${piImageAgentDir(paths)}`, 'PI_OFFLINE=1', `PI_CODING_AGENT_SESSION_DIR=${piStatePaths(paths, slug).sessions}`],
    argv: ['pi', '--tui-mode', 'regular', '--approve', '-e', '/opt/co-sandbox/co-pi-push-guard.ts'],
  }
}

/** Removes the workspace's Pi state, without following a link. `pi-quarantine` is kept: "nothing was deleted" must stay true. */
export function clearPiState(paths: SandboxPaths, slug: string, keepBaseline = false): void {
  const s = piStatePaths(paths, slug)
  const targets = [s.sessions, s.tmp]
  if (!keepBaseline) targets.push(s.baseline, s.active)
  for (const target of targets) {
    fs.rmSync(target, { recursive: true, force: true }) // rmSync removes a symlink itself and never descends through it
  }
}
