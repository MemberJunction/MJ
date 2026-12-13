import { createHash } from 'node:crypto';
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip, gzipSync, type BrotliOptions } from 'node:zlib';
import type express from 'express';
import { LogError } from '@memberjunction/core';

/** Minimum uncompressed payload size (1 KB) before applying Brotli or gzip compression. */
const COMPRESSION_THRESHOLD_BYTES = 1024;

/** Brotli quality level (4) chosen to beat gzip-6 in both ratio and CPU latency on dynamic JSON responses. */
const BROTLI_DYNAMIC_QUALITY = 4;

/** Gzip compression level (6) matching Express compression middleware default balance. */
const GZIP_DEFAULT_LEVEL = 6;

/**
 * Uncompressed size (64 KB) from which a response is compressed on the libuv thread pool instead
 * of synchronously on the event loop. Below it, compressing inline takes well under a millisecond
 * and is cheaper than a thread-pool round trip; above it, synchronous brotli/gzip blocks every
 * other request on the process (about 12 ms for a 2.3 MB RunView response).
 */
const ASYNC_COMPRESSION_THRESHOLD_BYTES = 64 * 1024;

/** Maximum aggregate memory budget (32 MB) for pre-compressed Brotli/gzip HTTP response buffers. */
const MAX_PRECOMPRESSED_CACHE_BYTES = 32 * 1024 * 1024;

/** Maximum single uncompressed body size (8 MB) eligible for pre-compressed buffer caching. */
const MAX_PRECOMPRESSED_ENTRY_BYTES = 8 * 1024 * 1024;

/** Number of base64url characters kept from SHA-256 digest for compact HTTP ETag tokens (132 bits). */
const ETAG_DIGEST_CHAR_LENGTH = 22;

export type NegotiatedEncoding = 'br' | 'gzip' | 'identity';

interface PrecompressedCacheEntry {
    readonly Buffer: Buffer;
    readonly Bytes: number;
}

/**
 * Bounded LRU cache storing pre-compressed Brotli/gzip `Buffer`s keyed by `${etag}:${encoding}`.
 * Repeated dataset/metadata responses with identical content hashes serve the cached compressed
 * bytes directly with zero compression CPU.
 */
export class PrecompressedResponseCache {
    private readonly _entries = new Map<string, PrecompressedCacheEntry>();
    private _totalBytes = 0;

    public Get(key: string): Buffer | undefined {
        const hit = this._entries.get(key);
        if (!hit) {
            return undefined;
        }
        // Promote to MRU position
        this._entries.delete(key);
        this._entries.set(key, hit);
        return hit.Buffer;
    }

    public Set(key: string, compressed: Buffer): void {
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
        this._entries.set(key, { Buffer: compressed, Bytes: bytes });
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

/** The precompressed-cache key for `body` under `encoding`, or null when it must not be cached. */
function precompressedCacheKey(body: Buffer, encoding: 'br' | 'gzip', etag: string | null): string | null {
    return etag && body.byteLength <= MAX_PRECOMPRESSED_ENTRY_BYTES ? `${etag}:${encoding}` : null;
}

/** The brotli options used for dynamic responses. */
function brotliOptions(body: Buffer): BrotliOptions {
    return {
        params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_DYNAMIC_QUALITY,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
        },
    };
}

function compressBufferWithCache(
    body: Buffer,
    encoding: 'br' | 'gzip',
    etag: string | null,
    cache: PrecompressedResponseCache,
): Buffer {
    const cacheKey = precompressedCacheKey(body, encoding, etag);
    if (cacheKey) {
        const cached = cache.Get(cacheKey);
        if (cached) {
            return cached;
        }
    }
    const compressed =
        encoding === 'br'
            ? brotliCompressSync(body, brotliOptions(body))
            : gzipSync(body, { level: GZIP_DEFAULT_LEVEL });
    if (cacheKey) {
        cache.Set(cacheKey, compressed);
    }
    return compressed;
}

/**
 * Compresses `body` on the libuv thread pool, so the event loop keeps serving other requests
 * meanwhile. The output is byte-identical to {@link compressBufferWithCache}'s, and is stored in
 * the same precompressed cache. A cached entry is returned without compressing.
 */
export function CompressBufferWithCacheAsync(
    body: Buffer,
    encoding: 'br' | 'gzip',
    etag: string | null,
    cache: PrecompressedResponseCache,
): Promise<Buffer> {
    const cacheKey = precompressedCacheKey(body, encoding, etag);
    const cached = cacheKey ? cache.Get(cacheKey) : undefined;
    if (cached) {
        return Promise.resolve(cached);
    }
    return new Promise<Buffer>((resolve, reject) => {
        const done = (err: Error | null, compressed: Buffer): void => {
            if (err) {
                reject(err);
                return;
            }
            if (cacheKey) {
                cache.Set(cacheKey, compressed);
            }
            resolve(compressed);
        };
        if (encoding === 'br') {
            brotliCompress(body, brotliOptions(body), done);
        } else {
            gzip(body, { level: GZIP_DEFAULT_LEVEL }, done);
        }
    });
}

/** Whether a response body of this size is compressed off the event loop. */
export function ShouldCompressAsync(bodyBytes: number): boolean {
    return bodyBytes >= ASYNC_COMPRESSION_THRESHOLD_BYTES;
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
): express.RequestHandler {
    return (req, res, next) => {
        const reqContentType = String(req.headers['content-type'] ?? '');
        if (isNonCompressibleContentType(reqContentType)) {
            next();
            return;
        }

        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);
        const chunks: Buffer[] = [];
        let passthrough = false;
        // True while a body is being compressed on the thread pool. `end()` has returned, but the
        // real `end()` has not run yet, so Node would still accept writes: refuse them, as Node
        // itself does after `end()`. Every other path hands the call to Node unchanged.
        let compressingAsync = false;

        const shouldPassthroughNow = (): boolean => {
            if (passthrough) {
                return true;
            }
            if (res.headersSent) {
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
            if (compressingAsync) {
                const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
                callback?.(new Error('write after end'));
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
            const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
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

            if (compressingAsync) {
                // A second end() is a no-op, as in Node.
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
            if (res.statusCode === 200 && isJson && body.byteLength > 0) {
                const existingEtag = res.getHeader('ETag');
                etag = existingEtag ? String(existingEtag) : ComputeWeakETag(body);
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
                    const sendCompressed = (compressed: Buffer): express.Response => {
                        res.setHeader('Content-Encoding', negotiated);
                        res.setHeader('Content-Length', String(compressed.byteLength));
                        appendVaryAcceptEncoding(res);
                        return originalEnd(compressed, callback);
                    };
                    if (!ShouldCompressAsync(body.byteLength)) {
                        return sendCompressed(compressBufferWithCache(body, negotiated, etag, cache));
                    }
                    compressingAsync = true;
                    CompressBufferWithCacheAsync(body, negotiated, etag, cache).then(
                        (compressed) => {
                            compressingAsync = false;
                            if (!res.destroyed) sendCompressed(compressed);
                        },
                        (err: unknown) => {
                            compressingAsync = false;
                            // Compression failing is no reason to fail the response: send it as is.
                            LogError(`Response compression (${negotiated}) failed for ${req.method} ${req.originalUrl ?? req.url}; sending uncompressed: ${err instanceof Error ? err.message : String(err)}`);
                            if (!res.destroyed) sendUncompressed(body, callback);
                        },
                    );
                    return res;
                }
            }

            return sendUncompressed(body, callback);
        }) as typeof res.end;

        const sendUncompressed = (body: Buffer, callback: (() => void) | undefined): express.Response => {
            if (body.byteLength > 0) {
                res.setHeader('Content-Length', String(body.byteLength));
            }
            return originalEnd(body, callback);
        };

        next();
    };
}
