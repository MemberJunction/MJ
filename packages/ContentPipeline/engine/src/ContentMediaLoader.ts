/**
 * @fileoverview Shared non-text media loader for `EmbedStage` and `GraphStageSectionLoader`
 * (Canon Slice 1b.4 / D66).
 *
 * Resolves typed {@link GraphExtractionMediaBlock} payloads from in-memory extensions or persisted
 * `MJ: Files` rows via `FileStorageEngine`, checking `Driver.GetObjectMetadata` first and enforcing
 * a streaming byte ceiling via `Driver.GetObjectStream` whenever available (Finding 139).
 *
 * SSRF protection (Finding 152 / D56): server-side HTTP fetching of untrusted `http(s)://` URLs is
 * DISABLED by default (returning URL-reference blocks hashed by URL + validators; remote mutation
 * without validator change is not detected when remote fetch is disabled). Opt-in
 * `AllowedRemoteMediaHosts` validates every host + redirect hop (max 3), blocks all private/loopback/
 * link-local/CGNAT/unspecified/multicast/benchmark/documentation/NAT64/6to4/Teredo/IPv4-compatible/
 * IPv4-mapped IPs, pins the checked IP directly into Node's `http.request`/`https.request` `lookup`
 * callback (zero second DNS lookup / DNS rebinding window), and destroys the socket over `MaxFileSize`.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CompositeKey, IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import { MJFileEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import type { EmbeddingContentBlock } from '@memberjunction/ai-prompts';
import type {
    GraphExtractionMediaBlock,
    GraphExtractionMediaBlockType,
    GraphExtractionModality,
    StageContext,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import { ResolvePipelineRunScope } from './PipelineProcessor.js';

/** Maximum inline media payload size (20 MiB), matching `GeminiLLM.GetFileCapabilities().MaxFileSize`. */
export const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024; // 20 MiB matches GeminiLLM.GetFileCapabilities().MaxFileSize
/** Maximum source media size streamed to `/tmp` for probing/slicing (2 GiB), preventing disk exhaustion. */
export const MAX_TEMP_MEDIA_DISK_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB ceiling protects ephemeral container disk during ffmpeg streaming
/** Default maximum number of media blocks permitted in a single extraction section/call. */
export const DEFAULT_MAX_MEDIA_BLOCKS_PER_SECTION = 10; // Caps multi-attachment fan-out per section, matching common provider MaxFilesPerRequest defaults
/** Default combined raw media byte budget across all blocks in a single extraction call. */
export const DEFAULT_MAX_TOTAL_MEDIA_BYTES_PER_CALL = 20 * 1024 * 1024; // 20 MiB combined inline payload budget across all blocks in one model call
/** Maximum number of manual HTTP redirect hops validated when opt-in allow-listed remote media fetch is enabled (Finding 152). */
export const MAX_REMOTE_MEDIA_REDIRECTS = 3; // Caps redirect chains to prevent loops and SSRF pivoting across redirect hops
/** Optional `MJ: Application Settings` keys overriding media loader ceilings when configured (Finding 139). */
export const CANON_MEDIA_SETTING_KEYS = {
    MaxBytesPerBlock: 'canon.media.maxBytesPerBlock',
    MaxBlocksPerSection: 'canon.media.maxBlocksPerSection',
    MaxTotalBytesPerCall: 'canon.media.maxTotalBytesPerCall',
} as const;

const BASE64_DECODE_NUMERATOR = 3; // 3 raw bytes per 4 base64 characters
const BASE64_DECODE_DENOMINATOR = 4; // 4 base64 characters per 3 raw bytes
const HTTP_STATUS_OK_MIN = 200; // Inclusive lower bound for successful HTTP 2xx status codes
const HTTP_STATUS_OK_MAX = 299; // Inclusive upper bound for successful HTTP 2xx status codes
const REDIRECT_STATUS_CODES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
    '.mp4': 'video/mp4', '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.webm': 'video/webm', '.mov': 'video/quicktime', '.pdf': 'application/pdf',
};

const VALID_MODALITIES: ReadonlySet<GraphExtractionModality> = new Set(['text', 'image', 'audio', 'video', 'multimodal']);

/** {@link GraphExtractionMediaBlock} annotated when a linked/remote file's byte size could not be verified (Finding 139). */
export interface ResolvedGraphExtractionMediaBlock extends GraphExtractionMediaBlock {
    readonly SizeUnknown?: boolean;
}

/** Configurable media limits sourced from driver `GetFileCapabilities()` or explicit settings. */
export interface MediaLoaderLimits { readonly MaxBytesPerBlock?: number; readonly MaxBlocksPerSection?: number; readonly MaxTotalBytesPerCall?: number; }

/** Narrow structural contract for driver capability objects (matches `BaseLLM.GetFileCapabilities()`). */
export interface DriverFileCapabilitiesLike { readonly MaxFileSize?: number; readonly MaxFileSizeBytes?: number; readonly MaxFilesPerRequest?: number; }

/** Concrete resolved media limits enforced by {@link ContentMediaLoader}. */
export interface ResolvedMediaLoaderLimits { readonly MaxBytesPerBlock: number; readonly MaxBlocksPerSection: number; readonly MaxTotalBytesPerCall: number; }

/** Detailed limit resolution report indicating whether any limit fell back to code defaults (Finding 139). */
export interface ResolvedMediaLoaderLimitsResult {
    readonly Limits: ResolvedMediaLoaderLimits;
    readonly UsedFallbackDefaults: boolean;
    readonly FallbackFields: readonly ('MaxBytesPerBlock' | 'MaxBlocksPerSection' | 'MaxTotalBytesPerCall')[];
}

/** DNS lookup result shape matching `node:dns/promises` `lookup(host, { all: true })`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface RemoteDnsAddress { readonly address: string; readonly family: number; }

/** Pinned IP transport request passed to Node `http.request`/`https.request` or the test-only seam (Finding 152). */
export interface PinnedRemoteHttpRequest { readonly URL: URL; readonly PinnedAddress: string; readonly PinnedFamily: 4 | 6; }

/** Streaming HTTP response returned by the pinned IP transport or test-only seam (Finding 152). */
export interface PinnedRemoteHttpResponse {
    readonly StatusCode: number;
    readonly Headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly Stream: NodeJS.ReadableStream & { destroy?: (error?: Error) => void };
    readonly DestroyRequest?: () => void;
}

/** Explicit test-only network hooks for deterministic SSRF and pinned-IP transport tests (NEVER read from StageContext.Configuration). */
export interface ContentMediaLoaderTestNetworkHooks {
    readonly ResolveDns?: (hostname: string) => Promise<readonly RemoteDnsAddress[]>;
    readonly RequestPinned?: (req: PinnedRemoteHttpRequest) => Promise<PinnedRemoteHttpResponse>;
}

/** Constructor options for {@link ContentMediaLoader}. */
export interface ContentMediaLoaderOptions extends MediaLoaderLimits {
    /** Opt-in allow-list of remote hostnames (exact or subdomain match) permitted for server-side HTTP fetch. Empty/unset disables fetch (Finding 152). */
    readonly AllowedRemoteMediaHosts?: readonly string[];
    /** Optional run-level scope token for once-per-run fallback limit warning deduplication (Finding 139). */
    readonly RunScope?: object | null;
    /** Optional resolved driver class name included in fallback limit diagnostic notices (Finding 228). */
    readonly DriverClass?: string | null;
    /** Optional resolved model name included in fallback limit diagnostic notices (Finding 228). */
    readonly ModelName?: string | null;
}

/** Shared run-scoped deduplication set for fallback media-limit notices across ContentMediaLoader, GraphStageSectionLoader, and ManagedPromptConceptSynthesizer (Findings 139, 195). */
const loggedFallbackLimitsByScope = new WeakSet<object>();
export function HasLoggedMediaLimitFallback(scope: object): boolean { return loggedFallbackLimitsByScope.has(scope); }
export function MarkMediaLimitFallbackLogged(scope: object): void { loggedFallbackLimitsByScope.add(scope); }

/**
 * Resolves effective per-block, per-section, and per-call media limits (Finding 139):
 * explicit `overrides` win when provided; otherwise takes `Math.min(driverCap, adminSetting)` when
 * both are positive so an admin `canon.media.*` setting can ALWAYS lower a driver's limit while the
 * driver's hard cap still clamps higher settings; falls back to code constants only when neither is set.
 */
export function ResolveMediaLoaderLimitsDetailed(
    driverCaps?: DriverFileCapabilitiesLike | null,
    overrides?: MediaLoaderLimits | null,
    settingFallbacks?: MediaLoaderLimits | null,
): ResolvedMediaLoaderLimitsResult {
    const driverMaxBytes = positiveFinite(driverCaps?.MaxFileSizeBytes) ?? positiveFinite(driverCaps?.MaxFileSize);
    const driverMaxBlocks = positiveFinite(driverCaps?.MaxFilesPerRequest);
    const overrideMaxBytes = positiveFinite(overrides?.MaxBytesPerBlock);
    const overrideMaxBlocks = positiveFinite(overrides?.MaxBlocksPerSection);
    const overrideMaxTotal = positiveFinite(overrides?.MaxTotalBytesPerCall);
    const settingMaxBytes = positiveFinite(settingFallbacks?.MaxBytesPerBlock);
    const settingMaxBlocks = positiveFinite(settingFallbacks?.MaxBlocksPerSection);
    const settingMaxTotal = positiveFinite(settingFallbacks?.MaxTotalBytesPerCall);
    const lowerOf = (driverLimit: number | null, adminLimit: number | null): number | null =>
        driverLimit !== null && adminLimit !== null ? Math.min(driverLimit, adminLimit) : (driverLimit ?? adminLimit);

    const fallbackFields: Array<'MaxBytesPerBlock' | 'MaxBlocksPerSection' | 'MaxTotalBytesPerCall'> = [];
    const maxBytesPerBlock =
        overrideMaxBytes ?? lowerOf(driverMaxBytes, settingMaxBytes) ?? (fallbackFields.push('MaxBytesPerBlock'), MAX_INLINE_MEDIA_BYTES);
    const maxBlocksPerSection =
        overrideMaxBlocks ?? lowerOf(driverMaxBlocks, settingMaxBlocks) ?? (fallbackFields.push('MaxBlocksPerSection'), DEFAULT_MAX_MEDIA_BLOCKS_PER_SECTION);
    const maxTotalBytesPerCall =
        overrideMaxTotal ?? lowerOf(driverMaxBytes, settingMaxTotal) ?? (fallbackFields.push('MaxTotalBytesPerCall'), DEFAULT_MAX_TOTAL_MEDIA_BYTES_PER_CALL);

    return {
        Limits: { MaxBytesPerBlock: maxBytesPerBlock, MaxBlocksPerSection: maxBlocksPerSection, MaxTotalBytesPerCall: maxTotalBytesPerCall },
        UsedFallbackDefaults: fallbackFields.length > 0,
        FallbackFields: fallbackFields,
    };
}

/** Resolves effective per-block, per-section, and per-call media limits from driver capabilities, overrides, and admin `canon.media.*` settings. */
export function ResolveMediaLoaderLimits(
    driverCaps?: DriverFileCapabilitiesLike | null,
    overrides?: MediaLoaderLimits | null,
    settingFallbacks?: MediaLoaderLimits | null,
): ResolvedMediaLoaderLimits {
    return ResolveMediaLoaderLimitsDetailed(driverCaps, overrides, settingFallbacks).Limits;
}

/** Structured diagnostic metadata carried on {@link ContentMediaLoadError} for over-limit skip recording (Finding 139). */
export interface ContentMediaLoadErrorDetails {
    readonly MediaSizeBytes?: number | null; readonly MediaContentTag?: string | null;
    readonly MaxAllowedBytes?: number | null; readonly UnknownSizeBlockCount?: number | null;
}

/** Explicit error thrown when media bytes cannot be loaded, exceed limits, fail SSRF validation, or have an unsupported MIME type. */
export class ContentMediaLoadError extends Error {
    public readonly Code: 'OVERSIZED_MEDIA' | 'UNSUPPORTED_MIME' | 'FILE_NOT_FOUND' | 'STORAGE_UNAVAILABLE' | 'REMOTE_FETCH_BLOCKED';
    public readonly MediaSizeBytes: number | null;
    public readonly MediaContentTag: string | null;
    public readonly MaxAllowedBytes: number | null;
    public readonly UnknownSizeBlockCount: number;

    public constructor(message: string, code: ContentMediaLoadError['Code'], details: ContentMediaLoadErrorDetails = {}) {
        super(message);
        this.name = 'ContentMediaLoadError';
        this.Code = code;
        this.MediaSizeBytes = details.MediaSizeBytes ?? null;
        this.MediaContentTag = details.MediaContentTag ?? null;
        this.MaxAllowedBytes = details.MaxAllowedBytes ?? null;
        this.UnknownSizeBlockCount = details.UnknownSizeBlockCount ?? 0;
    }
}

/** Builds a deterministic SHA-256 tag (`FileID/URL + SizeBytes + UpdatedAt/ETag`) for permanent over-limit skip tracking. */
export function BuildOversizedMediaContentTag(input: {
    readonly FileID?: string | null; readonly SourceURL?: string | null; readonly FileName?: string | null;
    readonly SizeBytes: number; readonly UpdatedAt?: Date | string | null; readonly ETag?: string | null;
}): string {
    return createHash('sha256').update(JSON.stringify({
        fileID: input.FileID ? NormalizeUUID(input.FileID) : null, sourceURL: input.SourceURL?.trim() ?? null,
        fileName: input.FileName?.trim() ?? null, sizeBytes: input.SizeBytes,
        updatedAt: formatOptionalTimestamp(input.UpdatedAt) || null, etag: input.ETag?.trim() ?? null,
    }), 'utf8').digest('hex');
}

/**
 * Hashes a remote `http(s)://` media URL with available validators (`ETag`, `LastModified`, `ContentLength`)
 * when remote fetch is disabled (Finding 152). Remote mutation without validator changes is not detected.
 */
export function BuildRemoteMediaReferenceHash(input: {
    readonly URL: string; readonly ETag?: string | null; readonly LastModified?: Date | string | null; readonly ContentLength?: number | null;
}): string {
    return createHash('sha256').update(JSON.stringify({
        kind: 'remote-url-reference', url: input.URL.trim(), etag: input.ETag?.trim() || null,
        lastModified: formatOptionalTimestamp(input.LastModified) || null,
        contentLength: typeof input.ContentLength === 'number' && Number.isFinite(input.ContentLength) && input.ContentLength >= 0 ? input.ContentLength : null,
    }), 'utf8').digest('hex');
}

/** True when `rawUrl` uses `http:`/`https:` AND its host matches `allowedHosts` by exact hostname or subdomain suffix. */
export function IsRemoteMediaHostAllowed(rawUrl: string, allowedHosts: readonly string[]): boolean {
    if (allowedHosts.length === 0) return false;
    let parsed: URL;
    try { parsed = new URL(rawUrl.trim()); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostname = stripBrackets(parsed.hostname.toLowerCase()).replace(/\.$/, '');
    if (!hostname) return false;
    return allowedHosts.some((rawEntry) => {
        const entry = rawEntry.trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '');
        return entry.length > 0 && (hostname === entry || hostname.endsWith(`.${entry}`));
    });
}

/** True when `ip` is private, loopback, link-local, CGNAT, unspecified, multicast, benchmark, documentation, NAT64, 6to4, Teredo, IPv4-compatible/mapped IPv6, reserved, or invalid (Finding 152). */
export function IsBlockedRemoteIpAddress(ip: string): boolean {
    const cleaned = stripBrackets(ip.trim()).split('%')[0].toLowerCase();
    const version = isIP(cleaned);
    if (version === 4) return isBlockedIpv4(cleaned);
    if (version === 6) return isBlockedIpv6(cleaned);
    return true;
}

/** Optional chunk-level provenance, SSRF allow-list, and limit override options when resolving media blocks. */
export interface LoadMediaOptions {
    readonly FileID?: string | null;
    readonly StartMs?: number | null;
    readonly EndMs?: number | null;
    readonly PageNumber?: number | null;
    readonly MaxBytes?: number;
    readonly MaxBlocksPerSection?: number;
    readonly MaxTotalBytesPerCall?: number;
    readonly ETag?: string | null;
    readonly LastModified?: Date | string | null;
    readonly ContentLength?: number | null;
    /** Opt-in allow-list of remote hosts permitted for server-side HTTP fetch (empty/unset disables fetch, Finding 152). */
    readonly AllowedRemoteMediaHosts?: readonly string[];
    /** Optional resolved driver class name included in fallback limit diagnostic notices (Finding 228). */
    readonly DriverClass?: string | null;
    /** Optional resolved model name included in fallback limit diagnostic notices (Finding 228). */
    readonly ModelName?: string | null;
}

interface CachedFilePayload {
    readonly Type: GraphExtractionMediaBlockType;
    readonly MimeType: string;
    readonly Content: string;
    readonly ContentSHA256: string;
    readonly ByteLength: number;
    readonly FileName?: string;
    readonly ETag?: string | null;
    readonly UpdatedAt?: Date | string | null;
    readonly SourceMediaKey: string;
}

/** Normalizes a raw modality string into a typed {@link GraphExtractionModality}, or `null` if unset/invalid. */
export function NormalizeGraphModality(value: string | null | undefined): GraphExtractionModality | null {
    if (typeof value !== 'string') return null;
    const lower = value.trim().toLowerCase() as GraphExtractionModality;
    return VALID_MODALITIES.has(lower) ? lower : null;
}

/** True when a normalized modality is non-text (`'image' | 'audio' | 'video' | 'multimodal'`). */
export function IsNonTextModality(modality: GraphExtractionModality | string | null | undefined): boolean {
    const normalized = NormalizeGraphModality(modality);
    return normalized !== null && normalized !== 'text';
}

/** Maps a normalized MIME type to the corresponding {@link GraphExtractionMediaBlockType}, or `null` if unsupported. */
export function MediaBlockTypeForMime(mimeType: string | null | undefined): GraphExtractionMediaBlockType | null {
    if (typeof mimeType !== 'string' || mimeType.trim().length === 0) return null;
    const base = mimeType.trim().toLowerCase().split(';')[0].trim();
    if (base.startsWith('image/')) return 'image_url';
    if (base.startsWith('audio/')) return 'audio_url';
    if (base.startsWith('video/')) return 'video_url';
    if (base === 'application/pdf') return 'file_url';
    return null;
}

/** Infers a concrete MIME type from an explicit ContentType header or filename/object-key extension. */
export function InferMediaMimeType(contentType: string | null | undefined, fileName?: string | null, objectKey?: string | null): string | null {
    const cleaned = typeof contentType === 'string' ? contentType.trim().toLowerCase().split(';')[0].trim() : '';
    if (cleaned.length > 0 && cleaned !== 'application/octet-stream') return cleaned;
    for (const candidate of [fileName, objectKey]) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            const ext = path.posix.extname(candidate.replaceAll('\\', '/')).toLowerCase();
            if (ext && MIME_BY_EXTENSION[ext]) return MIME_BY_EXTENSION[ext];
        }
    }
    return cleaned.length > 0 ? cleaned : null;
}

/** Builds a validated {@link GraphExtractionMediaBlock} from raw bytes, enforcing `MaxBytes`. */
export function BuildMediaBlockFromBytes(
    bytes: Uint8Array,
    mimeType: string,
    options: {
        readonly FileName?: string;
        readonly StartMs?: number | null;
        readonly EndMs?: number | null;
        readonly PageNumber?: number | null;
        readonly MaxBytes?: number;
        readonly ETag?: string | null;
        readonly SourceMediaKey?: string | null;
    } = {},
): GraphExtractionMediaBlock {
    const maxBytes = options.MaxBytes ?? MAX_INLINE_MEDIA_BYTES;
    if (bytes.byteLength > maxBytes) {
        throw createOversizedError(options.FileName ?? mimeType, bytes.byteLength, maxBytes, { FileName: options.FileName ?? mimeType, ETag: options.ETag ?? null });
    }
    const normalizedMime = mimeType.trim().toLowerCase().split(';')[0].trim();
    const blockType = MediaBlockTypeForMime(normalizedMime);
    if (!blockType) {
        throw new ContentMediaLoadError(`Unsupported media MIME type '${mimeType}' for multimodal processing`, 'UNSUPPORTED_MIME');
    }
    return {
        Type: blockType,
        MimeType: normalizedMime,
        Content: `data:${normalizedMime};base64,${Buffer.from(bytes).toString('base64')}`,
        ContentSHA256: createHash('sha256').update(bytes).digest('hex'),
        ByteLength: bytes.byteLength,
        ...(options.FileName ? { FileName: options.FileName } : {}),
        ...(options.StartMs != null ? { StartMs: options.StartMs } : {}),
        ...(options.EndMs != null ? { EndMs: options.EndMs } : {}),
        ...(options.PageNumber != null ? { PageNumber: options.PageNumber } : {}),
        ...(options.ETag ? { ETag: options.ETag } : {}),
        ...(options.SourceMediaKey ? { SourceMediaKey: options.SourceMediaKey } : {}),
    };
}

/** Converts {@link GraphExtractionMediaBlock} items into `AIEmbeddingRunner` {@link EmbeddingContentBlock} items, fusing optional leading text. */
export function ToEmbeddingContentBlocks(mediaBlocks: readonly GraphExtractionMediaBlock[], leadingText?: string | null): EmbeddingContentBlock[] {
    const blocks: EmbeddingContentBlock[] = [];
    if (typeof leadingText === 'string' && leadingText.trim().length > 0) blocks.push({ type: 'text', content: leadingText.trim() });
    for (const block of mediaBlocks) {
        blocks.push({
            type: block.Type,
            content: block.Content,
            mimeType: block.MimeType,
            ...(block.FileName ? { fileName: block.FileName } : {}),
            ...(block.ByteLength != null ? { fileSize: block.ByteLength } : {}),
        });
    }
    return blocks;
}

/** Handle for an `MJ: Files` object streamed to a temporary file on disk (avoids buffering large videos in RAM). */
export interface DownloadedTempMediaFile {
    readonly FilePath: string;
    readonly MimeType: string;
    readonly FileName?: string;
    /** Removes the temporary directory holding `FilePath`. Always invoke in `finally`. */
    Cleanup(): Promise<void>;
}

/**
 * Per-item / per-batch media loader resolving binary attachments from in-memory extensions or
 * persisted `MJ: Files` rows via `FileStorageEngine` with `FileID` memoization, metadata-first +
 * streaming byte enforcement, SSRF-safe pinned-IP remote URL handling, and per-section count /
 * cumulative byte budgets (never counting unknown-size blocks as 0).
 */
export class ContentMediaLoader {
    private static testNetworkHooks: ContentMediaLoaderTestNetworkHooks | null = null;

    /** Installs explicit test-only DNS / pinned-HTTP hooks (NEVER read from production `StageContext.Configuration`; Finding 152). */
    public static SetTestNetworkHooks(hooks: ContentMediaLoaderTestNetworkHooks): void { ContentMediaLoader.testNetworkHooks = hooks; }

    /** Clears any installed test-only network hooks. */
    public static ResetTestNetworkHooks(): void { ContentMediaLoader.testNetworkHooks = null; }

    /** Creates a Node socket `lookup` callback pinned to an already-validated IP (zero second DNS resolution; Finding 152). */
    public static CreatePinnedLookup(pinnedAddress: string, pinnedFamily: 4 | 6): LookupFunction {
        return (_hostname, options, callback) => {
            if (options && typeof options === 'object' && options.all) {
                callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
            } else {
                callback(null, pinnedAddress, pinnedFamily);
            }
        };
    }

    private readonly fileCache = new UUIDMap<Promise<CachedFilePayload>>();
    private readonly remoteUrlCache = new Map<string, Promise<ResolvedGraphExtractionMediaBlock>>();
    private readonly configuredLimits: MediaLoaderLimits;
    private readonly allowedRemoteMediaHosts: readonly string[];
    private readonly runScope: object | null;
    private readonly driverClass: string | null;
    private readonly modelName: string | null;
    private inferredRunScope: object | null = null;
    private loggedRemoteFetchDisabledNotice = false;

    public constructor(options?: ContentMediaLoaderOptions) {
        this.configuredLimits = {
            ...(positiveFinite(options?.MaxBytesPerBlock) !== null ? { MaxBytesPerBlock: options!.MaxBytesPerBlock } : {}),
            ...(positiveFinite(options?.MaxBlocksPerSection) !== null ? { MaxBlocksPerSection: options!.MaxBlocksPerSection } : {}),
            ...(positiveFinite(options?.MaxTotalBytesPerCall) !== null ? { MaxTotalBytesPerCall: options!.MaxTotalBytesPerCall } : {}),
        };
        this.allowedRemoteMediaHosts = Array.isArray(options?.AllowedRemoteMediaHosts)
            ? options.AllowedRemoteMediaHosts.filter((h) => typeof h === 'string' && h.trim().length > 0)
            : [];
        this.runScope = options?.RunScope ?? null;
        this.driverClass = typeof options?.DriverClass === 'string' && options.DriverClass.trim().length > 0 ? options.DriverClass.trim() : null;
        this.modelName = typeof options?.ModelName === 'string' && options.ModelName.trim().length > 0 ? options.ModelName.trim() : null;
    }

    /** Resolves media blocks for a `WorkingRecord` (`mediaBlocks` → `embedContent` → `FileID`), enforcing count, unknown-size, and cumulative byte caps (Finding 139). */
    public async LoadForWorkingRecord(
        record: WorkingRecord,
        context: Pick<StageContext, 'Provider' | 'ContextUser'> & Partial<Pick<StageContext, 'Configuration' | 'Signal'>>,
        options: LoadMediaOptions = {},
    ): Promise<ResolvedGraphExtractionMediaBlock[]> {
        this.inferredRunScope = ResolvePipelineRunScope(context.Signal, context.Configuration);
        const limits = this.resolveCallLimits(options);
        const existingMediaBlocks = record.GetExtension<readonly GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        if (Array.isArray(existingMediaBlocks) && existingMediaBlocks.length > 0) return this.ValidateExplicitBlocks(existingMediaBlocks, options);

        const embedBlocks = record.GetExtension<readonly EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        if (Array.isArray(embedBlocks) && embedBlocks.length > 0) {
            const mediaEmbeds = embedBlocks.filter((b) => b.type === 'image_url' || b.type === 'audio_url' || b.type === 'video_url' || b.type === 'file_url');
            if (mediaEmbeds.length > limits.MaxBlocksPerSection) throw createBlockCountError(mediaEmbeds.length, limits.MaxBlocksPerSection, limits.MaxTotalBytesPerCall);
            const resolved: ResolvedGraphExtractionMediaBlock[] = [];
            let runningBytes = 0;
            for (const block of mediaEmbeds) {
                const converted = await this.convertEmbeddingBlockAsync(block, options, limits.MaxBytesPerBlock);
                if (converted) {
                    if (isUnknownSizeBlock(converted)) throw createUnknownSizeBudgetError([...resolved, converted], 1, runningBytes, limits.MaxTotalBytesPerCall);
                    runningBytes += converted.ByteLength!;
                    resolved.push(converted);
                    if (runningBytes > limits.MaxTotalBytesPerCall) throw createTotalBytesError(resolved, runningBytes, limits.MaxTotalBytesPerCall);
                }
            }
            if (resolved.length > 0) return this.ValidateSectionMediaBlocks(resolved, options);
        }

        const fileID = this.resolveFileID(record, options.FileID);
        if (!fileID) return [];
        const fromFile = await this.LoadFromFileID(fileID, context.Provider, context.ContextUser, options);
        return this.ValidateSectionMediaBlocks([fromFile], options);
    }

    /** Validates explicit blocks sequentially, enforcing `MaxBlocksPerSection`, unknown-size rejection, and cumulative `MaxTotalBytesPerCall`. */
    public async ValidateExplicitBlocks(blocks: readonly GraphExtractionMediaBlock[], options: Omit<LoadMediaOptions, 'FileID'> = {}): Promise<ResolvedGraphExtractionMediaBlock[]> {
        const limits = this.resolveCallLimits(options);
        if (blocks.length > limits.MaxBlocksPerSection) throw createBlockCountError(blocks.length, limits.MaxBlocksPerSection, limits.MaxTotalBytesPerCall);
        const validated: ResolvedGraphExtractionMediaBlock[] = [];
        let runningBytes = 0;
        for (const block of blocks) {
            const checked = await this.validateAndDecorateBlockAsync(block, options, limits.MaxBytesPerBlock);
            if (isUnknownSizeBlock(checked)) throw createUnknownSizeBudgetError([...validated, checked], 1, runningBytes, limits.MaxTotalBytesPerCall);
            runningBytes += checked.ByteLength!;
            validated.push(checked);
            if (runningBytes > limits.MaxTotalBytesPerCall) throw createTotalBytesError(validated, runningBytes, limits.MaxTotalBytesPerCall);
        }
        return this.ValidateSectionMediaBlocks(validated, options);
    }

    /** Loads a persisted `MJ: Files` row, checking `GetObjectMetadata` first and enforcing a streaming ceiling via `GetObjectStream` when supported. */
    public async LoadFromFileID(
        fileID: string, provider: IMetadataProvider, contextUser: UserInfo, options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): Promise<ResolvedGraphExtractionMediaBlock> {
        const maxBytes = this.resolveCallLimits(options).MaxBytesPerBlock;
        let pending = this.fileCache.Get(fileID);
        if (!pending) {
            pending = this.readFileFromStorage(fileID, provider, contextUser, maxBytes).catch((err: unknown) => {
                this.fileCache.Delete(fileID);
                throw err;
            });
            this.fileCache.Set(fileID, pending);
        }
        const cached = await pending;
        if (cached.ByteLength > maxBytes) {
            throw createOversizedError(cached.FileName ?? fileID, cached.ByteLength, maxBytes, {
                FileID: fileID, FileName: cached.FileName, UpdatedAt: cached.UpdatedAt ?? null, ETag: cached.ETag ?? null,
            });
        }
        return {
            Type: cached.Type, MimeType: cached.MimeType, Content: cached.Content, ContentSHA256: cached.ContentSHA256,
            ByteLength: cached.ByteLength, SourceMediaKey: cached.SourceMediaKey,
            ...(cached.FileName ? { FileName: cached.FileName } : {}),
            ...(cached.ETag ? { ETag: cached.ETag } : {}),
            ...(options.StartMs != null ? { StartMs: options.StartMs } : {}),
            ...(options.EndMs != null ? { EndMs: options.EndMs } : {}),
            ...(options.PageNumber != null ? { PageNumber: options.PageNumber } : {}),
        };
    }

    /**
     * Streams a persisted `MJ: Files` row to a temporary file on disk without applying the 20 MiB inline
     * embedding cap, so long source audio/video files can be probed and sliced across multiple chunks
     * without buffering hundreds of megabytes in Node RAM. Call `Cleanup()` in a `finally` block.
     */
    public async DownloadFileToTempFile(
        fileID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        maxBytes: number = MAX_TEMP_MEDIA_DISK_BYTES,
    ): Promise<DownloadedTempMediaFile> {
        const file = await provider.GetEntityObject<MJFileEntity>('MJ: Files', contextUser);
        if (!(await file.InnerLoad(CompositeKey.FromID(fileID)))) { // first-pk-ok: MJ core entity, single-column ID
            throw new ContentMediaLoadError(`MJ: Files record '${fileID}' no longer exists`, 'FILE_NOT_FOUND');
        }
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(file, contextUser, 'Read', provider);
        if (!resolved) {
            throw new ContentMediaLoadError(
                `No storage account is configured for provider '${file.ProviderID}', so file '${fileID}' cannot be read`,
                'STORAGE_UNAVAILABLE',
            );
        }
        const fileName = file.Name || path.posix.basename(resolved.ObjectKey);
        const mimeType = InferMediaMimeType(file.ContentType, file.Name, resolved.ObjectKey);
        if (!mimeType) {
            throw new ContentMediaLoadError(
                `MJ: Files record '${fileID}' ('${file.Name}') has no recognizable media MIME type`,
                'UNSUPPORTED_MIME',
            );
        }
        if (typeof resolved.Driver.GetObjectMetadata === 'function') {
            const meta = await resolved.Driver.GetObjectMetadata({ fullPath: resolved.ObjectKey }).catch(() => null);
            if (meta && typeof meta.size === 'number' && meta.size > maxBytes) {
                throw new ContentMediaLoadError(
                    `MJ: Files record '${fileID}' (${meta.size} bytes) exceeds temp disk limit of ${maxBytes} bytes`,
                    'OVERSIZED_MEDIA',
                    { MediaSizeBytes: meta.size, MaxAllowedBytes: maxBytes },
                );
            }
        }
        const ext = path.posix.extname(fileName.replaceAll('\\', '/')).toLowerCase() || '.bin';
        const dir = await mkdtemp(path.join(tmpdir(), 'mj-media-'));
        const filePath = path.join(dir, `source${ext}`);
        try {
            if (resolved.Driver.SupportsStreaming === true && typeof resolved.Driver.GetObjectStream === 'function') {
                const streamRes = await resolved.Driver.GetObjectStream({ fullPath: resolved.ObjectKey });
                let totalBytes = 0;
                const limiter = new Transform({
                    transform(chunk: Buffer, _encoding, callback) {
                        totalBytes += chunk.byteLength;
                        if (totalBytes > maxBytes) {
                            callback(
                                new ContentMediaLoadError(
                                    `MJ: Files record '${fileID}' exceeds temp disk limit of ${maxBytes} bytes while streaming`,
                                    'OVERSIZED_MEDIA',
                                    { MediaSizeBytes: totalBytes, MaxAllowedBytes: maxBytes },
                                ),
                            );
                            return;
                        }
                        callback(null, chunk);
                    },
                });
                await pipeline(streamRes.Stream, limiter, createWriteStream(filePath));
            } else {
                const rawBytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
                const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
                if (bytes.byteLength > maxBytes) {
                    throw new ContentMediaLoadError(
                        `MJ: Files record '${fileID}' (${bytes.byteLength} bytes) exceeds temp disk limit of ${maxBytes} bytes`,
                        'OVERSIZED_MEDIA',
                        { MediaSizeBytes: bytes.byteLength, MaxAllowedBytes: maxBytes },
                    );
                }
                await writeFile(filePath, bytes);
            }
        } catch (err) {
            await rm(dir, { recursive: true, force: true });
            throw err;
        }
        return {
            FilePath: filePath,
            MimeType: mimeType,
            ...(fileName ? { FileName: fileName } : {}),
            Cleanup: () => rm(dir, { recursive: true, force: true }),
        };
    }

    /** Validates an already-constructed {@link GraphExtractionMediaBlock} against the inline size guard synchronously. */
    public ValidateBlock(block: GraphExtractionMediaBlock, options: Omit<LoadMediaOptions, 'FileID'> = {}): ResolvedGraphExtractionMediaBlock {
        return this.validateAndDecorateBlockSync(block, options, this.resolveCallLimits(options).MaxBytesPerBlock);
    }

    /** Validates a block asynchronously, handling remote `http(s)://` URLs with default SSRF-safe reference hashing or opt-in allow-listed pinned-IP fetch. */
    public async ValidateBlockAsync(block: GraphExtractionMediaBlock, options: Omit<LoadMediaOptions, 'FileID'> = {}): Promise<ResolvedGraphExtractionMediaBlock> {
        return this.validateAndDecorateBlockAsync(block, options, this.resolveCallLimits(options).MaxBytesPerBlock);
    }

    /** Enforces per-section block count (`MaxBlocksPerSection`), unknown-size rejection, and combined byte budget (`MaxTotalBytesPerCall`). */
    public ValidateSectionMediaBlocks(blocks: readonly ResolvedGraphExtractionMediaBlock[], options: Omit<LoadMediaOptions, 'FileID'> = {}): ResolvedGraphExtractionMediaBlock[] {
        const limits = this.resolveCallLimits(options);
        let totalBytes = 0;
        let unknownSizeCount = 0;
        for (const block of blocks) {
            if (isUnknownSizeBlock(block)) unknownSizeCount++;
            else totalBytes += block.ByteLength!;
        }
        if (blocks.length > limits.MaxBlocksPerSection) throw createBlockCountError(blocks.length, limits.MaxBlocksPerSection, limits.MaxTotalBytesPerCall, totalBytes, blocks);
        if (unknownSizeCount > 0) throw createUnknownSizeBudgetError(blocks, unknownSizeCount, totalBytes, limits.MaxTotalBytesPerCall);
        if (totalBytes > limits.MaxTotalBytesPerCall) throw createTotalBytesError(blocks, totalBytes, limits.MaxTotalBytesPerCall);
        return [...blocks];
    }

    private resolveCallLimits(options: Omit<LoadMediaOptions, 'FileID'>): ResolvedMediaLoaderLimits {
        const detailed = ResolveMediaLoaderLimitsDetailed(null, {
            MaxBytesPerBlock: options.MaxBytes ?? this.configuredLimits.MaxBytesPerBlock,
            MaxBlocksPerSection: options.MaxBlocksPerSection ?? this.configuredLimits.MaxBlocksPerSection,
            MaxTotalBytesPerCall: options.MaxTotalBytesPerCall ?? this.configuredLimits.MaxTotalBytesPerCall,
        });
        const scopeKey = this.runScope ?? this.inferredRunScope ?? this;
        if (detailed.UsedFallbackDefaults && !HasLoggedMediaLimitFallback(scopeKey)) {
            MarkMediaLimitFallbackLogged(scopeKey);
            const driverClass = (typeof options.DriverClass === 'string' && options.DriverClass.trim()) || this.driverClass;
            const modelName = (typeof options.ModelName === 'string' && options.ModelName.trim()) || this.modelName;
            const targetContext =
                driverClass && modelName
                    ? `model '${modelName}' (driver '${driverClass}')`
                    : driverClass
                      ? `driver '${driverClass}' (model unconfigured)`
                      : modelName
                        ? `model '${modelName}' (driver unconfigured)`
                        : 'driver/model unconfigured';
            LogStatus(
                `[ContentMediaLoader] Driver/configured media limits unavailable for [${detailed.FallbackFields.join(', ')}] (${targetContext}); ` +
                    `applying fallback ceilings (${detailed.Limits.MaxBytesPerBlock} bytes/block, ${detailed.Limits.MaxBlocksPerSection} blocks/section, ${detailed.Limits.MaxTotalBytesPerCall} bytes/call).`,
            );
        }
        return detailed.Limits;
    }

    private effectiveAllowedHosts(options: Omit<LoadMediaOptions, 'FileID'>): readonly string[] {
        return Array.isArray(options.AllowedRemoteMediaHosts)
            ? options.AllowedRemoteMediaHosts.filter((h) => typeof h === 'string' && h.trim().length > 0)
            : this.allowedRemoteMediaHosts;
    }

    private async readFileFromStorage(fileID: string, provider: IMetadataProvider, contextUser: UserInfo, maxBytes: number): Promise<CachedFilePayload> {
        const file = await provider.GetEntityObject<MJFileEntity>('MJ: Files', contextUser);
        if (!(await file.InnerLoad(CompositeKey.FromID(fileID)))) { // first-pk-ok: MJ core entity, single-column ID
            throw new ContentMediaLoadError(`MJ: Files record '${fileID}' no longer exists`, 'FILE_NOT_FOUND');
        }
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(file, contextUser, 'Read', provider);
        if (!resolved) throw new ContentMediaLoadError(`No storage account is configured for provider '${file.ProviderID}', so file '${fileID}' cannot be read`, 'STORAGE_UNAVAILABLE');

        const fileName = file.Name || path.posix.basename(resolved.ObjectKey);
        let metadataETag: string | null = null;
        let metadataUpdatedAt: Date | null = file.__mj_UpdatedAt ?? null;
        let metadataSizeKnown = false;

        if (typeof resolved.Driver.GetObjectMetadata === 'function') {
            const meta = await resolved.Driver.GetObjectMetadata({ fullPath: resolved.ObjectKey });
            metadataETag = meta?.etag ?? null;
            if (!metadataUpdatedAt && meta?.lastModified instanceof Date) metadataUpdatedAt = meta.lastModified;
            if (typeof meta?.size === 'number' && Number.isFinite(meta.size) && meta.size >= 0) {
                metadataSizeKnown = true;
                if (meta.size > maxBytes) throw createOversizedError(fileName, meta.size, maxBytes, { FileID: fileID, FileName: fileName, UpdatedAt: metadataUpdatedAt, ETag: metadataETag });
            }
        }
        if (!metadataSizeKnown) LogStatus(`[ContentMediaLoader] Storage metadata size unavailable for '${fileName}' (${fileID}); enforcing hard byte ceiling (${maxBytes} bytes) during read.`);

        const tagInput = { FileID: fileID, FileName: fileName, UpdatedAt: metadataUpdatedAt, ETag: metadataETag };
        let bytes: Uint8Array;
        if (resolved.Driver.SupportsStreaming === true && typeof resolved.Driver.GetObjectStream === 'function') {
            const streamRes = await resolved.Driver.GetObjectStream({ fullPath: resolved.ObjectKey });
            if (typeof streamRes.ContentLength === 'number' && Number.isFinite(streamRes.ContentLength) && streamRes.ContentLength > maxBytes) {
                streamRes.Stream.destroy();
                throw createOversizedError(fileName, streamRes.ContentLength, maxBytes, tagInput);
            }
            bytes = await readNodeStreamBounded(streamRes.Stream, maxBytes, tagInput, fileName);
        } else {
            const rawBytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
            bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
            if (bytes.byteLength > maxBytes) throw createOversizedError(fileName, bytes.byteLength, maxBytes, tagInput);
        }

        const mimeType = InferMediaMimeType(file.ContentType, file.Name, resolved.ObjectKey);
        if (!mimeType) throw new ContentMediaLoadError(`MJ: Files record '${fileID}' ('${file.Name}') has no recognizable media MIME type`, 'UNSUPPORTED_MIME');
        const sourceMediaKey = `file:${NormalizeUUID(fileID)}`;
        const built = BuildMediaBlockFromBytes(bytes, mimeType, { FileName: fileName, MaxBytes: maxBytes, ETag: metadataETag, SourceMediaKey: sourceMediaKey });
        return {
            Type: built.Type, MimeType: built.MimeType, Content: built.Content, ContentSHA256: built.ContentSHA256,
            ByteLength: built.ByteLength ?? bytes.byteLength, ETag: metadataETag, UpdatedAt: metadataUpdatedAt, SourceMediaKey: sourceMediaKey,
            ...(built.FileName ? { FileName: built.FileName } : {}),
        };
    }

    private async validateAndDecorateBlockAsync(block: GraphExtractionMediaBlock, options: Omit<LoadMediaOptions, 'FileID'>, maxBytes: number): Promise<ResolvedGraphExtractionMediaBlock> {
        if (isHttpUrl(block.Content)) {
            const allowedHosts = this.effectiveAllowedHosts(options);
            if (allowedHosts.length === 0) {
                return this.buildRemoteUrlReferenceBlock(
                    block.Content, block.Type, block.MimeType, block.FileName,
                    block.ETag ?? options.ETag ?? null, options.LastModified ?? null, block.ByteLength ?? options.ContentLength ?? null,
                    block.ContentSHA256, block, options, maxBytes,
                );
            }
            const loaded = await this.loadAllowListedRemoteMediaUrl(block.Content, block.Type, block.MimeType, block.FileName, allowedHosts, options, maxBytes);
            return this.decorateTiming(loaded, block, options);
        }
        return this.validateAndDecorateBlockSync(block, options, maxBytes);
    }

    private buildRemoteUrlReferenceBlock(
        url: string, blockType: GraphExtractionMediaBlockType, declaredMime: string, fileName: string | undefined,
        etag: string | null, lastModified: Date | string | null, contentLength: number | null, existingSha256: string | undefined,
        timingSource: Pick<GraphExtractionMediaBlock, 'StartMs' | 'EndMs' | 'PageNumber'>,
        options: Omit<LoadMediaOptions, 'FileID'>, maxBytes: number,
    ): ResolvedGraphExtractionMediaBlock {
        const trimmedUrl = url.trim();
        const verifiedLength = typeof contentLength === 'number' && Number.isFinite(contentLength) && contentLength >= 0 ? contentLength : null;
        if (verifiedLength != null && verifiedLength > maxBytes) {
            throw createOversizedError(fileName ?? trimmedUrl, verifiedLength, maxBytes, { SourceURL: trimmedUrl, FileName: fileName, UpdatedAt: lastModified, ETag: etag });
        }
        if (!this.loggedRemoteFetchDisabledNotice) {
            this.loggedRemoteFetchDisabledNotice = true;
            LogStatus(
                '[ContentMediaLoader] Remote media fetch is disabled (no AllowedRemoteMediaHosts configured); ' +
                    'passing remote URL references without server-side fetch. Remote target mutation without validator changes is not detected.',
            );
        }
        const effectiveMime = declaredMime.trim().toLowerCase();
        const contentHash = existingSha256 && existingSha256.trim().length > 0
            ? existingSha256.trim().toLowerCase()
            : BuildRemoteMediaReferenceHash({ URL: trimmedUrl, ETag: etag, LastModified: lastModified, ContentLength: verifiedLength });
        return this.decorateTiming({
            Type: MediaBlockTypeForMime(effectiveMime) ?? blockType, MimeType: effectiveMime, Content: trimmedUrl,
            ContentSHA256: contentHash, SourceMediaKey: `url:${trimmedUrl}`,
            ...(fileName ? { FileName: fileName } : {}),
            ...(verifiedLength != null ? { ByteLength: verifiedLength } : { SizeUnknown: true }),
            ...(etag ? { ETag: etag } : {}),
        }, timingSource, options);
    }

    private validateAndDecorateBlockSync(block: GraphExtractionMediaBlock, options: Omit<LoadMediaOptions, 'FileID'>, maxBytes: number): ResolvedGraphExtractionMediaBlock {
        if (block.ByteLength != null && block.ByteLength > maxBytes) {
            throw createOversizedError(block.FileName ?? block.MimeType, block.ByteLength, maxBytes, {
                FileName: block.FileName ?? block.MimeType, SourceURL: isHttpUrl(block.Content) ? block.Content : null, ETag: block.ETag ?? block.ContentSHA256 ?? null,
            });
        }
        let byteLength = block.ByteLength;
        let sha256 = block.ContentSHA256;
        const parsedDataUrl = parseBase64DataUrl(block.Content);
        if (parsedDataUrl) {
            const estimatedBytes = estimateBase64Bytes(parsedDataUrl.Base64);
            if (estimatedBytes > maxBytes) throw createOversizedError(block.FileName ?? block.MimeType, estimatedBytes, maxBytes, { FileName: block.FileName ?? block.MimeType, ETag: block.ETag ?? null });
            if (byteLength == null || !sha256) {
                const decoded = Buffer.from(parsedDataUrl.Base64, 'base64');
                if (decoded.byteLength > maxBytes) throw createOversizedError(block.FileName ?? block.MimeType, decoded.byteLength, maxBytes, { FileName: block.FileName ?? block.MimeType, ETag: block.ETag ?? null });
                byteLength = decoded.byteLength;
                sha256 = sha256 || createHash('sha256').update(decoded).digest('hex');
            }
        }
        const sourceMediaKey = block.SourceMediaKey ?? (isHttpUrl(block.Content) ? `url:${block.Content.trim()}` : sha256 ? `sha256:${sha256.trim().toLowerCase()}` : null);
        return this.decorateTiming({
            Type: block.Type, MimeType: block.MimeType.trim().toLowerCase(), Content: block.Content, ContentSHA256: sha256.trim().toLowerCase(),
            ...(block.FileName ? { FileName: block.FileName } : {}),
            ...(byteLength != null ? { ByteLength: byteLength } : { SizeUnknown: true }),
            ...(block.ETag ? { ETag: block.ETag } : {}),
            ...(sourceMediaKey ? { SourceMediaKey: sourceMediaKey } : {}),
        }, block, options);
    }

    private decorateTiming(
        target: ResolvedGraphExtractionMediaBlock,
        source: Pick<GraphExtractionMediaBlock, 'StartMs' | 'EndMs' | 'PageNumber'>,
        options: Omit<LoadMediaOptions, 'FileID'>,
    ): ResolvedGraphExtractionMediaBlock {
        const startMs = source.StartMs ?? options.StartMs;
        const endMs = source.EndMs ?? options.EndMs;
        const pageNumber = source.PageNumber ?? options.PageNumber;
        return {
            ...target,
            ...(startMs != null ? { StartMs: startMs } : {}),
            ...(endMs != null ? { EndMs: endMs } : {}),
            ...(pageNumber != null ? { PageNumber: pageNumber } : {}),
        };
    }

    private async convertEmbeddingBlockAsync(block: EmbeddingContentBlock, options: Omit<LoadMediaOptions, 'FileID'>, maxBytes: number): Promise<ResolvedGraphExtractionMediaBlock | null> {
        if (block.type !== 'image_url' && block.type !== 'audio_url' && block.type !== 'video_url' && block.type !== 'file_url') return null;
        if (block.fileSize != null && block.fileSize > maxBytes) {
            throw createOversizedError(block.fileName ?? block.mimeType ?? block.type, block.fileSize, maxBytes, {
                FileName: block.fileName ?? block.mimeType ?? block.type, SourceURL: isHttpUrl(block.content) ? block.content : null,
            });
        }
        const fallbackMime = defaultMimeForBlockType(block.type);
        if (isHttpUrl(block.content)) {
            const allowedHosts = this.effectiveAllowedHosts(options);
            if (allowedHosts.length === 0) {
                return this.buildRemoteUrlReferenceBlock(
                    block.content, block.type, block.mimeType ?? fallbackMime, block.fileName,
                    options.ETag ?? null, options.LastModified ?? null, block.fileSize ?? options.ContentLength ?? null,
                    undefined, {}, options, maxBytes,
                );
            }
            return this.loadAllowListedRemoteMediaUrl(block.content, block.type, block.mimeType ?? fallbackMime, block.fileName, allowedHosts, options, maxBytes);
        }
        const parsedDataUrl = parseBase64DataUrl(block.content);
        const mime = (block.mimeType ?? parsedDataUrl?.MimeType ?? fallbackMime).trim().toLowerCase();
        const b64 = parsedDataUrl ? parsedDataUrl.Base64 : block.content;
        const estimatedBytes = estimateBase64Bytes(b64);
        if (estimatedBytes > maxBytes) throw createOversizedError(block.fileName ?? mime, estimatedBytes, maxBytes, { FileName: block.fileName ?? mime });
        return BuildMediaBlockFromBytes(Buffer.from(b64, 'base64'), mime, {
            FileName: block.fileName, StartMs: options.StartMs, EndMs: options.EndMs, PageNumber: options.PageNumber, MaxBytes: maxBytes,
        });
    }

    private async loadAllowListedRemoteMediaUrl(
        url: string, blockType: GraphExtractionMediaBlockType, declaredMime: string, fileName: string | undefined,
        allowedHosts: readonly string[], options: Omit<LoadMediaOptions, 'FileID'>, maxBytes: number,
    ): Promise<ResolvedGraphExtractionMediaBlock> {
        const trimmedUrl = url.trim();
        let pending = this.remoteUrlCache.get(trimmedUrl);
        if (!pending) {
            pending = this.fetchAllowListedRemoteMediaBlock(trimmedUrl, blockType, declaredMime, fileName, allowedHosts, maxBytes).catch((err: unknown) => {
                this.remoteUrlCache.delete(trimmedUrl);
                throw err;
            });
            this.remoteUrlCache.set(trimmedUrl, pending);
        }
        const loaded = await pending;
        if (loaded.ByteLength != null && loaded.ByteLength > maxBytes) {
            throw createOversizedError(loaded.FileName ?? trimmedUrl, loaded.ByteLength, maxBytes, { SourceURL: trimmedUrl, FileName: loaded.FileName, ETag: loaded.ETag ?? null });
        }
        return this.decorateTiming(loaded, loaded, options);
    }

    private async fetchAllowListedRemoteMediaBlock(
        initialUrl: string, blockType: GraphExtractionMediaBlockType, declaredMime: string, fileName: string | undefined,
        allowedHosts: readonly string[], maxBytes: number,
    ): Promise<ResolvedGraphExtractionMediaBlock> {
        const hooks = ContentMediaLoader.testNetworkHooks;
        const requestPinned = hooks?.RequestPinned ?? performPinnedHttpRequest;
        let currentUrl = initialUrl;
        let response: PinnedRemoteHttpResponse | null = null;

        for (let hop = 0; hop <= MAX_REMOTE_MEDIA_REDIRECTS; hop++) {
            const pinned = await validateAndResolveRemoteTarget(currentUrl, allowedHosts, hooks?.ResolveDns);
            let res: PinnedRemoteHttpResponse;
            try {
                res = await requestPinned({ URL: pinned.ParsedUrl, PinnedAddress: pinned.Address, PinnedFamily: pinned.Family });
            } catch (err) {
                throw new ContentMediaLoadError(`Failed to fetch remote media URL '${currentUrl}': ${err instanceof Error ? err.message : String(err)}`, 'STORAGE_UNAVAILABLE');
            }
            if (REDIRECT_STATUS_CODES.has(res.StatusCode)) {
                res.DestroyRequest?.();
                res.Stream.destroy?.();
                if (hop >= MAX_REMOTE_MEDIA_REDIRECTS) {
                    throw new ContentMediaLoadError(`Remote media URL '${initialUrl}' exceeded maximum ${MAX_REMOTE_MEDIA_REDIRECTS} redirect hops`, 'REMOTE_FETCH_BLOCKED');
                }
                const location = readResponseHeader(res.Headers, 'location');
                if (!location) throw new ContentMediaLoadError(`Remote media redirect from '${currentUrl}' omitted Location header`, 'REMOTE_FETCH_BLOCKED');
                try { currentUrl = new URL(location, currentUrl).toString(); } catch {
                    throw new ContentMediaLoadError(`Remote media redirect Location '${location}' from '${currentUrl}' is invalid`, 'REMOTE_FETCH_BLOCKED');
                }
                continue;
            }
            response = res;
            break;
        }

        if (!response || response.StatusCode < HTTP_STATUS_OK_MIN || response.StatusCode > HTTP_STATUS_OK_MAX) {
            response?.DestroyRequest?.();
            response?.Stream.destroy?.();
            throw new ContentMediaLoadError(`Remote media URL '${currentUrl}' returned HTTP ${response?.StatusCode ?? 'unknown'}`, 'STORAGE_UNAVAILABLE');
        }
        const etag = readResponseHeader(response.Headers, 'etag');
        const lastModified = readResponseHeader(response.Headers, 'last-modified');
        const rawLength = readResponseHeader(response.Headers, 'content-length');
        const declaredLength = rawLength ? Number(rawLength) : NaN;
        const tagInput = { SourceURL: initialUrl, FileName: fileName, UpdatedAt: lastModified, ETag: etag };

        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            response.DestroyRequest?.();
            response.Stream.destroy?.();
            throw createOversizedError(fileName ?? initialUrl, declaredLength, maxBytes, tagInput);
        }

        const bytes = await readNodeStreamBounded(response.Stream, maxBytes, tagInput, fileName ?? initialUrl, response.DestroyRequest);
        const effectiveMime = (InferMediaMimeType(readResponseHeader(response.Headers, 'content-type'), fileName, currentUrl) ?? declaredMime).trim().toLowerCase();
        return {
            Type: MediaBlockTypeForMime(effectiveMime) ?? blockType, MimeType: effectiveMime, Content: initialUrl,
            ContentSHA256: createHash('sha256').update(bytes).digest('hex'), ByteLength: bytes.byteLength, SourceMediaKey: `url:${initialUrl}`,
            ...(fileName ? { FileName: fileName } : {}),
            ...(etag ? { ETag: etag } : {}),
        };
    }

    private resolveFileID(record: WorkingRecord, explicitFileID?: string | null): string | null {
        if (typeof explicitFileID === 'string' && explicitFileID.trim().length > 0) return explicitFileID.trim();
        const fromExt = record.GetExtension<string>('Pipeline', 'fileID');
        if (typeof fromExt === 'string' && fromExt.trim().length > 0) return fromExt.trim();
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        return typeof cols?.FileID === 'string' && cols.FileID.trim().length > 0 ? cols.FileID.trim() : null;
    }
}

function performPinnedHttpRequest(reqInfo: PinnedRemoteHttpRequest): Promise<PinnedRemoteHttpResponse> {
    const isHttps = reqInfo.URL.protocol === 'https:';
    const bareHost = stripBrackets(reqInfo.URL.hostname).replace(/\.$/, '');
    const pinnedLookup = ContentMediaLoader.CreatePinnedLookup(reqInfo.PinnedAddress, reqInfo.PinnedFamily);
    return new Promise<PinnedRemoteHttpResponse>((resolve, reject) => {
        const req = isHttps
            ? httpsRequest(reqInfo.URL, { method: 'GET', headers: { Host: reqInfo.URL.host }, servername: bareHost, lookup: pinnedLookup })
            : httpRequest(reqInfo.URL, { method: 'GET', headers: { Host: reqInfo.URL.host }, lookup: pinnedLookup });
        req.once('error', reject);
        req.once('response', (res) => resolve({
            StatusCode: res.statusCode ?? 0, Headers: res.headers, Stream: res,
            DestroyRequest: () => { res.destroy(); req.destroy(); },
        }));
        req.end();
    });
}

async function validateAndResolveRemoteTarget(
    rawUrl: string, allowedHosts: readonly string[], dnsResolver?: (hostname: string) => Promise<readonly RemoteDnsAddress[]>,
): Promise<{ ParsedUrl: URL; Address: string; Family: 4 | 6 }> {
    if (!IsRemoteMediaHostAllowed(rawUrl, allowedHosts)) {
        throw new ContentMediaLoadError(`Remote media URL '${rawUrl}' is blocked: host is not in AllowedRemoteMediaHosts`, 'REMOTE_FETCH_BLOCKED');
    }
    const parsedUrl = new URL(rawUrl.trim());
    const bareHost = stripBrackets(parsedUrl.hostname.toLowerCase()).replace(/\.$/, '');
    const ipVersion = isIP(bareHost);
    if (ipVersion === 4 || ipVersion === 6) {
        if (IsBlockedRemoteIpAddress(bareHost)) throw new ContentMediaLoadError(`Remote media URL '${rawUrl}' is blocked: target IP '${bareHost}' is private or reserved`, 'REMOTE_FETCH_BLOCKED');
        return { ParsedUrl: parsedUrl, Address: bareHost, Family: ipVersion };
    }
    const resolve = dnsResolver ?? ((host: string) => dnsLookup(host, { all: true }));
    let addresses: readonly RemoteDnsAddress[];
    try { addresses = await resolve(bareHost); } catch (err) {
        throw new ContentMediaLoadError(`Remote media DNS lookup failed for host '${bareHost}': ${err instanceof Error ? err.message : String(err)}`, 'REMOTE_FETCH_BLOCKED');
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
        throw new ContentMediaLoadError(`Remote media DNS lookup returned no addresses for host '${bareHost}'`, 'REMOTE_FETCH_BLOCKED');
    }
    for (const entry of addresses) {
        if (IsBlockedRemoteIpAddress(entry.address)) {
            throw new ContentMediaLoadError(`Remote media URL '${rawUrl}' is blocked: host '${bareHost}' resolved to disallowed IP '${entry.address}'`, 'REMOTE_FETCH_BLOCKED');
        }
    }
    const first = addresses[0];
    return { ParsedUrl: parsedUrl, Address: first.address, Family: first.family === 6 || isIP(first.address) === 6 ? 6 : 4 };
}

function readResponseHeader(headers: Readonly<Record<string, string | string[] | undefined>>, name: string): string | null {
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== target || value == null) continue;
        const first = Array.isArray(value) ? value[0] : value;
        const trimmed = typeof first === 'string' ? first.trim() : '';
        return trimmed.length > 0 ? trimmed : null;
    }
    return null;
}

async function readNodeStreamBounded(
    stream: NodeJS.ReadableStream & { destroy?: (error?: Error) => void }, maxBytes: number,
    tagInput: { FileID?: string | null; SourceURL?: string | null; FileName?: string | null; UpdatedAt?: Date | string | null; ETag?: string | null },
    label: string, onAbort?: () => void,
): Promise<Uint8Array> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const rawChunk of stream) {
        const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        total += buf.byteLength;
        if (total > maxBytes) {
            onAbort?.();
            stream.destroy?.();
            throw createOversizedError(label, total, maxBytes, tagInput);
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks, total);
}

function isUnknownSizeBlock(block: ResolvedGraphExtractionMediaBlock): boolean {
    return block.SizeUnknown === true || block.ByteLength == null || !Number.isFinite(block.ByteLength) || block.ByteLength < 0;
}

function createUnknownSizeBudgetError(blocks: readonly ResolvedGraphExtractionMediaBlock[], unknownCount: number, knownBytes: number, maxTotalBytes: number): ContentMediaLoadError {
    const unknownLabels = blocks.filter(isUnknownSizeBlock).map((b) => b.FileName ?? b.Content).join('+');
    const tag = BuildOversizedMediaContentTag({ FileName: `unknown-size:${unknownLabels}`, SizeBytes: knownBytes, ETag: blocks.map((b) => b.ContentSHA256).join(',') });
    const message = `Section carries ${unknownCount} linked media block(s) with unknown byte size (${unknownLabels || 'unverified'}); cannot bound total payload within MaxTotalBytesPerCall (${maxTotalBytes} bytes)`;
    LogStatus(`[ContentMediaLoader] ${message}`);
    return new ContentMediaLoadError(message, 'OVERSIZED_MEDIA', { MediaSizeBytes: knownBytes, MediaContentTag: tag, MaxAllowedBytes: maxTotalBytes, UnknownSizeBlockCount: unknownCount });
}

function createOversizedError(
    label: string, sizeBytes: number, maxBytes: number,
    tagInput: { FileID?: string | null; SourceURL?: string | null; FileName?: string | null; UpdatedAt?: Date | string | null; ETag?: string | null },
): ContentMediaLoadError {
    const tag = BuildOversizedMediaContentTag({ ...tagInput, SizeBytes: sizeBytes });
    return new ContentMediaLoadError(`Media payload '${label}' (${sizeBytes} bytes) exceeds maximum inline media size of ${maxBytes} bytes`, 'OVERSIZED_MEDIA', {
        MediaSizeBytes: sizeBytes, MediaContentTag: tag, MaxAllowedBytes: maxBytes,
    });
}

function createBlockCountError(count: number, maxBlocks: number, maxTotalBytes: number, totalBytes = 0, blocks: readonly GraphExtractionMediaBlock[] = []): ContentMediaLoadError {
    const tag = BuildOversizedMediaContentTag({ FileName: `section-blocks:${count}`, SizeBytes: totalBytes, ETag: blocks.map((b) => b.ContentSHA256).join(',') });
    return new ContentMediaLoadError(`Section carries ${count} media blocks, exceeding MaxBlocksPerSection limit of ${maxBlocks}`, 'OVERSIZED_MEDIA', {
        MediaSizeBytes: totalBytes, MediaContentTag: tag, MaxAllowedBytes: maxTotalBytes,
    });
}

function createTotalBytesError(blocks: readonly GraphExtractionMediaBlock[], totalBytes: number, maxTotalBytes: number): ContentMediaLoadError {
    const tag = BuildOversizedMediaContentTag({ FileName: blocks.map((b) => b.FileName ?? b.MimeType).join('+'), SizeBytes: totalBytes, ETag: blocks.map((b) => b.ContentSHA256).join(',') });
    return new ContentMediaLoadError(`Combined section media payload (${totalBytes} bytes across ${blocks.length} block(s)) exceeds MaxTotalBytesPerCall limit of ${maxTotalBytes} bytes`, 'OVERSIZED_MEDIA', {
        MediaSizeBytes: totalBytes, MediaContentTag: tag, MaxAllowedBytes: maxTotalBytes,
    });
}

function isBlockedIpv4(ip: string): boolean {
    const octets = ip.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = octets;
    return (
        a === 0 || a === 10 || a === 127 || // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
        (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
        (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud IMDS
        (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
        (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24 IETF + 192.0.2.0/24 TEST-NET-1 documentation
        (a === 192 && b === 168) || // 192.168.0.0/16 private
        (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
        (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 TEST-NET-2 documentation
        (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 TEST-NET-3 documentation
        a >= 224 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    );
}

function isBlockedIpv6(ip: string): boolean {
    const h = expandIpv6Hextets(ip);
    if (!h) return true;
    const zeroPrefix5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    if (zeroPrefix5 && (h[5] === 0 || h[5] === 0xffff)) return true; // ::/96 (unspecified, ::1, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) return true; // ::ffff:0:0:0/96 IPv4-translated IPv6 (RFC 2765)
    if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 0x0001)) return true; // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 discard-only
    if (h[0] === 0x2001 && (h[1] === 0x0000 || h[1] === 0x0db8)) return true; // Teredo 2001:0000::/32 & documentation 2001:db8::/32
    if (h[0] === 0x2002) {
        const embeddedIpv4 = `${(h[1] >> 8) & 0xff}.${h[1] & 0xff}.${(h[2] >> 8) & 0xff}.${h[2] & 0xff}`;
        return isBlockedIpv4(embeddedIpv4) || true; // 6to4 (2002::/16): validates embedded IPv4 and refuses all 6to4 tunnel addresses
    }
    return (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0 || (h[0] & 0xff00) === 0xff00; // fc00::/7, fe80::/10, fec0::/10, ff00::/8
}

function expandIpv6Hextets(ip: string): number[] | null {
    let normalized = ip;
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
        const ipv4 = normalized.slice(lastColon + 1).split('.').map((p) => Number.parseInt(p, 10));
        if (ipv4.length !== 4 || ipv4.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
        normalized = `${normalized.slice(0, lastColon + 1)}${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${((ipv4[2] << 8) | ipv4[3]).toString(16)}`;
    }
    const halves = normalized.split('::');
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
    const parsed = [...left, ...Array<string>(missing).fill('0'), ...right].map((part) => Number.parseInt(part, 16));
    return parsed.length === 8 && parsed.every((n) => Number.isFinite(n) && n >= 0 && n <= 0xffff) ? parsed : null;
}

function stripBrackets(value: string): string { return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value; }
function formatOptionalTimestamp(value: Date | string | null | undefined): string { return value instanceof Date ? value.toISOString() : typeof value === 'string' ? value.trim() : ''; }
function positiveFinite(value: number | undefined | null): number | null { return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null; }
function isHttpUrl(value: string): boolean { const lower = value.trim().toLowerCase(); return lower.startsWith('http://') || lower.startsWith('https://'); }

function parseBase64DataUrl(content: string): { MimeType: string; Base64: string } | null {
    if (!content.startsWith('data:')) return null;
    const marker = ';base64,';
    const markerIdx = content.indexOf(marker);
    if (markerIdx <= 5) return null;
    const mimeType = content.slice(5, markerIdx).split(';')[0].trim();
    const base64 = content.slice(markerIdx + marker.length);
    return mimeType && base64.length > 0 ? { MimeType: mimeType, Base64: base64 } : null;
}

function estimateBase64Bytes(b64: string): number {
    let nonWhitespaceChars = 0;
    let trailingPadding = 0;
    for (let i = 0; i < b64.length; i++) {
        const code = b64.charCodeAt(i);
        if (code === 32 || code === 10 || code === 13 || code === 9) continue;
        nonWhitespaceChars++;
        trailingPadding = code === 61 ? trailingPadding + 1 : 0;
    }
    return Math.max(0, Math.floor((nonWhitespaceChars * BASE64_DECODE_NUMERATOR) / BASE64_DECODE_DENOMINATOR) - Math.min(2, trailingPadding));
}

function defaultMimeForBlockType(type: GraphExtractionMediaBlockType): string {
    switch (type) {
        case 'image_url': return 'image/png';
        case 'audio_url': return 'audio/mpeg';
        case 'video_url': return 'video/mp4';
        case 'file_url': return 'application/pdf';
    }
}
