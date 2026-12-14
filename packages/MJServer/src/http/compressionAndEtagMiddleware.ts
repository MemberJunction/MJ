import { ServerResponse } from 'node:http';
import { AsyncResource } from 'node:async_hooks';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { brotliCompress, brotliCompressSync, constants as zlibConstants, createBrotliCompress, createGzip, gzip, gzipSync } from 'node:zlib';
import express from 'express';
import type { ConfigInfo } from '../config.js';

/** Minimum uncompressed payload size (1 KB) before applying Brotli or gzip compression. */
const COMPRESSION_THRESHOLD_BYTES = 1024;

/** Brotli quality level (4) chosen to beat gzip-6 in both ratio and CPU latency on dynamic JSON responses. */
const BROTLI_DYNAMIC_QUALITY = 4;

/** Gzip compression level (6) matching Express compression middleware default balance. */
const GZIP_DEFAULT_LEVEL = 6;

/** Both codecs offer level 1 for low latency when the worker and input budgets are exhausted. */
const OVERFLOW_LEVEL = 1;

/** Maximum aggregate memory budget (32 MB) for pre-compressed Brotli/gzip HTTP response buffers. */
const MAX_PRECOMPRESSED_CACHE_BYTES = 32 * 1024 * 1024;

/** Maximum single uncompressed body size (8 MB) eligible for pre-compressed buffer caching. */
const MAX_PRECOMPRESSED_ENTRY_BYTES = 8 * 1024 * 1024;

/** Number of base64url characters kept from SHA-256 digest for compact HTTP ETag tokens (132 bits). */
const ETAG_DIGEST_CHAR_LENGTH = 22;

export type NegotiatedEncoding = 'br' | 'gzip' | 'identity';

// Restrict the native path to the size class exercised by the wide-response
// replay (68–161 kB). Leave small replies and large transfers on Buffer sends.
const MIN_NATIVE_BYTES = 64 * 1024;
// 256 KiB is the first power of two above the largest measured codec
// result (161 kB). Avoid moving larger unmeasured responses to the JS heap.
const MAX_NATIVE_BYTES = 256 * 1024;
const codecInsert = Symbol('middleware-owned compressed output');
const codecRead = Symbol('read for HTTP');
type SendTarget = 'express' | 'end';
interface PrecompressedCacheEntry {
    Body: Buffer | string;
    Private: boolean;
    Bytes: number;
}

/**
 * Bounded LRU cache storing pre-compressed Brotli/gzip payloads keyed by `${etag}:${encoding}`.
 * Repeated dataset/metadata responses with identical content hashes serve the cached compressed
 * bytes directly with zero compression CPU.
 */
export class PrecompressedResponseCache {
    private readonly _entries = new Map<string, PrecompressedCacheEntry>();
    private _totalBytes = 0;

    private lookup(key: string): PrecompressedCacheEntry | undefined {
        const hit = this._entries.get(key);
        if (!hit) {
            return undefined;
        }
        // Promote to MRU position
        this._entries.delete(key);
        this._entries.set(key, hit);
        return hit;
    }

    public Get(key: string): Buffer | undefined {
        const hit = this.lookup(key);
        if (!hit) return;
        // A caller may keep, mutate and retrieve this exact buffer. Once
        // exposed, never convert or serve a stale secondary representation.
        hit.Private = false;
        if (typeof hit.Body === 'string') {
            hit.Body = Buffer.from(hit.Body, 'latin1');
            this._totalBytes -= hit.Bytes - hit.Body.length;
            hit.Bytes = hit.Body.length;
        }
        return hit.Body;
    }

    /** Replace a private allocation in place on a wide native hit. Budget
     * two bytes per code unit. Never evict another entry to make it fit. */
    public [codecRead](key: string, target: SendTarget, allowBinary: boolean): Buffer | string | undefined {
        const hit = this.lookup(key);
        if (!hit) return;
        if (allowBinary && hit.Private && typeof hit.Body !== 'string' &&
            this._totalBytes + hit.Bytes <= MAX_PRECOMPRESSED_CACHE_BYTES) {
            hit.Body = hit.Body.toString('latin1');
            this._totalBytes += hit.Bytes;
            hit.Bytes *= 2;
        }
        if (typeof hit.Body === 'string') return allowBinary ? hit.Body : Buffer.from(hit.Body, 'latin1');
        return hit.Private || target === 'express' ? Buffer.from(hit.Body) : hit.Body;
    }

    public [codecInsert](key: string, compressed: Buffer): void {
        // The original will also be sent to the first caller. A wrapper
        // downstream of the cache can retain or modify those bytes.
        this.store(key, Buffer.from(compressed), true);
    }

    public Set(key: string, compressed: Buffer): void {
        this.store(key, compressed, false);
    }

    private store(key: string, compressed: Buffer, owned: boolean): void {
        const bytes = compressed.byteLength;
        if (bytes > MAX_PRECOMPRESSED_ENTRY_BYTES) {
            return;
        }
        const existing = this._entries.get(key);
        if (existing) {
            this._totalBytes -= existing.Bytes;
            this._entries.delete(key);
        }
        while (this._totalBytes + bytes > MAX_PRECOMPRESSED_CACHE_BYTES && this._entries.size > 0) {
            const oldestKey = this._entries.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            const oldest = this._entries.get(oldestKey);
            this._entries.delete(oldestKey);
            if (oldest) {
                this._totalBytes -= oldest.Bytes;
            }
        }
        this._entries.set(key, { Body: compressed, Bytes: bytes, Private: owned });
        this._totalBytes += bytes;
    }

    public Clear(): void {
        this._entries.clear();
        this._totalBytes = 0;
    }

    public get Size(): number {
        return this._entries.size;
    }

    public get TotalBytes(): number {
        return this._totalBytes;
    }
}

const { Get: nativeCacheGet, Set: nativeCacheSet } = PrecompressedResponseCache.prototype;

function defaultCache(cache: PrecompressedResponseCache): boolean {
    return cache.Get === nativeCacheGet && cache.Set === nativeCacheSet;
}

/** Express or a wrapped writer can retain the bytes it receives. Only the
 * original HTTP writer understands a private binary string. Public buffers
 * still go straight to end() and are isolated before calling send(). */
function readForSend(cache: PrecompressedResponseCache, key: string, target: SendTarget, allowBinary: boolean) {
    if (defaultCache(cache)) return cache[codecRead](key, target, allowBinary);
    const hit = cache.Get(key);
    return hit && target === 'express' ? Buffer.from(hit) : hit;
}

/**
 * A small zlib result can be a slice of an entire output chunk. Keep only the bytes
 * we charge to the LRU. Buffer.from can retain a shared slab for small copies.
 * Only middleware-owned results are compacted, so public Set still stores its input.
 */
function cacheCodecOutput(cache: PrecompressedResponseCache, key: string, compressed: Buffer, nativeGraphQL: boolean): void {
    if (compressed.byteLength > MAX_PRECOMPRESSED_ENTRY_BYTES) return;
    if (compressed.length >= MIN_NATIVE_BYTES && compressed.length <= MAX_NATIVE_BYTES && nativeGraphQL && defaultCache(cache)) {
        cache[codecInsert](key, compressed);
        return;
    }
    if (compressed.buffer.byteLength === compressed.byteLength) {
        cache.Set(key, compressed);
        return;
    }
    const retained = Buffer.alloc(compressed.byteLength);
    compressed.copy(retained);
    cache.Set(key, retained);
}

/** Shared process-wide pre-compressed response buffer cache used by {@link CreateCompressionAndEtagMiddleware}. */
export const SharedPrecompressedResponseCache = new PrecompressedResponseCache();

/**
 * Parses an HTTP `Accept-Encoding` header and selects the highest-priority supported encoding
 * (`'br'` preferred over `'gzip'`, falling back to `'identity'`). Respects explicit `q=0` rejections.
 */
export function NegotiateContentEncoding(acceptEncodingHeader: string | string[] | undefined): NegotiatedEncoding {
    if (!acceptEncodingHeader) {
        return 'identity';
    }
    const raw = Array.isArray(acceptEncodingHeader) ? acceptEncodingHeader.join(',') : acceptEncodingHeader;
    if (!raw.trim()) {
        return 'identity';
    }

    let brQ = -1;
    let gzipQ = -1;
    let starQ = -1;

    for (const part of raw.split(',')) {
        const segments = part.trim().split(';');
        const token = segments[0]?.trim().toLowerCase();
        if (!token) {
            continue;
        }
        let q = 1;
        for (let i = 1; i < segments.length; i++) {
            const [k, v] = segments[i].split('=');
            if (k?.trim().toLowerCase() === 'q' && v !== undefined) {
                const parsed = Number.parseFloat(v.trim());
                if (Number.isFinite(parsed)) {
                    q = Math.max(0, Math.min(1, parsed));
                }
            }
        }
        if (token === 'br') {
            brQ = q;
        } else if (token === 'gzip') {
            gzipQ = q;
        } else if (token === '*') {
            starQ = q;
        }
    }

    const effectiveBr = brQ >= 0 ? brQ : starQ > 0 ? starQ : 0;
    const effectiveGzip = gzipQ >= 0 ? gzipQ : starQ > 0 ? starQ : 0;

    if (effectiveBr > 0 && effectiveBr >= effectiveGzip) {
        return 'br';
    }
    if (effectiveGzip > 0) {
        return 'gzip';
    }
    return 'identity';
}

/** Computes a compact weak HTTP ETag token from a response buffer. */
export function ComputeWeakETag(body: Buffer): string {
    return digestBody(body);
}

// Node hashes strings as UTF-8, matching the bytes Express would allocate.
function digestBody(body: Buffer | string): string {
    const digest = createHash('sha256').update(body).digest('base64url').slice(0, ETAG_DIGEST_CHAR_LENGTH);
    return `W/"${digest}"`;
}

/**
 * Evaluates whether an HTTP `If-None-Match` header matches `etag` per RFC 9110 §13.1.2
 * (weak comparison: strips optional `W/` prefix and compares quoted entity-tags).
 */
export function DoesIfNoneMatchMatch(ifNoneMatchHeader: string | string[] | undefined, etag: string): boolean {
    if (!ifNoneMatchHeader || !etag) {
        return false;
    }
    const raw = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader.join(',') : ifNoneMatchHeader;
    const trimmed = raw.trim();
    if (trimmed === '*') {
        return true;
    }
    const normalizeTag = (tag: string): string => tag.trim().replace(/^W\//i, '');
    const target = normalizeTag(etag);
    for (const candidate of trimmed.split(',')) {
        if (normalizeTag(candidate) === target) {
            return true;
        }
    }
    return false;
}

function isNonCompressibleContentType(contentType: string): boolean {
    const lower = contentType.toLowerCase();
    return (
        lower.includes('text/event-stream') ||
        lower.includes('image/') ||
        lower.includes('video/') ||
        lower.includes('audio/') ||
        lower.includes('application/octet-stream') ||
        lower.includes('application/zip') ||
        lower.includes('application/gzip')
    );
}

function isJsonOrTextContentType(contentType: string): boolean {
    const lower = contentType.toLowerCase();
    return (
        lower.includes('application/json') ||
        lower.includes('application/graphql-response+json') ||
        lower.includes('text/') ||
        lower.includes('application/javascript') ||
        lower.includes('application/xml')
    );
}

function appendVaryAcceptEncoding(res: express.Response): void {
    const existing = res.getHeader('Vary');
    if (!existing) {
        res.setHeader('Vary', 'Accept-Encoding');
        return;
    }
    const str = Array.isArray(existing) ? existing.join(', ') : String(existing);
    if (!str.toLowerCase().includes('accept-encoding')) {
        res.setHeader('Vary', `${str}, Accept-Encoding`);
    }
}

type ResponseEnd = express.Response['end'];
// Supplied only by the GraphQL route. Each token belongs to one immutable
// serialized string and expires with the originating columnar memo entry.
type FindReplyIdentity = (text: string) => object | undefined;
const graphQLSend = new WeakMap<ResponseEnd, (find: FindReplyIdentity) => void>();
const { send: nativeSend, set: nativeSet, get: nativeGet } = express.response;
const { end: nativeEnd, write: nativeWrite } = ServerResponse.prototype;
const nativeGraphQLResponses = new WeakSet<express.Response>();
const validators = new WeakMap<object, { Digest: string; Tag: string }>();
let defaultWeakTag: ((body: string) => string) | undefined;

/** Only the Apollo adapter opts into this after the normal request middleware.
 * A replaced end handler, e.g. a body transformation, stays on the original path. */
export function EnableGraphQLCompressionHits(response: express.Response, find: FindReplyIdentity): void {
    graphQLSend.get(response.end)?.(find);
}

function acceptsNativeSend(res: express.Response): boolean {
    if (res.get !== nativeGet || res.set !== nativeSet) return false;
    const type = res.getHeader('Content-Type');
    if (type !== 'application/json; charset=utf-8' && type !== 'application/graphql-response+json; charset=utf-8') return false;
    if (res.statusCode !== 200 || res.headersSent || res.destroyed || res.writableEnded ||
        res.hasHeader('ETag') || res.hasHeader('Content-Encoding') || res.hasHeader('Content-Range')) return false;
    // Express compiles the default weak generator once for all apps. Recognize
    // that exact function, never a host's custom validator with a similar name.
    defaultWeakTag ??= express().get('etag fn');
    return res.app.get('etag fn') === defaultWeakTag && typeof defaultWeakTag === 'function';
}

/** Reuse only after final string equality with the current admitted response.
 * Validators are weakly owned by that admission. Each send still reads the
 * current negotiated codec from the regular LRU, including after eviction. */
function enableNativeSend(
    res: express.Response, cache: PrecompressedResponseCache, find: FindReplyIdentity,
    untouched: () => boolean, nativeHTTP: boolean, record?: (ms: number) => void,
): void {
    if (res.send !== nativeSend) return;
    const end = res.end;
    const send: typeof res.send = function(this: express.Response, body?: unknown) {
        const unwrapped = res.send === send;
        if (unwrapped) res.send = nativeSend;
        const req = res.req;
        if (!unwrapped || this !== res || typeof body !== 'string' || body.length < COMPRESSION_THRESHOLD_BYTES ||
            body.length > MAX_PRECOMPRESSED_ENTRY_BYTES || res.end !== end || !untouched() ||
            req.method !== 'POST' || req.headers['if-none-match'] || req.headers.range) {
            return nativeSend.call(this, body);
        }
        const identity = find(body);
        if (!identity || !acceptsNativeSend(res) || !defaultWeakTag) return nativeSend.call(res, body);
        const encoding = NegotiateContentEncoding(req.headers['accept-encoding']);
        if (encoding === 'identity') return nativeSend.call(res, body);
        const started = performance.now();
        let tags = validators.get(identity);
        if (!tags) {
            if (Buffer.byteLength(body) > MAX_PRECOMPRESSED_ENTRY_BYTES) return nativeSend.call(res, body);
            // Express materializes the full UTF-8 buffer even for tag generation.
            // Pay that cost once per admitted text, never once per cache hit.
            tags = { Digest: digestBody(body), Tag: defaultWeakTag(body) };
            validators.set(identity, tags);
        }
        const key = `${tags.Digest}:${encoding}`;
        const copy = readForSend(cache, key, 'express', nativeHTTP);
        if (!copy) return nativeSend.call(res, body);
        record?.(performance.now() - started);
        res.setHeader('ETag', tags.Tag);
        appendVaryAcceptEncoding(res);
        res.setHeader('Content-Encoding', encoding);
        if (typeof copy === 'string') {
            // One code unit per compressed octet. Passing this through send()
            // would re-encode as UTF-8 and change the response.
            res.set('Content-Length', String(copy.length));
            // Express consults the request after setting these headers.
            // A host may override freshness even for a POST.
            if (req.fresh) {
                res.status(304);
                res.removeHeader('Content-Type');
                res.removeHeader('Content-Length');
                res.removeHeader('Transfer-Encoding');
                return res.end();
            }
            return res.end(copy, 'binary');
        }
        return nativeSend.call(res, copy);
    };
    res.send = send;
}

function brotliOptions(size: number, quality = BROTLI_DYNAMIC_QUALITY) {
    return {
        params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: size,
        },
    };
}

type CompressedEncoding = Exclude<NegotiatedEncoding, 'identity'>;

interface CompressionReceiver {
    Response: express.Response;
    Complete: (error: Error | null, bytes?: Buffer) => void;
}

interface CompressionJob {
    Body: Buffer;
    Encoding: CompressedEncoding;
    CacheKey: string | null;
    Receivers: CompressionReceiver[];
}

/**
 * Keep large misses off the event loop without submitting an unbounded number of
 * zlib jobs. Only distinct input buffers count against the queue budget. A
 * stream can use a free worker without joining the queue or caching its output.
 */
class ResponseCompressionQueue {
    private readonly queued: CompressionJob[] = [];
    private readonly pending = new Map<string, CompressionJob>();
    private pendingBytes = 0;
    private active = 0;
    private readonly minBytes: number;
    private readonly maxConcurrent: number;
    private readonly maxPendingBytes: number;

    constructor(private readonly cache: PrecompressedResponseCache, settings: NonNullable<ConfigInfo['responseCompression']>) {
        // Avoid dispatch for small payloads. Leave two of Node's four default workers
        // for filesystem, DNS and other consumers. Allow two full cacheable bodies.
        this.minBytes = settings.asyncMinBytes ?? 128 * 1024;
        this.maxConcurrent = settings.maxConcurrent ?? 2;
        this.maxPendingBytes = settings.maxPendingBytes ?? 2 * MAX_PRECOMPRESSED_ENTRY_BYTES;
    }

    public Submit(body: Buffer, encoding: CompressedEncoding, key: string | null, response: express.Response,
                  send: (buffer: Buffer) => void): 'immediate' | 'deferred' | 'stream' | 'saturated' {
        if (this.maxConcurrent === 0 || body.length < this.minBytes) return 'immediate';
        const existing = key ? this.pending.get(key) : undefined;
        if (existing) {
            existing.Receivers.push(this.receiver(response, send));
            return 'deferred';
        }
        if (body.length > this.maxPendingBytes - this.pendingBytes) {
            if (this.active >= this.maxConcurrent) return 'saturated';
            this.active++;
            return 'stream';
        }
        this.pendingBytes += body.length;
        const job = { Body: body, Encoding: encoding, CacheKey: key, Receivers: [this.receiver(response, send)] };
        if (key) this.pending.set(key, job);
        this.queued.push(job);
        this.drain();
        return 'deferred';
    }

    public FinishStream(): void {
        this.active--;
        this.drain();
    }

    // A shared codec or the previous job's completion can run under a different
    // request. Restore this request's timing, identity and response hooks on both
    // success and failure. Keep the caller's duplicate input out of this closure.
    private receiver(response: express.Response, send: (bytes: Buffer) => void): CompressionReceiver {
        const complete = AsyncResource.bind((error: Error | null, bytes?: Buffer) => {
            if (response.destroyed || response.writableEnded) return;
            if (error || !bytes || response.headersSent) {
                response.destroy(error ?? new Error('Cannot complete compressed response'));
                return;
            }
            try {
                send(bytes);
            } catch (failure) {
                response.destroy(failure instanceof Error ? failure : new Error(String(failure)));
            }
        });
        return { Response: response, Complete: complete };
    }

    private drain(): void {
        while (this.active < this.maxConcurrent && this.queued.length) {
            const job = this.queued.shift();
            if (!job) return;
            if (job.Receivers.every(r => r.Response.destroyed)) {
                this.release(job);
                continue;
            }
            this.active++;
            const done = (error: Error | null, bytes?: Buffer) => {
                this.active--;
                this.release(job);
                this.deliver(job, error, bytes);
                this.drain();
            };
            try {
                if (job.Encoding === 'br') {
                    brotliCompress(job.Body, brotliOptions(job.Body.length), done);
                } else {
                    gzip(job.Body, { level: GZIP_DEFAULT_LEVEL }, done);
                }
            } catch (error) {
                // Native setup can throw synchronously. Always finish outside res.end().
                queueMicrotask(() => done(error instanceof Error ? error : new Error(String(error))));
            }
        }
    }

    private release(job: CompressionJob): void {
        this.pendingBytes -= job.Body.length;
        if (job.CacheKey) this.pending.delete(job.CacheKey);
    }

    private deliver(job: CompressionJob, error: Error | null, bytes?: Buffer): void {
        if (!error && bytes && job.CacheKey && job.Receivers.some(r => !r.Response.destroyed)) {
            cacheCodecOutput(this.cache, job.CacheKey, bytes,
                job.Receivers.some(r => nativeGraphQLResponses.has(r.Response)));
        }
        for (const receiver of job.Receivers) receiver.Complete(error, bytes);
    }
}

/**
 * An input too large to reserve can still use an available worker. Forward the
 * codec's output directly to the original socket writer, waiting for each write
 * callback before consuming more. No second full-size buffer or queue entry.
 */
async function streamCompressedBody(
    res: express.Response, body: Buffer, encoding: CompressedEncoding,
    write: express.Response['write'], end: express.Response['end'], callback?: () => void,
): Promise<void> {
    try {
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', encoding);
        appendVaryAcceptEncoding(res);
        const codec = encoding === 'br'
            ? createBrotliCompress(brotliOptions(body.length))
            : createGzip({ level: GZIP_DEFAULT_LEVEL });
        const sink = new Writable({
            write(chunk: Buffer, _encoding, done) {
                write(chunk, done);
            },
        });
        const abort = () => codec.destroy();
        res.once('close', abort);
        try {
            await pipeline([body], codec, sink);
        } finally {
            res.off('close', abort);
        }
        if (!res.destroyed && !res.writableEnded) end(callback);
    } catch (error) {
        if (!res.destroyed) res.destroy(error instanceof Error ? error : new Error(String(error)));
    }
}

function toBufferChunk(chunk: unknown, encoding?: BufferEncoding): Buffer {
    if (Buffer.isBuffer(chunk)) {
        return chunk;
    }
    if (chunk instanceof Uint8Array) {
        return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    if (typeof chunk === 'string') {
        return Buffer.from(chunk, encoding ?? 'utf8');
    }
    return Buffer.from(String(chunk), 'utf8');
}

/**
 * Express middleware providing:
 * 1. Negotiated Brotli (`br`, preferred) and gzip compression for JSON/text responses ≥ 1 KB.
 * 2. Content-hash HTTP `ETag` + `If-None-Match` → `304 Not Modified` short-circuiting on 200 JSON responses.
 * 3. Bounded LRU pre-compressed `Buffer` caching keyed by `${etag}:${encoding}` so repeated
 *    dataset/metadata payloads bypass compression CPU completely.
 * 4. Zero-overhead streaming passthrough for SSE (`text/event-stream`) and binary responses.
 */
export function CreateCompressionAndEtagMiddleware(
    cache: PrecompressedResponseCache = SharedPrecompressedResponseCache,
    settings: ConfigInfo['responseCompression'] = {},
    recordCompressionMs?: (durationMs: number) => void,
): express.RequestHandler {
    const queue = new ResponseCompressionQueue(cache, settings);
    return (req, res, next) => {
        const reqContentType = String(req.headers['content-type'] ?? '');
        if (isNonCompressibleContentType(reqContentType)) {
            next();
            return;
        }

        const nativeHTTP = res.end === nativeEnd && res.write === nativeWrite;
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);
        const chunks: Buffer[] = [];
        let passthrough = false;
        let pendingEnd = false;

        const shouldPassthroughNow = (): boolean => {
            if (passthrough) {
                return true;
            }
            // Range offsets and lengths describe the selected bytes. Re-encoding a
            // slice here would make them inconsistent with the body on the wire.
            if (res.headersSent || res.statusCode === 206 || res.getHeader('Content-Range') != null) {
                return true;
            }
            const resContentType = String(res.getHeader('Content-Type') ?? '');
            if (resContentType && isNonCompressibleContentType(resContentType)) {
                return true;
            }
            if (res.getHeader('Content-Encoding')) {
                return true;
            }
            return false;
        };

        const flushToPassthrough = (): void => {
            passthrough = true;
            for (const buffered of chunks) {
                originalWrite(buffered);
            }
            chunks.length = 0;
        };

        res.write = ((
            chunk: unknown,
            encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
            cb?: (error: Error | null | undefined) => void,
        ): boolean => {
            const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
            if (res.destroyed || res.writableEnded || pendingEnd) {
                chunks.length = 0;
                if (callback) queueMicrotask(() => callback(new Error(res.destroyed ? 'response destroyed' : 'write after end')));
                return false;
            }
            if (shouldPassthroughNow()) {
                if (!passthrough) {
                    flushToPassthrough();
                }
                return originalWrite(chunk as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
            }
            if (chunk !== undefined && chunk !== null) {
                const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
                chunks.push(toBufferChunk(chunk, enc));
            }
            if (callback) {
                callback(null);
            }
            return true;
        }) as typeof res.write;

        res.end = ((
            chunkOrCb?: unknown,
            encodingOrCb?: BufferEncoding | (() => void),
            cb?: () => void,
        ): express.Response => {
            const callback =
                typeof chunkOrCb === 'function'
                    ? (chunkOrCb as () => void)
                    : typeof encodingOrCb === 'function'
                        ? encodingOrCb
                        : cb;

            // A slow resolver can complete after a disconnect without having sent
            // headers. Drop its input before buffering, hashing or reserving a codec.
            if (res.destroyed || res.writableEnded) {
                chunks.length = 0;
                if (res.writableEnded) return originalEnd(callback);
                const failed: ((error: Error) => void) | undefined = callback;
                if (failed) queueMicrotask(() => failed(new Error('response destroyed')));
                return res;
            }
            if (pendingEnd) {
                if (callback) res.once('finish', callback);
                return res;
            }
            if (shouldPassthroughNow()) {
                if (!passthrough) {
                    flushToPassthrough();
                }
                return originalEnd(chunkOrCb as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
            }

            if (chunkOrCb !== undefined && chunkOrCb !== null && typeof chunkOrCb !== 'function') {
                const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
                chunks.push(toBufferChunk(chunkOrCb, enc));
            }

            const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
            chunks.length = 0;

            const resContentType = String(res.getHeader('Content-Type') ?? '');
            const isJson =
                resContentType.toLowerCase().includes('application/json') ||
                resContentType.toLowerCase().includes('application/graphql-response+json');

            let etag: string | null = null;
            let contentDigest: string | undefined;
            if (res.statusCode === 200 && isJson && body.byteLength > 0) {
                const existingEtag = res.getHeader('ETag');
                contentDigest = existingEtag ? undefined : ComputeWeakETag(body);
                etag = contentDigest ?? String(existingEtag);
                if (!existingEtag) {
                    res.setHeader('ETag', etag);
                }
                appendVaryAcceptEncoding(res);
                if (DoesIfNoneMatchMatch(req.headers['if-none-match'], etag)) {
                    res.statusCode = 304;
                    res.removeHeader('Content-Length');
                    res.removeHeader('Content-Encoding');
                    res.removeHeader('Content-Type');
                    return originalEnd(callback);
                }
            }

            const canCompress =
                body.byteLength >= COMPRESSION_THRESHOLD_BYTES &&
                !res.getHeader('Content-Encoding') &&
                (!resContentType || isJsonOrTextContentType(resContentType));

            if (canCompress) {
                const negotiated = NegotiateContentEncoding(req.headers['accept-encoding']);
                if (negotiated === 'br' || negotiated === 'gzip') {
                    // A caller-supplied validator may be revision-scoped or weak. Share work only
                    // under the digest of these exact bytes, even across different routes/users.
                    const key = etag && body.length <= MAX_PRECOMPRESSED_ENTRY_BYTES
                        ? `${contentDigest ?? ComputeWeakETag(body)}:${negotiated}`
                        : null;
                    const started = performance.now();
                    const finish = (compressed: Buffer | string): express.Response => {
                        recordCompressionMs?.(performance.now() - started);
                        res.setHeader('Content-Encoding', negotiated);
                        res.setHeader('Content-Length', String(compressed.length));
                        appendVaryAcceptEncoding(res);
                        if (typeof compressed === 'string') return originalEnd(compressed, 'binary', callback);
                        return originalEnd(compressed, callback);
                    };
                    // The complete body has already been hashed. GraphQL posts
                    // without a columnar reply identity can also reuse private
                    // octets if the original HTTP writer owns this send.
                    const cached = key ? readForSend(cache, key, 'end', nativeGraphQLResponses.has(res)) : undefined;
                    if (cached) return finish(cached);
                    const mode = queue.Submit(body, negotiated, key, res, finish);
                    if (mode === 'deferred' || mode === 'stream') {
                        pendingEnd = true;
                        if (mode === 'stream') {
                            void streamCompressedBody(res, body, negotiated, originalWrite, originalEnd, callback)
                                .finally(() => queue.FinishStream());
                        }
                        return res;
                    }

                    // Preserve the requested encoding without admitting unlimited
                    // native jobs or retaining an unbounded backlog of input buffers.
                    const fast = mode === 'saturated';
                    const compressed = negotiated === 'br'
                        ? brotliCompressSync(body, brotliOptions(body.length, fast ? OVERFLOW_LEVEL : BROTLI_DYNAMIC_QUALITY))
                        : gzipSync(body, { level: fast ? OVERFLOW_LEVEL : GZIP_DEFAULT_LEVEL });
                    if (key) cacheCodecOutput(cache, key, compressed, nativeGraphQLResponses.has(res));
                    return finish(compressed);
                }
            }

            if (body.byteLength > 0) {
                res.setHeader('Content-Length', String(body.byteLength));
            }
            return originalEnd(body, callback);
        }) as typeof res.end;

        if (req.method === 'POST' && (nativeHTTP || cache.Size > 0)) {
            const write = res.write;
            graphQLSend.set(res.end, find => {
                if (nativeHTTP && res.send === nativeSend) nativeGraphQLResponses.add(res);
                if (cache.Size > 0) {
                    enableNativeSend(res, cache, find, () => !pendingEnd && !passthrough &&
                        !chunks.length && res.write === write, nativeHTTP, recordCompressionMs);
                }
            });
        }
        next();
    };
}
