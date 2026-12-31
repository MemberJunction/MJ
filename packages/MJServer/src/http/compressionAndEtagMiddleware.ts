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

/** Supported HTTP content encodings negotiated by {@link NegotiateContentEncoding}. */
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

const NON_COMPRESSIBLE_CONTENT_TYPES = [
    'text/event-stream',
    'image/',
    'video/',
    'audio/',
    'application/octet-stream',
    'application/zip',
    'application/gzip',
] as const;

const JSON_CONTENT_TYPES = [
    'application/json',
    'application/graphql-response+json',
] as const;

const JSON_OR_TEXT_CONTENT_TYPES = [
    ...JSON_CONTENT_TYPES,
    'text/',
    'application/javascript',
    'application/xml',
] as const;

const NATIVE_JSON_CONTENT_TYPES = new Set([
    'application/json; charset=utf-8',
    'application/graphql-response+json; charset=utf-8',
]);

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

    /** Retrieves a cached compressed `Buffer` and marks the entry MRU, materializing private string entries on demand. */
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

    /** Stores a pre-compressed `Buffer` in the LRU cache, evicting oldest entries above the memory budget. */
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

    /** Evicts all cached entries and resets the tracked byte counter. */
    public Clear(): void {
        this._entries.clear();
        this._totalBytes = 0;
    }

    /** Number of compressed payloads currently stored in the cache. */
    public get Size(): number {
        return this._entries.size;
    }

    /** Aggregate byte footprint currently charged against the cache budget. */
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
function readForSend(cache: PrecompressedResponseCache, key: string, target: SendTarget, allowBinary: boolean): Buffer | string | undefined {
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

function parseEncodingQuality(params: string[]): number {
    let q = 1;
    for (const param of params) {
        const [k, v] = param.split('=');
        if (k?.trim().toLowerCase() !== 'q' || v === undefined) {
            continue;
        }
        const parsed = Number.parseFloat(v.trim());
        if (Number.isFinite(parsed)) {
            q = Math.max(0, Math.min(1, parsed));
        }
    }
    return q;
}

function parseAcceptEncodingWeights(raw: string): Partial<Record<'br' | 'gzip' | '*', number>> {
    const weights: Partial<Record<'br' | 'gzip' | '*', number>> = {};
    for (const part of raw.split(',')) {
        const [rawToken, ...params] = part.trim().split(';');
        const token = rawToken?.trim().toLowerCase();
        if (token === 'br' || token === 'gzip' || token === '*') {
            weights[token] = parseEncodingQuality(params);
        }
    }
    return weights;
}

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

    const weights = parseAcceptEncodingWeights(raw);
    const wildcardQ = weights['*'] ?? 0;
    const effectiveBr = weights.br ?? wildcardQ;
    const effectiveGzip = weights.gzip ?? wildcardQ;

    if (effectiveBr > 0 && effectiveBr >= effectiveGzip) {
        return 'br';
    }
    return effectiveGzip > 0 ? 'gzip' : 'identity';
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

function matchesContentType(contentType: string, tokens: readonly string[]): boolean {
    const lower = contentType.toLowerCase();
    return tokens.some(token => lower.includes(token));
}

function isNonCompressibleContentType(contentType: string): boolean {
    return matchesContentType(contentType, NON_COMPRESSIBLE_CONTENT_TYPES);
}

function isJsonContentType(contentType: string): boolean {
    return matchesContentType(contentType, JSON_CONTENT_TYPES);
}

function isJsonOrTextContentType(contentType: string): boolean {
    return matchesContentType(contentType, JSON_OR_TEXT_CONTENT_TYPES);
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

interface NativeSendOptions {
    Res: express.Response;
    Cache: PrecompressedResponseCache;
    Find: FindReplyIdentity;
    Untouched: () => boolean;
    NativeHTTP: boolean;
    Record?: (ms: number) => void;
}

function acceptsNativeSend(res: express.Response): boolean {
    if (res.get !== nativeGet || res.set !== nativeSet) return false;
    const type = res.getHeader('Content-Type');
    if (typeof type !== 'string' || !NATIVE_JSON_CONTENT_TYPES.has(type)) return false;
    if (res.statusCode !== 200 || res.headersSent || res.destroyed || res.writableEnded ||
        res.hasHeader('ETag') || res.hasHeader('Content-Encoding') || res.hasHeader('Content-Range')) return false;
    // Express compiles the default weak generator once for all apps. Recognize
    // that exact function, never a host's custom validator with a similar name.
    defaultWeakTag ??= express().get('etag fn');
    return res.app.get('etag fn') === defaultWeakTag && typeof defaultWeakTag === 'function';
}

function isNativeSendCandidate(opts: NativeSendOptions, body: unknown, expectedEnd: express.Response['end']): body is string {
    if (typeof body !== 'string' || body.length < COMPRESSION_THRESHOLD_BYTES || body.length > MAX_PRECOMPRESSED_ENTRY_BYTES) {
        return false;
    }
    if (opts.Res.end !== expectedEnd || !opts.Untouched()) return false;
    const req = opts.Res.req;
    return req.method === 'POST' && !req.headers['if-none-match'] && !req.headers.range;
}

function getOrCreateNativeValidators(identity: object, body: string): { Digest: string; Tag: string } | undefined {
    let tags = validators.get(identity);
    if (tags) return tags;
    if (Buffer.byteLength(body) > MAX_PRECOMPRESSED_ENTRY_BYTES || !defaultWeakTag) return undefined;
    // Express materializes the full UTF-8 buffer even for tag generation.
    // Pay that cost once per admitted text, never once per cache hit.
    tags = { Digest: digestBody(body), Tag: defaultWeakTag(body) };
    validators.set(identity, tags);
    return tags;
}

function finishNativeBinarySend(res: express.Response, req: express.Request, copy: string): express.Response {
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

function executeNativeSend(opts: NativeSendOptions, expectedEnd: express.Response['end'], body: unknown): express.Response {
    const res = opts.Res;
    if (!isNativeSendCandidate(opts, body, expectedEnd)) return nativeSend.call(res, body);
    const identity = opts.Find(body);
    if (!identity || !acceptsNativeSend(res)) return nativeSend.call(res, body);
    const encoding = NegotiateContentEncoding(res.req.headers['accept-encoding']);
    if (encoding === 'identity') return nativeSend.call(res, body);
    const started = performance.now();
    const tags = getOrCreateNativeValidators(identity, body);
    const copy = tags ? readForSend(opts.Cache, `${tags.Digest}:${encoding}`, 'express', opts.NativeHTTP) : undefined;
    if (!tags || !copy) return nativeSend.call(res, body);
    opts.Record?.(performance.now() - started);
    res.setHeader('ETag', tags.Tag);
    appendVaryAcceptEncoding(res);
    res.setHeader('Content-Encoding', encoding);
    return typeof copy === 'string'
        ? finishNativeBinarySend(res, res.req, copy)
        : nativeSend.call(res, copy);
}

/** Reuse only after final string equality with the current admitted response.
 * Validators are weakly owned by that admission. Each send still reads the
 * current negotiated codec from the regular LRU, including after eviction. */
function enableNativeSend(opts: NativeSendOptions): void {
    const res = opts.Res;
    if (res.send !== nativeSend) return;
    const expectedEnd = res.end;
    const send: typeof res.send = function(this: express.Response, body?: unknown) {
        const unwrapped = res.send === send;
        if (unwrapped) res.send = nativeSend;
        if (!unwrapped || this !== res) return nativeSend.call(this, body);
        return executeNativeSend(opts, expectedEnd, body);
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

interface CompressionSubmitRequest {
    Body: Buffer;
    Encoding: CompressedEncoding;
    CacheKey: string | null;
    Response: express.Response;
    Send: (buffer: Buffer) => void;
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

    public Submit(request: CompressionSubmitRequest): 'immediate' | 'deferred' | 'stream' | 'saturated' {
        if (this.maxConcurrent === 0 || request.Body.length < this.minBytes) return 'immediate';
        const existing = request.CacheKey ? this.pending.get(request.CacheKey) : undefined;
        if (existing) {
            existing.Receivers.push(this.receiver(request.Response, request.Send));
            return 'deferred';
        }
        if (request.Body.length > this.maxPendingBytes - this.pendingBytes) {
            if (this.active >= this.maxConcurrent) return 'saturated';
            this.active++;
            return 'stream';
        }
        this.pendingBytes += request.Body.length;
        const job = { Body: request.Body, Encoding: request.Encoding, CacheKey: request.CacheKey, Receivers: [this.receiver(request.Response, request.Send)] };
        if (request.CacheKey) this.pending.set(request.CacheKey, job);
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
            this.dispatchJob(job);
        }
    }

    private dispatchJob(job: CompressionJob): void {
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

interface StreamCompressedBodyOptions {
    Res: express.Response;
    Body: Buffer;
    Encoding: CompressedEncoding;
    Write: express.Response['write'];
    End: express.Response['end'];
    Callback?: () => void;
}

/**
 * An input too large to reserve can still use an available worker. Forward the
 * codec's output directly to the original socket writer, waiting for each write
 * callback before consuming more. No second full-size buffer or queue entry.
 */
async function streamCompressedBody(opts: StreamCompressedBodyOptions): Promise<void> {
    const res = opts.Res;
    try {
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', opts.Encoding);
        appendVaryAcceptEncoding(res);
        const codec = opts.Encoding === 'br'
            ? createBrotliCompress(brotliOptions(opts.Body.length))
            : createGzip({ level: GZIP_DEFAULT_LEVEL });
        const sink = new Writable({
            write(chunk: Buffer, _encoding, done) {
                opts.Write(chunk, done);
            },
        });
        const abort = () => codec.destroy();
        res.once('close', abort);
        try {
            await pipeline([opts.Body], codec, sink);
        } finally {
            res.off('close', abort);
        }
        if (!res.destroyed && !res.writableEnded) opts.End(opts.Callback);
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

interface MiddlewareRequestState {
    Req: express.Request;
    Res: express.Response;
    Queue: ResponseCompressionQueue;
    Cache: PrecompressedResponseCache;
    NativeHTTP: boolean;
    OriginalWrite: express.Response['write'];
    OriginalEnd: express.Response['end'];
    Chunks: Buffer[];
    Passthrough: boolean;
    PendingEnd: boolean;
    RecordCompressionMs?: (durationMs: number) => void;
}

interface HandledEndResult {
    Result: express.Response;
}

interface EtagEvaluationResult {
    NotModifiedResponse?: HandledEndResult;
    Etag: string | null;
    ContentDigest?: string;
}

interface CompressionRequest {
    Body: Buffer;
    Etag: string | null;
    ContentDigest?: string;
    ResContentType: string;
    Callback?: () => void;
}

function shouldPassthroughNow(state: MiddlewareRequestState): boolean {
    if (state.Passthrough) return true;
    const res = state.Res;
    // Range offsets and lengths describe the selected bytes. Re-encoding a
    // slice here would make them inconsistent with the body on the wire.
    if (res.headersSent || res.statusCode === 206 || res.getHeader('Content-Range') != null) return true;
    const resContentType = String(res.getHeader('Content-Type') ?? '');
    if (resContentType && isNonCompressibleContentType(resContentType)) return true;
    return Boolean(res.getHeader('Content-Encoding'));
}

function enterPassthroughIfNeeded(state: MiddlewareRequestState): boolean {
    if (!shouldPassthroughNow(state)) return false;
    if (!state.Passthrough) {
        state.Passthrough = true;
        for (const buffered of state.Chunks) state.OriginalWrite(buffered);
        state.Chunks.length = 0;
    }
    return true;
}

function appendBufferedChunk(chunks: Buffer[], chunk: unknown, encodingOrCb?: unknown): void {
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        const enc = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
        chunks.push(toBufferChunk(chunk, enc));
    }
}

function handleResponseWrite(
    state: MiddlewareRequestState,
    chunk: unknown,
    encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
    cb?: (error: Error | null | undefined) => void,
): boolean {
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    if (state.Res.destroyed || state.Res.writableEnded || state.PendingEnd) {
        state.Chunks.length = 0;
        if (callback) queueMicrotask(() => callback(new Error(state.Res.destroyed ? 'response destroyed' : 'write after end')));
        return false;
    }
    if (enterPassthroughIfNeeded(state)) {
        return state.OriginalWrite(chunk as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
    }
    appendBufferedChunk(state.Chunks, chunk, encodingOrCb);
    callback?.(null);
    return true;
}

function handleClosedOrPendingEnd(state: MiddlewareRequestState, callback?: () => void): HandledEndResult | undefined {
    const res = state.Res;
    // A slow resolver can complete after a disconnect without having sent
    // headers. Drop its input before buffering, hashing or reserving a codec.
    if (res.destroyed || res.writableEnded) {
        state.Chunks.length = 0;
        if (res.writableEnded) return { Result: state.OriginalEnd(callback) };
        const failed: ((error: Error) => void) | undefined = callback;
        if (failed) queueMicrotask(() => failed(new Error('response destroyed')));
        return { Result: res };
    }
    if (state.PendingEnd) {
        if (callback) res.once('finish', callback);
        return { Result: res };
    }
    return undefined;
}

function evaluateEtagAndConditionalResponse(
    state: MiddlewareRequestState,
    body: Buffer,
    resContentType: string,
    callback?: () => void,
): EtagEvaluationResult {
    const res = state.Res;
    if (res.statusCode !== 200 || !isJsonContentType(resContentType) || body.byteLength === 0) {
        return { Etag: null };
    }
    const existingEtag = res.getHeader('ETag');
    const contentDigest = existingEtag ? undefined : ComputeWeakETag(body);
    const etag = contentDigest ?? String(existingEtag);
    if (!existingEtag) res.setHeader('ETag', etag);
    appendVaryAcceptEncoding(res);
    if (DoesIfNoneMatchMatch(state.Req.headers['if-none-match'], etag)) {
        res.statusCode = 304;
        res.removeHeader('Content-Length');
        res.removeHeader('Content-Encoding');
        res.removeHeader('Content-Type');
        return { NotModifiedResponse: { Result: state.OriginalEnd(callback) }, Etag: etag, ContentDigest: contentDigest };
    }
    return { Etag: etag, ContentDigest: contentDigest };
}

function sendCompressedPayload(
    state: MiddlewareRequestState,
    encoding: CompressedEncoding,
    compressed: Buffer | string,
    callback?: () => void,
): express.Response {
    state.Res.setHeader('Content-Encoding', encoding);
    state.Res.setHeader('Content-Length', String(compressed.length));
    appendVaryAcceptEncoding(state.Res);
    return typeof compressed === 'string'
        ? state.OriginalEnd(compressed, 'binary', callback)
        : state.OriginalEnd(compressed, callback);
}

function canCompressResponse(res: express.Response, body: Buffer, resContentType: string): boolean {
    if (body.byteLength < COMPRESSION_THRESHOLD_BYTES || res.getHeader('Content-Encoding')) return false;
    return !resContentType || isJsonOrTextContentType(resContentType);
}

function resolveCacheKey(
    body: Buffer,
    etag: string | null,
    contentDigest: string | undefined,
    encoding: CompressedEncoding,
): string | null {
    // A caller-supplied validator may be revision-scoped or weak. Share work only
    // under the digest of these exact bytes, even across different routes/users.
    if (!etag || body.length > MAX_PRECOMPRESSED_ENTRY_BYTES) return null;
    return `${contentDigest ?? ComputeWeakETag(body)}:${encoding}`;
}

function compressSync(body: Buffer, encoding: CompressedEncoding, fast: boolean): Buffer {
    return encoding === 'br'
        ? brotliCompressSync(body, brotliOptions(body.length, fast ? OVERFLOW_LEVEL : BROTLI_DYNAMIC_QUALITY))
        : gzipSync(body, { level: fast ? OVERFLOW_LEVEL : GZIP_DEFAULT_LEVEL });
}

function trySendCompressedResponse(state: MiddlewareRequestState, request: CompressionRequest): HandledEndResult | undefined {
    const { Body: body, Etag: etag, ContentDigest: contentDigest, ResContentType: resContentType, Callback: callback } = request;
    if (!canCompressResponse(state.Res, body, resContentType)) return undefined;
    const negotiated = NegotiateContentEncoding(state.Req.headers['accept-encoding']);
    if (negotiated === 'identity') return undefined;
    const key = resolveCacheKey(body, etag, contentDigest, negotiated);
    const started = performance.now();
    const finish = (compressed: Buffer | string): express.Response => {
        state.RecordCompressionMs?.(performance.now() - started);
        return sendCompressedPayload(state, negotiated, compressed, callback);
    };

    // The complete body has already been hashed. GraphQL posts without a columnar reply
    // identity can also reuse private octets if the original HTTP writer owns this send.
    const cached = key ? readForSend(state.Cache, key, 'end', nativeGraphQLResponses.has(state.Res)) : undefined;
    if (cached) return { Result: finish(cached) };
    const mode = state.Queue.Submit({ Body: body, Encoding: negotiated, CacheKey: key, Response: state.Res, Send: finish });
    if (mode === 'deferred' || mode === 'stream') {
        state.PendingEnd = true;
        if (mode === 'stream') {
            void streamCompressedBody({
                Res: state.Res, Body: body, Encoding: negotiated,
                Write: state.OriginalWrite, End: state.OriginalEnd, Callback: callback,
            }).finally(() => state.Queue.FinishStream());
        }
        return { Result: state.Res };
    }
    // Preserve the requested encoding without admitting unlimited
    // native jobs or retaining an unbounded backlog of input buffers.
    const compressed = compressSync(body, negotiated, mode === 'saturated');
    if (key) cacheCodecOutput(state.Cache, key, compressed, nativeGraphQLResponses.has(state.Res));
    return { Result: finish(compressed) };
}

function handleResponseEnd(
    state: MiddlewareRequestState,
    chunkOrCb?: unknown,
    encodingOrCb?: BufferEncoding | (() => void),
    cb?: () => void,
): express.Response {
    const callback = typeof chunkOrCb === 'function' ? (chunkOrCb as () => void) : typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    const closedOrPending = handleClosedOrPendingEnd(state, callback);
    if (closedOrPending) return closedOrPending.Result;
    if (enterPassthroughIfNeeded(state)) {
        return state.OriginalEnd(chunkOrCb as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
    }

    appendBufferedChunk(state.Chunks, chunkOrCb, encodingOrCb);
    const body = state.Chunks.length === 1 ? state.Chunks[0] : Buffer.concat(state.Chunks);
    state.Chunks.length = 0;

    const resContentType = String(state.Res.getHeader('Content-Type') ?? '');
    const etagResult = evaluateEtagAndConditionalResponse(state, body, resContentType, callback);
    if (etagResult.NotModifiedResponse) return etagResult.NotModifiedResponse.Result;

    const compressedResponse = trySendCompressedResponse(state, {
        Body: body, Etag: etagResult.Etag, ContentDigest: etagResult.ContentDigest,
        ResContentType: resContentType, Callback: callback,
    });
    if (compressedResponse) return compressedResponse.Result;

    if (body.byteLength > 0) state.Res.setHeader('Content-Length', String(body.byteLength));
    return state.OriginalEnd(body, callback);
}

function registerGraphQLCompressionHook(state: MiddlewareRequestState, wrappedWrite: express.Response['write']): void {
    if (state.Req.method !== 'POST' || (!state.NativeHTTP && state.Cache.Size === 0)) return;
    graphQLSend.set(state.Res.end, find => {
        if (state.NativeHTTP && state.Res.send === nativeSend) nativeGraphQLResponses.add(state.Res);
        if (state.Cache.Size > 0) {
            enableNativeSend({
                Res: state.Res,
                Cache: state.Cache,
                Find: find,
                Untouched: () => !state.PendingEnd && !state.Passthrough && !state.Chunks.length && state.Res.write === wrappedWrite,
                NativeHTTP: state.NativeHTTP,
                Record: state.RecordCompressionMs,
            });
        }
    });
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

        const state: MiddlewareRequestState = {
            Req: req,
            Res: res,
            Queue: queue,
            Cache: cache,
            NativeHTTP: res.end === nativeEnd && res.write === nativeWrite,
            OriginalWrite: res.write.bind(res),
            OriginalEnd: res.end.bind(res),
            Chunks: [],
            Passthrough: false,
            PendingEnd: false,
            RecordCompressionMs: recordCompressionMs,
        };

        res.write = ((chunk, encodingOrCb, cb) => handleResponseWrite(state, chunk, encodingOrCb, cb)) as typeof res.write;
        res.end = ((chunkOrCb, encodingOrCb, cb) => handleResponseEnd(state, chunkOrCb, encodingOrCb, cb)) as typeof res.end;
        registerGraphQLCompressionHook(state, res.write);
        next();
    };
}
