/**
 * @fileoverview Pluggable media duration probing, clip slicing, and model-aware embedding
 * capability resolution shared by {@link SegmentStage} and {@link EmbedStage}.
 *
 * Uses file-path-based operations (paired with {@link ContentMediaLoader.DownloadFileToTempFile})
 * so multi-chunk videos are downloaded once to disk and sliced without buffering large binaries in
 * Node RAM or re-writing the source file per chunk. Override {@link BaseMediaClipProcessor} via
 * `@RegisterClass(BaseMediaClipProcessor, ...)` to plug in custom/remote transcoders.
 *
 * @module @memberjunction/content-pipeline
 */

import { execFile } from 'node:child_process';
import { mkdtemp, open as openFile, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BaseEmbeddings, FileCapabilities } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DEFAULT_MAX_PDF_WINDOW_BYTES, IsPdfMagicBytes } from '@memberjunction/document-parsing';
import { ContentMediaLoadError, MAX_INLINE_MEDIA_BYTES } from './ContentMediaLoader.js';

const execFileAsync = promisify(execFile);

/** Default registration key for the built-in local `ffmpeg`/`ffprobe` clip processor. */
export const FFMPEG_MEDIA_CLIP_PROCESSOR = 'Ffmpeg';

/** Segmenter key stamped on byte-verified page-window chunks emitted for textless multimodal PDF items. */
export const MULTIMODAL_PDF_SEGMENTER_KEY = 'MultimodalPdf';

/** Safety buffer subtracted from provider clip duration limits so container rounding never trips vendor caps. */
export const MEDIA_CLIP_SAFETY_MARGIN_SECONDS = 5; // Leaves 5s headroom below Gemini/provider hard limits (120s->115s, 80s->75s)
/** Wall-clock ceiling for `ffprobe` metadata inspection. */
const FFPROBE_TIMEOUT_MS = 30_000; // Bounds ffprobe wall time on malformed or slow-parsing containers
/** Wall-clock ceiling for a single `ffmpeg` clip extraction or transcode call. */
const FFMPEG_SLICE_TIMEOUT_MS = 60_000; // Bounds ffmpeg wall time per clip so one bad stream cannot stall a run
/** Minimum video bitrate floor (kbps) when transcoding a clip to fit under the inline byte cap. */
const TRANSCODE_MIN_VIDEO_BITRATE_KBPS = 128; // Lowest usable H.264 bitrate preserving visual features for multimodal embeddings
/** Audio bitrate (kbps) used when transcoding clips to fit under the inline byte cap. */
const TRANSCODE_AUDIO_BITRATE_KBPS = 64; // Compact speech/audio bitrate matching provider inline budgets
/** Scaled video width (px) used during transcode fallback when stream copy exceeds the inline byte cap. */
const TRANSCODE_VIDEO_WIDTH_PX = 640; // Downscales HD video during fallback transcode while keeping aspect ratio even
/** Fraction of `maxBytes` targeted during transcode bitrate calculation to leave container overhead headroom. */
const TRANSCODE_BUDGET_HEADROOM = 0.85; // Reserves 15% headroom for MP4/MP3 container muxing overhead
/** Milliseconds per second conversion factor. */
const MS_PER_SECOND = 1000; // Standard ms-to-seconds unit factor
/** Bits per kilobyte conversion factor for ffmpeg bitrate math. */
const BITS_PER_KILOBIT = 1000; // Bitrate units in ffmpeg use decimal kbps (1000 bits/s)
/** Bits per byte conversion factor. */
const BITS_PER_BYTE = 8; // Standard byte-to-bits conversion factor

/** Text-only capability sentinel returned when a concrete `BaseEmbeddings` driver explicitly reports `null`. */
const TEXT_ONLY_FILE_CAPABILITIES: FileCapabilities = {
    SupportedMimeTypes: [],
    MaxFileSize: 0,
    MaxFilesPerRequest: 0,
    HasFileAPI: false,
};

/** Optional constraints passed to {@link BaseMediaClipProcessor.SliceFileClip}. */
export interface SliceMediaClipOptions {
    /** MIME types accepted by the target model; stream copy is skipped when the input MIME is not accepted. */
    SupportedMimeTypes?: readonly string[];
    /** Hard upper bound on clip duration in ms; if keyframe-snapped stream copy overshoots it, transcode instead. */
    MaxDurationMs?: number;
}

/** Sliced media clip bytes and output MIME type. */
export interface SlicedMediaClip {
    Bytes: Uint8Array;
    MimeType: string;
}

/**
 * Pluggable media duration prober and clip slicer. Subclass and register via
 * `@RegisterClass(BaseMediaClipProcessor, ...)` (or override on `SegmentStage`/`EmbedStage`) to
 * substitute remote transcoding services, custom codecs, or presigned-URL range slicing.
 */
export abstract class BaseMediaClipProcessor {
    /** Probes an audio or video file on disk and returns its duration in ms, or `null` if unavailable. */
    public abstract ProbeFileDurationMs(filePath: string): Promise<number | null>;

    /** Extracts `[startMs, endMs]` from a media file on disk, staying within `maxBytes`. */
    public abstract SliceFileClip(
        filePath: string,
        startMs: number,
        endMs: number,
        mimeType: string,
        maxBytes?: number,
        options?: SliceMediaClipOptions,
    ): Promise<SlicedMediaClip>;
}

/** Default local `ffprobe` / `ffmpeg` clip processor using `execFile` arg arrays (zero shell interpolation). */
@RegisterClass(BaseMediaClipProcessor, FFMPEG_MEDIA_CLIP_PROCESSOR)
export class FfmpegMediaClipProcessor extends BaseMediaClipProcessor {
    protected get FfprobeBinary(): string {
        return process.env.FFPROBE_PATH?.trim() || 'ffprobe';
    }

    protected get FfmpegBinary(): string {
        return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    }

    public async ProbeFileDurationMs(filePath: string): Promise<number | null> {
        try {
            const { stdout } = await execFileAsync(
                this.FfprobeBinary,
                ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
                { timeout: FFPROBE_TIMEOUT_MS },
            );
            const seconds = Number.parseFloat(stdout.trim());
            return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * MS_PER_SECOND) : null;
        } catch {
            return null;
        }
    }

    public async SliceFileClip(
        filePath: string,
        startMs: number,
        endMs: number,
        mimeType: string,
        maxBytes: number = MAX_INLINE_MEDIA_BYTES,
        options?: SliceMediaClipOptions,
    ): Promise<SlicedMediaClip> {
        if (endMs <= startMs) {
            throw new ContentMediaLoadError(`Invalid clip range [${startMs}ms, ${endMs}ms]`, 'UNSUPPORTED_MIME');
        }
        const isVideo = mimeType.toLowerCase().startsWith('video/');
        const inputExt = extensionForMime(mimeType);
        const outputExt = isVideo ? '.mp4' : '.mp3';
        const outputMime = isVideo ? 'video/mp4' : 'audio/mpeg';
        const startSec = (startMs / MS_PER_SECOND).toFixed(3);
        const durationSec = Math.max((endMs - startMs) / MS_PER_SECOND, 0.1);
        const canStreamCopy =
            !options?.SupportedMimeTypes || SupportsMimeType(mimeType, options.SupportedMimeTypes);

        const dir = await mkdtemp(path.join(tmpdir(), 'mj-clip-'));
        try {
            if (canStreamCopy) {
                const copyPath = path.join(dir, `clip_copy${inputExt}`);
                const copyBytes = await this.TryStreamCopy(filePath, copyPath, startSec, durationSec.toFixed(3), isVideo);
                if (copyBytes && copyBytes.byteLength > 0 && copyBytes.byteLength <= maxBytes) {
                    // Long-GOP keyframe snapping can push a stream-copied clip over the model's hard duration cap.
                    const copiedDurationMs = options?.MaxDurationMs != null ? await this.ProbeFileDurationMs(copyPath) : null;
                    if (copiedDurationMs == null || options?.MaxDurationMs == null || copiedDurationMs <= options.MaxDurationMs) {
                        return { Bytes: copyBytes, MimeType: mimeType };
                    }
                }
            }

            const transcodePath = path.join(dir, `clip${outputExt}`);
            const transcoded = await this.TranscodeClip(filePath, transcodePath, startSec, durationSec, isVideo, maxBytes);
            return { Bytes: transcoded, MimeType: outputMime };
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }

    protected async TryStreamCopy(
        inputPath: string,
        outputPath: string,
        startSec: string,
        durationSec: string,
        isVideo: boolean,
    ): Promise<Uint8Array | null> {
        const args = ['-ss', startSec, '-i', inputPath, '-t', durationSec, '-c', 'copy'];
        if (isVideo) {
            args.push('-movflags', '+faststart');
        }
        args.push('-y', outputPath);
        try {
            await execFileAsync(this.FfmpegBinary, args, { timeout: FFMPEG_SLICE_TIMEOUT_MS });
            return new Uint8Array(await readFile(outputPath));
        } catch {
            return null;
        }
    }

    protected async TranscodeClip(
        inputPath: string,
        outputPath: string,
        startSec: string,
        durationSec: number,
        isVideo: boolean,
        maxBytes: number,
    ): Promise<Uint8Array> {
        const totalKbps = Math.floor((maxBytes * TRANSCODE_BUDGET_HEADROOM * BITS_PER_BYTE) / (durationSec * BITS_PER_KILOBIT));
        const args = ['-ss', startSec, '-i', inputPath, '-t', durationSec.toFixed(3)];
        if (isVideo) {
            const videoKbps = Math.max(TRANSCODE_MIN_VIDEO_BITRATE_KBPS, totalKbps - TRANSCODE_AUDIO_BITRATE_KBPS);
            args.push(
                '-vf', `scale='min(${TRANSCODE_VIDEO_WIDTH_PX},iw)':-2`,
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-b:v', `${videoKbps}k`,
                '-maxrate', `${videoKbps}k`,
                '-bufsize', `${videoKbps * 2}k`,
                '-c:a', 'aac',
                '-b:a', `${TRANSCODE_AUDIO_BITRATE_KBPS}k`,
                '-movflags', '+faststart',
            );
        } else {
            const audioKbps = Math.max(TRANSCODE_AUDIO_BITRATE_KBPS, Math.min(totalKbps, 128));
            args.push('-vn', '-c:a', 'libmp3lame', '-b:a', `${audioKbps}k`);
        }
        args.push('-y', outputPath);
        await execFileAsync(this.FfmpegBinary, args, { timeout: FFMPEG_SLICE_TIMEOUT_MS });
        return new Uint8Array(await readFile(outputPath));
    }
}

/** Resolves the registered {@link BaseMediaClipProcessor} (defaults to {@link FfmpegMediaClipProcessor}). */
export function ResolveMediaClipProcessor(key: string = FFMPEG_MEDIA_CLIP_PROCESSOR): BaseMediaClipProcessor {
    const resolved = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseMediaClipProcessor>(BaseMediaClipProcessor, key);
    return resolved.Resolved && resolved.Instance ? resolved.Instance : new FfmpegMediaClipProcessor();
}

/**
 * Resolves model-aware `BaseEmbeddings.GetFileCapabilities(apiName)` for `embeddingModelID`.
 *
 * Returns:
 * - The driver's `FileCapabilities` when multimodal
 * - An empty `TEXT_ONLY_FILE_CAPABILITIES` (`SupportedMimeTypes: []`) when a concrete driver
 *   explicitly reported `null` (text-only model such as OpenAI or `gemini-embedding-001`)
 * - `null` only when AI Engine metadata or the driver class could not be resolved at all.
 */
export async function ResolveEmbeddingFileCapabilities(
    embeddingModelID: string | null | undefined,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<FileCapabilities | null> {
    if (!embeddingModelID || embeddingModelID.trim().length === 0) {
        return null;
    }
    try {
        await AIEngine.Instance.Config(false, contextUser, provider);
        const model = AIEngine.Instance.Models.find((m) => UUIDsEqual(m.ID, embeddingModelID));
        const modelVendors = AIEngine.Instance.ModelVendors.filter(
            (mv) => UUIDsEqual(mv.ModelID, embeddingModelID) && mv.Status === 'Active',
        ).sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0));
        for (const mv of modelVendors) {
            if (!mv.DriverClass) {
                continue;
            }
            const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(
                BaseEmbeddings,
                mv.DriverClass,
                '__capability_probe__', // Non-empty placeholder avoids empty-API-key SDK warnings; never sent over network
            );
            if (driver && typeof driver.GetFileCapabilities === 'function') {
                const apiName = mv.APIName || model?.APIName || undefined;
                return driver.GetFileCapabilities(apiName) ?? TEXT_ONLY_FILE_CAPABILITIES;
            }
        }
    } catch (error) {
        LogStatus(
            `[MediaClipHelper] Could not resolve embedding model capabilities for '${embeddingModelID}': ` +
                `${error instanceof Error ? error.message : String(error)}`,
        );
    }
    return null;
}

/** Returns whether `mimeType` matches an exact entry, type wildcard, or universal wildcard in `supportedMimeTypes`. */
export function SupportsMimeType(
    mimeType: string,
    supportedMimeTypes: readonly string[],
): boolean {
    const target = mimeType.split(';')[0].trim().toLowerCase();
    const targetPrefix = target.includes('/') ? `${target.slice(0, target.indexOf('/') + 1)}*` : '';
    return supportedMimeTypes.some((entry) => {
        const normalized = entry.split(';')[0].trim().toLowerCase();
        return normalized === '*/*' || normalized === target || (targetPrefix.length > 0 && normalized === targetPrefix);
    });
}

/**
 * Returns whether an embedding model's {@link FileCapabilities} supports the given media modality.
 * Returns `true` when capabilities are unknown (`null`) so callers without AI Engine metadata keep working.
 */
export function SupportsMediaModality(
    modality: 'image' | 'audio' | 'video',
    capabilities: FileCapabilities | null | undefined,
): boolean {
    if (!capabilities) {
        return true;
    }
    const prefix = `${modality}/`;
    return capabilities.SupportedMimeTypes.some((mime) => {
        const normalized = mime.trim().toLowerCase();
        return normalized === '*/*' || normalized === `${prefix}*` || normalized.startsWith(prefix);
    });
}

/**
 * Returns whether an embedding model's {@link FileCapabilities} supports PDF inputs (`application/pdf`).
 * Returns `true` when capabilities are unknown (`null`) so callers without AI Engine metadata keep working.
 */
export function SupportsPdfInput(capabilities: FileCapabilities | null | undefined): boolean {
    if (!capabilities) {
        return true;
    }
    return SupportsMimeType('application/pdf', capabilities.SupportedMimeTypes);
}

/**
 * Returns the maximum number of PDF pages per request declared by `capabilities.MaxPdfPages`,
 * or `null` when the driver does not declare a per-request PDF page cap.
 */
export function SafePdfPagesPerWindow(capabilities: FileCapabilities | null | undefined): number | null {
    if (!capabilities) {
        return null;
    }
    if (typeof capabilities.MaxPdfPages !== 'number' || !Number.isFinite(capabilities.MaxPdfPages) || capabilities.MaxPdfPages < 1) {
        return null;
    }
    return Math.floor(capabilities.MaxPdfPages);
}

/**
 * Returns the effective raw byte ceiling for a single inline PDF window: always clamps to
 * {@link DEFAULT_MAX_PDF_WINDOW_BYTES} (14 MiB raw) because `EmbedStage` sends inline base64
 * data URIs (`BuildMediaBlockFromBytes`), where 4/3 expansion keeps 14 MiB raw within 20 MiB payloads.
 */
export function EffectivePdfWindowBytes(capabilities: FileCapabilities | null | undefined): number {
    return Math.min(EffectiveInlineMediaCapBytes(capabilities), DEFAULT_MAX_PDF_WINDOW_BYTES);
}

/**
 * Returns the effective per-clip byte cap for embedding uploads: clamps inline (`HasFileAPI === false`)
 * drivers to {@link MAX_INLINE_MEDIA_BYTES} so generous driver `MaxFileSize` metadata cannot produce
 * base64 HTTP payloads that exceed inline API limits.
 */
export function EffectiveInlineMediaCapBytes(capabilities: FileCapabilities | null | undefined): number {
    const driverMax =
        capabilities && typeof capabilities.MaxFileSize === 'number' && capabilities.MaxFileSize > 0
            ? capabilities.MaxFileSize
            : MAX_INLINE_MEDIA_BYTES;
    return capabilities?.HasFileAPI === true ? driverMax : Math.min(driverMax, MAX_INLINE_MEDIA_BYTES);
}

/**
 * Computes the safe per-clip duration ceiling in milliseconds for an audio or video embedding model
 * by subtracting {@link MEDIA_CLIP_SAFETY_MARGIN_SECONDS} from the driver's declared duration cap.
 * Returns `null` when the driver does not declare a duration cap for that modality.
 */
export function SafeMediaClipDurationMs(
    modality: 'audio' | 'video',
    capabilities: FileCapabilities | null | undefined,
): number | null {
    if (!capabilities) {
        return null;
    }
    const maxSeconds = modality === 'video' ? capabilities.MaxVideoDurationSeconds : capabilities.MaxAudioDurationSeconds;
    if (typeof maxSeconds !== 'number' || !Number.isFinite(maxSeconds) || maxSeconds <= 0) {
        return null;
    }
    const safeSeconds = Math.max(1, maxSeconds - MEDIA_CLIP_SAFETY_MARGIN_SECONDS);
    return Math.round(safeSeconds * MS_PER_SECOND);
}

/** Convenience wrapper: probes duration in ms from an in-memory buffer using the registered clip processor. */
export async function ProbeMediaDurationMs(bytes: Uint8Array, extension = '.bin'): Promise<number | null> {
    const dir = await mkdtemp(path.join(tmpdir(), 'mj-probe-'));
    try {
        const inputPath = path.join(dir, `input${normalizeExtension(extension)}`);
        await writeFile(inputPath, bytes);
        return await ResolveMediaClipProcessor().ProbeFileDurationMs(inputPath);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/** Convenience wrapper: slices `[startMs, endMs]` from an in-memory buffer using the registered clip processor. */
export async function SliceMediaClip(
    bytes: Uint8Array,
    startMs: number,
    endMs: number,
    mimeType: string,
    maxBytes: number = MAX_INLINE_MEDIA_BYTES,
): Promise<SlicedMediaClip> {
    const dir = await mkdtemp(path.join(tmpdir(), 'mj-clip-in-'));
    try {
        const inputPath = path.join(dir, `input${extensionForMime(mimeType)}`);
        await writeFile(inputPath, bytes);
        return await ResolveMediaClipProcessor().SliceFileClip(inputPath, startMs, endMs, mimeType, maxBytes);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/** Number of leading bytes inspected when sniffing `%PDF-` magic headers from an on-disk temp file. */
const PDF_MAGIC_HEADER_SNIFF_BYTES = 1024; // Matches PDF 1.7 / ISO 32000-1 1024-byte %PDF- header search window

/** Reads the leading header of a temp file on disk and returns `true` if it contains a `%PDF-` magic header. */
export async function HasPdfMagicHeader(filePath: string): Promise<boolean> {
    const handle = await openFile(filePath, 'r');
    try {
        const buf = Buffer.alloc(PDF_MAGIC_HEADER_SNIFF_BYTES);
        const { bytesRead } = await handle.read(buf, 0, PDF_MAGIC_HEADER_SNIFF_BYTES, 0);
        return IsPdfMagicBytes(buf.subarray(0, bytesRead));
    } finally {
        await handle.close();
    }
}

function normalizeExtension(ext: string): string {
    const trimmed = ext.trim().toLowerCase();
    if (!trimmed) {
        return '.bin';
    }
    return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

function extensionForMime(mimeType: string): string {
    const base = mimeType.toLowerCase().split(';')[0].trim();
    const map: Readonly<Record<string, string>> = {
        'video/mp4': '.mp4',
        'video/webm': '.webm',
        'video/quicktime': '.mov',
        'video/mpeg': '.mpeg',
        'audio/mpeg': '.mp3',
        'audio/wav': '.wav',
        'audio/ogg': '.ogg',
        'audio/flac': '.flac',
    };
    return map[base] ?? (base.startsWith('video/') ? '.mp4' : '.mp3');
}
