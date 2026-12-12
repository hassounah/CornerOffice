import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  EXTRA_PACKAGE_RE,
  MAX_EXTRA_PACKAGES,
  PRIVILEGE_TOOL_PACKAGES,
  SUGGESTION_LIMIT,
  boundedLevenshtein,
  createApkIndexParser,
  isPrivilegeToolPackage,
  parseApkSelectFailures,
  rankPackageSuggestions,
} from '../main/services/sandbox-packages'
import type { PackageIndexData } from '../main/services/sandbox-packages'

function parse(lines: string[]): PackageIndexData {
  const parser = createApkIndexParser()
  for (const l of lines) parser.line(l)
  return parser.result()
}

function indexOf(names: string[], commands: Record<string, string[]> = {}): PackageIndexData {
  return { names, commands: new Map(Object.entries(commands)) }
}

describe('module imports', () => {
  it('has no runtime imports (only import type)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main', 'services', 'sandbox-packages.ts'), 'utf-8')
    const importLines = src.match(/^import .+$/gm) ?? []
    expect(importLines.length).toBeGreaterThan(0)
    for (const line of importLines) expect(line).toMatch(/^import type /)
    expect(src).not.toMatch(/\brequire\(|\bimport\(/)
  })
})

describe('EXTRA_PACKAGE_RE / constants', () => {
  it('accepts and rejects names', () => {
    expect(EXTRA_PACKAGE_RE.test('libstdc++-dev')).toBe(true)
    expect(EXTRA_PACKAGE_RE.test('Catch2')).toBe(false)
    expect(EXTRA_PACKAGE_RE.test('-x')).toBe(false)
    expect(EXTRA_PACKAGE_RE.test('a'.repeat(65))).toBe(false)
    // apk treats any argument containing `.apk` as a local file path.
    expect(EXTRA_PACKAGE_RE.test('foo.apk')).toBe(false)
    expect(EXTRA_PACKAGE_RE.test('x.apk.y')).toBe(false)
    expect(EXTRA_PACKAGE_RE.test('py3.12-apkit')).toBe(true)
    expect(MAX_EXTRA_PACKAGES).toBe(64)
    expect(SUGGESTION_LIMIT).toBe(8)
  })
})

describe('isPrivilegeToolPackage', () => {
  it('flags listed names only', () => {
    for (const p of PRIVILEGE_TOOL_PACKAGES) expect(isPrivilegeToolPackage(p)).toBe(true)
    expect(isPrivilegeToolPackage('gosu')).toBe(true)
    expect(isPrivilegeToolPackage('runuser')).toBe(true)
    expect(isPrivilegeToolPackage('ripgrep')).toBe(false)
    expect(isPrivilegeToolPackage('sudo-extra')).toBe(false)
  })
})

describe('createApkIndexParser', () => {
  it('collapses multiple versions of a package', () => {
    const r = parse(['P:foo', 'V:1', '', 'P:foo', 'V:2', '', 'P:bar', ''])
    expect(r.names).toEqual(['bar', 'foo'])
  })

  it('keeps only cmd: tokens, split at =', () => {
    const r = parse(['P:ripgrep', 'p:so:libc.so.6=6 cmd:rg=15.1-r0 pc:foo=1 cmd:rg2', ''])
    expect([...r.commands.keys()].sort()).toEqual(['rg', 'rg2'])
    expect(r.commands.get('rg')).toEqual(['ripgrep'])
  })

  it('maps a command provided by several packages to a sorted, deduped list', () => {
    const r = parse(['P:sudo-rs', 'p:cmd:su=1', '', 'P:heimdal', 'p:cmd:su=1', '', 'P:heimdal', 'p:cmd:su=2', ''])
    expect(r.commands.get('su')).toEqual(['heimdal', 'sudo-rs'])
  })

  it('drops upper-case package names and their commands', () => {
    const r = parse(['P:Catch2', 'p:cmd:catch=1 cmd:Catch=1', '', 'P:ok', ''])
    expect(r.names).toEqual(['ok'])
    expect(r.commands.size).toBe(0)
  })

  it('drops upper-case command names of kept packages', () => {
    const r = parse(['P:pkg', 'p:cmd:Foo=1 cmd:foo=1', ''])
    expect([...r.commands.keys()]).toEqual(['foo'])
  })

  it('ignores a block without P: and resets on a blank line', () => {
    const r = parse(['p:cmd:orphan=1', 'V:1', '', 'P:a', '', 'p:cmd:after-blank=1', 'P:b', 'p:cmd:x=1', ''])
    expect(r.commands.has('orphan')).toBe(false)
    expect(r.commands.has('after-blank')).toBe(false)
    expect(r.commands.get('x')).toEqual(['b'])
  })

  it('does not attach commands to a skipped (invalid) package', () => {
    const r = parse(['P:Bad', 'p:cmd:ok=1', ''])
    expect(r.commands.size).toBe(0)
  })

  it('is safe for a command named constructor', () => {
    const r = parse(['P:evil', 'p:cmd:constructor=1 cmd:__proto__=1', ''])
    expect(r.commands.get('constructor')).toEqual(['evil'])
    expect(r.commands.get('__proto__')).toBeUndefined() // not regex-valid (leading underscore)
    expect(({} as Record<string, unknown>).evil).toBeUndefined()
  })

  it('size() counts distinct names, commands and command→provider pairs so far', () => {
    const parser = createApkIndexParser()
    expect(parser.size()).toEqual({ names: 0, commands: 0, pairs: 0 })
    for (const l of ['P:a', 'p:cmd:x=1 cmd:y=1', '', 'P:a', 'p:cmd:x=1', '', 'P:b', 'p:cmd:x=2', '']) parser.line(l)
    // a→x, a→y, b→x; the repeated a→x is not counted twice
    expect(parser.size()).toEqual({ names: 2, commands: 2, pairs: 3 })
  })

  it('ignores other lines and p: lines without cmd', () => {
    const r = parse(['P:a', 'D:b c', 'p:so:x=1', 'p:cmd:nocmd', ''])
    expect(r.names).toEqual(['a'])
    expect(r.commands.get('nocmd')).toEqual(['a'])
  })
})

describe('boundedLevenshtein', () => {
  it('handles identity, edits and empties', () => {
    expect(boundedLevenshtein('abc', 'abc', 2)).toBe(0)
    expect(boundedLevenshtein('abc', 'abcd', 2)).toBe(1)
    expect(boundedLevenshtein('abcd', 'abc', 2)).toBe(1)
    expect(boundedLevenshtein('abc', 'abd', 2)).toBe(1)
    expect(boundedLevenshtein('ripgrpe', 'ripgrep', 2)).toBe(2)
    expect(boundedLevenshtein('', 'ab', 2)).toBe(2)
    expect(boundedLevenshtein('ab', '', 2)).toBe(2)
    expect(boundedLevenshtein('', '', 1)).toBe(0)
  })

  it('returns > max when exceeded', () => {
    expect(boundedLevenshtein('abc', 'abcdef', 2)).toBeGreaterThan(2) // length gap
    expect(boundedLevenshtein('abcdef', 'uvwxyz', 2)).toBeGreaterThan(2) // row early exit
    expect(boundedLevenshtein('kitten', 'sitting', 2)).toBeGreaterThan(2)
  })
})

describe('rankPackageSuggestions', () => {
  const names = [
    'ripgrep', 'ripgrep-doc', 'postgresql-16', 'postgresql-16-client', 'postgresql-16-client-doc', 'postgresql-17',
    'postgres-exporter', 'sqlite', 'sqlite-libs', 'mysql-client', 'libsql', 'sqlx-cli', 'ripgrep-bash-completion',
    'python-3.12', 'nodejs', 'git', 'gitk', 'curl', 'jq', 'sudo', 'sudo-rs', 'opendoas', 'ripcord', 'rg-extra',
    'psql-tools', 'pgrep', 'wget', 'make', 'bash', 'zsh',
  ]
  const idx = indexOf(names, { rg: ['ripgrep'], psql: ['postgresql-16-client', 'psql-tools'], su: ['sudo-rs'] })

  it('ranks a command match first, with the command field', () => {
    const r = rankPackageSuggestions('rg', idx)
    expect(r[0]).toEqual({ name: 'ripgrep', command: 'rg' })
  })

  it('orders tiers: command, prefix, substring, edit distance', () => {
    const i = indexOf(['gat', 'xgit', 'gitk', 'gt', 'git-lfs', 'other'], { git: ['zgit-tool'] })
    expect(rankPackageSuggestions('git', i).map((s) => s.name)).toEqual(['zgit-tool', 'gitk', 'git-lfs', 'xgit', 'gt', 'gat'])
  })

  it('dedupes across tiers, first tier wins', () => {
    const r = rankPackageSuggestions('psql', idx)
    expect(r.filter((s) => s.name === 'psql-tools')).toEqual([{ name: 'psql-tools', command: 'psql' }])
    expect(r.map((s) => s.name)).toEqual([...new Set(r.map((s) => s.name))])
  })

  it('orders within a tier by length then alphabetically', () => {
    const r = rankPackageSuggestions('postgres', idx).map((s) => s.name)
    expect(r.slice(0, 3)).toEqual(['postgresql-16', 'postgresql-17', 'postgres-exporter'].sort((a, b) => a.length - b.length || (a < b ? -1 : 1)))
    expect(r.indexOf('postgresql-16')).toBeLessThan(r.indexOf('postgresql-16-client-doc'))
  })

  it('finds substring matches after prefix matches', () => {
    const r = rankPackageSuggestions('sql', idx).map((s) => s.name)
    expect(r).toContain('sqlite')
    expect(r).toContain('mysql-client')
    expect(r.indexOf('sqlite')).toBeLessThan(r.indexOf('mysql-client'))
  })

  it('catches a typo via edit distance', () => {
    const r = rankPackageSuggestions('ripgrpe', idx).map((s) => s.name)
    expect(r).toContain('ripgrep')
  })

  it('caps at the default and custom limits', () => {
    const many = indexOf(Array.from({ length: 30 }, (_, i) => `lib${String(i).padStart(2, '0')}`))
    expect(rankPackageSuggestions('lib', many)).toHaveLength(8)
    expect(rankPackageSuggestions('lib', many, 3)).toHaveLength(3)
    expect(rankPackageSuggestions('lib', many, 0)).toEqual([])
  })

  it('stops inside the command tier and the substring tier when the limit is reached', () => {
    const i = indexOf(['a1', 'a2'], { zz: ['b1', 'b2', 'b3'] })
    expect(rankPackageSuggestions('zz', i, 2).map((s) => s.name)).toEqual(['b1', 'b2'])
    const j = indexOf(['xaz1', 'xaz2', 'xaz3'])
    expect(rankPackageSuggestions('az', j, 2)).toHaveLength(2)
  })

  it('applies max distance 1 for queries of length <= 4 and 2 otherwise', () => {
    const i = indexOf(['abcd', 'abxx', 'abcdefg', 'abcdxxg'])
    expect(rankPackageSuggestions('abce', i).map((s) => s.name)).toEqual(['abcd']) // abxx is distance 2
    const j = indexOf(['abcdefg', 'abxdefg', 'abxxefg'])
    // abcdefg: 1, abxdefg: 2, abxxefg: 3 (excluded)
    expect(rankPackageSuggestions('abcdexg', j).map((s) => s.name)).toEqual(['abcdefg', 'abxdefg'])
  })

  it('returns nothing for nonsense', () => {
    expect(rankPackageSuggestions('qqqqzzzzxxxx', idx)).toEqual([])
  })
})

describe('parseApkSelectFailures', () => {
  const raw = [
    'ERROR: unable to select packages:',
    '  nosuchpkg-xyz (no such package):',
    '    required by: world[nosuchpkg-xyz]',
  ]
  const buildkit = raw.map((l, i) => (i === 0 ? '#9 0.512 ' : '#9 0.513 ') + l)
  const summary = raw.map((l) => '0.512 ' + l)

  it('parses raw apk output', () => {
    expect(parseApkSelectFailures(raw, ['nosuchpkg-xyz', 'git'])).toEqual(['nosuchpkg-xyz'])
  })

  it('parses BuildKit step output', () => {
    expect(parseApkSelectFailures(buildkit, ['nosuchpkg-xyz'])).toEqual(['nosuchpkg-xyz'])
  })

  it('parses BuildKit error summary', () => {
    expect(parseApkSelectFailures(summary, ['nosuchpkg-xyz'])).toEqual(['nosuchpkg-xyz'])
  })

  it('dedupes two blocks', () => {
    expect(parseApkSelectFailures([...buildkit, '#9 ERROR: process failed', ...summary], ['nosuchpkg-xyz'])).toEqual(['nosuchpkg-xyz'])
  })

  it('maps a conflict entry to the configured package, not a longer name', () => {
    const lines = [
      'ERROR: unable to select packages:',
      '  foo-1.2-r0 (conflicts: bar-1.0):',
      '    breaks: world[foo]',
      '  foo-bar-1.0 (no such package):',
    ]
    expect(parseApkSelectFailures(lines, ['foo'])).toEqual(['foo'])
    expect(parseApkSelectFailures(lines.slice(0, 1).concat(lines[3]), ['foo'])).toEqual([])
  })

  it('does not blame a non-configured core package', () => {
    const lines = ['ERROR: unable to select packages:', '  python-3.12 (no such package):']
    expect(parseApkSelectFailures(lines, ['git'])).toEqual([])
  })

  it('returns [] without an unable-to-select block', () => {
    expect(parseApkSelectFailures(['  nosuchpkg-xyz (no such package):', 'hello'], ['nosuchpkg-xyz'])).toEqual([])
    expect(parseApkSelectFailures([], ['x'])).toEqual([])
  })

  it('ends the block at the first non-indented line and skips non-entry lines', () => {
    const lines = [
      'ERROR: unable to select packages:',
      '  not an entry',
      'ERROR: other',
      '  git (no such package):',
    ]
    expect(parseApkSelectFailures(lines, ['git'])).toEqual([])
  })

  it('caps at 64 and sorts', () => {
    const configured = Array.from({ length: 80 }, (_, i) => `pkg${String(i).padStart(2, '0')}`)
    const lines = ['ERROR: unable to select packages:', ...configured.map((p) => `  ${p} (no such package):`)]
    const out = parseApkSelectFailures(lines, configured)
    expect(out).toHaveLength(MAX_EXTRA_PACKAGES)
    expect(out).toEqual([...out].sort())
  })
})
