// IO side of the sandbox "extra packages" lookup: streams the Wolfi/Chainguard APKINDEX, parses
// it into a compact cache on disk, and answers name/command lookups from that cache (TRD §3.3.2).
//
// The cache, once present, is always used; it is refreshed only by an explicit refresh() (D4).
// User queries and package names are never logged.
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { Readable, pipeline } from 'stream'
import type { ReadableStream as NodeWebStream } from 'stream/web'
import { promisify } from 'util'
import log from 'electron-log/main'
import { z } from 'zod'
import { readRegularFileCapped } from './safe-fs'
import {
  EXTRA_PACKAGE_RE,
  createApkIndexParser,
  rankPackageSuggestions,
} from './sandbox-packages'
import type { PackageIndexData } from './sandbox-packages'
import type {
  PackageIndexFailure,
  PackageIndexInfo,
  PackageIndexRefreshResult,
  PackageLookupResult,
} from '../types/sandbox'

const pipelineAsync = promisify(pipeline)

export const WOLFI_INDEX_BASE = 'https://apk.cgr.dev/chainguard' // the repository wolfi-base (our build) installs from
export const FETCH_TIMEOUT_MS = 60_000
export const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 128 * 1024 * 1024
export const MAX_LINE_BYTES = 256 * 1024
export const MIN_PACKAGES = 1_000
export const MAX_PACKAGES = 100_000
/** Cap on command→provider pairs (the real index has ~9.4k); bounds memory against a hostile index. */
export const MAX_COMMAND_PAIRS = 500_000
export const MAX_CACHE_FILE_BYTES = 16 * 1024 * 1024
export const CACHE_VERSION = 1

const TAR_BLOCK = 512
const DRAIN_CHUNK = 1024 * 1024
const INDEX_MEMBER = 'APKINDEX'

export type ApkArch = 'x86_64' | 'aarch64'

export function apkArch(arch: NodeJS.Architecture): ApkArch | null {
  if (arch === 'x64') return 'x86_64'
  if (arch === 'arm64') return 'aarch64'
  return null
}

type FetchFailureKind = 'timeout' | 'network' | 'http' | 'too-large' | 'bad-archive' | 'internal'

/** Node/undici error codes that mean the connection itself failed mid-download. */
const NETWORK_ERROR_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'])

class FetchFailure extends Error {
  constructor(
    readonly kind: FetchFailureKind,
    readonly status?: number,
    /** The underlying error's `code`/`name` for the log (never its message). */
    readonly errorCode?: string,
  ) {
    super(kind)
    this.name = 'FetchFailure'
  }
}

// ---------------------------------------------------------------------------
// Stream stages
// ---------------------------------------------------------------------------

/** Passes chunks through, throwing `too-large` once more than `max` bytes went by. */
async function* capBytes(source: AsyncIterable<Buffer>, max: number): AsyncGenerator<Buffer> {
  let total = 0
  for await (const chunk of source) {
    total += chunk.length
    if (total > max) throw new FetchFailure('too-large')
    yield chunk
  }
}

class ByteReader {
  private buf: Buffer = Buffer.alloc(0)
  private readonly it: AsyncIterator<Buffer>

  constructor(source: AsyncIterable<Buffer>) {
    this.it = source[Symbol.asyncIterator]()
  }

  async return(): Promise<void> {
    await this.it.return?.()
  }

  private async fill(): Promise<boolean> {
    const r = await this.it.next()
    if (r.done) return false
    this.buf = this.buf.length === 0 ? r.value : Buffer.concat([this.buf, r.value])
    return true
  }

  /** Exactly `n` bytes, or null when the stream ends first. */
  async exact(n: number): Promise<Buffer | null> {
    while (this.buf.length < n) {
      if (!(await this.fill())) return null
    }
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }

  /** Between 1 and `max` bytes, or null at the end of the stream. */
  async some(max: number): Promise<Buffer | null> {
    if (this.buf.length === 0 && !(await this.fill())) return null
    const out = this.buf.subarray(0, max)
    this.buf = this.buf.subarray(out.length)
    return out
  }

  async skip(n: number): Promise<boolean> {
    let left = n
    while (left > 0) {
      const chunk = await this.some(left)
      if (chunk === null) return false
      left -= chunk.length
    }
    return true
  }
}

function isZeroBlock(block: Buffer): boolean {
  for (const b of block) if (b !== 0) return false
  return true
}

/**
 * Yields the body of the first regular-file member called `member` from a ustar stream, chunk by
 * chunk (the body is never held whole). Throws `bad-archive` when it is not found or the archive is malformed.
 * After the member it drains the rest of the source: returning early would destroy the upstream
 * gunzip/body streams before they end, and `stream.pipeline` rejects that as an abort. The drain
 * is still bounded by the byte caps and the timeout upstream.
 */
export async function* readTarMember(source: AsyncIterable<Buffer>, member: string): AsyncGenerator<Buffer> {
  const reader = new ByteReader(source)
  try {
    for (;;) {
      const header = await reader.exact(TAR_BLOCK)
      if (header === null || isZeroBlock(header)) throw new FetchFailure('bad-archive')

      const nameEnd = header.indexOf(0, 0)
      const name = header.toString('utf-8', 0, nameEnd === -1 || nameEnd > 100 ? 100 : nameEnd)
      const sizeText = header.toString('latin1', 124, 136).replace(/[\0 ]+$/, '').replace(/^ +/, '')
      if (!/^[0-7]+$/.test(sizeText)) throw new FetchFailure('bad-archive')
      const size = parseInt(sizeText, 8)
      const typeflag = header[156]
      const isFile = typeflag === 0x30 || typeflag === 0

      if (isFile && name === member) {
        let left = size
        while (left > 0) {
          const chunk = await reader.some(left)
          if (chunk === null) throw new FetchFailure('bad-archive')
          left -= chunk.length
          yield chunk
        }
        while ((await reader.some(DRAIN_CHUNK)) !== null) {
          // discard the trailing members and end-of-archive blocks
        }
        return
      }
      const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
      if (!(await reader.skip(padded))) throw new FetchFailure('bad-archive')
    }
  } finally {
    await reader.return()
  }
}

/** Splits a byte stream into UTF-8 lines on `\n`; a final line without a newline is still yielded. */
export async function* splitLines(source: AsyncIterable<Buffer>, maxLineBytes: number): AsyncGenerator<string> {
  let pending: Buffer = Buffer.alloc(0)
  for await (const chunk of source) {
    let start = 0
    for (;;) {
      const nl = chunk.indexOf(10, start)
      const end = nl === -1 ? chunk.length : nl
      const segment = chunk.subarray(start, end)
      if (pending.length + segment.length > maxLineBytes) throw new FetchFailure('bad-archive')
      pending = pending.length === 0 ? segment : Buffer.concat([pending, segment])
      if (nl === -1) break
      yield pending.toString('utf-8')
      pending = Buffer.alloc(0)
      start = nl + 1
    }
  }
  if (pending.length > 0) yield pending.toString('utf-8')
}

// ---------------------------------------------------------------------------
// Cache file
// ---------------------------------------------------------------------------

const NameSchema = z.string().regex(EXTRA_PACKAGE_RE)

function cacheSchema(arch: ApkArch) {
  return z.object({
    version: z.literal(CACHE_VERSION),
    arch: z.literal(arch),
    source: z.string(),
    fetchedAt: z.string().datetime(),
    names: z.array(NameSchema).max(MAX_PACKAGES),
    commands: z.record(NameSchema, z.array(NameSchema).min(1)).refine((r) => Object.keys(r).length <= MAX_PACKAGES),
  })
}

interface LoadedIndex {
  data: PackageIndexData
  nameSet: ReadonlySet<string>
  fetchedAt: string
}

function toLoaded(data: PackageIndexData, fetchedAt: string): LoadedIndex {
  return { data, nameSet: new Set(data.names), fetchedAt }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface PackageIndexLimits {
  timeoutMs: number
  maxDownloadBytes: number
  maxUnpackedBytes: number
  maxLineBytes: number
  minPackages: number
  /** Cap on distinct names and, separately, commands; enforced while parsing. */
  maxPackages: number
  /** Cap on command→provider pairs; enforced while parsing. */
  maxCommandPairs: number
}

export interface PackageIndexServiceDeps {
  /** `<coHome()>/cache` */
  cacheDir: string
  arch: NodeJS.Architecture
  /** `net.fetch` in production, a fake in tests. */
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>
  now?: () => Date
  /** Test-only overrides of the size/time limits. */
  limits?: Partial<PackageIndexLimits>
}

export interface PackageIndexService {
  lookup(name: string): Promise<PackageLookupResult>
  refresh(): Promise<PackageIndexRefreshResult>
  info(): Promise<PackageIndexInfo>
}

function infoOf(loaded: LoadedIndex | null): PackageIndexInfo {
  return loaded ? { fetchedAt: loaded.fetchedAt, packageCount: loaded.data.names.length } : { fetchedAt: null, packageCount: null }
}

export function createPackageIndexService(deps: PackageIndexServiceDeps): PackageIndexService {
  const now = deps.now ?? (() => new Date())
  const limits: PackageIndexLimits = {
    timeoutMs: FETCH_TIMEOUT_MS,
    maxDownloadBytes: MAX_DOWNLOAD_BYTES,
    maxUnpackedBytes: MAX_UNPACKED_BYTES,
    maxLineBytes: MAX_LINE_BYTES,
    minPackages: MIN_PACKAGES,
    maxPackages: MAX_PACKAGES,
    maxCommandPairs: MAX_COMMAND_PAIRS,
    ...deps.limits,
  }
  const arch = apkArch(deps.arch)
  const cacheFile = arch === null ? '' : path.join(deps.cacheDir, `wolfi-packages-${arch}.json`)
  const sourceUrl = arch === null ? '' : `${WOLFI_INDEX_BASE}/${arch}/APKINDEX.tar.gz`

  let memory: LoadedIndex | null = null
  let inFlight: Promise<LoadedIndex> | null = null

  async function readCache(a: ApkArch): Promise<LoadedIndex | null> {
    let read: Awaited<ReturnType<typeof readRegularFileCapped>>
    try {
      read = await readRegularFileCapped(cacheFile, MAX_CACHE_FILE_BYTES)
    } catch {
      read = null
    }
    if (read === null) return null // missing: the normal first-run case
    if (read.size > MAX_CACHE_FILE_BYTES) return warnInvalidCache()
    let json: unknown
    try {
      json = JSON.parse(read.buf.toString('utf-8'))
    } catch {
      return warnInvalidCache()
    }
    const parsed = cacheSchema(a).safeParse(json)
    if (!parsed.success) return warnInvalidCache()
    const commands = new Map<string, readonly string[]>(Object.entries(parsed.data.commands))
    return toLoaded({ names: parsed.data.names, commands }, parsed.data.fetchedAt)
  }

  function warnInvalidCache(): null {
    log.warn('[sandbox-packages] ignoring an unreadable or invalid package index cache; it is fetched again on the next lookup')
    return null
  }

  /** Serializes the cache body, refusing one the reader would reject (`MAX_CACHE_FILE_BYTES`). */
  function cacheBody(a: ApkArch, data: PackageIndexData, fetchedAt: string): string {
    const body = JSON.stringify({
      version: CACHE_VERSION,
      arch: a,
      source: sourceUrl,
      fetchedAt,
      names: data.names,
      commands: Object.fromEntries(data.commands),
    })
    if (Buffer.byteLength(body, 'utf-8') > MAX_CACHE_FILE_BYTES) throw new FetchFailure('too-large')
    return body
  }

  async function writeCache(body: string): Promise<void> {
    const tmp = `${cacheFile}.tmp`
    await fs.promises.mkdir(deps.cacheDir, { recursive: true, mode: 0o700 })
    try {
      await fs.promises.writeFile(tmp, body, { encoding: 'utf-8', mode: 0o600 })
      await fs.promises.rename(tmp, cacheFile)
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => undefined)
      throw err
    }
  }

  /** Maps an unexpected pipeline error to a failure kind; only its code/name is kept, never the message. */
  function classify(err: unknown): FetchFailure {
    const code = (err as { code?: unknown } | null)?.code
    const name = err instanceof Error ? err.name : 'unknown'
    const label = typeof code === 'string' ? code : name
    if (typeof code === 'string' && code.startsWith('Z_')) return new FetchFailure('bad-archive', undefined, label)
    // A body that breaks mid-download surfaces as a TypeError from fetch, or a socket error code.
    if (name === 'TypeError' || (typeof code === 'string' && (NETWORK_ERROR_CODES.has(code) || code.startsWith('UND_ERR_')))) {
      return new FetchFailure('network', undefined, label)
    }
    return new FetchFailure('internal', undefined, label)
  }

  async function downloadAndParse(signal: AbortSignal): Promise<PackageIndexData> {
    let res: Response
    try {
      res = await deps.fetch(sourceUrl, { signal })
    } catch {
      throw new FetchFailure(signal.aborted ? 'timeout' : 'network')
    }
    // Release the connection before rejecting a response we won't read.
    const reject = async (failure: FetchFailure): Promise<never> => {
      await res.body?.cancel().catch(() => undefined)
      throw failure
    }
    if (res.status !== 200) await reject(new FetchFailure('http', res.status))
    if (!res.url.startsWith('https://')) await reject(new FetchFailure('network'))
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > limits.maxDownloadBytes) await reject(new FetchFailure('too-large'))
    if (res.body === null) throw new FetchFailure('network')

    const parser = createApkIndexParser()
    const body = Readable.fromWeb(res.body as unknown as NodeWebStream)
    try {
      await pipelineAsync(
        body,
        (src: AsyncIterable<Buffer>) => capBytes(src, limits.maxDownloadBytes),
        zlib.createGunzip(),
        (src: AsyncIterable<Buffer>) => capBytes(src, limits.maxUnpackedBytes),
        async (src: AsyncIterable<Buffer>) => {
          for await (const line of splitLines(readTarMember(src, INDEX_MEMBER), limits.maxLineBytes)) {
            parser.line(line)
            const { names, commands, pairs } = parser.size()
            if (names > limits.maxPackages || commands > limits.maxPackages || pairs > limits.maxCommandPairs) {
              throw new FetchFailure('too-large')
            }
          }
        },
        { signal },
      )
    } catch (err) {
      if (err instanceof FetchFailure) throw err
      if (signal.aborted) throw new FetchFailure('timeout')
      throw classify(err)
    }

    const data = parser.result()
    if (data.names.length < limits.minPackages) throw new FetchFailure('bad-archive')
    return data
  }

  async function fetchIndex(a: ApkArch): Promise<LoadedIndex> {
    const started = Date.now()
    let data: PackageIndexData
    let body: string
    const fetchedAt = now().toISOString()
    try {
      data = await downloadAndParse(AbortSignal.timeout(limits.timeoutMs))
      body = cacheBody(a, data, fetchedAt)
    } catch (err) {
      const failure = err instanceof FetchFailure ? err : classify(err)
      log.warn(
        `[sandbox-packages] package index fetch failed: kind=${failure.kind}` +
          `${failure.status === undefined ? '' : ` status=${failure.status}`}` +
          `${failure.errorCode === undefined ? '' : ` code=${failure.errorCode}`} ms=${Date.now() - started}`,
      )
      throw failure
    }
    try {
      await writeCache(body)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      log.warn(`[sandbox-packages] could not write the package index cache: ${typeof code === 'string' ? code : err instanceof Error ? err.name : 'unknown'}`)
    }
    log.info(
      `[sandbox-packages] package index fetched: arch=${a} names=${data.names.length} commands=${data.commands.size} ms=${Date.now() - started}`,
    )
    return toLoaded(data, fetchedAt)
  }

  /** One fetch at a time: a lookup with no cache and a refresh share it. */
  function startFetch(a: ApkArch): Promise<LoadedIndex> {
    if (inFlight === null) {
      const p = fetchIndex(a)
        .then((loaded) => {
          memory = loaded
          return loaded
        })
        .finally(() => {
          inFlight = null
        })
      inFlight = p
    }
    return inFlight
  }

  async function ensureIndex(a: ApkArch): Promise<LoadedIndex> {
    if (memory !== null) return memory
    const cached = await readCache(a)
    if (cached !== null) {
      memory ??= cached
      return memory
    }
    // A refresh may have finished while the cache was being read.
    return memory ?? startFetch(a)
  }

  // Connection problems are `fetch-failed`; a download that arrived but couldn't be used is `bad-index`.
  const reasonOf = (err: unknown): PackageIndexFailure =>
    err instanceof FetchFailure && (err.kind === 'bad-archive' || err.kind === 'too-large' || err.kind === 'internal') ? 'bad-index' : 'fetch-failed'

  return {
    async lookup(name: string): Promise<PackageLookupResult> {
      if (arch === null) return { status: 'unavailable', reason: 'unsupported-arch' }
      let loaded: LoadedIndex
      try {
        loaded = await ensureIndex(arch)
      } catch (err) {
        return { status: 'unavailable', reason: reasonOf(err) }
      }
      if (loaded.nameSet.has(name)) return { status: 'found', name }
      if (!EXTRA_PACKAGE_RE.test(name)) return { status: 'suggestions', suggestions: [] }
      return { status: 'suggestions', suggestions: rankPackageSuggestions(name, loaded.data) }
    },

    async refresh(): Promise<PackageIndexRefreshResult> {
      if (arch === null) return { ok: false, reason: 'unsupported-arch' }
      try {
        const loaded = await startFetch(arch)
        return { ok: true, ...infoOf(loaded) }
      } catch (err) {
        return { ok: false, reason: reasonOf(err) }
      }
    },

    async info(): Promise<PackageIndexInfo> {
      if (arch === null) return infoOf(null)
      if (memory === null) {
        const cached = await readCache(arch)
        if (cached !== null) memory ??= cached
      }
      return infoOf(memory)
    },
  }
}
