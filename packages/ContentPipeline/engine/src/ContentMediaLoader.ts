/**
 * @fileoverview Shared non-text media loader for `EmbedStage` and `GraphStageSectionLoader`
 * (Canon Slice 1b.4 / D66).
 *
 * Resolves typed {@link GraphExtractionMediaBlock} payloads from either:
 *   1. In-memory `Pipeline.mediaBlocks` / `Pipeline.embedContent` extensions (tests & chained runs), or
 *   2. Persisted `MJ: Content Items.FileID` → `MJ: Files` → `FileStorageEngine.Instance.ResolveFileObject`
 *      → `Driver.GetObjectMetadata` (pre-download size check) → `Driver.GetObject({ fullPath })`.
 *
 * Enforces configurable per-block max bytes (sourced from driver `GetFileCapabilities()` or setting,
 * defaulting to {@link MAX_INLINE_MEDIA_BYTES}), per-section block count ({@link DEFAULT_MAX_MEDIA_BLOCKS_PER_SECTION}),
 * and per-call total bytes ({@link DEFAULT_MAX_TOTAL_MEDIA_BYTES_PER_CALL}) BEFORE downloading or
 * decoding base64 so oversized payloads fail/skip cleanly with structured {@link ContentMediaLoadError}
 * metadata (`MediaSizeBytes`, `MediaContentTag`) instead of downloading or OOMing.
 *
 * Linked remote URLs are hashed by loaded content SHA-256 (plus upstream ETag), never by URL string.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import path from 'node:path';
import { CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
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

/** Maximum inline media payload size (20 MiB), matching `GeminiLLM.GetFileCapabilities().MaxFileSize` so inline data URLs never OOM or exceed provider limits. */
export const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024; // 20 MiB matches GeminiLLM.GetFileCapabilities().MaxFileSize

/** Default maximum number of media blocks permitted in a single extraction section/call. */
export const DEFAULT_MAX_MEDIA_BLOCKS_PER_SECTION = 10; // Caps multi-attachment fan-out per section, matching common provider MaxFilesPerRequest defaults

/** Default combined raw media byte budget across all blocks in a single extraction call. */
export const DEFAULT_MAX_TOTAL_MEDIA_BYTES_PER_CALL = 20 * 1024 * 1024; // 20 MiB combined inline payload budget across all blocks in one model call

/** Ratio of decoded bytes to base64 characters (`3 / 4`) used to reject oversized base64 payloads before decoding. */
const BASE64_DECODE_NUMERATOR = 3; // 3 raw bytes per 4 base64 characters
const BASE64_DECODE_DENOMINATOR = 4; // 4 base64 characters per 3 raw bytes

/** File-extension fallback table when `MJ: Files.ContentType` is unset or generic `application/octet-stream`. */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.flac': 'audio/flac',
    '.mp4': 'video/mp4',
    '.mpeg': 'video/mpeg',
    '.mpg': 'video/mpeg',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.pdf': 'application/pdf',
};

const VALID_MODALITIES: ReadonlySet<GraphExtractionModality> = new Set([
    'text',
    'image',
    'audio',
    'video',
    'multimodal',
]);

/** Configurable media limits sourced from driver `GetFileCapabilities()` or explicit settings. */
export interface MediaLoaderLimits {
    readonly MaxBytesPerBlock?: number;
    readonly MaxBlocksPerSection?: number;
    readonly MaxTotalBytesPerCall?: number;
}

/** Narrow structural contract for driver capability objects (matches `BaseLLM.GetFileCapabilities()`). */
export interface DriverFileCapabilitiesLike {
    readonly MaxFileSize?: number;
    readonly MaxFileSizeBytes?: number;
    readonly MaxFilesPerRequest?: number;
}

/** Concrete resolved media limits enforced by {@link ContentMediaLoader}. */
export interface ResolvedMediaLoaderLimits {
    readonly MaxBytesPerBlock: number;
    readonly MaxBlocksPerSection: number;
    readonly MaxTotalBytesPerCall: number;
}

/** Resolves effective per-block, per-section, and per-call media limits from driver capabilities and overrides. */
export function ResolveMediaLoaderLimits(
    driverCaps?: DriverFileCapabilitiesLike | null,
    overrides?: MediaLoaderLimits | null,
): ResolvedMediaLoaderLimits {
    const driverMaxBytes = positiveFinite(driverCaps?.MaxFileSizeBytes) ?? positiveFinite(driverCaps?.MaxFileSize);
    const driverMaxBlocks = positiveFinite(driverCaps?.MaxFilesPerRequest);
    const maxBytesPerBlock = positiveFinite(overrides?.MaxBytesPerBlock) ?? driverMaxBytes ?? MAX_INLINE_MEDIA_BYTES;
    const maxBlocksPerSection =
        positiveFinite(overrides?.MaxBlocksPerSection) ?? driverMaxBlocks ?? DEFAULT_MAX_MEDIA_BLOCKS_PER_SECTION;
    const maxTotalBytesPerCall =
        positiveFinite(overrides?.MaxTotalBytesPerCall) ??
        (driverMaxBytes !== null ? maxBytesPerBlock : DEFAULT_MAX_TOTAL_MEDIA_BYTES_PER_CALL);
    return {
        MaxBytesPerBlock: maxBytesPerBlock,
        MaxBlocksPerSection: maxBlocksPerSection,
        MaxTotalBytesPerCall: maxTotalBytesPerCall,
    };
}

/** Structured diagnostic metadata carried on {@link ContentMediaLoadError} for over-limit skip recording (Finding 139). */
export interface ContentMediaLoadErrorDetails {
    readonly MediaSizeBytes?: number | null;
    readonly MediaContentTag?: string | null;
    readonly MaxAllowedBytes?: number | null;
}

/** Explicit error thrown when media bytes cannot be loaded, exceed configured limits, or have an unsupported MIME type. */
export class ContentMediaLoadError extends Error {
    public readonly Code: 'OVERSIZED_MEDIA' | 'UNSUPPORTED_MIME' | 'FILE_NOT_FOUND' | 'STORAGE_UNAVAILABLE';
    public readonly MediaSizeBytes: number | null;
    public readonly MediaContentTag: string | null;
    public readonly MaxAllowedBytes: number | null;

    public constructor(
        message: string,
        code: ContentMediaLoadError['Code'],
        details: ContentMediaLoadErrorDetails = {},
    ) {
        super(message);
        this.name = 'ContentMediaLoadError';
        this.Code = code;
        this.MediaSizeBytes = details.MediaSizeBytes ?? null;
        this.MediaContentTag = details.MediaContentTag ?? null;
        this.MaxAllowedBytes = details.MaxAllowedBytes ?? null;
    }
}

/** Builds a deterministic SHA-256 tag (`FileID/URL + SizeBytes + UpdatedAt/ETag`) for permanent over-limit skip tracking. */
export function BuildOversizedMediaContentTag(input: {
    readonly FileID?: string | null;
    readonly SourceURL?: string | null;
    readonly FileName?: string | null;
    readonly SizeBytes: number;
    readonly UpdatedAt?: Date | string | null;
    readonly ETag?: string | null;
}): string {
    const updatedIso =
        input.UpdatedAt instanceof Date
            ? input.UpdatedAt.toISOString()
            : typeof input.UpdatedAt === 'string'
              ? input.UpdatedAt.trim()
              : '';
    const canonical = JSON.stringify({
        fileID: input.FileID ? NormalizeUUID(input.FileID) : null,
        sourceURL: input.SourceURL?.trim() ?? null,
        fileName: input.FileName?.trim() ?? null,
        sizeBytes: input.SizeBytes,
        updatedAt: updatedIso || null,
        etag: input.ETag?.trim() ?? null,
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Optional chunk-level provenance and limit override options when resolving media blocks. */
export interface LoadMediaOptions {
    readonly FileID?: string | null;
    readonly StartMs?: number | null;
    readonly EndMs?: number | null;
    readonly PageNumber?: number | null;
    readonly MaxBytes?: number;
    readonly MaxBlocksPerSection?: number;
    readonly MaxTotalBytesPerCall?: number;
    /** Optional HTTP fetch implementation for loading & content-hashing remote `http(s)://` media URLs. */
    readonly FetchMedia?: (url: string, init?: RequestInit) => Promise<Response>;
}

/** Cached file payload decoded once per `FileID` within a single {@link ContentMediaLoader} instance. */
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
    if (typeof value !== 'string') {
        return null;
    }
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
    if (typeof mimeType !== 'string' || mimeType.trim().length === 0) {
        return null;
    }
    const base = mimeType.trim().toLowerCase().split(';')[0].trim();
    if (base.startsWith('image/')) {
        return 'image_url';
    }
    if (base.startsWith('audio/')) {
        return 'audio_url';
    }
    if (base.startsWith('video/')) {
        return 'video_url';
    }
    if (base === 'application/pdf') {
        return 'file_url';
    }
    return null;
}

/** Infers a concrete MIME type from an explicit ContentType header or filename/object-key extension. */
export function InferMediaMimeType(contentType: string | null | undefined, fileName?: string | null, objectKey?: string | null): string | null {
    const cleaned = typeof contentType === 'string' ? contentType.trim().toLowerCase().split(';')[0].trim() : '';
    if (cleaned.length > 0 && cleaned !== 'application/octet-stream') {
        return cleaned;
    }
    for (const candidate of [fileName, objectKey]) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            const ext = path.posix.extname(candidate.replaceAll('\\', '/')).toLowerCase();
            if (ext && MIME_BY_EXTENSION[ext]) {
                return MIME_BY_EXTENSION[ext];
            }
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
        const tag = BuildOversizedMediaContentTag({
            FileName: options.FileName ?? mimeType,
            SizeBytes: bytes.byteLength,
            ETag: options.ETag ?? null,
        });
        throw new ContentMediaLoadError(
            `Media payload '${options.FileName ?? mimeType}' (${bytes.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
            'OVERSIZED_MEDIA',
            { MediaSizeBytes: bytes.byteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
        );
    }
    const normalizedMime = mimeType.trim().toLowerCase().split(';')[0].trim();
    const blockType = MediaBlockTypeForMime(normalizedMime);
    if (!blockType) {
        throw new ContentMediaLoadError(
            `Unsupported media MIME type '${mimeType}' for multimodal processing`,
            'UNSUPPORTED_MIME',
        );
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const dataUrl = `data:${normalizedMime};base64,${Buffer.from(bytes).toString('base64')}`;
    return {
        Type: blockType,
        MimeType: normalizedMime,
        Content: dataUrl,
        ContentSHA256: sha256,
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
export function ToEmbeddingContentBlocks(
    mediaBlocks: readonly GraphExtractionMediaBlock[],
    leadingText?: string | null,
): EmbeddingContentBlock[] {
    const blocks: EmbeddingContentBlock[] = [];
    if (typeof leadingText === 'string' && leadingText.trim().length > 0) {
        blocks.push({ type: 'text', content: leadingText.trim() });
    }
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

/**
 * Per-item / per-batch media loader that resolves binary attachments from in-memory pipeline
 * extensions or persisted `MJ: Files` rows via `FileStorageEngine` with `FileID` memoization,
 * metadata-first size enforcement, and per-section count / total-byte limits.
 */
export class ContentMediaLoader {
    private readonly fileCache = new UUIDMap<Promise<CachedFilePayload>>();
    private readonly remoteUrlCache = new Map<string, Promise<GraphExtractionMediaBlock>>();
    private readonly defaultLimits: ResolvedMediaLoaderLimits;

    public constructor(limits?: MediaLoaderLimits) {
        this.defaultLimits = ResolveMediaLoaderLimits(null, limits);
    }

    /**
     * Resolves media blocks for a `WorkingRecord` in precedence order:
     *   1. In-memory `Pipeline.mediaBlocks` extension
     *   2. In-memory `Pipeline.embedContent` extension (non-text blocks)
     *   3. Persisted `FileID` (`options.FileID` or `Pipeline.fileID` / `Pipeline.columns.FileID`) via `MJ: Files`
     */
    public async LoadForWorkingRecord(
        record: WorkingRecord,
        context: Pick<StageContext, 'Provider' | 'ContextUser'>,
        options: LoadMediaOptions = {},
    ): Promise<GraphExtractionMediaBlock[]> {
        const limits = this.resolveCallLimits(options);

        const existingMediaBlocks = record.GetExtension<readonly GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        if (Array.isArray(existingMediaBlocks) && existingMediaBlocks.length > 0) {
            const validated = await Promise.all(
                existingMediaBlocks.map((b) => this.validateAndDecorateBlockAsync(b, options, limits.MaxBytesPerBlock)),
            );
            return this.ValidateSectionMediaBlocks(validated, options);
        }

        const embedBlocks = record.GetExtension<readonly EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        if (Array.isArray(embedBlocks) && embedBlocks.length > 0) {
            const resolved: GraphExtractionMediaBlock[] = [];
            for (const block of embedBlocks) {
                const converted = await this.convertEmbeddingBlockAsync(block, options, limits.MaxBytesPerBlock);
                if (converted) {
                    resolved.push(converted);
                }
            }
            if (resolved.length > 0) {
                return this.ValidateSectionMediaBlocks(resolved, options);
            }
        }

        const fileID = this.resolveFileID(record, options.FileID);
        if (!fileID) {
            return [];
        }
        const fromFile = await this.LoadFromFileID(fileID, context.Provider, context.ContextUser, options);
        return this.ValidateSectionMediaBlocks([fromFile], options);
    }

    /**
     * Loads a single persisted `MJ: Files` record via `FileStorageEngine.Instance.ResolveFileObject`.
     * Checks `Driver.GetObjectMetadata` BEFORE calling `Driver.GetObject` so oversized files are
     * rejected without downloading bytes (Finding 139). Memoizes per `FileID` within this loader.
     */
    public async LoadFromFileID(
        fileID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): Promise<GraphExtractionMediaBlock> {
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
            const tag = BuildOversizedMediaContentTag({
                FileID: fileID,
                FileName: cached.FileName,
                SizeBytes: cached.ByteLength,
                UpdatedAt: cached.UpdatedAt ?? null,
                ETag: cached.ETag ?? null,
            });
            throw new ContentMediaLoadError(
                `Media payload '${cached.FileName ?? fileID}' (${cached.ByteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: cached.ByteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        return {
            Type: cached.Type,
            MimeType: cached.MimeType,
            Content: cached.Content,
            ContentSHA256: cached.ContentSHA256,
            ByteLength: cached.ByteLength,
            SourceMediaKey: cached.SourceMediaKey,
            ...(cached.FileName ? { FileName: cached.FileName } : {}),
            ...(cached.ETag ? { ETag: cached.ETag } : {}),
            ...(options.StartMs != null ? { StartMs: options.StartMs } : {}),
            ...(options.EndMs != null ? { EndMs: options.EndMs } : {}),
            ...(options.PageNumber != null ? { PageNumber: options.PageNumber } : {}),
        };
    }

    /** Validates an already-constructed {@link GraphExtractionMediaBlock} against the inline size guard synchronously. */
    public ValidateBlock(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): GraphExtractionMediaBlock {
        const maxBytes = this.resolveCallLimits(options).MaxBytesPerBlock;
        return this.validateAndDecorateBlockSync(block, options, maxBytes);
    }

    /** Validates a block asynchronously, resolving remote `http(s)://` content SHA-256 when missing (Finding 146). */
    public async ValidateBlockAsync(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): Promise<GraphExtractionMediaBlock> {
        const maxBytes = this.resolveCallLimits(options).MaxBytesPerBlock;
        return this.validateAndDecorateBlockAsync(block, options, maxBytes);
    }

    /** Enforces per-section block count (`MaxBlocksPerSection`) and per-call combined byte budget (`MaxTotalBytesPerCall`). */
    public ValidateSectionMediaBlocks(
        blocks: readonly GraphExtractionMediaBlock[],
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): GraphExtractionMediaBlock[] {
        const limits = this.resolveCallLimits(options);
        const totalBytes = blocks.reduce((acc, b) => acc + (b.ByteLength ?? 0), 0);
        if (blocks.length > limits.MaxBlocksPerSection) {
            const tag = BuildOversizedMediaContentTag({
                FileName: `section-blocks:${blocks.length}`,
                SizeBytes: totalBytes,
                ETag: blocks.map((b) => b.ContentSHA256).join(','),
            });
            throw new ContentMediaLoadError(
                `Section carries ${blocks.length} media blocks, exceeding MaxBlocksPerSection limit of ${limits.MaxBlocksPerSection}`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: totalBytes, MediaContentTag: tag, MaxAllowedBytes: limits.MaxTotalBytesPerCall },
            );
        }
        if (totalBytes > limits.MaxTotalBytesPerCall) {
            const tag = BuildOversizedMediaContentTag({
                FileName: blocks.map((b) => b.FileName ?? b.MimeType).join('+'),
                SizeBytes: totalBytes,
                ETag: blocks.map((b) => b.ContentSHA256).join(','),
            });
            throw new ContentMediaLoadError(
                `Combined section media payload (${totalBytes} bytes across ${blocks.length} block(s)) exceeds MaxTotalBytesPerCall limit of ${limits.MaxTotalBytesPerCall} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: totalBytes, MediaContentTag: tag, MaxAllowedBytes: limits.MaxTotalBytesPerCall },
            );
        }
        return [...blocks];
    }

    private resolveCallLimits(options: Omit<LoadMediaOptions, 'FileID'>): ResolvedMediaLoaderLimits {
        return ResolveMediaLoaderLimits(null, {
            MaxBytesPerBlock: options.MaxBytes ?? this.defaultLimits.MaxBytesPerBlock,
            MaxBlocksPerSection: options.MaxBlocksPerSection ?? this.defaultLimits.MaxBlocksPerSection,
            MaxTotalBytesPerCall: options.MaxTotalBytesPerCall ?? this.defaultLimits.MaxTotalBytesPerCall,
        });
    }

    private async readFileFromStorage(
        fileID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        maxBytes: number,
    ): Promise<CachedFilePayload> {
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

        // Finding 139: Check storage metadata size BEFORE downloading bytes via Driver.GetObject.
        let metadataETag: string | null = null;
        let metadataUpdatedAt: Date | null = file.__mj_UpdatedAt ?? null;
        if (typeof resolved.Driver.GetObjectMetadata === 'function') {
            const meta = await resolved.Driver.GetObjectMetadata({ fullPath: resolved.ObjectKey });
            metadataETag = meta?.etag ?? null;
            if (!metadataUpdatedAt && meta?.lastModified instanceof Date) {
                metadataUpdatedAt = meta.lastModified;
            }
            if (typeof meta?.size === 'number' && Number.isFinite(meta.size) && meta.size > maxBytes) {
                const tag = BuildOversizedMediaContentTag({
                    FileID: fileID,
                    FileName: file.Name || path.posix.basename(resolved.ObjectKey),
                    SizeBytes: meta.size,
                    UpdatedAt: metadataUpdatedAt,
                    ETag: metadataETag,
                });
                throw new ContentMediaLoadError(
                    `Media file '${file.Name || fileID}' (${meta.size} bytes from storage metadata) exceeds maximum inline media size of ${maxBytes} bytes`,
                    'OVERSIZED_MEDIA',
                    { MediaSizeBytes: meta.size, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
                );
            }
        }

        const rawBytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
        const fileName = file.Name || path.posix.basename(resolved.ObjectKey);
        if (bytes.byteLength > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                FileID: fileID,
                FileName: fileName,
                SizeBytes: bytes.byteLength,
                UpdatedAt: metadataUpdatedAt,
                ETag: metadataETag,
            });
            throw new ContentMediaLoadError(
                `Media payload '${fileName}' (${bytes.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: bytes.byteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }

        const mimeType = InferMediaMimeType(file.ContentType, file.Name, resolved.ObjectKey);
        if (!mimeType) {
            throw new ContentMediaLoadError(
                `MJ: Files record '${fileID}' ('${file.Name}') has no recognizable media MIME type`,
                'UNSUPPORTED_MIME',
            );
        }
        const sourceMediaKey = `file:${NormalizeUUID(fileID)}`;
        const built = BuildMediaBlockFromBytes(bytes, mimeType, {
            FileName: fileName,
            MaxBytes: maxBytes,
            ETag: metadataETag,
            SourceMediaKey: sourceMediaKey,
        });
        return {
            Type: built.Type,
            MimeType: built.MimeType,
            Content: built.Content,
            ContentSHA256: built.ContentSHA256,
            ByteLength: built.ByteLength ?? bytes.byteLength,
            ETag: metadataETag,
            UpdatedAt: metadataUpdatedAt,
            SourceMediaKey: sourceMediaKey,
            ...(built.FileName ? { FileName: built.FileName } : {}),
        };
    }

    private async validateAndDecorateBlockAsync(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): Promise<GraphExtractionMediaBlock> {
        if (isHttpUrl(block.Content)) {
            // Finding 146: Linked remote URLs must be hashed by loaded content SHA-256 (or storage ETag), never by URL string.
            const urlOnlyHash = createHash('sha256').update(block.Content, 'utf8').digest('hex');
            const needsContentHash =
                !block.ContentSHA256 ||
                block.ContentSHA256.trim().length === 0 ||
                (block.ContentSHA256.trim().toLowerCase() === urlOnlyHash && !block.ETag);
            if (needsContentHash) {
                const loaded = await this.loadRemoteMediaUrl(block.Content, block.Type, block.MimeType, block.FileName, options, maxBytes);
                return this.decorateTiming(loaded, block, options);
            }
        }
        return this.validateAndDecorateBlockSync(block, options, maxBytes);
    }

    private validateAndDecorateBlockSync(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): GraphExtractionMediaBlock {
        if (block.ByteLength != null && block.ByteLength > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                FileName: block.FileName ?? block.MimeType,
                SourceURL: isHttpUrl(block.Content) ? block.Content : null,
                SizeBytes: block.ByteLength,
                ETag: block.ETag ?? block.ContentSHA256 ?? null,
            });
            throw new ContentMediaLoadError(
                `Media payload '${block.FileName ?? block.MimeType}' (${block.ByteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: block.ByteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        let byteLength = block.ByteLength;
        let sha256 = block.ContentSHA256;
        const parsedDataUrl = parseBase64DataUrl(block.Content);
        if (parsedDataUrl) {
            const estimatedBytes = estimateBase64Bytes(parsedDataUrl.Base64);
            if (estimatedBytes > maxBytes) {
                const tag = BuildOversizedMediaContentTag({
                    FileName: block.FileName ?? block.MimeType,
                    SizeBytes: estimatedBytes,
                    ETag: block.ETag ?? null,
                });
                throw new ContentMediaLoadError(
                    `Media payload '${block.FileName ?? block.MimeType}' (${estimatedBytes} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                    'OVERSIZED_MEDIA',
                    { MediaSizeBytes: estimatedBytes, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
                );
            }
            if (byteLength == null || !sha256) {
                const decoded = Buffer.from(parsedDataUrl.Base64, 'base64');
                if (decoded.byteLength > maxBytes) {
                    const tag = BuildOversizedMediaContentTag({
                        FileName: block.FileName ?? block.MimeType,
                        SizeBytes: decoded.byteLength,
                        ETag: block.ETag ?? null,
                    });
                    throw new ContentMediaLoadError(
                        `Media payload '${block.FileName ?? block.MimeType}' (${decoded.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                        'OVERSIZED_MEDIA',
                        { MediaSizeBytes: decoded.byteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
                    );
                }
                byteLength = decoded.byteLength;
                sha256 = sha256 || createHash('sha256').update(decoded).digest('hex');
            }
        }
        const sourceMediaKey =
            block.SourceMediaKey ??
            (isHttpUrl(block.Content) ? `url:${block.Content.trim()}` : sha256 ? `sha256:${sha256.trim().toLowerCase()}` : null);
        return this.decorateTiming(
            {
                Type: block.Type,
                MimeType: block.MimeType.trim().toLowerCase(),
                Content: block.Content,
                ContentSHA256: sha256.trim().toLowerCase(),
                ...(block.FileName ? { FileName: block.FileName } : {}),
                ...(byteLength != null ? { ByteLength: byteLength } : {}),
                ...(block.ETag ? { ETag: block.ETag } : {}),
                ...(sourceMediaKey ? { SourceMediaKey: sourceMediaKey } : {}),
            },
            block,
            options,
        );
    }

    private decorateTiming(
        target: GraphExtractionMediaBlock,
        source: Pick<GraphExtractionMediaBlock, 'StartMs' | 'EndMs' | 'PageNumber'>,
        options: Omit<LoadMediaOptions, 'FileID'>,
    ): GraphExtractionMediaBlock {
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

    private async convertEmbeddingBlockAsync(
        block: EmbeddingContentBlock,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): Promise<GraphExtractionMediaBlock | null> {
        if (block.type !== 'image_url' && block.type !== 'audio_url' && block.type !== 'video_url' && block.type !== 'file_url') {
            return null;
        }
        if (block.fileSize != null && block.fileSize > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                FileName: block.fileName ?? block.mimeType ?? block.type,
                SourceURL: isHttpUrl(block.content) ? block.content : null,
                SizeBytes: block.fileSize,
            });
            throw new ContentMediaLoadError(
                `Media payload '${block.fileName ?? block.mimeType ?? block.type}' (${block.fileSize} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: block.fileSize, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        const fallbackMime = defaultMimeForBlockType(block.type);
        if (isHttpUrl(block.content)) {
            return this.loadRemoteMediaUrl(block.content, block.type, block.mimeType ?? fallbackMime, block.fileName, options, maxBytes);
        }
        const parsedDataUrl = parseBase64DataUrl(block.content);
        const mime = (block.mimeType ?? parsedDataUrl?.MimeType ?? fallbackMime).trim().toLowerCase();
        const b64 = parsedDataUrl ? parsedDataUrl.Base64 : block.content;
        const estimatedBytes = estimateBase64Bytes(b64);
        if (estimatedBytes > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                FileName: block.fileName ?? mime,
                SizeBytes: estimatedBytes,
            });
            throw new ContentMediaLoadError(
                `Media payload '${block.fileName ?? mime}' (${estimatedBytes} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: estimatedBytes, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        const bytes = Buffer.from(b64, 'base64');
        return BuildMediaBlockFromBytes(bytes, mime, {
            FileName: block.fileName,
            StartMs: options.StartMs,
            EndMs: options.EndMs,
            PageNumber: options.PageNumber,
            MaxBytes: maxBytes,
        });
    }

    /**
     * Loads a linked `http(s)://` media URL to verify size and compute a real content SHA-256 + ETag
     * (never hashing the URL string). Checks `Content-Length` before reading the response body.
     */
    private async loadRemoteMediaUrl(
        url: string,
        blockType: GraphExtractionMediaBlockType,
        declaredMime: string,
        fileName: string | undefined,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): Promise<GraphExtractionMediaBlock> {
        const trimmedUrl = url.trim();
        let pending = this.remoteUrlCache.get(trimmedUrl);
        if (!pending) {
            pending = this.fetchRemoteMediaBlock(trimmedUrl, blockType, declaredMime, fileName, options.FetchMedia, maxBytes).catch(
                (err: unknown) => {
                    this.remoteUrlCache.delete(trimmedUrl);
                    throw err;
                },
            );
            this.remoteUrlCache.set(trimmedUrl, pending);
        }
        const loaded = await pending;
        if (loaded.ByteLength != null && loaded.ByteLength > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                SourceURL: trimmedUrl,
                FileName: loaded.FileName,
                SizeBytes: loaded.ByteLength,
                ETag: loaded.ETag ?? null,
            });
            throw new ContentMediaLoadError(
                `Remote media '${loaded.FileName ?? trimmedUrl}' (${loaded.ByteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: loaded.ByteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        return this.decorateTiming(loaded, loaded, options);
    }

    private async fetchRemoteMediaBlock(
        url: string,
        blockType: GraphExtractionMediaBlockType,
        declaredMime: string,
        fileName: string | undefined,
        fetchImpl: ((url: string, init?: RequestInit) => Promise<Response>) | undefined,
        maxBytes: number,
    ): Promise<GraphExtractionMediaBlock> {
        const fetcher = fetchImpl ?? globalThis.fetch;
        if (typeof fetcher !== 'function') {
            throw new ContentMediaLoadError(
                `Cannot content-hash remote media URL '${url}': fetch is unavailable`,
                'STORAGE_UNAVAILABLE',
            );
        }
        let response: Response;
        try {
            response = await fetcher(url);
        } catch (err) {
            throw new ContentMediaLoadError(
                `Failed to fetch remote media URL '${url}' for content hashing: ${err instanceof Error ? err.message : String(err)}`,
                'STORAGE_UNAVAILABLE',
            );
        }
        if (!response.ok) {
            throw new ContentMediaLoadError(
                `Remote media URL '${url}' returned HTTP ${response.status}`,
                'STORAGE_UNAVAILABLE',
            );
        }
        const etag = response.headers?.get('etag')?.trim() || null;
        const lastModified = response.headers?.get('last-modified')?.trim() || null;
        const contentLengthHeader = response.headers?.get('content-length');
        const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            await response.body?.cancel?.().catch(() => undefined);
            const tag = BuildOversizedMediaContentTag({
                SourceURL: url,
                FileName: fileName,
                SizeBytes: declaredLength,
                UpdatedAt: lastModified,
                ETag: etag,
            });
            throw new ContentMediaLoadError(
                `Remote media '${fileName ?? url}' (${declaredLength} bytes from Content-Length) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: declaredLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        const arrayBuf = await response.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        if (bytes.byteLength > maxBytes) {
            const tag = BuildOversizedMediaContentTag({
                SourceURL: url,
                FileName: fileName,
                SizeBytes: bytes.byteLength,
                UpdatedAt: lastModified,
                ETag: etag,
            });
            throw new ContentMediaLoadError(
                `Remote media '${fileName ?? url}' (${bytes.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
                { MediaSizeBytes: bytes.byteLength, MediaContentTag: tag, MaxAllowedBytes: maxBytes },
            );
        }
        const headerMime = response.headers?.get('content-type');
        const effectiveMime = (InferMediaMimeType(headerMime, fileName, url) ?? declaredMime).trim().toLowerCase();
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return {
            Type: MediaBlockTypeForMime(effectiveMime) ?? blockType,
            MimeType: effectiveMime,
            Content: url,
            ContentSHA256: sha256,
            ByteLength: bytes.byteLength,
            SourceMediaKey: `url:${url}`,
            ...(fileName ? { FileName: fileName } : {}),
            ...(etag ? { ETag: etag } : {}),
        };
    }

    private resolveFileID(record: WorkingRecord, explicitFileID?: string | null): string | null {
        if (typeof explicitFileID === 'string' && explicitFileID.trim().length > 0) {
            return explicitFileID.trim();
        }
        const fromExt = record.GetExtension<string>('Pipeline', 'fileID');
        if (typeof fromExt === 'string' && fromExt.trim().length > 0) {
            return fromExt.trim();
        }
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        if (typeof cols?.FileID === 'string' && cols.FileID.trim().length > 0) {
            return cols.FileID.trim();
        }
        return null;
    }
}

function positiveFinite(value: number | undefined | null): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function isHttpUrl(value: string): boolean {
    const trimmed = value.trim().toLowerCase();
    return trimmed.startsWith('http://') || trimmed.startsWith('https://');
}

function parseBase64DataUrl(content: string): { MimeType: string; Base64: string } | null {
    if (!content.startsWith('data:')) {
        return null;
    }
    const marker = ';base64,';
    const markerIdx = content.indexOf(marker);
    if (markerIdx <= 5) {
        return null;
    }
    const mimeType = content.slice(5, markerIdx).split(';')[0].trim();
    const base64 = content.slice(markerIdx + marker.length);
    if (!mimeType || base64.length === 0) {
        return null;
    }
    return { MimeType: mimeType, Base64: base64 };
}

function estimateBase64Bytes(b64: string): number {
    let nonWhitespaceChars = 0;
    let trailingPadding = 0;
    for (let i = 0; i < b64.length; i++) {
        const code = b64.charCodeAt(i);
        if (code === 32 || code === 10 || code === 13 || code === 9) {
            continue;
        }
        nonWhitespaceChars++;
        if (code === 61) {
            trailingPadding++;
        } else {
            trailingPadding = 0;
        }
    }
    const padding = Math.min(2, trailingPadding);
    return Math.max(0, Math.floor((nonWhitespaceChars * BASE64_DECODE_NUMERATOR) / BASE64_DECODE_DENOMINATOR) - padding);
}

function defaultMimeForBlockType(type: GraphExtractionMediaBlockType): string {
    switch (type) {
        case 'image_url':
            return 'image/png';
        case 'audio_url':
            return 'audio/mpeg';
        case 'video_url':
            return 'video/mp4';
        case 'file_url':
            return 'application/pdf';
    }
}
