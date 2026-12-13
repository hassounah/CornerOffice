// Pure helpers for the sandbox "extra packages" feature: the package name grammar, the
// APKINDEX line parser, suggestion ranking and the apk failure parser.
//
// No runtime imports: the renderer imports EXTRA_PACKAGE_RE and MAX_EXTRA_PACKAGES from here,
// so nothing Node-only may be pulled in. A test enforces this (type-only imports are erased).
import type { PackageSuggestion } from '../types/sandbox'

/**
 * A Wolfi package name accepted in `sandbox.extraPackages`; checked again in `buildArgv` before it reaches the Dockerfile.
 * Names containing `.apk` are rejected: apk treats such an argument as a local file path, not a package name.
 */
export const EXTRA_PACKAGE_RE = /^(?!.*\.apk)[a-z0-9][a-z0-9+._-]{0,63}$/

export const MAX_EXTRA_PACKAGES = 64
export const SUGGESTION_LIMIT = 8

/** Packages whose purpose is privilege escalation; allowed, but the UI warns (D6). Names verified in the index. */
export const PRIVILEGE_TOOL_PACKAGES: readonly string[] = [
  'sudo',
  'sudo-rs',
  'opendoas',
  'su-exec',
  'shadow-login',
  'util-linux-su',
  'polkit',
  'setpriv',
  'gosu',
  'runuser',
]

export function isPrivilegeToolPackage(name: string): boolean {
  return PRIVILEGE_TOOL_PACKAGES.includes(name)
}

export interface PackageIndexData {
  names: readonly string[]
  commands: ReadonlyMap<string, readonly string[]>
}

const CMD_PREFIX = 'cmd:'

/** Incremental APKINDEX line parser: feed lines in order, then take the result. */
export function createApkIndexParser(): {
  line(text: string): void
  /** Distinct names, commands and command→provider pairs seen so far, so a caller can stop a runaway index early. */
  size(): { names: number; commands: number; pairs: number }
  result(): PackageIndexData
} {
  const names = new Set<string>()
  const commands = new Map<string, Set<string>>()
  let pairs = 0
  // The package of the current block, or null when there is none or it is not addable.
  let current: string | null = null

  return {
    line(text: string): void {
      if (text === '') {
        current = null
        return
      }
      if (text.startsWith('P:')) {
        const name = text.slice(2)
        if (EXTRA_PACKAGE_RE.test(name)) {
          current = name
          names.add(name)
        } else {
          current = null
        }
        return
      }
      if (current === null || !text.startsWith('p:')) return
      for (const token of text.slice(2).split(' ')) {
        if (!token.startsWith(CMD_PREFIX)) continue
        const rest = token.slice(CMD_PREFIX.length)
        const eq = rest.indexOf('=')
        const command = eq === -1 ? rest : rest.slice(0, eq)
        if (!EXTRA_PACKAGE_RE.test(command)) continue
        let providers = commands.get(command)
        if (!providers) {
          providers = new Set<string>()
          commands.set(command, providers)
        }
        if (!providers.has(current)) {
          providers.add(current)
          pairs++
        }
      }
    },
    size(): { names: number; commands: number; pairs: number } {
      return { names: names.size, commands: commands.size, pairs }
    },
    result(): PackageIndexData {
      const sortedCommands = new Map<string, readonly string[]>()
      for (const [command, providers] of commands) sortedCommands.set(command, [...providers].sort())
      return { names: [...names].sort(), commands: sortedCommands }
    },
  }
}

/** Levenshtein distance, giving up early: any return value > max means "more than max". */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const curr = new Array<number>(b.length + 1)
    curr[0] = i
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      curr[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev = curr
  }
  return prev[b.length]
}

function byLengthThenName(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
}

/** Ranked suggestions for a (regex-valid, not exactly matching) query: command, prefix, substring, edit distance. */
export function rankPackageSuggestions(
  query: string,
  index: PackageIndexData,
  limit: number = SUGGESTION_LIMIT,
): PackageSuggestion[] {
  const out: PackageSuggestion[] = []
  const seen = new Set<string>()
  const push = (name: string, command: string | null): boolean => {
    if (!seen.has(name)) {
      seen.add(name)
      out.push({ name, command })
    }
    return out.length >= limit
  }
  if (limit <= 0) return out

  const providers = index.commands.get(query)
  if (providers) {
    for (const name of [...providers].sort(byLengthThenName)) {
      if (push(name, query)) return out
    }
  }

  const prefix: string[] = []
  const substring: string[] = []
  for (const name of index.names) {
    if (name.startsWith(query)) prefix.push(name)
    else if (name.includes(query)) substring.push(name)
  }
  for (const name of prefix.sort(byLengthThenName)) {
    if (push(name, null)) return out
  }
  for (const name of substring.sort(byLengthThenName)) {
    if (push(name, null)) return out
  }

  const max = query.length <= 4 ? 1 : 2
  const near: Array<{ name: string; distance: number }> = []
  for (const name of index.names) {
    if (seen.has(name) || Math.abs(name.length - query.length) > max) continue
    const distance = boundedLevenshtein(query, name, max)
    if (distance <= max) near.push({ name, distance })
  }
  near.sort((x, y) => x.distance - y.distance || byLengthThenName(x.name, y.name))
  for (const { name } of near) {
    if (push(name, null)) return out
  }
  return out
}

const BUILDKIT_PREFIX_RE = /^(?:#\d+ )?(?:\d+(?:\.\d+)? )?/
const SELECT_HEADER = 'ERROR: unable to select packages:'
const SELECT_ENTRY_RE = /^ {2}(\S+) \((.+)\):?$/

function matchesConfigured(token: string, configured: string): boolean {
  if (token === configured) return true
  if (!token.startsWith(configured + '-')) return false
  const next = token.charAt(configured.length + 1)
  return next >= '0' && next <= '9'
}

/**
 * Names of the configured extra packages that apk reported as unselectable. Only configured names
 * are returned (never text from the log), sorted, deduped and capped.
 */
export function parseApkSelectFailures(lines: readonly string[], configured: readonly string[]): string[] {
  const failed = new Set<string>()
  let inBlock = false
  for (const raw of lines) {
    const line = raw.replace(BUILDKIT_PREFIX_RE, '')
    if (line.startsWith(SELECT_HEADER)) {
      inBlock = true
      continue
    }
    if (!inBlock) continue
    if (!line.startsWith('  ')) {
      inBlock = false
      continue
    }
    const match = SELECT_ENTRY_RE.exec(line)
    if (!match) continue
    const token = match[1]
    for (const p of configured) {
      if (matchesConfigured(token, p)) failed.add(p)
    }
  }
  return [...failed].sort().slice(0, MAX_EXTRA_PACKAGES)
}
