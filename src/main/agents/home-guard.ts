import fs from 'fs'
import path from 'path'
import log from 'electron-log/main'
import { GuardSweepError, type AgentConfigResult, type QuarantineOutcome } from './handler'
import { readRegularFileCappedSync } from '../services/safe-fs'
import { coHomeDisplay } from '../services/app-home'
import { writeOwnedFile } from './home-mount'

// ---------------------------------------------------------------------------
// home-guard.ts — the after-stop guard engine (#0037 D9, TRD D24 narrowed, §4.9.6,
// SM-1, SM-2), shared by agents whose sandbox can write a host home directory.
// Codex in the sandbox can write `~/.codex`, and the host's Codex would load some of
// what it writes (`AGENTS.override.md`, `*.config.toml`, `.env*`, `hooks.json`, a
// symlink). After a session the guard moves such NEW top-level entries into the
// workspace's quarantine folder (or renames them in place across a filesystem
// boundary). It is a sweep only: no watcher.
//
// The baseline file has two states. While `open` (a session is running, or crashed),
// the sweep compares against it. Once `closed` (confirmed stop, swept), files the
// user creates on the host between sessions are never touched. Paths are logged,
// never contents.
//
// An agent supplies a `GuardConfig` with one or more `roots` (Codex: one; Pi: `~/.pi` and its
// nested `~/.pi/agent`). Root 0 is recorded at the top level of the baseline, so a one-root file
// is byte-identical to what it always was; roots 1..N-1 go in `more`. With `pinRoots`, each root's
// `dev`/`ino` is recorded too (a root swapped for another directory is not swept by path), and an
// optional `checkFile` runs one agent-specific check on one file at open and at sweep.
// ---------------------------------------------------------------------------

/** One guarded directory, with its own name set and walk bounds. */
export interface GuardRoot {
  dir: string
  /** How the directory is shown to the user, e.g. `~/.codex`. */
  display: string
  label: string
  inNameSet(name: string): boolean
  /** Top-level directories the link walk does not enter. */
  walkSkip: ReadonlySet<string>
  walkMaxEntries: number
  walkMaxDepth: number
}

/**
 * The one agent-specific file check (BE-7): `name` in root `root`. `baseline` records what is known at open
 * (JSON-serializable, stored in the baseline's `checks`); `violated` is asked at sweep, with the recorded value, or
 * `{}` when none could be read back. A violation quarantines the file and sets `QuarantineOutcome.commandKey`.
 */
export interface GuardFileCheck {
  root: number
  name: string
  baseline(file: string): unknown
  violated(file: string, baseline: unknown): boolean
}

export interface GuardConfig {
  slug: string
  roots: readonly GuardRoot[]
  state: { dir: string; baselineFile: string; activeFile: string; quarantineDir: string }
  /** Log prefix, e.g. `[codex-guard]`. */
  logTag: string
  /** Agent name in messages, e.g. `Codex`. */
  agentName: string
  /** The home in messages, e.g. `Codex home`. */
  homeName: string
  /** The refusal shown when the check cannot finish. */
  openRefused: string
  /** Replaces `openRefused` when the refusal is caused by a walk over its bounds (BE-1). Unset: `openRefused` always. */
  overflowRefused?: string
  /** Record each root's `dev`/`ino` and refuse to sweep by path a root that was swapped for another directory (SEC-P1). */
  pinRoots?: boolean
  checkFile?: GuardFileCheck
  clearState(keepBaseline: boolean): void
}

type BaselineState = 'open' | 'closed'
/** What a baselined top-level entry was: a regular file, a directory, or anything else (a link, a socket). */
type EntryKind = 'file' | 'dir' | 'other'
/** What the guard knows of one root. */
interface RootBaseline {
  names: string[]
  /** Absent in a baseline written before kinds were recorded: no swap check is made then. */
  kinds?: Record<string, EntryKind>
  /** Symlinks found by the bounded walk, relative path -> target. Absent in an older baseline: no link check is made then. */
  links?: Record<string, string>
}
interface Pin {
  dev: number
  ino: number
}
/** Root 0 is the baseline's own `names/kinds/links`; roots 1..N-1 are `more`. `pins` and `checks` exist only when the config asks for them. */
interface Baseline extends RootBaseline {
  state: BaselineState
  more?: RootBaseline[]
  /** One per root. `null`: that root was swapped and moved aside (or is gone), so it is not checked until the next baseline re-records it. */
  pins?: (Pin | null)[]
  checks?: Record<string, unknown>
}

/** A walk or listing over its bounds: the refusal then uses `overflowRefused` when the agent has one. */
class GuardOverflowError extends Error {}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const BASELINE_READ_CAP = 1024 * 1024
const MAX_TOP_LEVEL_NAMES = 10_000
const MAX_LINKS = 1_000
const LINK_TARGET_CAP = 4096
/** Names that are shown in a notice and used in a quarantine file name. */
const SAFE_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/

const NO_QUARANTINE: QuarantineOutcome = { quarantined: 0, shown: null, destination: null }

/** One root's record, or `null` when `names` is not a list of strings. `kinds` and `links` are kept only in their valid form. */
function parseRootBaseline(value: unknown): RootBaseline | null {
  if (!isPlainObject(value)) return null
  const { names, kinds, links } = value
  if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) return null
  const root: RootBaseline = { names }
  if (isPlainObject(kinds)) {
    const clean: Record<string, EntryKind> = Object.create(null)
    for (const [name, kind] of Object.entries(kinds)) if (kind === 'file' || kind === 'dir' || kind === 'other') clean[name] = kind
    root.kinds = clean
  }
  if (isPlainObject(links)) {
    const clean: Record<string, string> = Object.create(null)
    for (const [rel, target] of Object.entries(links)) if (typeof target === 'string') clean[rel] = target
    root.links = clean
  }
  return root
}

/**
 * A baseline that does not match the config is damaged (SEC-P16): a `more` whose length isn't `roots.length - 1` or with
 * a malformed element, and, when the config pins roots, a `pins` that isn't one `{dev, ino}` per root. A damaged baseline
 * reads as lost. A missing or malformed `checks` is not damage: the check then starts from an empty record, so the
 * user's own command keys are quarantined once.
 */
function readBaseline(file: string, cfg: GuardConfig): Baseline | null {
  const read = readRegularFileCappedSync(file, BASELINE_READ_CAP)
  if (read === null || read.size > BASELINE_READ_CAP) return null
  try {
    const parsed: unknown = JSON.parse(read.buf.toString('utf8'))
    if (!isPlainObject(parsed)) return null
    const { state, more, pins, checks } = parsed
    if (state !== 'open' && state !== 'closed') return null
    const first = parseRootBaseline(parsed)
    if (first === null) return null
    const baseline: Baseline = { state, ...first }

    const extra = cfg.roots.length - 1
    if (extra > 0 || more !== undefined) {
      if (!Array.isArray(more) || more.length !== extra) return null
      const roots: RootBaseline[] = []
      for (const element of more) {
        const root = parseRootBaseline(element)
        if (root === null) return null
        roots.push(root)
      }
      baseline.more = roots
    }
    if (cfg.pinRoots) {
      const valid =
        Array.isArray(pins) &&
        pins.length === cfg.roots.length &&
        pins.every((p) => p === null || (isPlainObject(p) && typeof p.dev === 'number' && typeof p.ino === 'number'))
      if (!valid) return null
      baseline.pins = (pins as (Pin | null)[]).map((p) => (p === null ? null : { dev: p.dev, ino: p.ino }))
    }
    if (cfg.checkFile && isPlainObject(checks)) baseline.checks = checks
    return baseline
  } catch {
    return null // unreadable means "no baseline": the guard then touches nothing it cannot prove is new
  }
}

/**
 * A baseline over the read cap would read back as "no baseline" and leave the guard blind, so it is never written.
 * Written to a temp file in the same folder, fsynced, then renamed over the old one: a crash leaves the old baseline or
 * the new one, never an empty one. `O_EXCL | O_NOFOLLOW` on the temp file and `rename` (which replaces a link rather
 * than following it) keep a planted link from redirecting the write.
 */
function writeBaseline(file: string, baseline: Baseline): void {
  const json = JSON.stringify(baseline)
  if (Buffer.byteLength(json) > BASELINE_READ_CAP) throw new Error('the guard baseline is too large')
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants
  const temp = `${file}.tmp`
  fs.rmSync(temp, { force: true })
  const fd = fs.openSync(temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
  try {
    fs.writeSync(fd, json)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(temp, file)
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p)
    return true
  } catch {
    return false
  }
}

const baselinePath = (cfg: GuardConfig): string => path.join(cfg.state.dir, cfg.state.baselineFile)
const activePath = (cfg: GuardConfig): string => path.join(cfg.state.dir, cfg.state.activeFile)

/**
 * What the guard knows about the last session. `untrusted` is a lost or damaged baseline in a workspace whose guard
 * has opened before (the active marker is there): that is not a first run, so nothing may be blessed as the baseline.
 */
function guardState(cfg: GuardConfig): { baseline: Baseline | null; untrusted: boolean } {
  const baseline = readBaseline(baselinePath(cfg), cfg)
  return { baseline, untrusted: baseline === null && exists(activePath(cfg)) }
}

/** One bounded `readdir` of the top level of `H`. More entries than the cap is a failure, so the guard never works from a partial view. */
function topLevelNames(cfg: GuardConfig, home: string): string[] {
  const names = fs.readdirSync(home)
  if (names.length > MAX_TOP_LEVEL_NAMES) throw new GuardOverflowError(`too many entries in the ${cfg.homeName}`)
  return names
}

/** The current top-level names with their kinds, and the symlinks below them, for the baseline. */
function snapshot(cfg: GuardConfig, root: GuardRoot): { names: string[]; kinds: Record<string, EntryKind>; links: Record<string, string> } {
  const names = topLevelNames(cfg, root.dir)
  const kinds: Record<string, EntryKind> = Object.create(null)
  for (const name of names) {
    try {
      const stat = fs.lstatSync(path.join(root.dir, name))
      kinds[name] = stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : 'other'
    } catch {
      kinds[name] = 'other' // gone since the listing
    }
  }
  const walk = walkLinks(root)
  if (walk.overflow) throw new GuardOverflowError(`too many entries or symlinks in the ${cfg.homeName} to record a baseline`)
  return { names, kinds, links: Object.fromEntries(walk.links) }
}

const pinOf = (dir: string): Pin => {
  const stat = fs.lstatSync(dir)
  return { dev: stat.dev, ino: stat.ino }
}

/** The root's directory is still the one that was pinned. A root that can't be read counts as changed. */
function samePin(dir: string, pin: Pin): boolean {
  try {
    const now = pinOf(dir)
    return now.dev === pin.dev && now.ino === pin.ino
  } catch {
    return false
  }
}

/** The index of the root whose directory contains root `i` directly (`~/.pi` for `~/.pi/agent`), or `null`. */
function parentRoot(cfg: GuardConfig, i: number): number | null {
  const parent = path.dirname(cfg.roots[i].dir)
  const found = cfg.roots.findIndex((r, j) => j !== i && r.dir === parent)
  return found === -1 ? null : found
}

/** The check file's path, when the config has one. */
function checkPath(cfg: GuardConfig): string | null {
  return cfg.checkFile ? path.join(cfg.roots[cfg.checkFile.root].dir, cfg.checkFile.name) : null
}

/** What the file check records now: `{}` when the file is absent. */
function checkSnapshot(cfg: GuardConfig): unknown {
  const file = checkPath(cfg)
  if (file === null || !cfg.checkFile || !exists(file)) return {}
  return cfg.checkFile.baseline(file)
}

/** The whole baseline as the roots are now. Root 0 is at the top level, so a one-root file has the keys it always had. */
function takeBaseline(cfg: GuardConfig, state: BaselineState): Baseline {
  const [first, ...rest] = cfg.roots
  const baseline: Baseline = { state, ...snapshot(cfg, first) }
  if (rest.length > 0) baseline.more = rest.map((root) => snapshot(cfg, root))
  if (cfg.pinRoots) baseline.pins = cfg.roots.map((root) => pinOf(root.dir))
  if (cfg.checkFile) baseline.checks = checkSnapshot(cfg) as Record<string, unknown>
  return baseline
}

/** `readlink`, capped, so a huge target can't grow the baseline. */
function linkTarget(p: string): string {
  return fs.readlinkSync(p).slice(0, LINK_TARGET_CAP)
}

function sameTarget(p: string, expected: string): boolean {
  try {
    return linkTarget(p) === expected
  } catch {
    return true // gone since the listing: nothing to move
  }
}

/**
 * Every symlink in the root down to `walkMaxDepth` path components, relative path -> target. A bounded breadth-first
 * `Dirent` walk that never follows a link. The shadowed and session directories are not entered (they are not the
 * host's, or are the documented residual). Going over the entry or link cap stops the walk and sets `overflow`: the
 * links found so far are returned (the sweep still acts on them) but the view is partial, so no baseline is made from it.
 */
function walkLinks(root: GuardRoot): { links: Map<string, string>; overflow: boolean } {
  const links = new Map<string, string>()
  let seen = 0
  const queue: { dir: string; rel: string; depth: number }[] = [{ dir: root.dir, rel: '', depth: 0 }]
  while (queue.length > 0) {
    const { dir, rel, depth } = queue.shift() as { dir: string; rel: string; depth: number }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      if (depth === 0) throw err
      continue // a directory that vanished or can't be read
    }
    for (const entry of entries) {
      if (++seen > root.walkMaxEntries) return { links, overflow: true }
      const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        if (links.size >= MAX_LINKS) return { links, overflow: true }
        try {
          links.set(entryRel, linkTarget(full))
        } catch {
          // gone since the listing
        }
      } else if (entry.isDirectory() && depth + 1 < root.walkMaxDepth && !(depth === 0 && root.walkSkip.has(entry.name))) {
        queue.push({ dir: full, rel: entryRel, depth: depth + 1 })
      }
    }
  }
  return { links, overflow: false }
}

/**
 * Asks the agent's check about its file. A check that throws is `failed`, never clean: the sweep is then incomplete,
 * so the start is refused and the baseline is not blessed. The file is not moved (a bug there must not delete the sign-in).
 */
function fileVerdict(cfg: GuardConfig, check: GuardFileCheck, file: string, recorded: unknown): 'violated' | 'ok' | 'failed' {
  try {
    return check.violated(file, recorded ?? {}) ? 'violated' : 'ok'
  } catch (err) {
    log.warn(`${cfg.logTag} the ${check.name} check failed for ${cfg.slug}: ${String(err)}`)
    return 'failed'
  }
}

/** A sweep's outcome; `overflowed` (only when true) says the link walk went over its bounds, which Delete must not paper over. */
type SweepOutcome = QuarantineOutcome & { overflowed?: true; fileCheckDeferred?: true }

/**
 * Per-call options. `deferFileCheck`: skip the one file check (its read, its move) because another session of the same
 * agent is running and shares that file: moving it would leave that session's file mount on a stale inode. The baseline
 * is then left `open` on close, and an open keeps the recorded check baseline, so the check still runs later.
 */
export interface GuardRunOptions {
  deferFileCheck?: boolean
}

/**
 * Moves out of the root every new top-level entry that is in the name set or is a symlink, and every baselined file or
 * directory that is now a symlink (the container swapped `auth.json` or `sessions` for a link the host's agent
 * would follow). A baselined symlink was the user's and stays, unless its target changed. Below the top level, any
 * symlink that is not in the baseline, or whose target changed, goes too (the host's agent writes fixed-name files in
 * subfolders, and a planted link would turn that into an overwrite elsewhere). `renameSync`
 * acts on the link itself, never its target. Across a filesystem boundary (EXDEV) the entry is renamed in place
 * instead. A failure throws; the entries moved so far stay moved. If the link walk goes over its bounds the top-level
 * check still runs in full, plus every top-level directory that is not in the baseline (it may hold links the walk
 * could not see) is moved, and the outcome is `incomplete`.
 */
function sweep(cfg: GuardConfig, baseline: Baseline, now: number, untrusted = false, deferFileCheck = false): SweepOutcome {
  const moved: Moved[] = []
  try {
    return sweepInto(cfg, baseline, now, untrusted, moved, deferFileCheck)
  } catch (err) {
    // A failed move part-way: what was moved before it travels with the error, so the user still hears of those files.
    throw new GuardSweepError(summarize(cfg, moved, { incomplete: true, ...(untrusted ? { lostBaseline: true } : {}) }), err)
  }
}

type Moved = { shown: string | null; destination: string }

/** The outcome for what a sweep moved (`moved`, in order) and the flags it set. */
function summarize(cfg: GuardConfig, moved: readonly Moved[], flag: Partial<SweepOutcome>): SweepOutcome {
  if (moved.length === 0) return { ...NO_QUARANTINE, ...flag }
  if (moved.length === 1) return { quarantined: 1, shown: moved[0].shown, destination: moved[0].destination, ...flag }
  // Several files: the folder, when every one of them went there (none was renamed in place across a filesystem).
  const folder = `${coHomeDisplay()}/sandbox/${cfg.slug}/${path.basename(cfg.state.quarantineDir)}/`
  const allInFolder = moved.every((m) => m.destination.startsWith(folder))
  return { quarantined: moved.length, shown: null, destination: allInFolder ? folder : null, ...flag }
}

function sweepInto(cfg: GuardConfig, baseline: Baseline, now: number, untrusted: boolean, moved: Moved[], deferFileCheck: boolean): SweepOutcome {
  const { slug, logTag } = cfg
  const quarantineDir = cfg.state.quarantineDir
  const stat = fs.lstatSync(quarantineDir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('the quarantine folder is not a real folder')
  // A lost baseline (`untrusted`) is checked as far as it can be, with an empty one, and is just as incomplete.
  if (untrusted) log.warn(`${logTag} the guard baseline for ${slug} is missing or damaged; checking without it`)

  const movedTop = cfg.roots.map(() => new Set<string>())
  let unsafeCount = 0
  let overflowed = false
  let pinBroken = false
  let commandKey = false
  let checkFailed = false
  let recordUnpinned = false
  let fileCheckDeferred = false

  /**
   * Moves `rel` (relative to root `i`) into the quarantine folder; names from roots after the first carry the root's label.
   * `whole` is a nested root moved out of its parent: it has no name to show (the notice says a folder was replaced).
   */
  const quarantine = (i: number, rel: string, whole = false): void => {
    const root = cfg.roots[i]
    const source = path.join(root.dir, rel)
    const name = path.basename(rel)
    const prefix = i === 0 ? '' : `${root.label}_`
    const flat = `${prefix}${rel.split('/').join('_')}`
    const top = rel === name
    const safe = SAFE_NAME_RE.test(flat)
    const destName = safe ? freeName(quarantineDir, `${flat}-${now}`) : freeName(quarantineDir, `${now}-${++unsafeCount}`)
    let destination: string
    try {
      fs.renameSync(source, path.join(quarantineDir, destName))
      destination = `${coHomeDisplay()}/sandbox/${slug}/${path.basename(quarantineDir)}/${destName}`
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
      const inPlace = freeName(path.dirname(source), `.${SAFE_NAME_RE.test(name) ? name : 'file'}.co-quarantined-${now}`)
      fs.renameSync(source, path.join(path.dirname(source), inPlace))
      destination = `${root.display}/${top ? '' : `${path.dirname(rel)}/`}${inPlace}`
    }
    if (top) movedTop[i].add(rel)
    log.info(`${logTag} quarantined ${JSON.stringify(rel)} (${root.label}) for ${slug}`)
    // Only a top-level name can be put back as `<root>/<name>`; a nested one is shown by count and folder.
    moved.push({ shown: !whole && safe && top ? (i === 0 ? name : `${root.label}/${name}`) : null, destination })
  }

  /**
   * Keeps the inode of a regular file that another session has mounted: its contents go to the quarantine folder (0600,
   * O_EXCL, never over an existing name), then the original is emptied to `{}` through one O_NOFOLLOW descriptor.
   * False (nothing changed) for anything that is not a regular file: the caller moves that aside as usual.
   */
  const neutralizeInPlace = (i: number, rel: string): boolean => {
    const root = cfg.roots[i]
    const source = path.join(root.dir, rel)
    const { O_RDWR, O_NOFOLLOW, O_WRONLY, O_CREAT, O_EXCL } = fs.constants
    let fd: number
    try {
      fd = fs.openSync(source, O_RDWR | O_NOFOLLOW)
    } catch {
      return false
    }
    try {
      if (!fs.fstatSync(fd).isFile()) return false
      const content = fs.readFileSync(fd)
      const prefix = i === 0 ? '' : `${root.label}_`
      const flat = `${prefix}${rel.split('/').join('_')}`
      const safe = SAFE_NAME_RE.test(flat)
      const destName = safe ? freeName(quarantineDir, `${flat}-${now}`) : freeName(quarantineDir, `${now}-${++unsafeCount}`)
      const copy = fs.openSync(path.join(quarantineDir, destName), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
      try {
        fs.writeSync(copy, content)
      } finally {
        fs.closeSync(copy)
      }
      fs.ftruncateSync(fd, 0)
      fs.writeSync(fd, '{}', 0)
      log.info(`${logTag} reset ${JSON.stringify(rel)} (${root.label}) in place for ${slug}`)
      moved.push({ shown: safe && rel === path.basename(rel) ? (i === 0 ? rel : `${root.label}/${rel}`) : null, destination: `${coHomeDisplay()}/sandbox/${slug}/${path.basename(quarantineDir)}/${destName}` })
      return true
    } finally {
      fs.closeSync(fd)
    }
  }

  // Root pins (SEC-P1): a root that is no longer the directory that was recorded is not swept by path. A swapped nested
  // root is moved out of its parent whole, and any root under a skipped one is skipped too. Every case is incomplete.
  // A nested root that was moved aside (or is gone) is recorded as unpinned, so the start after it is not refused for ever:
  // whatever the user puts there since is taken as theirs and re-recorded by the next baseline. A mismatch that is not
  // explained by a move made here (the first root, or a root under a skipped one) stays refused.
  const skipped = new Set<number>()
  const unpinned = new Set<number>()
  if (cfg.pinRoots && baseline.pins) {
    cfg.roots.forEach((root, i) => {
      const parent = parentRoot(cfg, i)
      if (parent !== null && skipped.has(parent)) {
        skipped.add(i)
        pinBroken = true
        return
      }
      const pin = baseline.pins![i]
      if (pin === null) {
        unpinned.add(i)
        return
      }
      if (samePin(root.dir, pin)) return
      skipped.add(i)
      pinBroken = true
      log.warn(`${logTag} ${root.label} for ${slug} is not the directory that was recorded; not sweeping it`)
      if (parent === null) return
      if (exists(root.dir)) quarantine(parent, path.basename(root.dir), true)
      baseline.pins![i] = null
      recordUnpinned = true
    })
    // Recorded now (the baseline stays `open`), so the moved-aside root is not moved again, and not refused again.
    if (recordUnpinned) writeBaseline(baselinePath(cfg), baseline)
  }

  cfg.roots.forEach((root, i) => {
    if (skipped.has(i) || unpinned.has(i)) return
    const base: RootBaseline = i === 0 ? baseline : (baseline.more?.[i - 1] ?? { names: [], links: Object.create(null) as Record<string, string> })
    const baselineNames = new Set(base.names)
    const home = root.dir

    // Nested links: the walk is over the tree as it is now, before anything moves. An overflow does not stop the
    // top-level check, and the links found before the bound are still acted on.
    let nested: [string, string][] = []
    let rootOverflowed = false // this root only: another root's overflow must not make this one's new directories look hidden
    if (base.links) {
      const walk = walkLinks(root)
      nested = [...walk.links].filter(([rel]) => rel.includes('/'))
      if (walk.overflow) {
        rootOverflowed = true
        log.warn(`${logTag} link walk for ${slug} (${root.label}) went over its bounds`)
      }
    }

    // The whole top level, uncapped: `Dirent` types need no extra syscall, and a cap here would let a container hide a
    // planted file behind thousands of junk entries. Going over the snapshot cap only makes the outcome incomplete.
    const topEntries = fs.readdirSync(home, { withFileTypes: true })
    if (topEntries.length > MAX_TOP_LEVEL_NAMES) {
      rootOverflowed = true
      log.warn(`${logTag} the ${cfg.homeName} for ${slug} has more top-level entries than the guard records`)
    }
    if (rootOverflowed) overflowed = true
    for (const entry of topEntries) {
      const name = entry.name
      const isLink = entry.isSymbolicLink()
      const isDir = entry.isDirectory()
      // Only against a trusted baseline: with none, every directory looks new, and moving them would strip the user's host agent.
      if (rootOverflowed && !untrusted && isDir && !baselineNames.has(name)) {
        quarantine(i, name)
        continue
      }
      if (baselineNames.has(name)) {
        const was = base.kinds?.[name]
        if (!isLink) continue
        if (was === 'file' || was === 'dir') {
          quarantine(i, name)
        } else if (base.links && name in base.links && !sameTarget(path.join(home, name), base.links[name])) {
          quarantine(i, name) // the user's link, pointed somewhere else
        }
        continue
      }
      if (isLink || root.inNameSet(name)) quarantine(i, name)
    }
    for (const [rel, target] of nested) {
      if (movedTop[i].has(rel.split('/')[0])) continue // it went with its directory
      if (!base.links || !(rel in base.links) || base.links[rel] !== target) quarantine(i, rel)
    }

    // The one file check: after the name-set pass, so a file that was already moved is not asked about.
    const check = cfg.checkFile
    if (check && check.root === i && !movedTop[i].has(check.name)) {
      const file = path.join(home, check.name)
      if (exists(file)) {
        // Whatever the verdict, the live session can write the file again after this sweep: the baseline stays `open`
        // (the marker) until a sweep runs with no live session of the agent.
        if (deferFileCheck) {
          fileCheckDeferred = true
          log.info(`${logTag} the ${check.name} check for ${slug} is not final: another ${cfg.agentName} session is running`)
        }
        const verdict = fileVerdict(cfg, check, file, baseline.checks)
        if (verdict === 'violated') {
          // Deferred: the file is shared with a live session's mount, so it is reset in place (same inode) instead of moved.
          if (!(deferFileCheck && neutralizeInPlace(i, check.name))) quarantine(i, check.name)
          commandKey = true
        } else if (verdict === 'failed') {
          checkFailed = true
        }
      }
    }
  })

  const incomplete = overflowed || untrusted || pinBroken || checkFailed
  const flag: Partial<SweepOutcome> = {
    ...(incomplete ? { incomplete: true, ...(untrusted ? { lostBaseline: true } : {}), ...(overflowed ? { overflowed: true as const } : {}) } : {}),
    ...(commandKey ? { commandKey: true } : {}),
    ...(checkFailed ? { checkFailed: true as const } : {}),
    ...(pinBroken ? { pinBroken: true as const } : {}),
    ...(fileCheckDeferred ? { fileCheckDeferred: true as const } : {}),
  }
  return summarize(cfg, moved, flag)
}

/** `base`, or `base.<n>` when something already has that name in `dir`: `renameSync` would silently replace it. */
function freeName(dir: string, base: string): string {
  for (let n = 0; n < 1000; n++) {
    const candidate = n === 0 ? base : `${base}.${n}`
    try {
      fs.lstatSync(path.join(dir, candidate))
    } catch {
      return candidate
    }
  }
  throw new Error('no free name in the quarantine folder')
}

/** Sweeps against an `open` baseline, or against nothing when the baseline was lost; a closed baseline or a first run needs no sweep. */
function sweepIfNeeded(cfg: GuardConfig, now: number, deferFileCheck = false): SweepOutcome {
  const { baseline, untrusted } = guardState(cfg)
  // `links: {}` too: with nothing known to be the user's, every symlink below the top level goes as well.
  if (untrusted) return sweep(cfg, { state: 'open', names: [], links: Object.create(null) as Record<string, string> }, now, true, deferFileCheck)
  return baseline?.state === 'open' ? sweep(cfg, baseline, now, false, deferFileCheck) : NO_QUARANTINE
}

/**
 * Called inside `prepare('plan')`. If the baseline is `open` (a crash or a missed stop) sweep first, then record
 * the current top-level names as `open`. Fails closed: if the guard cannot check, nothing starts. A lost baseline is
 * never replaced by one made from the current files, and what the sweep moved before a refusal travels with it.
 */
export function openGuard(cfg: GuardConfig, now: number = Date.now(), opts: GuardRunOptions = {}): AgentConfigResult {
  const { slug, logTag } = cfg
  let outcome: SweepOutcome | null = null
  try {
    // A deferred check is not blessed by this open: the new baseline keeps the recorded check baseline, so what the
    // earlier session left in the file is still compared with what was there before it.
    const kept = opts.deferFileCheck ? guardState(cfg).baseline : null
    outcome = sweepIfNeeded(cfg, now, opts.deferFileCheck)
    // The check could not finish (too much to walk, or no baseline to compare with): the baseline stays as it was.
    if (outcome.incomplete) {
      log.warn(`${logTag} the ${cfg.homeName} for ${slug} could not be fully checked; nothing was started`)
      return { ok: false, detail: outcome.overflowed && cfg.overflowRefused ? cfg.overflowRefused : cfg.openRefused, quarantine: outcome }
    }
    // The baseline first, then the marker: a failure in between must not leave a marker with no baseline, which reads as a lost one.
    const next = takeBaseline(cfg, 'open')
    // While deferred the live session may have planted a command key in the shared file, so the current file is never
    // blessed: the recorded checks (open or closed baseline) stay, or, with none, `{}` makes any command key new at the later check.
    if (opts.deferFileCheck && cfg.checkFile) next.checks = (kept?.checks ?? {}) as Record<string, unknown>
    writeBaseline(baselinePath(cfg), next)
    const marker = writeOwnedFile(activePath(cfg), '', 0o600, `the ${cfg.agentName} guard marker`)
    if (!marker.ok) throw new Error(marker.detail)
    return outcome.quarantined > 0 ? { ok: true, quarantine: outcome } : { ok: true }
  } catch (err) {
    log.warn(`${logTag} could not check the ${cfg.homeName} for ${slug}: ${String(err)}`)
    // A sweep that threw part-way reports what it had moved; after a finished sweep, say what it moved and that the check did not complete.
    const cause = err instanceof GuardSweepError ? err.cause : err
    const partial = err instanceof GuardSweepError && err.outcome.quarantined > 0 ? err.outcome : outcome
    const detail = cause instanceof GuardOverflowError && cfg.overflowRefused ? cfg.overflowRefused : cfg.openRefused
    return partial ? { ok: false, detail, quarantine: { ...partial, incomplete: true } } : { ok: false, detail }
  }
}

/**
 * Called after a *confirmed* stop, and in reconcile: sweep against an `open` baseline, then write `closed`. A sweep
 * that throws leaves the baseline `open` for the next prepare. A sweep that finished but could not close (too much to
 * record, or a failed write) returns its outcome as `incomplete`, so the user hears of it; the baseline stays `open`.
 */
export function closeGuard(cfg: GuardConfig, now: number = Date.now(), opts: GuardRunOptions = {}): QuarantineOutcome {
  const { fileCheckDeferred, ...outcome } = sweepIfNeeded(cfg, now, opts.deferFileCheck)
  if (outcome.incomplete) return outcome // what was found is moved and reported; the baseline stays `open` so the next check finishes the job
  // The sign-in check did not run: the baseline stays `open` as the marker, so it runs when the last session ends or on the next reconcile.
  if (fileCheckDeferred) return outcome
  try {
    writeBaseline(baselinePath(cfg), takeBaseline(cfg, 'closed'))
  } catch (err) {
    log.warn(`${cfg.logTag} could not record the closed baseline for ${cfg.slug}: ${String(err)}`)
    return { ...outcome, incomplete: true }
  }
  return outcome
}

/** Pure: a session ended (crash, power loss, daemon restart) without its closing sweep, or its baseline was lost. Reconcile then runs `closeGuard` once the container is down. */
export function guardIsOpen(cfg: GuardConfig): boolean {
  const { baseline, untrusted } = guardState(cfg)
  return untrusted || baseline?.state === 'open'
}

/**
 * Delete: the closing sweep runs before the baseline goes, so a file planted during the last session can't outlive
 * the evidence. If the sweep fails the baseline is kept (still `open`), and the failure is logged, never thrown.
 * When the container is not confirmed gone it may still be running: nothing is swept or closed, the baseline stays
 * `open`, and reconcile sweeps once the container is down.
 */
export function cleanupGuard(cfg: GuardConfig, containerAbsent = true, opts: GuardRunOptions = {}): void {
  const { slug, logTag } = cfg
  if (!containerAbsent) {
    log.warn(`${logTag} the ${cfg.agentName} container for ${slug} is not confirmed removed; the guard baseline is kept open`)
    cfg.clearState(true)
    return
  }
  let swept = true
  try {
    // Deferred (another session of the agent shares the sign-in file's mount): a violation is reset in place, never moved.
    const outcome = sweepIfNeeded(cfg, Date.now(), opts.deferFileCheck)
    if (outcome.quarantined > 0) log.info(`${logTag} delete sweep for ${slug} quarantined ${outcome.quarantined} entries`)
    // A lost baseline alone does not stop Delete: everything the sweep could see has been moved, and the state (marker
    // included) goes, which is the way back to a working sandbox. A walk over its bounds does stop it.
    // A pin mismatch alone (a nested root that was swapped and moved whole) is the same: the moved root stays moved, and the
    // next prepare records a fresh baseline and pins. A check that could not run is never blessed: the state stays.
    const recoverable = (outcome.lostBaseline || outcome.pinBroken) && !outcome.overflowed && !outcome.checkFailed
    if (outcome.incomplete && !recoverable) {
      swept = false
      log.warn(`${logTag} delete could not finish checking the ${cfg.homeName} for ${slug}`)
    }
  } catch (err) {
    swept = false
    log.warn(`${logTag} delete could not sweep the ${cfg.homeName} for ${slug}: ${String(err)}`)
  }
  cfg.clearState(!swept)
}
