import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import log from 'electron-log/main'
import {
  ensureDir,
  ensureFile,
  entryState,
  findHostSocket,
  homeIsCaseInsensitive,
  homeIsRealDir,
  preexistingNameSetFiles,
  verifyMountSources,
  walkHostSockets,
  writeOwnedFile,
} from '../../main/agents/home-mount'

vi.mock('electron-log/main', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'co-home-mount-'))
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('entryState and homeIsRealDir', () => {
  it('reports ok, missing, symlink and wrong-type from lstat only', () => {
    fs.mkdirSync(path.join(tmp, 'd'))
    fs.writeFileSync(path.join(tmp, 'f'), '')
    fs.symlinkSync(path.join(tmp, 'd'), path.join(tmp, 'link'))
    expect(entryState(path.join(tmp, 'd'), 'dir')).toBe('ok')
    expect(entryState(path.join(tmp, 'f'), 'file')).toBe('ok')
    expect(entryState(path.join(tmp, 'nope'), 'file')).toBe('missing')
    expect(entryState(path.join(tmp, 'link'), 'dir')).toBe('symlink')
    expect(entryState(path.join(tmp, 'f'), 'dir')).toBe('wrong-type')
  })

  it('treats a symlinked home as not a real dir', () => {
    fs.mkdirSync(path.join(tmp, 'real'))
    fs.symlinkSync(path.join(tmp, 'real'), path.join(tmp, 'home'))
    expect(homeIsRealDir(path.join(tmp, 'real'))).toBe(true)
    expect(homeIsRealDir(path.join(tmp, 'home'))).toBe(false)
    expect(homeIsRealDir(path.join(tmp, 'missing'))).toBe(false)
  })
})

describe('ensureFile, ensureDir, writeOwnedFile', () => {
  it('creates once, never overwrites, and names the caller-supplied path on a problem', () => {
    const file = path.join(tmp, 'a')
    expect(ensureFile(file, 0o600, '~/.pi/a')).toEqual({ ok: true })
    fs.writeFileSync(file, 'keep')
    expect(ensureFile(file, 0o600, '~/.pi/a')).toEqual({ ok: true })
    expect(fs.readFileSync(file, 'utf8')).toBe('keep')

    fs.mkdirSync(path.join(tmp, 'dir'))
    const wrong = ensureFile(path.join(tmp, 'dir'), 0o600, '~/.pi/dir')
    expect(wrong).toEqual({ ok: false, detail: "~/.pi/dir isn't a regular file. Fix or remove it, then Start again." })
  })

  it('creates a dir with the exact mode and refuses a symlink', () => {
    const dir = path.join(tmp, 'd')
    expect(ensureDir(dir, 0o700, '~/.pi/d')).toEqual({ ok: true })
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    fs.symlinkSync(dir, path.join(tmp, 'l'))
    expect(ensureDir(path.join(tmp, 'l'), 0o700, '~/.pi/l')).toEqual({
      ok: false,
      detail: '~/.pi/l is a symbolic link. Replace it with a real file or folder, then Start again.',
    })
  })

  it('reports could-not-create when the parent is missing', () => {
    const result = ensureDir(path.join(tmp, 'x', 'y'), 0o700, '~/.pi/x/y')
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.detail).toContain("~/.pi/x/y couldn't be created")
  })

  it('rewrites an owned file in place and fails on a planted symlink', () => {
    const file = path.join(tmp, 'o')
    expect(writeOwnedFile(file, 'one', 0o600, 'o')).toEqual({ ok: true })
    expect(writeOwnedFile(file, 'two', 0o600, 'o')).toEqual({ ok: true })
    expect(fs.readFileSync(file, 'utf8')).toBe('two')
    fs.symlinkSync(file, path.join(tmp, 'l'))
    const result = writeOwnedFile(path.join(tmp, 'l'), 'x', 0o600, '~/.pi/l')
    expect(result.ok === false && result.detail).toContain('~/.pi/l is a symbolic link')
  })
})

describe('verifyMountSources', () => {
  const entries = [
    { name: 'extensions', kind: 'dir' as const },
    { name: 'AGENTS.md', kind: 'file' as const },
  ]

  it('passes real entries and missing ones', () => {
    fs.mkdirSync(path.join(tmp, 'extensions'))
    expect(verifyMountSources(tmp, '~/.pi', entries)).toEqual({ ok: true })
  })

  it('uses the given label in the message', () => {
    fs.mkdirSync(path.join(tmp, 'elsewhere'))
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(tmp, 'extensions'))
    const result = verifyMountSources(tmp, '~/.pi/agent', entries)
    expect(result).toEqual({
      ok: false,
      detail: '~/.pi/agent/extensions is a symbolic link. Replace it with a real file or folder, then Start again.',
    })
  })

  it('checks name-set files only when a predicate is given', () => {
    fs.writeFileSync(path.join(tmp, 'real.cfg'), '')
    fs.symlinkSync(path.join(tmp, 'real.cfg'), path.join(tmp, 'x.cfg'))
    const inNameSet = (name: string): boolean => name.endsWith('.cfg')
    expect(verifyMountSources(tmp, '~/.pi', [])).toEqual({ ok: true })
    const result = verifyMountSources(tmp, '~/.pi', [], inNameSet)
    expect(result.ok === false && result.detail).toContain('~/.pi/x.cfg is a symbolic link')
  })

  it('treats an unreadable home as ok for the name-set pass', () => {
    expect(verifyMountSources(path.join(tmp, 'missing'), '~/.pi', [], () => true)).toEqual({ ok: true })
  })
})

describe('homeIsCaseInsensitive', () => {
  it('is false on a case-sensitive filesystem for a non-config.toml probe', () => {
    fs.writeFileSync(path.join(tmp, 'settings.json'), '')
    // A real case-sensitive tmpfs/ext4 has no SETTINGS.JSON, so the second lstat throws.
    expect(homeIsCaseInsensitive(tmp, 'settings.json')).toBe(false)
  })

  it('is true when the upper-cased probe is the same inode', () => {
    fs.writeFileSync(path.join(tmp, 'settings.json'), '')
    fs.linkSync(path.join(tmp, 'settings.json'), path.join(tmp, 'SETTINGS.JSON'))
    expect(homeIsCaseInsensitive(tmp, 'settings.json')).toBe(true)
  })

  it('is false when the probe file is missing', () => {
    expect(homeIsCaseInsensitive(tmp, 'settings.json')).toBe(false)
  })
})

describe('preexistingNameSetFiles', () => {
  it('returns sorted regular files matching the predicate, skipping symlinks and dirs', () => {
    fs.writeFileSync(path.join(tmp, 'b.cfg'), '')
    fs.writeFileSync(path.join(tmp, 'a.cfg'), '')
    fs.writeFileSync(path.join(tmp, 'other'), '')
    fs.mkdirSync(path.join(tmp, 'd.cfg'))
    fs.symlinkSync(path.join(tmp, 'a.cfg'), path.join(tmp, 'l.cfg'))
    expect(preexistingNameSetFiles(tmp, (n) => n.endsWith('.cfg'))).toEqual(['a.cfg', 'b.cfg'])
  })

  it('returns an empty list for a missing home', () => {
    expect(preexistingNameSetFiles(path.join(tmp, 'missing'), () => true)).toEqual([])
  })
})

describe('findHostSocket', () => {
  it('finds a socket by relative path and honours a custom skip set at the top level only', async () => {
    const net = await import('net')
    fs.mkdirSync(path.join(tmp, 'skipme'))
    fs.mkdirSync(path.join(tmp, 'keep', 'sub'), { recursive: true })
    const server = net.createServer()
    const sock = path.join(tmp, 'keep', 'sub', 's.sock')
    await new Promise<void>((resolve) => server.listen(sock, resolve))
    try {
      expect(findHostSocket(tmp, new Set(['skipme']), '[t]')).toBe('keep/sub/s.sock')
      expect(findHostSocket(tmp, new Set(['keep']), '[t]')).toBeNull()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('does not look deeper than depth 2', async () => {
    const net = await import('net')
    fs.mkdirSync(path.join(tmp, 'a', 'b', 'c'), { recursive: true })
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(path.join(tmp, 'a', 'b', 'c', 's.sock'), resolve))
    try {
      expect(findHostSocket(tmp, new Set(), '[t]')).toBeNull()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('logs under the given tag and returns null when the entry cap is hit', () => {
    for (let i = 0; i < 5_001; i++) fs.writeFileSync(path.join(tmp, `f${i}`), '')
    expect(findHostSocket(tmp, new Set(), '[pi-sandbox-config]')).toBeNull()
    expect(log.warn).toHaveBeenCalledWith('[pi-sandbox-config] socket walk stopped after 5000 entries')
  })

  it('walkHostSockets reports an overflow, honours its own bounds, and findHostSocket keeps the default ones', () => {
    for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(tmp, `f${i}`), '')
    expect(walkHostSockets(tmp, new Set(), '[t]', { maxEntries: 5 })).toEqual({ socket: null, overflow: true })
    expect(walkHostSockets(tmp, new Set(), '[t]')).toEqual({ socket: null, overflow: false })
    fs.mkdirSync(path.join(tmp, 'a', 'b'), { recursive: true })
    expect(walkHostSockets(tmp, new Set(), '[t]', { maxDepth: 1 }).overflow).toBe(false)
  })

  it('returns null for an unreadable home', () => {
    expect(findHostSocket(path.join(tmp, 'missing'), new Set(), '[t]')).toBeNull()
  })
})
