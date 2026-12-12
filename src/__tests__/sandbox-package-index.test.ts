import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'

const mockLog = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}))
vi.mock('electron-log/main', () => ({ default: mockLog }))

import {
  CACHE_VERSION,
  MAX_CACHE_FILE_BYTES,
  WOLFI_INDEX_BASE,
  apkArch,
  createPackageIndexService,
  readTarMember,
  splitLines,
} from '../main/services/sandbox-package-index'
import type { PackageIndexLimits } from '../main/services/sandbox-package-index'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function tarHeader(name: string, size: number, typeflag = '0', sizeField?: string): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 'utf-8')
  h.write(sizeField ?? size.toString(8).padStart(11, '0'), 124, 'latin1')
  h.write(typeflag === '\0' ? '\0' : typeflag, 156, 'latin1')
  return h
}

function tarMember(name: string, body: Buffer, typeflag = '0', sizeField?: string): Buffer {
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512)
  return Buffer.concat([tarHeader(name, body.length, typeflag, sizeField), body, pad])
}

const END = Buffer.alloc(1024)

function indexText(count: number, extra = ''): string {
  const blocks: string[] = []
  for (let i = 0; i < count; i++) {
    const cmd = i === 0 ? ' cmd:rg=1' : ''
    blocks.push(`C:Q1x\nP:pkg-${String(i).padStart(5, '0')}\nV:1.0-r0\np:so:libc.so.6=6${cmd}\n`)
  }
  blocks.push('P:ripgrep\nV:1\np:cmd:rg=15\n')
  return blocks.join('\n') + '\n' + extra
}

/** Like the real file: signature member gzipped separately, then APKINDEX + DESCRIPTION. */
function archive(index: string): Buffer {
  const sig = zlib.gzipSync(Buffer.concat([tarMember('.SIGN.RSA256.x.rsa.pub', Buffer.from('sig'))]))
  const main = zlib.gzipSync(Buffer.concat([tarMember('APKINDEX', Buffer.from(index)), tarMember('DESCRIPTION', Buffer.from('d')), END]))
  return Buffer.concat([sig, main])
}

async function* chunked(buf: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size)
}

async function collect(gen: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const c of gen) parts.push(c)
  return Buffer.concat(parts)
}

async function collectLines(gen: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = []
  for await (const l of gen) out.push(l)
  return out
}

function response(body: Buffer | ReadableStream | null, init: { status?: number; url?: string; headers?: Record<string, string> } = {}): Response {
  const res = new Response(Buffer.isBuffer(body) ? new Uint8Array(body) : body, { status: init.status ?? 200, headers: init.headers })
  Object.defineProperty(res, 'url', { value: init.url ?? `${WOLFI_INDEX_BASE}/x86_64/APKINDEX.tar.gz` })
  return res
}

const SMALL: Partial<PackageIndexLimits> = { minPackages: 5 }

let dir: string
let cacheDir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-pkgidx-'))
  cacheDir = path.join(dir, 'cache')
  vi.clearAllMocks()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

type FetchImpl = (url: string, init: { signal: AbortSignal }) => Promise<Response>

function service(fetchImpl: FetchImpl, limits: Partial<PackageIndexLimits> = SMALL, arch: NodeJS.Architecture = 'x64') {
  const fetchFn = vi.fn(fetchImpl)
  const svc = createPackageIndexService({
    cacheDir,
    arch,
    fetch: fetchFn,
    now: () => new Date('2026-12-11T13:00:00.000Z'),
    limits,
  })
  return { svc, fetchFn }
}

const cacheFile = () => path.join(cacheDir, 'wolfi-packages-x86_64.json')
const goodArchive = () => archive(indexText(10))

function writeCache(overrides: Record<string, unknown> = {}): void {
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.writeFileSync(
    cacheFile(),
    JSON.stringify({
      version: CACHE_VERSION,
      arch: 'x86_64',
      source: 'x',
      fetchedAt: '2026-01-01T00:00:00.000Z',
      names: ['cached-one', 'ripgrep'],
      commands: { rg: ['ripgrep'] },
      ...overrides,
    }),
  )
}

// ---------------------------------------------------------------------------

describe('apkArch', () => {
  it('maps x64 and arm64, rejects others', () => {
    expect(apkArch('x64')).toBe('x86_64')
    expect(apkArch('arm64')).toBe('aarch64')
    expect(apkArch('ia32')).toBeNull()
    expect(apkArch('arm')).toBeNull()
  })
})

describe('readTarMember', () => {
  const tar = Buffer.concat([
    tarMember('first', Buffer.from('x'.repeat(700))),
    tarMember('APKINDEX', Buffer.from('hello\nworld\n')),
    tarMember('DESCRIPTION', Buffer.from('d')),
    END,
  ])

  it.each([1, 7, 512, 100000])('finds the member with %i-byte chunks', async (size) => {
    expect((await collect(readTarMember(chunked(tar, size), 'APKINDEX'))).toString()).toBe('hello\nworld\n')
  })

  it('accepts a NUL typeflag and a space-padded size', async () => {
    const t = Buffer.concat([tarMember('APKINDEX', Buffer.from('abc'), '\0', '      3 \0'), END])
    expect((await collect(readTarMember(chunked(t, 5), 'APKINDEX'))).toString()).toBe('abc')
  })

  it('throws bad-archive for a missing member (end block)', async () => {
    const t = Buffer.concat([tarMember('other', Buffer.from('x')), END])
    await expect(collect(readTarMember(chunked(t, 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
  })

  it('throws bad-archive when the stream ends early', async () => {
    await expect(collect(readTarMember(chunked(Buffer.alloc(0), 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
    await expect(collect(readTarMember(chunked(tar.subarray(0, 600), 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
    const truncatedBody = tarMember('APKINDEX', Buffer.from('x'.repeat(100))).subarray(0, 520)
    await expect(collect(readTarMember(chunked(truncatedBody, 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
  })

  it('throws bad-archive for a non-octal size', async () => {
    const t = Buffer.concat([tarMember('APKINDEX', Buffer.from('x'), '0', '99999999999'), END])
    await expect(collect(readTarMember(chunked(t, 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
  })

  it('ignores a directory entry with the same name', async () => {
    const t = Buffer.concat([tarMember('APKINDEX', Buffer.alloc(0), '5'), END])
    await expect(collect(readTarMember(chunked(t, 64), 'APKINDEX'))).rejects.toThrow('bad-archive')
  })
})

describe('splitLines', () => {
  it('splits lines across chunks, with a final line lacking a newline', async () => {
    const lines = await collectLines(splitLines(chunked(Buffer.from('a\nbb\n\nccc'), 2), 100))
    expect(lines).toEqual(['a', 'bb', '', 'ccc'])
  })

  it('has no trailing empty line when the input ends with a newline', async () => {
    expect(await collectLines(splitLines(chunked(Buffer.from('a\nb\n'), 3), 100))).toEqual(['a', 'b'])
  })

  it('decodes multi-byte characters split across chunks', async () => {
    expect(await collectLines(splitLines(chunked(Buffer.from('é\n', 'utf-8'), 1), 100))).toEqual(['é'])
  })

  it('enforces the line cap', async () => {
    await expect(collectLines(splitLines(chunked(Buffer.from('x'.repeat(50)), 7), 10))).rejects.toThrow('bad-archive')
    await expect(collectLines(splitLines(chunked(Buffer.from('ok\n' + 'x'.repeat(50)), 7), 10))).rejects.toThrow('bad-archive')
  })
})

describe('fetch and cache', () => {
  it('fetches on first lookup, writes a 0600 cache, and reports info', async () => {
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    expect(await svc.info()).toEqual({ fetchedAt: null, packageCount: null })
    expect(await svc.lookup('ripgrep')).toEqual({ status: 'found', name: 'ripgrep' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn.mock.calls[0][0]).toBe(`${WOLFI_INDEX_BASE}/x86_64/APKINDEX.tar.gz`)

    expect(fs.statSync(cacheFile()).mode & 0o777).toBe(0o600)
    expect(fs.statSync(cacheDir).mode & 0o777).toBe(0o700)
    expect(fs.existsSync(cacheFile() + '.tmp')).toBe(false)
    const written = JSON.parse(fs.readFileSync(cacheFile(), 'utf-8'))
    expect(written.version).toBe(1)
    expect(written.arch).toBe('x86_64')
    expect(written.names).toContain('pkg-00003')
    expect(written.commands.rg).toEqual(['pkg-00000', 'ripgrep'])
    expect(await svc.info()).toEqual({ fetchedAt: '2026-12-11T13:00:00.000Z', packageCount: 11 })
  })

  it('reads a real-size index streamed in 64 KB chunks (the tar reader drains, never aborts the pipeline)', async () => {
    // Regression for the review's C1: returning right after the APKINDEX member destroyed the
    // still-open gunzip/body streams and pipeline rejected with ABORT_ERR. Small fixtures hid it.
    const big = archive(indexText(60_000))
    let offset = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= big.length) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(big.subarray(offset, offset + 64 * 1024)))
        offset += 64 * 1024
      },
    })
    const { svc } = service(async () => response(body))
    const r = await svc.refresh()
    expect(r).toMatchObject({ ok: true, packageCount: 60_001 })
    expect(offset).toBeGreaterThanOrEqual(big.length) // the whole body was consumed
  }, 30_000)

  it('uses the aarch64 url on arm64', async () => {
    const { svc, fetchFn } = service(async () => response(goodArchive()), SMALL, 'arm64')
    await svc.lookup('x')
    expect(fetchFn.mock.calls[0][0]).toContain('/aarch64/')
    expect(fs.existsSync(path.join(cacheDir, 'wolfi-packages-aarch64.json'))).toBe(true)
  })

  it('returns suggestions, including by command', async () => {
    const { svc } = service(async () => response(goodArchive()))
    const r = await svc.lookup('rg')
    expect(r.status).toBe('suggestions')
    if (r.status === 'suggestions') {
      expect(r.suggestions.slice(0, 2)).toEqual([
        { name: 'ripgrep', command: 'rg' },
        { name: 'pkg-00000', command: 'rg' },
      ])
    }
  })

  it('returns no suggestions for a name outside the grammar', async () => {
    const { svc } = service(async () => response(goodArchive()))
    expect(await svc.lookup('Bad Name')).toEqual({ status: 'suggestions', suggestions: [] })
  })

  it('keeps going after a failed cache write and warns', async () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(cacheDir, 'a file where the dir should be')
    const { svc } = service(async () => response(goodArchive()))
    expect(await svc.lookup('ripgrep')).toEqual({ status: 'found', name: 'ripgrep' })
    expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining('could not write the package index cache'))
  })

  it('uses an existing valid cache with zero fetches', async () => {
    writeCache()
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    expect(await svc.lookup('cached-one')).toEqual({ status: 'found', name: 'cached-one' })
    expect(await svc.lookup('rg')).toMatchObject({ status: 'suggestions' })
    expect(await svc.info()).toEqual({ fetchedAt: '2026-01-01T00:00:00.000Z', packageCount: 2 })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('info reads the cache without fetching', async () => {
    writeCache()
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    expect((await svc.info()).packageCount).toBe(2)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  describe.each([
    ['invalid JSON', () => fs.writeFileSync(cacheFile(), '{nope')],
    ['wrong version', () => writeCache({ version: 2 })],
    ['wrong arch', () => writeCache({ arch: 'aarch64' })],
    ['bad name', () => writeCache({ names: ['Bad'] })],
    ['bad fetchedAt', () => writeCache({ fetchedAt: 'yesterday' })],
    ['empty command list', () => writeCache({ commands: { rg: [] } })],
    ['oversized file', () => {
      fs.mkdirSync(cacheDir, { recursive: true })
      fs.writeFileSync(cacheFile(), Buffer.alloc(MAX_CACHE_FILE_BYTES + 1, 0x20))
    }],
  ])('invalid cache: %s', (_label, setup) => {
    it('is treated as absent and fetched once', async () => {
      fs.mkdirSync(cacheDir, { recursive: true })
      setup()
      const { svc, fetchFn } = service(async () => response(goodArchive()))
      expect(await svc.lookup('ripgrep')).toEqual({ status: 'found', name: 'ripgrep' })
      expect(fetchFn).toHaveBeenCalledTimes(1)
      expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining('invalid package index cache'))
    })
  })

  it('does not follow a symlinked cache file', async () => {
    writeCache()
    const real = path.join(dir, 'real.json')
    fs.renameSync(cacheFile(), real)
    fs.symlinkSync(real, cacheFile())
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    await svc.lookup('x')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('refresh replaces the cache and the in-memory index', async () => {
    writeCache()
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    expect(await svc.lookup('pkg-00001')).toMatchObject({ status: 'suggestions' })
    const r = await svc.refresh()
    expect(r).toEqual({ ok: true, fetchedAt: '2026-12-11T13:00:00.000Z', packageCount: 11 })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(await svc.lookup('pkg-00001')).toEqual({ status: 'found', name: 'pkg-00001' })
    expect(JSON.parse(fs.readFileSync(cacheFile(), 'utf-8')).names).toContain('pkg-00001')
  })

  it('a failed refresh keeps the old cache in use', async () => {
    writeCache()
    const { svc } = service(async () => response(null, { status: 503 }))
    expect(await svc.lookup('cached-one')).toMatchObject({ status: 'found' })
    expect(await svc.refresh()).toEqual({ ok: false, reason: 'fetch-failed' })
    expect(await svc.lookup('cached-one')).toMatchObject({ status: 'found' })
    expect(JSON.parse(fs.readFileSync(cacheFile(), 'utf-8')).names).toEqual(['cached-one', 'ripgrep'])
    expect(await svc.info()).toMatchObject({ packageCount: 2 })
  })

  it('a lookup during a refresh answers from the current index without waiting', async () => {
    writeCache()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const { svc, fetchFn } = service(async () => {
      await gate
      return response(goodArchive())
    })
    await svc.lookup('cached-one') // load memory
    const refreshing = svc.refresh()
    expect(await svc.lookup('cached-one')).toEqual({ status: 'found', name: 'cached-one' })
    release()
    expect((await refreshing).ok).toBe(true)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('a lookup and a refresh with no cache cause exactly one fetch', async () => {
    const { svc, fetchFn } = service(async () => response(goodArchive()))
    const [l, r, l2] = await Promise.all([svc.lookup('ripgrep'), svc.refresh(), svc.lookup('pkg-00002')])
    expect(l).toEqual({ status: 'found', name: 'ripgrep' })
    expect(r.ok).toBe(true)
    expect(l2).toEqual({ status: 'found', name: 'pkg-00002' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('reports unsupported-arch without fetching', async () => {
    const { svc, fetchFn } = service(async () => response(goodArchive()), SMALL, 'ia32')
    expect(await svc.lookup('x')).toEqual({ status: 'unavailable', reason: 'unsupported-arch' })
    expect(await svc.refresh()).toEqual({ ok: false, reason: 'unsupported-arch' })
    expect(await svc.info()).toEqual({ fetchedAt: null, packageCount: null })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('logs no query string', async () => {
    const { svc } = service(async () => response(goodArchive()))
    await svc.lookup('secret-query-name')
    const { svc: failing } = service(async () => response(null, { status: 500 }))
    await failing.lookup('other-secret-query')
    for (const fn of [mockLog.info, mockLog.warn, mockLog.error, mockLog.debug]) {
      for (const call of fn.mock.calls) {
        expect(JSON.stringify(call)).not.toContain('secret-query')
        expect(JSON.stringify(call)).not.toContain('ripgrep')
      }
    }
    expect(mockLog.info).toHaveBeenCalledWith(expect.stringMatching(/package index fetched: arch=x86_64 names=\d+ commands=\d+ ms=\d+/))
  })
})

describe('fetch failures (no cache written, lookup unavailable)', () => {
  async function expectFailure(fetchImpl: FetchImpl, kind: string, limits: Partial<PackageIndexLimits> = SMALL) {
    const { svc } = service(fetchImpl, limits)
    // A download that arrived but couldn't be used is `bad-index`; connection problems are `fetch-failed`.
    const reason = ['bad-archive', 'too-large', 'internal'].includes(kind) ? 'bad-index' : 'fetch-failed'
    expect(await svc.lookup('anything')).toEqual({ status: 'unavailable', reason })
    expect(fs.existsSync(cacheFile())).toBe(false)
    expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining(`kind=${kind}`))
  }

  it('non-200', async () => {
    await expectFailure(async () => response(goodArchive(), { status: 503 }), 'http')
    expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining('status=503'))
  })

  it('cancels the body of a rejected response', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({ cancel })
    await expectFailure(async () => response(body, { status: 503 }), 'http')
    expect(cancel).toHaveBeenCalled()
  })

  it('network error', async () => {
    await expectFailure(async () => {
      throw new Error('ECONNRESET')
    }, 'network')
  })

  it('declared content-length over the cap', async () => {
    await expectFailure(async () => response(goodArchive(), { headers: { 'content-length': '1000' } }), 'too-large', { ...SMALL, maxDownloadBytes: 500 })
  })

  it('body over the cap while streaming', async () => {
    await expectFailure(async () => response(goodArchive()), 'too-large', { ...SMALL, maxDownloadBytes: 200 })
  })

  it('decompressed size over the cap (gzip bomb)', async () => {
    const bomb = zlib.gzipSync(tarMember('APKINDEX', Buffer.alloc(5 * 1024 * 1024, 10)))
    expect(bomb.length).toBeLessThan(100 * 1024)
    await expectFailure(async () => response(bomb), 'too-large', { ...SMALL, maxUnpackedBytes: 1024 * 1024 })
  })

  it('non-https final url', async () => {
    await expectFailure(async () => response(goodArchive(), { url: 'http://apk.cgr.dev/x' }), 'network')
  })

  it('null body', async () => {
    await expectFailure(async () => response(null), 'network')
  })

  it('not gzip', async () => {
    await expectFailure(async () => response(Buffer.from('this is not gzip data at all')), 'bad-archive')
  })

  it('gzip without an APKINDEX member', async () => {
    const gz = zlib.gzipSync(Buffer.concat([tarMember('DESCRIPTION', Buffer.from('d')), END]))
    await expectFailure(async () => response(gz), 'bad-archive')
  })

  it('an over-long line', async () => {
    await expectFailure(async () => response(archive('P:' + 'a'.repeat(5000) + '\n')), 'bad-archive', { ...SMALL, maxLineBytes: 1000 })
  })

  it('more distinct names than the cap, stopped while parsing', async () => {
    await expectFailure(async () => response(archive(indexText(20))), 'too-large', { ...SMALL, maxPackages: 10 })
  })

  it('more distinct commands than the cap', async () => {
    const cmds = `P:many-cmds\np:${Array.from({ length: 20 }, (_, i) => `cmd:c${i}=1`).join(' ')}\n`
    await expectFailure(async () => response(archive(indexText(10, cmds))), 'too-large', { ...SMALL, maxPackages: 15 })
  })

  it('more command→provider pairs than the cap', async () => {
    const cmds = Array.from({ length: 5 }, (_, p) => `P:prov-${p}\np:cmd:shared=1 cmd:other=1\n`).join('\n')
    await expectFailure(async () => response(archive(indexText(10, cmds))), 'too-large', { ...SMALL, maxCommandPairs: 6 })
  })

  it('a body that breaks mid-download is a network failure, logged by error name only', async () => {
    const broken = new ReadableStream({ start: (c) => c.error(new TypeError('terminated: secret detail')) })
    await expectFailure(async () => response(broken), 'network')
    expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining('code=TypeError'))
    expect(JSON.stringify(mockLog.warn.mock.calls)).not.toContain('secret detail')
  })

  it('an unexpected error is internal (bad-index), not blamed on the network', async () => {
    const broken = new ReadableStream({ start: (c) => c.error(new RangeError('boom')) })
    await expectFailure(async () => response(broken), 'internal')
    expect(mockLog.warn).toHaveBeenCalledWith(expect.stringContaining('code=RangeError'))
  })

  it('a short index (below MIN_PACKAGES)', async () => {
    await expectFailure(async () => response(archive(indexText(3))), 'bad-archive', { minPackages: 50 })
  })

  it('a timeout while the body never arrives', async () => {
    const stalled = new ReadableStream({ start: () => undefined })
    await expectFailure(async () => response(stalled), 'timeout', { ...SMALL, timeoutMs: 50 })
  })

  it('a timeout while waiting for headers', async () => {
    const hangUntilAborted = (_url: string, init: { signal: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    await expectFailure(hangUntilAborted, 'timeout', { ...SMALL, timeoutMs: 50 })
  })

  it('a failed fetch leaves an existing cache untouched', async () => {
    writeCache()
    const before = fs.readFileSync(cacheFile(), 'utf-8')
    const { svc } = service(async () => response(null, { status: 500 }))
    await svc.refresh()
    expect(fs.readFileSync(cacheFile(), 'utf-8')).toBe(before)
  })
})
