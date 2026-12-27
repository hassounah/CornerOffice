import fs from 'fs'
import path from 'path'
import log from 'electron-log/main'
import type { AgentConfigResult } from './handler'

// ---------------------------------------------------------------------------
// home-mount.ts — the agent-neutral helpers behind mounting an agent's home dir (`~/.codex`, `~/.pi`) into the
// sandbox: lstat-only entry checks, O_EXCL precreate, owned-file writes, the mount-source check, the
// case-insensitive-filesystem probe and the host-socket walk. Moved out of `codex/sandbox-config.ts` unchanged and
// parameterised by the home dir, the label shown to the user and (where it matters) the guarded-name predicate.
// ---------------------------------------------------------------------------

const SOCKET_WALK_MAX_DEPTH = 2
const SOCKET_WALK_MAX_ENTRIES = 5_000

// `fs.constants` is read inside the functions, never at import: several suites mock `fs` and import the registry.

export type Kind = 'file' | 'dir'
export type EntryState = 'ok' | 'missing' | 'symlink' | 'wrong-type'

export function invalid(detail: string): Extract<AgentConfigResult, { ok: false }> {
  return { ok: false, detail }
}

/** lstat only: a symlink is never followed and never counts as the right type. */
export function entryState(p: string, kind: Kind): EntryState {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(p)
  } catch {
    return 'missing'
  }
  if (stat.isSymbolicLink()) return 'symlink'
  return (kind === 'dir' ? stat.isDirectory() : stat.isFile()) ? 'ok' : 'wrong-type'
}

/** SM-1: the copy for a mounted or precreated entry that is a symlink or the wrong type. `where` is how the user sees the path. */
export function problemDetail(where: string, state: Exclude<EntryState, 'ok' | 'missing'>, kind: Kind): string {
  if (state === 'symlink') return `${where} is a symbolic link. Replace it with a real file or folder, then Start again.`
  return `${where} ${kind === 'dir' ? "isn't a folder" : "isn't a regular file"}. Fix or remove it, then Start again.`
}

export function couldNotCreate(where: string): Extract<AgentConfigResult, { ok: false }> {
  return invalid(`${where} couldn't be created. Check the folder's permissions and free space, then Start again.`)
}

/** Creates an empty regular file (O_EXCL, never overwrites); an existing entry must already be a real file. */
export function ensureFile(p: string, mode: number, where: string): AgentConfigResult {
  try {
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants
    fs.closeSync(fs.openSync(p, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode))
    return { ok: true }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return couldNotCreate(where)
  }
  const state = entryState(p, 'file')
  return state === 'ok' ? { ok: true } : state === 'missing' ? couldNotCreate(where) : invalid(problemDetail(where, state, 'file'))
}

/** Creates a directory (never recursive here); an existing entry must already be a real directory. */
export function ensureDir(p: string, mode: number, where: string): AgentConfigResult {
  try {
    fs.mkdirSync(p, { mode })
    // The umask must not widen it. Through a descriptor opened with O_NOFOLLOW, so a link swapped in for the new
    // directory is refused instead of having its target's mode changed.
    const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants
    const fd = fs.openSync(p, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    try {
      fs.fchmodSync(fd, mode)
    } finally {
      fs.closeSync(fd)
    }
    return { ok: true }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return couldNotCreate(where)
  }
  const state = entryState(p, 'dir')
  return state === 'ok' ? { ok: true } : state === 'missing' ? couldNotCreate(where) : invalid(problemDetail(where, state, 'dir'))
}

/** Rewrites an app-owned file in place: O_NOFOLLOW, truncate, fsync. A symlink planted at `p` fails the open. */
export function writeOwnedFile(p: string, content: string, mode: number, where: string): AgentConfigResult {
  try {
    const { O_WRONLY, O_CREAT, O_NOFOLLOW } = fs.constants
    const fd = fs.openSync(p, O_WRONLY | O_CREAT | O_NOFOLLOW, mode)
    try {
      fs.ftruncateSync(fd, 0)
      fs.writeSync(fd, content)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    return { ok: true }
  } catch {
    const state = entryState(p, 'file')
    return state === 'symlink' || state === 'wrong-type' ? invalid(problemDetail(where, state, 'file')) : couldNotCreate(where)
  }
}

/** The home dir exists and is a real directory (a symlink is not): the only case in which anything under it is touched. */
export function homeIsRealDir(dir: string): boolean {
  return entryState(dir, 'dir') === 'ok'
}

/**
 * Fail closed: every entry mounted read-only from the host, and every pre-existing guarded file, must be the right
 * type and not a symlink (SM-1). A planted or user-made symlink would be followed by the host's agent and could
 * not be pinned read-only by a bind mount of the link itself. `label` is the home as the user sees it (`~/.codex`).
 */
export function verifyMountSources(
  home: string,
  label: string,
  entries: readonly { name: string; kind: Kind }[],
  inNameSet?: (name: string) => boolean,
): AgentConfigResult {
  const check = (name: string, kind: Kind): AgentConfigResult => {
    const state = entryState(path.join(home, name), kind)
    return state === 'symlink' || state === 'wrong-type' ? invalid(problemDetail(`${label}/${name}`, state, kind)) : { ok: true }
  }
  for (const entry of entries) {
    const result = check(entry.name, entry.kind)
    if (!result.ok) return result
  }
  if (inNameSet === undefined) return { ok: true }
  let names: string[]
  try {
    names = fs.readdirSync(home).filter(inNameSet)
  } catch {
    return { ok: true }
  }
  for (const name of names) {
    const result = check(name, 'file')
    if (!result.ok) return result
  }
  return { ok: true }
}

/**
 * On a case-insensitive filesystem (macOS APFS, an ext4 casefold dir) the container could write `CONFIG.TOML` or
 * `.ENV` through the read-write home and alias the read-only overlays. Probes with the case-swapped name of an entry
 * that was just created (`probe`, upper-cased): the same inode means the home is case-insensitive.
 */
export function homeIsCaseInsensitive(home: string, probe: string): boolean {
  try {
    const real = fs.lstatSync(path.join(home, probe))
    const swapped = fs.lstatSync(path.join(home, probe.toUpperCase()))
    return real.ino === swapped.ino && real.dev === swapped.dev
  } catch {
    return false
  }
}

/** The top-level regular files of the home that `inNameSet` matches and that already exist. */
export function preexistingNameSetFiles(home: string, inNameSet: (name: string) => boolean): string[] {
  let names: string[]
  try {
    names = fs.readdirSync(home)
  } catch {
    return []
  }
  return names.filter((name) => inNameSet(name) && entryState(path.join(home, name), 'file') === 'ok').sort()
}

/**
 * A socket inside the home that the agent in the sandbox could use to run commands on the host (D20). A bounded
 * lstat walk: depth <= 2, <= 5,000 entries, skipping `skip` at the top level. Returns the relative path of the first
 * socket, or `null`. Overflow is logged under `logTag` and not a refusal (a documented residual).
 */
export function findHostSocket(home: string, skip: ReadonlySet<string>, logTag: string): string | null {
  return walkHostSockets(home, skip, logTag).socket
}

/**
 * `findHostSocket` with its own bounds and a report of whether the walk ran out of budget (the walk then stops, and
 * `socket` is `null`). An agent that mounts big directories calls it once per directory, so one of them going over its
 * budget can't hide a socket in the others.
 */
export function walkHostSockets(
  home: string,
  skip: ReadonlySet<string>,
  logTag: string,
  bounds: { maxEntries?: number; maxDepth?: number } = {},
): { socket: string | null; overflow: boolean } {
  const maxEntries = bounds.maxEntries ?? SOCKET_WALK_MAX_ENTRIES
  const maxDepth = bounds.maxDepth ?? SOCKET_WALK_MAX_DEPTH
  let seen = 0
  const queue: { dir: string; rel: string; depth: number }[] = [{ dir: home, rel: '', depth: 0 }]
  while (queue.length > 0) {
    const { dir, rel, depth } = queue.shift() as { dir: string; rel: string; depth: number }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (++seen > maxEntries) {
        log.warn(`${logTag} socket walk stopped after ${maxEntries} entries`)
        return { socket: null, overflow: true }
      }
      const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isSocket()) return { socket: entryRel, overflow: false }
      const skipped = depth === 0 && skip.has(entry.name)
      if (entry.isDirectory() && !skipped && depth < maxDepth) queue.push({ dir: path.join(dir, entry.name), rel: entryRel, depth: depth + 1 })
    }
  }
  return { socket: null, overflow: false }
}
