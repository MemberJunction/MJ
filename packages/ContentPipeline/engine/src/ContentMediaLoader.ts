/**
 * @fileoverview Shared non-text media loader for `EmbedStage` and `GraphStageSectionLoader`
 * (Canon Slice 1b.4 / D66).
 *
 * Resolves typed {@link GraphExtractionMediaBlock} payloads from either:
 *   1. In-memory `Pipeline.mediaBlocks` / `Pipeline.embedContent` extensions (tests & chained runs), or
 *   2. Persisted `MJ: Content Items.FileID` → `MJ: Files` → `FileStorageEngine.Instance.ResolveFileObject`
 *      → `Driver.GetObject({ fullPath })` (mirroring `ExtractStage.readKeptFile`).
 *
 * Enforces {@link MAX_INLINE_MEDIA_BYTES} before decoding or encoding base64 so oversized payloads
 * fail their section cleanly with {@link ContentMediaLoadError} instead of OOMing or caching a hash.
 * Memoizes loaded `FileID` bytes per loader instance so multi-chunk audio/video/PDF items read
 * `MJ: Files` once per item run.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import path from 'node:path';
import { CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJFileEntity } from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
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

/** Explicit error thrown when media bytes cannot be loaded, exceed {@link MAX_INLINE_MEDIA_BYTES}, or have an unsupported MIME type. */
export class ContentMediaLoadError extends Error {
    public readonly Code: 'OVERSIZED_MEDIA' | 'UNSUPPORTED_MIME' | 'FILE_NOT_FOUND' | 'STORAGE_UNAVAILABLE';

    public constructor(
        message: string,
        code: ContentMediaLoadError['Code'],
    ) {
        super(message);
        this.name = 'ContentMediaLoadError';
        this.Code = code;
    }
}

/** Optional chunk-level provenance and override options when resolving media blocks. */
export interface LoadMediaOptions {
    readonly FileID?: string | null;
    readonly StartMs?: number | null;
    readonly EndMs?: number | null;
    readonly PageNumber?: number | null;
    readonly MaxBytes?: number;
}

/** Cached file payload decoded once per `FileID` within a single {@link ContentMediaLoader} instance. */
interface CachedFilePayload {
    readonly Type: GraphExtractionMediaBlockType;
    readonly MimeType: string;
    readonly Content: string;
    readonly ContentSHA256: string;
    readonly ByteLength: number;
    readonly FileName?: string;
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

/** Builds a validated {@link GraphExtractionMediaBlock} from raw bytes, enforcing {@link MAX_INLINE_MEDIA_BYTES}. */
export function BuildMediaBlockFromBytes(
    bytes: Uint8Array,
    mimeType: string,
    options: {
        readonly FileName?: string;
        readonly StartMs?: number | null;
        readonly EndMs?: number | null;
        readonly PageNumber?: number | null;
        readonly MaxBytes?: number;
    } = {},
): GraphExtractionMediaBlock {
    const maxBytes = options.MaxBytes ?? MAX_INLINE_MEDIA_BYTES;
    if (bytes.byteLength > maxBytes) {
        throw new ContentMediaLoadError(
            `Media payload '${options.FileName ?? mimeType}' (${bytes.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
            'OVERSIZED_MEDIA',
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
 * extensions or persisted `MJ: Files` rows via `FileStorageEngine` with `FileID` memoization.
 */
export class ContentMediaLoader {
    private readonly fileCache = new UUIDMap<Promise<CachedFilePayload>>();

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
        const maxBytes = options.MaxBytes ?? MAX_INLINE_MEDIA_BYTES;

        const existingMediaBlocks = record.GetExtension<readonly GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        if (Array.isArray(existingMediaBlocks) && existingMediaBlocks.length > 0) {
            return existingMediaBlocks.map((b) => this.validateAndDecorateBlock(b, options, maxBytes));
        }

        const embedBlocks = record.GetExtension<readonly EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        if (Array.isArray(embedBlocks) && embedBlocks.length > 0) {
            const resolved: GraphExtractionMediaBlock[] = [];
            for (const block of embedBlocks) {
                const converted = this.convertEmbeddingBlock(block, options, maxBytes);
                if (converted) {
                    resolved.push(converted);
                }
            }
            if (resolved.length > 0) {
                return resolved;
            }
        }

        const fileID = this.resolveFileID(record, options.FileID);
        if (!fileID) {
            return [];
        }
        const fromFile = await this.LoadFromFileID(fileID, context.Provider, context.ContextUser, options);
        return [fromFile];
    }

    /**
     * Loads a single persisted `MJ: Files` record via `FileStorageEngine.Instance.ResolveFileObject`
     * and `Driver.GetObject({ fullPath })`, memoizing the decoded payload per `FileID` within this loader.
     */
    public async LoadFromFileID(
        fileID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): Promise<GraphExtractionMediaBlock> {
        const maxBytes = options.MaxBytes ?? MAX_INLINE_MEDIA_BYTES;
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
            throw new ContentMediaLoadError(
                `Media payload '${cached.FileName ?? fileID}' (${cached.ByteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
            );
        }
        return {
            Type: cached.Type,
            MimeType: cached.MimeType,
            Content: cached.Content,
            ContentSHA256: cached.ContentSHA256,
            ByteLength: cached.ByteLength,
            ...(cached.FileName ? { FileName: cached.FileName } : {}),
            ...(options.StartMs != null ? { StartMs: options.StartMs } : {}),
            ...(options.EndMs != null ? { EndMs: options.EndMs } : {}),
            ...(options.PageNumber != null ? { PageNumber: options.PageNumber } : {}),
        };
    }

    /** Validates an already-constructed {@link GraphExtractionMediaBlock} against the inline size guard. */
    public ValidateBlock(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'> = {},
    ): GraphExtractionMediaBlock {
        return this.validateAndDecorateBlock(block, options, options.MaxBytes ?? MAX_INLINE_MEDIA_BYTES);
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
        const rawBytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
        const mimeType = InferMediaMimeType(file.ContentType, file.Name, resolved.ObjectKey);
        if (!mimeType) {
            throw new ContentMediaLoadError(
                `MJ: Files record '${fileID}' ('${file.Name}') has no recognizable media MIME type`,
                'UNSUPPORTED_MIME',
            );
        }
        const built = BuildMediaBlockFromBytes(bytes, mimeType, {
            FileName: file.Name || path.posix.basename(resolved.ObjectKey),
            MaxBytes: maxBytes,
        });
        return {
            Type: built.Type,
            MimeType: built.MimeType,
            Content: built.Content,
            ContentSHA256: built.ContentSHA256,
            ByteLength: built.ByteLength ?? bytes.byteLength,
            ...(built.FileName ? { FileName: built.FileName } : {}),
        };
    }

    private validateAndDecorateBlock(
        block: GraphExtractionMediaBlock,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): GraphExtractionMediaBlock {
        if (block.ByteLength != null && block.ByteLength > maxBytes) {
            throw new ContentMediaLoadError(
                `Media payload '${block.FileName ?? block.MimeType}' (${block.ByteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
            );
        }
        let byteLength = block.ByteLength;
        let sha256 = block.ContentSHA256;
        const dataUrlMatch = block.Content.match(/^data:([^;]+);base64,(.+)$/s);
        if (dataUrlMatch) {
            const b64 = dataUrlMatch[2];
            const estimatedBytes = estimateBase64Bytes(b64);
            if (estimatedBytes > maxBytes) {
                throw new ContentMediaLoadError(
                    `Media payload '${block.FileName ?? block.MimeType}' (${estimatedBytes} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                    'OVERSIZED_MEDIA',
                );
            }
            if (byteLength == null || !sha256) {
                const decoded = Buffer.from(b64, 'base64');
                if (decoded.byteLength > maxBytes) {
                    throw new ContentMediaLoadError(
                        `Media payload '${block.FileName ?? block.MimeType}' (${decoded.byteLength} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                        'OVERSIZED_MEDIA',
                    );
                }
                byteLength = decoded.byteLength;
                sha256 = sha256 || createHash('sha256').update(decoded).digest('hex');
            }
        }
        const startMs = block.StartMs ?? options.StartMs;
        const endMs = block.EndMs ?? options.EndMs;
        const pageNumber = block.PageNumber ?? options.PageNumber;
        return {
            Type: block.Type,
            MimeType: block.MimeType.trim().toLowerCase(),
            Content: block.Content,
            ContentSHA256: sha256.trim().toLowerCase(),
            ...(block.FileName ? { FileName: block.FileName } : {}),
            ...(byteLength != null ? { ByteLength: byteLength } : {}),
            ...(startMs != null ? { StartMs: startMs } : {}),
            ...(endMs != null ? { EndMs: endMs } : {}),
            ...(pageNumber != null ? { PageNumber: pageNumber } : {}),
        };
    }

    private convertEmbeddingBlock(
        block: EmbeddingContentBlock,
        options: Omit<LoadMediaOptions, 'FileID'>,
        maxBytes: number,
    ): GraphExtractionMediaBlock | null {
        if (block.type !== 'image_url' && block.type !== 'audio_url' && block.type !== 'video_url' && block.type !== 'file_url') {
            return null;
        }
        if (block.fileSize != null && block.fileSize > maxBytes) {
            throw new ContentMediaLoadError(
                `Media payload '${block.fileName ?? block.mimeType ?? block.type}' (${block.fileSize} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
            );
        }
        const fallbackMime = defaultMimeForBlockType(block.type);
        if (/^https?:\/\//i.test(block.content)) {
            const mime = (block.mimeType ?? fallbackMime).trim().toLowerCase();
            return {
                Type: block.type,
                MimeType: mime,
                Content: block.content,
                ContentSHA256: createHash('sha256').update(block.content, 'utf8').digest('hex'),
                ...(block.fileName ? { FileName: block.fileName } : {}),
                ...(block.fileSize != null ? { ByteLength: block.fileSize } : {}),
                ...(options.StartMs != null ? { StartMs: options.StartMs } : {}),
                ...(options.EndMs != null ? { EndMs: options.EndMs } : {}),
                ...(options.PageNumber != null ? { PageNumber: options.PageNumber } : {}),
            };
        }
        const dataUrlMatch = block.content.match(/^data:([^;]+);base64,(.+)$/s);
        const mime = (block.mimeType ?? dataUrlMatch?.[1] ?? fallbackMime).trim().toLowerCase();
        const b64 = dataUrlMatch ? dataUrlMatch[2] : block.content;
        const estimatedBytes = estimateBase64Bytes(b64);
        if (estimatedBytes > maxBytes) {
            throw new ContentMediaLoadError(
                `Media payload '${block.fileName ?? mime}' (${estimatedBytes} bytes) exceeds maximum inline media size of ${maxBytes} bytes`,
                'OVERSIZED_MEDIA',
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

function estimateBase64Bytes(b64: string): number {
    const trimmed = b64.replace(/\s+/g, '');
    const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((trimmed.length * BASE64_DECODE_NUMERATOR) / BASE64_DECODE_DENOMINATOR) - padding);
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
