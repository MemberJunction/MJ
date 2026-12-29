import { DeleteOrphanedStoredFile } from '../media/media-tool-runtime-helpers';
/**
 * @fileoverview Frontier Image Production Engine (`ImageProductionEngine`).
 *
 * Wraps MJ's existing {@link AIImageGenerationRunner} (`RunImageGeneration` & `RunImageEdit`) so
 * Image Productions automatically inherit provider failover (`GeminiImage`, `OpenAIImage`,
 * `FLUXImageGenerator`), `MJ: AI Prompt Runs` cost accounting, and cancellation while enforcing:
 * - {@link ResolveMediaBrandKitPolicy} (1 active → auto-apply; >1 unpinned → structured
 *   `BrandKitSelectionRequired` without spending; 0 → WCAG AA neutral editorial fallback;
 *   Brand Kit load/resolution failures fail closed with zero model calls)
 * - Brand Kit palette, typography, logo, `NeverInvent`, `AvoidSubjects`, and `AllowSyntheticPeople`
 *   guardrails in both negative AND positive prompt instructions across generate and edit modes
 * - Magic-byte format detection, real pixel dimension parsing (PNG, JPEG, WebP VP8/VP8L/VP8X,
 *   GIF), and faithful transcoding to the requested raster output format (`png` or `webp`)
 * - Direct upload of rendered PNG/WebP bytes to `MJ: Files` via `FileStorageEngine` / `StoreFile`
 *   (strictly ZERO base64 blobs in SQL or `MediaProjectSpec`)
 * - Deterministic SHA-256 `InputDigest` (including source/mask/reference hashes and `PromptID`)
 *   and idempotent upsert of `MJ: Artifact Renditions`
 * - Sidecar file linking via `MJ: File Entity Record Links`
 * - Structured non-throwing failures preserving `PromptRunID`, cost, and already-persisted variants
 *
 * @module @memberjunction/video-studio
 */

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type {
    AIAPIKey,
    AICredentialScope,
    GeneratedImage,
    MediaInput,
} from '@memberjunction/ai';
import {
    AIImageGenerationRunner,
    type AIImageEditRunParams,
    type AIImageGenerationRunParams,
    type AIImageRunResult,
} from '@memberjunction/ai-prompts';
import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BrandKitEngine,
    CheckRestrictedRenditionAgainstExistingArtifactReaders,
    MJArtifactRenditionEntity,
    type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CompareOrderKeys,
    GenerateOrderKeyBetween,
    ResolveMediaBrandKitPolicy,
    SortByOrderKey,
    ValidateMediaProjectSpec,
    type ImageAspectRatio,
    type ImageCreativeBrief,
    type ImageEditMode,
    type ImageIterationSpec,
    type ImageMediaProjectSpec,
    type ImageOutputFormat,
    type ImageVariantSpec,
    type MediaBrandConstraints,
    type MediaBrandKitCandidate,
    type MediaBrandKitPolicyResult,
    type MediaRenditionRef,
} from '@memberjunction/artifacts-core';
import {
    LinkFileToEntityRecord,
    ReadStoredFileWithType,
    StoreFile,
} from '../storage.js';
import {
    ResolveMediaRenditionDataRestriction,
    type MediaDataRestrictionAssessment,
} from '../media/media-restricted-data.js';

/** Maximum number of image variants generated in a single turn. */
export const MAX_IMAGE_VARIANTS_PER_TURN = 4; // Caps single-turn fan-out spend while supporting multi-variant galleries

/** Subprocess stdout/stderr cap for raster image transcoding CLI invocations (16 MiB). */
const TRANSCODE_MAX_BUFFER_BYTES = 16 * 1024 * 1024; // Bounds CLI process buffer when invoking ffmpeg/cwebp

/** Default WebP quality parameter passed to `cwebp` / `ffmpeg libwebp`. */
const DEFAULT_WEBP_QUALITY = 92; // High visual fidelity for WebP image renditions

/** Image format detected directly from magic bytes or reported provider format. */
export type DetectedImageFormat = 'png' | 'webp' | 'svg' | 'jpeg' | 'gif' | 'unknown';

/** Optional raster image transcoder callback used when provider output format differs from requested format. */
export type ImageTranscoderFn = (
    bytes: Buffer,
    sourceFormat: DetectedImageFormat,
    targetFormat: 'png' | 'webp',
    signal?: AbortSignal,
) => Promise<Buffer>;

const DEFAULT_FALLBACK_DIMENSIONS: Readonly<Record<ImageAspectRatio, { Width: number; Height: number }>> = {
    '16:9': { Width: 1536, Height: 864 },
    '1:1': { Width: 1024, Height: 1024 },
    '4:5': { Width: 1024, Height: 1280 },
    '9:16': { Width: 864, Height: 1536 },
    '3:2': { Width: 1536, Height: 1024 },
    '21:9': { Width: 1792, Height: 768 },
};

const FORMAT_TO_MIME: Readonly<Record<ImageOutputFormat, string>> = {
    png: 'image/png',
    webp: 'image/webp',
    svg: 'image/svg+xml',
};

/** Optional sidecar artifact attached to an `MJ: Artifact Renditions` row via `MJ: File Entity Record Links`. */
export interface ImageProductionSidecarInput {
    /** Existing `MJ: Files` ID to link directly to the rendition. */
    FileID?: string;
    /** Raw sidecar bytes to upload via `StoreFile` and link to the rendition. */
    Content?: Buffer;
    /** Target file name when uploading `Content`. */
    FileName?: string;
    /** Target MIME type when uploading `Content`. */
    MimeType?: string;
    /** Optional human-readable description for the sidecar `MJ: Files` row. */
    Description?: string;
}

/** Input tuple hashed by {@link ComputeImageRenditionInputDigest} for idempotent rendition caching. */
export interface ImageRenditionDigestInput {
    Prompt: string;
    NegativePrompt?: string;
    StylePreset: string;
    AspectRatio: ImageAspectRatio;
    OutputFormat: ImageOutputFormat;
    EditMode: ImageEditMode;
    SourceVariantID?: string;
    /** SHA-256 hex hash of the effective source image bytes (edit modes / raw SourceImage). */
    SourceImageHash?: string;
    MaskFileID?: string;
    /** SHA-256 hex hash of the effective mask image bytes (`MaskImage` or loaded `MaskFileID`). */
    MaskImageHash?: string;
    /** Ordered SHA-256 hex hashes of `ReferenceImages` content/URLs. */
    ReferenceImageHashes?: string[];
    BrandKitID?: string;
    BrandKitVersionID?: string;
    PromptID?: string;
    ModelID?: string;
    Seed?: number;
    VariantIndex?: number;
}

/** Brand Kit enriched prompt bundle returned by {@link EnrichImagePromptWithBrandKit}. */
export interface BrandEnrichedImagePromptResult {
    EnrichedPrompt: string;
    EffectiveNegativePrompt?: string;
    AppliedBrandConstraints: MediaBrandConstraints;
}

/** Lightweight Brand Kit candidate returned when `BrandKitSelectionRequired` is triggered. */
export interface ImageBrandKitSelectionCandidate {
    ID: string;
    Name: string;
    IsDefault?: boolean;
}

/** Request payload accepted by {@link ImageProductionEngine.GenerateOrEdit}. */
export interface ImageProductionRequest {
    /** Current unified `MediaProjectSpec` (`MediaKind: 'image'`). */
    Spec: ImageMediaProjectSpec;
    /** Authenticated principal on whose behalf generation, storage, and DB writes execute. */
    ContextUser: UserInfo;
    /** Optional request-scoped metadata provider. */
    Provider?: IMetadataProvider;
    /** Generation or edit prompt text. */
    Prompt: string;
    /** Operation mode (`'generate' | 'variation' | 'inpaint' | 'restyle'`; defaults to `'generate'`). */
    EditMode?: ImageEditMode;
    /** Optional parent iteration ID in the lineage graph. */
    ParentIterationID?: string | null;
    /** Source variant ID for `'variation' | 'inpaint' | 'restyle'` edits. */
    SourceVariantID?: string;
    /** Optional raw source image buffer override for edit mode (otherwise loaded from `SourceVariantID`). */
    SourceImage?: Buffer;
    /** Optional `MJ: Files` ID of a mask PNG for `'inpaint'` mode. */
    MaskFileID?: string;
    /** Optional raw mask PNG buffer for `'inpaint'` mode. */
    MaskImage?: Buffer;
    /** Optional additional reference images passed to `AIImageGenerationRunner.RunImageGeneration`. */
    ReferenceImages?: MediaInput[];
    /** Optional explicit Brand Kit ID pin (overrides `Spec.BrandKitID` / `CreativeBrief.BrandKitID`). */
    BrandKitID?: string | null;
    /** Optional Brand Kit Version ID pin. */
    BrandKitVersionID?: string;
    /** Optional company scope when auto-discovering active Brand Kits via `BrandKitEngine`. */
    CompanyID?: string | null;
    /** Optional explicit list of active Brand Kit candidates (used by hosts and deterministic tests). */
    ActiveBrandKits?: ReadonlyArray<MediaBrandKitCandidate>;
    /** Number of variants to produce (`1..4`, defaults to `1`). */
    VariantCount?: number;
    /** Optional deterministic seed forwarded to `ImageGenerationParams.seed` and recorded in `InputDigest`. */
    Seed?: number;
    /** Optional explicit `MJ: AI Models` ID pin (leave unset for prompt-bound provider failover). */
    ModelID?: string;
    /** Optional explicit user-requested model name persisted in `Iteration.Parameters.RequestedModelName`. */
    RequestedModelName?: string;
    /** Optional carrier `MJ: AI Prompts` ID (defaults to `'Default Image Generation'`). */
    PromptID?: string;
    /** Optional `MJ: Artifacts` ID for governed `MJ: File Entity Record Links` creation. */
    ArtifactID?: string;
    /** Optional `MJ: Artifact Versions` ID used to upsert `MJ: Artifact Renditions` rows. */
    SourceArtifactVersionID?: string;
    /** Optional explicit `FileStorageAccount.ID` for `StoreFile`. */
    StorageAccountID?: string;
    /** Optional `MJ: AI Agents` ID for `MJ: AI Prompt Runs` attribution. */
    AgentID?: string;
    /** Optional `MJ: AI Agent Runs` ID for attribution and mid-run file links. */
    AgentRunID?: string;
    /** Optional timeout per failover candidate in milliseconds. */
    TimeoutMS?: number;
    /** Optional cancellation token propagated through `AIImageGenerationRunner` and storage. */
    CancellationToken?: AbortSignal;
    /** Optional runtime API keys forwarded to `AIImageGenerationRunner`. */
    APIKeys?: AIAPIKey[];
    /** Optional credential scope forwarded to `AIImageGenerationRunner`. */
    CredentialScope?: AICredentialScope;
    /** Optional extra sidecars (thumbnails, masks, references) linked via `MJ: File Entity Record Links`. */
    Sidecars?: ReadonlyArray<ImageProductionSidecarInput>;
    /** Marks persisted renditions as containing restricted FLS/RLS data for downstream share guards. */
    ContainsRestrictedData?: boolean;
    /** Optional serialized entitlement policy stored in `MJ: Artifact Renditions.DataPolicyJSON`. */
    DataPolicyJSON?: string;
    /** Optional precomputed data-restriction provenance assessment recorded in `EvidenceJSON`. */
    DataRestrictionAssessment?: MediaDataRestrictionAssessment;
    /** Bypass idempotent rendition reuse and force a fresh model call. */
    ForceRegenerate?: boolean;
    /** Optional custom runner override (defaults to `new AIImageGenerationRunner()`). */
    ImageRunner?: Pick<AIImageGenerationRunner, 'RunImageGeneration' | 'RunImageEdit'>;
    /** Optional custom raster transcoder override (defaults to CLI `ffmpeg` / `cwebp`). */
    ImageTranscoder?: ImageTranscoderFn;
}

/** Per-variant persistence summary returned by {@link ImageProductionEngine.GenerateOrEdit}. */
export interface ProducedImageVariantSummary {
    Variant: ImageVariantSpec;
    RenditionID?: string;
    /** Actual persisted or preserved `MJ: Artifact Renditions.Status` for this variant. */
    RenditionStatus?: MJArtifactRenditionEntity['Status'];
    FileID: string;
    RecipeKey: string;
    InputDigest: string;
    SizeBytes: number;
    CacheHit: boolean;
    SidecarFileIDs: string[];
}

/** Structured result returned by {@link ImageProductionEngine.GenerateOrEdit}. */
export interface ImageProductionResult {
    Success: boolean;
    /** `true` when >1 active Brand Kits exist and none is pinned; zero paid model calls occurred. */
    BrandKitSelectionRequired?: boolean;
    /** Active Brand Kit choices surfaced when `BrandKitSelectionRequired` is `true`. */
    BrandKitCandidates?: ImageBrandKitSelectionCandidate[];
    /** Resolved Brand Kit policy outcome (`pinned | auto-applied | selection-required | neutral-fallback`). */
    BrandKitPolicy?: MediaBrandKitPolicyResult;
    /** Visible fallback notice when 0 active Brand Kits exist. */
    BrandKitNotice?: string;
    /** `true` when execution stopped due to `CancellationToken`. */
    Cancelled?: boolean;
    /** Updated immutable copy of `MediaProjectSpec` with `IterationsById`, `VariantsById`, and `RenditionsById`. */
    Spec: ImageMediaProjectSpec;
    /** Newly created `ImageIterationSpec` when generation or cache reuse succeeded (or partially persisted). */
    Iteration?: ImageIterationSpec;
    /** Produced or cache-reused image variants with storage + rendition pointers. */
    Variants: ProducedImageVariantSummary[];
    /** `MJ: AI Prompt Runs` ID from `AIImageGenerationRunner` when a model call ran. */
    PromptRunID?: string;
    ModelID?: string;
    ModelName?: string;
    DriverClass?: string;
    ActualCost?: number;
    CacheHits: number;
    ErrorMessage?: string;
}

interface PromptRunCostProjection {
    ID: string;
    Cost?: number | null;
    TotalCost?: number | null;
}

interface ExistingRenditionProjection {
    ID: string;
    FileID?: string | null;
    Status: MJArtifactRenditionEntity['Status'];
    Format?: string | null;
    Width?: number | null;
    Height?: number | null;
    SizeBytes?: number | null;
    ActualCost?: number | null;
    EvidenceJSON?: string | null;
}

interface UpsertImageRenditionOutcome {
    RenditionID: string;
    FileID: string;
    Status: MJArtifactRenditionEntity['Status'];
    Format: ImageOutputFormat;
    Width: number;
    Height: number;
    SizeBytes: number;
    PreservedPublished: boolean;
}

type BrandKitLoadOutcome = {
    Success: boolean;
    Candidates?: MediaBrandKitCandidate[];
    ResolvedPinnedKitID?: string;
    ErrorMessage?: string;
};

/**
 * Builds a stable, deterministic rendition `RecipeKey` for an Image Production output
 * (for example `image-16x9-png` or `image-16x9-png-slot-2`).
 */
export function BuildImageRecipeKey(
    aspectRatio: ImageAspectRatio,
    format: ImageOutputFormat,
    editMode: ImageEditMode = 'generate',
    variantIndex = 0,
): string {
    const ratioSlug = aspectRatio.replace(':', 'x');
    const modeSuffix = editMode === 'generate' ? '' : `-${editMode}`;
    const slotSuffix = variantIndex > 0 ? `-slot-${variantIndex + 1}` : '';
    return `image-${ratioSlug}-${format}${modeSuffix}${slotSuffix}`;
}

/**
 * Computes a deterministic 64-character SHA-256 hex digest over all resolved image generation
 * inputs — including prompt, negative prompt, style, aspect ratio, format, edit mode, source/mask
 * content hashes, reference image hashes, Brand Kit + version, `PromptID`, `ModelID`, and `Seed`.
 */
export function ComputeImageRenditionInputDigest(input: ImageRenditionDigestInput): string {
    const canonical = JSON.stringify([
        input.Prompt.trim(),
        (input.NegativePrompt ?? '').trim(),
        input.StylePreset.trim().toLowerCase(),
        input.AspectRatio,
        input.OutputFormat,
        input.EditMode,
        (input.SourceVariantID ?? '').trim(),
        (input.SourceImageHash ?? '').trim().toLowerCase(),
        (input.MaskFileID ?? '').trim(),
        (input.MaskImageHash ?? '').trim().toLowerCase(),
        (input.ReferenceImageHashes ?? []).map((h) => h.trim().toLowerCase()),
        (input.BrandKitID ?? '').trim().toLowerCase(),
        (input.BrandKitVersionID ?? '').trim().toLowerCase(),
        (input.PromptID ?? '').trim().toLowerCase(),
        (input.ModelID ?? '').trim().toLowerCase(),
        input.Seed ?? null,
        input.VariantIndex ?? 0,
    ]);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function hashBufferSha256(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

function hashReferenceInputs(references: ReadonlyArray<MediaInput> | undefined): string[] | undefined {
    if (!references || references.length === 0) {
        return undefined;
    }
    return references.map((ref) => {
        const hasher = createHash('sha256');
        if ('URL' in ref && typeof ref.URL === 'string') {
            hasher.update(`url:${(ref.MimeType ?? '').trim().toLowerCase()}:${ref.URL.trim()}`, 'utf8');
        } else if ('Data' in ref && ref.Data !== undefined) {
            hasher.update(`data:${(ref.MimeType ?? '').trim().toLowerCase()}:`, 'utf8');
            hasher.update(Buffer.isBuffer(ref.Data) ? ref.Data : Buffer.from(ref.Data, 'utf8'));
        }
        return hasher.digest('hex');
    });
}

function readCandidateBrandConstraints(
    policy: MediaBrandKitPolicyResult,
    existing?: MediaBrandConstraints,
): {
    Constraints: MediaBrandConstraints;
    StylePrompt?: string;
    ProhibitedSubjects: string[];
} {
    if (policy.Mode === 'neutral-fallback') {
        const theme = policy.Theme;
        return {
            Constraints: {
                ...existing,
                PaletteHexes: existing?.PaletteHexes?.length
                    ? [...existing.PaletteHexes]
                    : [theme.PrimaryColor, theme.AccentColor, theme.BackgroundColor, theme.TextColor],
                HeadingFont: existing?.HeadingFont ?? theme.HeadingFont,
                BodyFont: existing?.BodyFont ?? theme.BodyFont,
                TypographyMood: existing?.TypographyMood ?? 'Clean WCAG AA neutral editorial typography',
            },
            ProhibitedSubjects: [],
        };
    }

    if (policy.Mode === 'selection-required') {
        return { Constraints: { ...(existing ?? {}) }, ProhibitedSubjects: [] };
    }

    const kit = policy.BrandKit as MediaBrandKitCandidate & Partial<ResolvedBrandKit>;
    const theme = policy.DerivedTheme;
    const paletteHexes = Array.from(
        new Set(
            [
                theme.PrimaryColor,
                theme.AccentColor,
                theme.BackgroundColor,
                theme.SurfaceColor,
                theme.TextColor,
                ...(existing?.PaletteHexes ?? []),
            ].filter((hex): hex is string => typeof hex === 'string' && hex.trim().length > 0),
        ),
    );
    const neverInvent = Array.from(
        new Set([...(kit.NeverInvent ?? []), ...(existing?.NeverInvent ?? [])].filter(Boolean)),
    );
    const prohibitedSubjects = Array.isArray(kit.GenerationPolicy?.AvoidSubjects)
        ? kit.GenerationPolicy.AvoidSubjects.filter(Boolean)
        : [];
    const syntheticPeopleGuard =
        kit.GenerationPolicy?.AllowSyntheticPeople === false ? ['synthetic people'] : [];
    const prohibitedMotifs = Array.from(
        new Set([...(existing?.ProhibitedVisualMotifs ?? []), ...prohibitedSubjects, ...syntheticPeopleGuard]),
    );
    const stylePrompt =
        typeof kit.GenerationPolicy?.StylePrompt === 'string' && kit.GenerationPolicy.StylePrompt.trim().length > 0
            ? kit.GenerationPolicy.StylePrompt.trim()
            : undefined;

    return {
        Constraints: {
            ...existing,
            PaletteHexes: paletteHexes,
            HeadingFont: theme.HeadingFont,
            BodyFont: theme.BodyFont,
            TypographyMood: existing?.TypographyMood ?? `${theme.HeadingFont} / ${theme.BodyFont}`,
            ...(neverInvent.length > 0 ? { NeverInvent: neverInvent } : {}),
            ...(prohibitedMotifs.length > 0 ? { ProhibitedVisualMotifs: prohibitedMotifs } : {}),
        },
        StylePrompt: stylePrompt,
        ProhibitedSubjects: [...prohibitedSubjects, ...syntheticPeopleGuard],
    };
}

/**
 * Enriches an image generation or edit prompt with Brand Kit palette hexes, typography mood,
 * style preset direction, logo placement rules, and negative/prohibited-motif guardrails.
 *
 * Writes prohibited subjects, `AllowSyntheticPeople = false` guards, and `NegativePrompt` items
 * into BOTH `EffectiveNegativePrompt` AND the positive `EnrichedPrompt` text so providers that
 * ignore `negativePrompt` (such as OpenAI and FLUX during failover) still receive every guardrail.
 */
export function EnrichImagePromptWithBrandKit(
    basePrompt: string,
    brief: ImageCreativeBrief,
    policy: MediaBrandKitPolicyResult,
    extraNegativePrompt?: string,
): BrandEnrichedImagePromptResult {
    const { Constraints, StylePrompt, ProhibitedSubjects } = readCandidateBrandConstraints(
        policy,
        brief.BrandConstraints,
    );

    const sections: string[] = [basePrompt.trim()];
    if (brief.StylePreset && brief.StylePreset !== 'custom') {
        sections.push(`Visual style preset: ${brief.StylePreset}.`);
    }
    if (brief.Audience?.trim()) {
        sections.push(`Target audience: ${brief.Audience.trim()}.`);
    }
    if (StylePrompt) {
        sections.push(`Brand style direction: ${StylePrompt}.`);
    }
    if (Constraints.PaletteHexes && Constraints.PaletteHexes.length > 0) {
        sections.push(`Brand palette colors: ${Constraints.PaletteHexes.join(', ')}.`);
    }
    if (Constraints.HeadingFont || Constraints.TypographyMood) {
        const typo = [Constraints.TypographyMood, Constraints.HeadingFont, Constraints.BodyFont]
            .filter(Boolean)
            .join(' | ');
        sections.push(`Typography direction: ${typo}.`);
    }
    if (Constraints.LogoPlacementRules?.trim()) {
        sections.push(`Logo placement: ${Constraints.LogoPlacementRules.trim()}.`);
    }
    if (Constraints.NeverInvent && Constraints.NeverInvent.length > 0) {
        sections.push(`Never fabricate or invent: ${Constraints.NeverInvent.join(', ')}.`);
    }

    const negativeParts = [
        brief.NegativePrompt?.trim(),
        extraNegativePrompt?.trim(),
        ...(Constraints.ProhibitedVisualMotifs ?? []),
        ...ProhibitedSubjects,
    ].filter((item): item is string => Boolean(item && item.length > 0));
    const effectiveNegative = negativeParts.length > 0 ? Array.from(new Set(negativeParts)).join(', ') : undefined;

    if (effectiveNegative) {
        sections.push(`Strictly avoid and exclude: ${effectiveNegative}.`);
    }

    return {
        EnrichedPrompt: sections.join('\n'),
        ...(effectiveNegative ? { EffectiveNegativePrompt: effectiveNegative } : {}),
        AppliedBrandConstraints: Constraints,
    };
}

/**
 * Inspects image magic bytes (falling back to `reportedFormat` only when bytes are empty or
 * ambiguous) to detect the true binary image format (`png`, `jpeg`, `webp`, `gif`, `svg`, or `unknown`).
 */
export function DetectImageFormatFromBytes(
    bytes: Buffer | undefined,
    reportedFormat?: string,
): DetectedImageFormat {
    if (bytes && bytes.length > 0) {
        if (
            bytes.length >= 8 &&
            bytes[0] === 0x89 &&
            bytes[1] === 0x50 &&
            bytes[2] === 0x4e &&
            bytes[3] === 0x47 &&
            bytes[4] === 0x0d &&
            bytes[5] === 0x0a &&
            bytes[6] === 0x1a &&
            bytes[7] === 0x0a
        ) {
            return 'png';
        }
        if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
            return 'jpeg';
        }
        if (
            bytes.length >= 12 &&
            bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
            bytes.subarray(8, 12).toString('ascii') === 'WEBP'
        ) {
            return 'webp';
        }
        if (bytes.length >= 6) {
            const gifMagic = bytes.subarray(0, 6).toString('ascii');
            if (gifMagic === 'GIF87a' || gifMagic === 'GIF89a') {
                return 'gif';
            }
        }
        const headText = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8').trimStart();
        if (
            /^<svg\b/i.test(headText) ||
            ((headText.startsWith('<?xml') || headText.startsWith('<!--')) && /<svg\b/i.test(headText))
        ) {
            return 'svg';
        }
        return 'unknown';
    }

    const lower = (reportedFormat ?? '').trim().toLowerCase();
    if (lower === 'png') return 'png';
    if (lower === 'webp') return 'webp';
    if (lower === 'svg' || lower === 'svg+xml') return 'svg';
    if (lower === 'jpeg' || lower === 'jpg') return 'jpeg';
    if (lower === 'gif') return 'gif';
    return 'unknown';
}

function parsePngDimensions(bytes: Buffer): { Width: number; Height: number } | null {
    if (bytes.length < 24 || bytes.subarray(12, 16).toString('ascii') !== 'IHDR') {
        return null;
    }
    const w = bytes.readUInt32BE(16);
    const h = bytes.readUInt32BE(20);
    return w > 0 && h > 0 ? { Width: w, Height: h } : null;
}

function parseWebpDimensions(bytes: Buffer): { Width: number; Height: number } | null {
    if (bytes.length < 24) {
        return null;
    }
    const chunkTag = bytes.subarray(12, 16).toString('ascii');
    if (chunkTag === 'VP8X' && bytes.length >= 30) {
        const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
        const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
        return w > 0 && h > 0 ? { Width: w, Height: h } : null;
    }
    if (chunkTag === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
        const bits = bytes.readUInt32LE(21);
        const w = (bits & 0x3fff) + 1;
        const h = ((bits >> 14) & 0x3fff) + 1;
        return w > 0 && h > 0 ? { Width: w, Height: h } : null;
    }
    if (
        chunkTag === 'VP8 ' &&
        bytes.length >= 30 &&
        bytes[23] === 0x9d &&
        bytes[24] === 0x01 &&
        bytes[25] === 0x2a
    ) {
        const w = bytes.readUInt16LE(26) & 0x3fff;
        const h = bytes.readUInt16LE(28) & 0x3fff;
        return w > 0 && h > 0 ? { Width: w, Height: h } : null;
    }
    return null;
}

function parseJpegDimensions(bytes: Buffer): { Width: number; Height: number } | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        return null;
    }
    let offset = 2;
    while (offset + 1 < bytes.length) {
        while (offset < bytes.length && bytes[offset] !== 0xff) {
            offset++;
        }
        while (offset < bytes.length && bytes[offset] === 0xff) {
            offset++;
        }
        if (offset >= bytes.length) {
            break;
        }
        const marker = bytes[offset];
        offset++;

        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
        }
        if (offset + 2 > bytes.length) {
            break;
        }
        const segmentLength = bytes.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > bytes.length) {
            break;
        }

        const isSofMarker =
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf);
        if (isSofMarker && offset + 7 <= bytes.length) {
            const h = bytes.readUInt16BE(offset + 3);
            const w = bytes.readUInt16BE(offset + 5);
            return w > 0 && h > 0 ? { Width: w, Height: h } : null;
        }
        offset += segmentLength;
    }
    return null;
}

function parseGifDimensions(bytes: Buffer): { Width: number; Height: number } | null {
    if (bytes.length < 10) {
        return null;
    }
    const w = bytes.readUInt16LE(6);
    const h = bytes.readUInt16LE(8);
    return w > 0 && h > 0 ? { Width: w, Height: h } : null;
}

function parseSvgDimensions(bytes: Buffer): { Width: number; Height: number } | null {
    const head = bytes.subarray(0, Math.min(bytes.length, 2048)).toString('utf8');
    const vbMatch = /viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(head);
    if (vbMatch) {
        const w = Math.round(Number(vbMatch[1]));
        const h = Math.round(Number(vbMatch[2]));
        if (w > 0 && h > 0) {
            return { Width: w, Height: h };
        }
    }
    const svgOpenTag = /<svg\b[^>]*>/i.exec(head)?.[0] ?? '';
    const wMatch = /\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(svgOpenTag);
    const hMatch = /\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(svgOpenTag);
    if (wMatch && hMatch) {
        const w = Math.round(Number(wMatch[1]));
        const h = Math.round(Number(hMatch[1]));
        if (w > 0 && h > 0) {
            return { Width: w, Height: h };
        }
    }
    return null;
}

/**
 * Parses pixel dimensions directly from image binary headers (PNG IHDR, WebP VP8/VP8L/VP8X,
 * JPEG SOF, GIF logical screen descriptor, or SVG `viewBox`/dimensions).
 */
export function ParseImageDimensionsFromBytes(
    bytes: Buffer,
    format?: DetectedImageFormat,
): { Width: number; Height: number } | null {
    const detected = format ?? DetectImageFormatFromBytes(bytes);
    switch (detected) {
        case 'png':
            return parsePngDimensions(bytes);
        case 'webp':
            return parseWebpDimensions(bytes);
        case 'jpeg':
            return parseJpegDimensions(bytes);
        case 'gif':
            return parseGifDimensions(bytes);
        case 'svg':
            return parseSvgDimensions(bytes);
        default:
            return null;
    }
}

/**
 * Detects pixel dimensions (`Width`, `Height`) from actual image bytes (PNG IHDR, WebP
 * VP8/VP8L/VP8X, JPEG SOF, GIF, or SVG attributes), falling back to driver metadata and finally
 * aspect-ratio defaults.
 */
export function DetectImageDimensions(
    bytes: Buffer,
    format: ImageOutputFormat | DetectedImageFormat,
    aspectRatio: ImageAspectRatio,
    reportedWidth?: number,
    reportedHeight?: number,
): { Width: number; Height: number } {
    const actualFormat = DetectImageFormatFromBytes(bytes, format);
    const fromBytes = ParseImageDimensionsFromBytes(bytes, actualFormat);
    if (fromBytes) {
        return fromBytes;
    }

    if (
        typeof reportedWidth === 'number' &&
        Number.isFinite(reportedWidth) &&
        reportedWidth > 0 &&
        typeof reportedHeight === 'number' &&
        Number.isFinite(reportedHeight) &&
        reportedHeight > 0
    ) {
        return { Width: Math.round(reportedWidth), Height: Math.round(reportedHeight) };
    }

    return DEFAULT_FALLBACK_DIMENSIONS[aspectRatio] ?? DEFAULT_FALLBACK_DIMENSIONS['16:9'];
}

function resolveExecutablePath(envVar: string, candidates: readonly string[], fallbackName: string): string {
    const fromEnv = process.env[envVar]?.trim();
    if (fromEnv && existsSync(fromEnv)) {
        return fromEnv;
    }
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return fallbackName;
}

function execBinaryWithPipe(
    binary: string,
    args: readonly string[],
    inputBytes: Buffer,
    signal?: AbortSignal,
): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error(`${binary} aborted before start`));
            return;
        }
        const child = spawn(binary, [...args], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;

        const finish = (err: Error | null, output?: Buffer): void => {
            if (settled) {
                return;
            }
            settled = true;
            if (signal) {
                signal.removeEventListener('abort', onAbort);
            }
            if (err) {
                reject(err);
            } else {
                resolve(output ?? Buffer.alloc(0));
            }
        };

        const onAbort = (): void => {
            try {
                child.kill('SIGKILL');
            } catch {
                // ignore kill races
            }
            finish(new Error(`${binary} aborted`));
        };
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout.on('data', (chunk: Buffer) => {
            stdoutBytes += chunk.length;
            if (stdoutBytes > TRANSCODE_MAX_BUFFER_BYTES) {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // ignore kill races
                }
                finish(new Error(`${binary} output exceeded ${TRANSCODE_MAX_BUFFER_BYTES} bytes`));
                return;
            }
            stdoutChunks.push(chunk);
        });

        child.stderr.on('data', (chunk: Buffer) => {
            if (stderrBytes < 65536) {
                stderrBytes += chunk.length;
                stderrChunks.push(chunk);
            }
        });

        child.on('error', (error) => {
            finish(new Error(`${binary} failed: ${error.message}`));
        });

        child.on('close', (code, closeSignal) => {
            if (code !== 0) {
                const tail = Buffer.concat(stderrChunks).toString('utf8').trim();
                const detail = closeSignal ? `signal ${closeSignal}` : `exit code ${String(code)}`;
                finish(new Error(`${binary} failed (${detail})${tail ? `: ${tail.slice(-300)}` : ''}`));
                return;
            }
            finish(null, Buffer.concat(stdoutChunks));
        });

        child.stdin.on('error', () => {
            // Child exited before consuming full stdin; exit status is handled by close/error listeners.
        });
        child.stdin.end(inputBytes);
    });
}

async function transcodeRasterWithCli(
    bytes: Buffer,
    sourceFormat: DetectedImageFormat,
    targetFormat: 'png' | 'webp',
    signal?: AbortSignal,
): Promise<Buffer> {
    const ffmpegBin = resolveExecutablePath(
        'FFMPEG_PATH',
        ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'],
        'ffmpeg',
    );

    if (targetFormat === 'png') {
        return execBinaryWithPipe(
            ffmpegBin,
            ['-hide_banner', '-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
            bytes,
            signal,
        );
    }

    const cwebpBin = resolveExecutablePath(
        'CWEBP_PATH',
        ['/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp', '/usr/bin/cwebp'],
        'cwebp',
    );
    let cwebpErr: unknown;
    try {
        const cwebpInput =
            sourceFormat === 'gif'
                ? await execBinaryWithPipe(
                      ffmpegBin,
                      ['-hide_banner', '-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
                      bytes,
                      signal,
                  )
                : bytes;
        return await execBinaryWithPipe(
            cwebpBin,
            ['-quiet', '-q', String(DEFAULT_WEBP_QUALITY), '-o', '-', '--', '-'],
            cwebpInput,
            signal,
        );
    } catch (err) {
        cwebpErr = err;
    }

    try {
        return await execBinaryWithPipe(
            ffmpegBin,
            [
                '-hide_banner',
                '-v',
                'error',
                '-i',
                'pipe:0',
                '-frames:v',
                '1',
                '-c:v',
                'libwebp',
                '-quality',
                String(DEFAULT_WEBP_QUALITY),
                '-f',
                'image2pipe',
                'pipe:1',
            ],
            bytes,
            signal,
        );
    } catch (ffmpegErr) {
        const cwebpMsg = cwebpErr instanceof Error ? cwebpErr.message : String(cwebpErr);
        const ffmpegMsg = ffmpegErr instanceof Error ? ffmpegErr.message : String(ffmpegErr);
        throw new Error(
            `Unable to transcode "${sourceFormat}" image to requested "webp" format (cwebp: ${cwebpMsg}; ffmpeg: ${ffmpegMsg}).`,
        );
    }
}

async function normalizeImageBytesToRequestedFormat(
    bytes: Buffer,
    reportedFormat: string | undefined,
    requestedFormat: ImageOutputFormat,
    customTranscoder?: ImageTranscoderFn,
    signal?: AbortSignal,
): Promise<{ Bytes: Buffer; Format: ImageOutputFormat }> {
    const detected = DetectImageFormatFromBytes(bytes, reportedFormat);
    if (detected === 'unknown') {
        throw new Error(
            `Generated image payload has unrecognized binary magic bytes and cannot satisfy requested OutputFormat "${requestedFormat}".`,
        );
    }
    if (detected === requestedFormat) {
        return { Bytes: bytes, Format: requestedFormat };
    }
    if (requestedFormat === 'svg') {
        throw new Error(
            `Requested OutputFormat "svg" cannot be fulfilled: image provider returned raster "${detected}" bytes and raster-to-SVG vectorization is not supported.`,
        );
    }
    if (detected === 'svg' && !customTranscoder) {
        throw new Error(
            `Provider returned vector "svg" output which cannot be rasterized to requested OutputFormat "${requestedFormat}" without an explicit rasterizer.`,
        );
    }

    const transcoder = customTranscoder ?? transcodeRasterWithCli;
    const transcoded = await transcoder(bytes, detected, requestedFormat, signal);
    const verified = DetectImageFormatFromBytes(transcoded);
    if (verified !== requestedFormat) {
        throw new Error(
            `Image transcoding from "${detected}" to "${requestedFormat}" produced invalid "${verified}" output bytes.`,
        );
    }
    return { Bytes: transcoded, Format: requestedFormat };
}

function normalizePersistedFormat(
    requested: ImageOutputFormat,
    storedFormat?: string,
): ImageOutputFormat {
    const lower = (storedFormat ?? '').trim().toLowerCase();
    if (lower === 'webp') return 'webp';
    if (lower === 'svg' || lower === 'svg+xml') return 'svg';
    if (lower === 'png') return 'png';
    return requested;
}

async function extractImageBuffer(
    image: GeneratedImage,
    cancellationToken?: AbortSignal,
): Promise<Buffer> {
    if (Buffer.isBuffer(image.data) && image.data.length > 0) {
        return image.data;
    }
    if (typeof image.base64 === 'string' && image.base64.trim().length > 0) {
        return Buffer.from(image.base64.trim(), 'base64');
    }
    if (typeof image.url === 'string' && image.url.trim().length > 0) {
        const res = await fetch(image.url.trim(), {
            ...(cancellationToken ? { signal: cancellationToken } : {}),
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch generated image URL (${res.status} ${res.statusText}).`);
        }
        return Buffer.from(await res.arrayBuffer());
    }
    throw new Error('Image generator returned an empty image payload.');
}

function resolvePinnedBrandKitRefs(
    request: ImageProductionRequest,
    specCopy: ImageMediaProjectSpec,
): { PinnedBrandKitID: string | null; PinnedBrandKitVersionID?: string } {
    const pinnedBrandKitId =
        request.BrandKitID !== undefined
            ? (request.BrandKitID?.trim() || null)
            : (specCopy.BrandKitID?.trim() || specCopy.Image.CreativeBrief.BrandKitID?.trim() || null);

    let pinnedBrandKitVersionId: string | undefined;
    if (request.BrandKitVersionID !== undefined) {
        pinnedBrandKitVersionId = request.BrandKitVersionID?.trim() || undefined;
    } else if (
        request.BrandKitID !== undefined &&
        specCopy.BrandKitID?.trim() &&
        (!pinnedBrandKitId || !UUIDsEqual(pinnedBrandKitId, specCopy.BrandKitID))
    ) {
        // Explicit switch to a different (or cleared) Brand Kit must not carry over a stale version pin.
        pinnedBrandKitVersionId = undefined;
    } else {
        pinnedBrandKitVersionId = specCopy.BrandKitVersionID?.trim() || undefined;
    }

    return {
        PinnedBrandKitID: pinnedBrandKitId,
        PinnedBrandKitVersionID: pinnedBrandKitVersionId,
    };
}

/**
 * Frontier Image Production engine managing Brand Kit policy resolution, `AIImageGenerationRunner`
 * failover/cost-tracked execution, direct `MJ: Files` storage uploads (zero base64 in SQL or spec),
 * idempotent `MJ: Artifact Renditions` persistence, sidecar links, and collaborative spec updates.
 */
export class ImageProductionEngine extends BaseSingleton<ImageProductionEngine> {
    protected constructor() {
        super();
    }

    public static get Instance(): ImageProductionEngine {
        return super.getInstance<ImageProductionEngine>();
    }

    /**
     * Generates or edits one or more image variants for an `ImageMediaProjectSpec`, enforcing
     * Brand Kit policy before any spend and persisting outputs to `MJ: Files` + `MJ: Artifact Renditions`.
     * Never throws unhandled stage errors; returns structured failures preserving `PromptRunID`,
     * cost, and any already-persisted variants.
     */
    public async GenerateOrEdit(request: ImageProductionRequest): Promise<ImageProductionResult> {
        const specCopy = structuredClone(request.Spec);
        if (!request.ContextUser?.ID) {
            return this.buildFailure(specCopy, 'Authenticated ContextUser is required for Image Production.');
        }
        if (request.CancellationToken?.aborted) {
            return { ...this.buildFailure(specCopy, 'Image production was cancelled before starting.'), Cancelled: true };
        }
        const trimmedPrompt = (request.Prompt ?? '').trim();
        if (!trimmedPrompt) {
            return this.buildFailure(specCopy, 'Image prompt text is required.');
        }
        const requestedFormat = specCopy.Image.CreativeBrief.OutputFormat;
        if (requestedFormat !== 'png' && requestedFormat !== 'webp') {
            return this.buildFailure(
                specCopy,
                `Unsupported Image OutputFormat "${String(requestedFormat)}": AI image generation providers support raster "png" and "webp" outputs only.`,
            );
        }

        const provider = request.Provider ?? Metadata.Provider;
        const editMode: ImageEditMode = request.EditMode ?? 'generate';
        const variantCount = Math.max(1, Math.min(Math.floor(request.VariantCount ?? 1), MAX_IMAGE_VARIANTS_PER_TURN));

        // 1. Resolve Brand Kit Policy BEFORE any paid call (Blueprint D4, fail-closed on load/version errors)
        const { PinnedBrandKitID, PinnedBrandKitVersionID } = resolvePinnedBrandKitRefs(request, specCopy);
        const brandKitSwitched =
            request.BrandKitID !== undefined &&
            Boolean(specCopy.BrandKitID?.trim()) &&
            (!PinnedBrandKitID || !UUIDsEqual(PinnedBrandKitID, specCopy.BrandKitID));
        if (brandKitSwitched) {
            delete specCopy.Image.CreativeBrief.BrandConstraints;
        }
        const brandKitLoad = await this.loadActiveBrandKitCandidates(
            request,
            PinnedBrandKitID,
            PinnedBrandKitVersionID,
            provider,
        );
        if (!brandKitLoad.Success || !brandKitLoad.Candidates) {
            return this.buildFailure(specCopy, brandKitLoad.ErrorMessage ?? 'Failed loading Brand Kits.');
        }

        const effectivePinnedKitId = brandKitLoad.ResolvedPinnedKitID ?? PinnedBrandKitID;
        const policy = ResolveMediaBrandKitPolicy(brandKitLoad.Candidates, effectivePinnedKitId);

        if (policy.Mode === 'selection-required') {
            return {
                Success: false,
                BrandKitSelectionRequired: true,
                BrandKitCandidates: policy.Candidates.map((c) => ({
                    ID: c.BrandKit.ID,
                    Name: c.BrandKit.Name ?? c.BrandKit.ID,
                })),
                BrandKitPolicy: policy,
                ErrorMessage: policy.Notice,
                Spec: specCopy,
                Variants: [],
                CacheHits: 0,
            };
        }

        if (policy.Mode === 'pinned' || policy.Mode === 'auto-applied') {
            const resolvedKit = policy.BrandKit as MediaBrandKitCandidate & Partial<ResolvedBrandKit>;
            if (resolvedKit.GenerationPolicy?.AllowGeneratedImages === false) {
                return {
                    ...this.buildFailure(
                        specCopy,
                        `Brand Kit "${policy.BrandKit.BrandKit.Name ?? policy.BrandKit.BrandKit.ID}" disallows AI-generated images (AllowGeneratedImages = false).`,
                    ),
                    BrandKitPolicy: policy,
                };
            }
        }

        const enriched = EnrichImagePromptWithBrandKit(trimmedPrompt, specCopy.Image.CreativeBrief, policy);
        const resolvedBrandKitId =
            policy.Mode === 'pinned' || policy.Mode === 'auto-applied' ? policy.BrandKit.BrandKit.ID : undefined;
        const resolvedBrandKitVersionId =
            policy.Mode === 'pinned' || policy.Mode === 'auto-applied'
                ? ((policy.Mode === 'pinned' ? PinnedBrandKitVersionID : undefined) ??
                  (policy.BrandKit as Partial<ResolvedBrandKit>).BrandKitVersion?.ID)
                : undefined;

        // 2. Load edit source/mask bytes before digest computation so InputDigest covers real bytes
        let effectiveSourceImage: Buffer | undefined;
        let effectiveMaskImage: Buffer | undefined;
        try {
            if (editMode !== 'generate') {
                effectiveSourceImage = await this.loadEditSourceImage(request, specCopy, provider);
            } else if (request.SourceImage && request.SourceImage.length > 0) {
                effectiveSourceImage = request.SourceImage;
            }
            effectiveMaskImage = await this.loadEditMaskImage(request, provider);
        } catch (err) {
            return {
                ...this.buildFailure(
                    specCopy,
                    err instanceof Error ? err.message : String(err),
                ),
                Cancelled: Boolean(request.CancellationToken?.aborted),
                BrandKitPolicy: policy,
            };
        }

        const aspectRatio = specCopy.Image.CreativeBrief.AspectRatio;
        const sourceImageHash = effectiveSourceImage ? hashBufferSha256(effectiveSourceImage) : undefined;
        const maskImageHash = effectiveMaskImage ? hashBufferSha256(effectiveMaskImage) : undefined;
        const referenceImageHashes = hashReferenceInputs(request.ReferenceImages);

        // 3. Compute deterministic RecipeKeys + InputDigests and check idempotent rendition cache
        const slotSpecs = Array.from({ length: variantCount }, (_v, index) => {
            const recipeKey = BuildImageRecipeKey(aspectRatio, requestedFormat, editMode, index);
            const inputDigest = ComputeImageRenditionInputDigest({
                Prompt: enriched.EnrichedPrompt,
                NegativePrompt: enriched.EffectiveNegativePrompt,
                StylePreset: specCopy.Image.CreativeBrief.StylePreset,
                AspectRatio: aspectRatio,
                OutputFormat: requestedFormat,
                EditMode: editMode,
                SourceVariantID: request.SourceVariantID,
                SourceImageHash: sourceImageHash,
                MaskFileID: request.MaskFileID,
                MaskImageHash: maskImageHash,
                ReferenceImageHashes: referenceImageHashes,
                BrandKitID: resolvedBrandKitId,
                BrandKitVersionID: resolvedBrandKitVersionId,
                PromptID: request.PromptID,
                ModelID: request.ModelID,
                Seed: request.Seed,
                VariantIndex: index,
            });
            return { Index: index, RecipeKey: recipeKey, InputDigest: inputDigest };
        });

        const cachedBySlotIndex = new Map<number, ExistingRenditionProjection & { FileID: string }>();
        if (request.SourceArtifactVersionID && !request.ForceRegenerate) {
            try {
                const lookedUp = await this.lookupCachedRenditionSlots({
                    versionId: request.SourceArtifactVersionID,
                    slotSpecs,
                    contextUser: request.ContextUser,
                    provider,
                });
                for (const [idx, row] of lookedUp.entries()) {
                    cachedBySlotIndex.set(idx, row);
                }
            } catch (err) {
                return {
                    ...this.buildFailure(
                        specCopy,
                        `Failed checking cached image renditions: ${err instanceof Error ? err.message : String(err)}`,
                    ),
                    Cancelled: Boolean(request.CancellationToken?.aborted),
                    BrandKitPolicy: policy,
                };
            }
        }

        const missingSlots = slotSpecs.filter((slot) => !cachedBySlotIndex.has(slot.Index));
        if (missingSlots.length === 0) {
            return this.buildAllCachedResult({
                request,
                specCopy,
                slotSpecs,
                cachedBySlotIndex,
                policy,
                resolvedBrandKitId,
                resolvedBrandKitVersionId,
                editMode,
            });
        }

        // H5: Evaluate data restrictions and existing artifact audience BEFORE paid image generation.
        const preSpendRestriction = await this.resolveEffectiveDataRestriction(request, specCopy, [], provider);
        const preSpendSystemUser = await WellKnownUserSource.Instance?.GetSystemUser?.(provider).catch(() => null);
        if (preSpendRestriction.ContainsRestrictedData && request.SourceArtifactVersionID && (provider.ProviderType === 'Database' || preSpendSystemUser)) {
            const audienceCheck = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
                provider,
                request.SourceArtifactVersionID,
                null,
                preSpendRestriction.DataPolicyJSON ?? null,
                request.ContextUser,
            );
            if (!audienceCheck.Allowed) {
                return {
                    ...this.buildFailure(
                        specCopy,
                        audienceCheck.Reason || 'Restricted-data audience guard refused image generation before spending.',
                    ),
                    BrandKitPolicy: policy,
                };
            }
        }

        // 4. Execute frontier image generation or edit ONLY for missing slots via AIImageGenerationRunner
        if (request.CancellationToken?.aborted) {
            return {
                ...this.buildFailure(specCopy, 'Image production was cancelled before calling image runner.'),
                Cancelled: true,
                BrandKitPolicy: policy,
            };
        }
        const startedAt = new Date();
        let runResult: AIImageRunResult;
        try {
            runResult = await this.invokeImageRunner({
                request,
                specCopy,
                editMode,
                variantCount: missingSlots.length,
                enriched,
                sourceImage: effectiveSourceImage,
                maskImage: effectiveMaskImage,
                provider,
            });
        } catch (err) {
            return {
                ...this.buildFailure(
                    specCopy,
                    `Image runner invocation failed: ${err instanceof Error ? err.message : String(err)}`,
                ),
                Cancelled: Boolean(request.CancellationToken?.aborted),
                BrandKitPolicy: policy,
            };
        }

        if (!runResult.Success || !runResult.ImageResult?.images?.length) {
            const isCancelled = Boolean(
                request.CancellationToken?.aborted ||
                runResult.ImageResult?.errorInfo?.errorType === 'Cancelled',
            );
            return {
                ...this.buildFailure(
                    specCopy,
                    runResult.ErrorMessage ?? 'Image generation returned no images.',
                ),
                Cancelled: isCancelled,
                BrandKitPolicy: policy,
                PromptRunID: runResult.PromptRunID,
                ModelID: runResult.ModelID,
                ModelName: runResult.ModelName,
                DriverClass: runResult.DriverClass,
            };
        }

        // 5. Upload bytes directly to MJ: Files, upsert idempotent MJ: Artifact Renditions, link sidecars
        const actualCost = await this.resolvePromptRunCost(
            runResult.PromptRunID,
            runResult.ImageResult.usage?.cost,
            request.ContextUser,
            provider,
        );
        const completedAt = new Date();
        const nowIso = completedAt.toISOString();
        const iterationId = `iter-${randomUUID()}`;
        const reusedBySlotIndex = new Map<number, ProducedImageVariantSummary>();
        for (const slot of slotSpecs) {
            const cachedRow = cachedBySlotIndex.get(slot.Index);
            if (cachedRow) {
                reusedBySlotIndex.set(
                    slot.Index,
                    this.buildCachedVariantSummary(slot, cachedRow, specCopy, iterationId, nowIso),
                );
            }
        }
        const freshBySlotIndex = new Map<number, ProducedImageVariantSummary>();

        const collectOrderedVariants = (): ProducedImageVariantSummary[] => {
            const ordered: ProducedImageVariantSummary[] = [];
            for (const slot of slotSpecs) {
                const summary = reusedBySlotIndex.get(slot.Index) ?? freshBySlotIndex.get(slot.Index);
                if (summary) {
                    ordered.push(summary);
                }
            }
            return ordered;
        };

        const buildPostRunFailure = (message: string): ImageProductionResult => {
            const hasFreshPersisted = freshBySlotIndex.size > 0;
            const persistedVariants = hasFreshPersisted ? collectOrderedVariants() : [];
            const partialIteration = hasFreshPersisted
                ? this.appendIterationAndVariants(specCopy, {
                      IterationID: iterationId,
                      ParentIterationID: request.ParentIterationID ?? null,
                      Prompt: trimmedPrompt,
                      RevisedPrompt: runResult.ImageResult?.revisedPrompt,
                      EditMode: editMode,
                      SourceVariantID: request.SourceVariantID,
                      MaskFileID: request.MaskFileID,
                      ModelName: runResult.ModelName,
                      RequestedModelName: request.RequestedModelName,
                      CreatedAt: nowIso,
                      BrandKitID: resolvedBrandKitId,
                      BrandKitVersionID: resolvedBrandKitVersionId,
                      ProducedVariants: persistedVariants,
                  })
                : undefined;
            return {
                Success: false,
                ErrorMessage: message,
                ...(request.CancellationToken?.aborted ? { Cancelled: true } : {}),
                BrandKitPolicy: policy,
                ...(policy.Mode === 'neutral-fallback' ? { BrandKitNotice: policy.Notice } : {}),
                Spec: specCopy,
                ...(partialIteration ? { Iteration: partialIteration } : {}),
                Variants: persistedVariants,
                PromptRunID: runResult.PromptRunID,
                ModelID: runResult.ModelID,
                ModelName: runResult.ModelName,
                DriverClass: runResult.DriverClass,
                ActualCost: actualCost,
                CacheHits: hasFreshPersisted ? reusedBySlotIndex.size : 0,
            };
        };

        let sidecarFileIds: string[];
        try {
            sidecarFileIds = await this.prepareSidecarFileIds(request, provider);
        } catch (err) {
            return buildPostRunFailure(
                `Failed preparing sidecar files: ${err instanceof Error ? err.message : String(err)}`,
            );
        }

        const dataRestriction = await this.resolveEffectiveDataRestriction(request, specCopy, sidecarFileIds, provider);

        const images = runResult.ImageResult.images.slice(0, missingSlots.length);
        for (let i = 0; i < images.length; i++) {
            if (request.CancellationToken?.aborted) {
                return buildPostRunFailure(`Image production was cancelled while persisting variant ${i + 1} of ${images.length}.`);
            }
            const generated = images[i];
            const slot = missingSlots[i];
            try {
                const rawBytes = await extractImageBuffer(generated, request.CancellationToken);
                const normalized = await normalizeImageBytesToRequestedFormat(
                    rawBytes,
                    generated.format,
                    requestedFormat,
                    request.ImageTranscoder,
                    request.CancellationToken,
                );
                const bytes = normalized.Bytes;
                const actualFormat = normalized.Format;
                const mimeType = FORMAT_TO_MIME[actualFormat];
                const dims = DetectImageDimensions(bytes, actualFormat, aspectRatio, generated.width, generated.height);
                const variantId = `var-${randomUUID()}`;

                const fileId = await StoreFile({
                    Content: bytes,
                    FileName: `${slot.RecipeKey}-${variantId.slice(0, 12)}.${actualFormat}`,
                    MimeType: mimeType,
                    Description: `AI-generated ${actualFormat.toUpperCase()} image variant (${runResult.ModelName ?? runResult.ModelID ?? 'model'}); PromptRun ${runResult.PromptRunID ?? 'none'}`,
                    ContextUser: request.ContextUser,
                    StorageAccountID: request.StorageAccountID,
                    DeferArtifactLink: true,
                    AgentRunID: request.AgentRunID,
                    Provider: provider,
                });
                if (!fileId) {
                    return buildPostRunFailure(
                        'No active MJ File Storage account resolved. Image bytes are never stored as base64 in SQL or MediaProjectSpec.',
                    );
                }

                let renditionId: string | undefined;
                let finalFileId = fileId;
                let finalStatus: MJArtifactRenditionEntity['Status'] = 'Ready';
                let finalFormat: ImageOutputFormat = actualFormat;
                let finalWidth = dims.Width;
                let finalHeight = dims.Height;
                let finalSizeBytes = bytes.byteLength;
                let preservedPublished = false;

                if (request.SourceArtifactVersionID) {
                    let upserted: UpsertImageRenditionOutcome;
                    try {
                        upserted = await this.upsertImageRendition({
                        SourceArtifactVersionID: request.SourceArtifactVersionID,
                        RecipeKey: slot.RecipeKey,
                        InputDigest: slot.InputDigest,
                        FileID: fileId,
                        Format: actualFormat,
                        Width: dims.Width,
                        Height: dims.Height,
                        SizeBytes: bytes.byteLength,
                        ContextUser: request.ContextUser,
                        Provider: provider,
                        ActualCost: actualCost !== undefined ? actualCost / images.length : undefined,
                        ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                        DataPolicyJSON: dataRestriction.DataPolicyJSON,
                        EvidenceJSON: JSON.stringify({
                            PromptRunID: runResult.PromptRunID ?? null,
                            ModelID: runResult.ModelID ?? null,
                            ModelName: runResult.ModelName ?? null,
                            DriverClass: runResult.DriverClass ?? null,
                            IterationID: iterationId,
                            VariantID: variantId,
                            RevisedPrompt: runResult.ImageResult.revisedPrompt ?? null,
                            SidecarFileIDs: sidecarFileIds,
                            DataRestriction: {
                                Status: dataRestriction.Status,
                                ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                                Reasons: dataRestriction.Reasons,
                            },
                        }),
                        StartedAt: startedAt,
                        CompletedAt: completedAt,
                    });
                    } catch (renditionErr) {
                        await DeleteOrphanedStoredFile(fileId, provider, request.ContextUser);
                        throw renditionErr;
                    }
                    renditionId = upserted.RenditionID;
                    finalFileId = upserted.FileID;
                    finalStatus = upserted.Status;
                    finalFormat = upserted.Format;
                    finalWidth = upserted.Width;
                    finalHeight = upserted.Height;
                    finalSizeBytes = upserted.SizeBytes;
                    preservedPublished = upserted.PreservedPublished;

                    const linkSysUser = await WellKnownUserSource.Instance?.GetSystemUser?.(provider).catch(() => null);
                    const linkActor = linkSysUser ?? request.ContextUser;
                    if (!preservedPublished) {
                        for (const sidecarFileId of sidecarFileIds) {
                            await LinkFileToEntityRecord({
                                FileID: sidecarFileId,
                                EntityName: 'MJ: Artifact Renditions',
                                RecordID: renditionId,
                                ContextUser: linkActor,
                                ActingUser: request.ContextUser,
                                Provider: provider,
                            });
                        }
                        if (request.ArtifactID && IsValidUUID(request.ArtifactID)) {
                            await LinkFileToEntityRecord({
                                FileID: finalFileId,
                                EntityName: 'MJ: Artifacts',
                                RecordID: request.ArtifactID,
                                ContextUser: linkActor,
                                ActingUser: request.ContextUser,
                                Provider: provider,
                            });
                        }
                    }
                }

                const variantSpec: ImageVariantSpec = {
                    VariantID: variantId,
                    IterationID: iterationId,
                    ...(renditionId ? { RenditionID: renditionId } : {}),
                    FileID: finalFileId,
                    Width: finalWidth,
                    Height: finalHeight,
                    Format: finalFormat,
                    IsSelected: false,
                    IsPublished: finalStatus === 'Published',
                    Label: `Variant ${slot.Index + 1}`,
                    Provenance: {
                        ...(runResult.PromptRunID ? { PromptRunID: runResult.PromptRunID } : {}),
                        ...(runResult.ModelID ? { ModelID: runResult.ModelID } : {}),
                        ...(runResult.ModelName ? { ModelName: runResult.ModelName } : {}),
                        ...(request.Seed !== undefined && editMode === 'generate' ? { Seed: request.Seed } : {}),
                        ...(actualCost !== undefined ? { Cost: actualCost / images.length } : {}),
                    },
                    CreatedAt: nowIso,
                };

                freshBySlotIndex.set(slot.Index, {
                    Variant: variantSpec,
                    RenditionID: renditionId,
                    RenditionStatus: finalStatus,
                    FileID: finalFileId,
                    RecipeKey: slot.RecipeKey,
                    InputDigest: slot.InputDigest,
                    SizeBytes: finalSizeBytes,
                    CacheHit: false,
                    SidecarFileIDs: preservedPublished ? [] : sidecarFileIds,
                });
            } catch (err) {
                return buildPostRunFailure(
                    `Failed persisting generated image variant ${i + 1} of ${images.length}: ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }

        const producedVariants = collectOrderedVariants();

        // 6. Commit Brand Kit metadata, Iteration, Variants, and Rendition refs onto specCopy
        const iteration = this.appendIterationAndVariants(specCopy, {
            IterationID: iterationId,
            ParentIterationID: request.ParentIterationID ?? null,
            Prompt: trimmedPrompt,
            RevisedPrompt: runResult.ImageResult.revisedPrompt,
            EditMode: editMode,
            SourceVariantID: request.SourceVariantID,
            MaskFileID: request.MaskFileID,
            ModelName: runResult.ModelName,
            RequestedModelName: request.RequestedModelName,
            CreatedAt: nowIso,
            BrandKitID: resolvedBrandKitId,
            BrandKitVersionID: resolvedBrandKitVersionId,
            ProducedVariants: producedVariants,
        });

        const validation = ValidateMediaProjectSpec(specCopy);
        if (!validation.Valid) {
            return {
                Success: false,
                ErrorMessage: `Updated ImageMediaProjectSpec failed validation: ${validation.Errors.map((e) => e.Message).join('; ')}`,
                BrandKitPolicy: policy,
                Spec: specCopy,
                Iteration: iteration,
                Variants: producedVariants,
                PromptRunID: runResult.PromptRunID,
                ModelID: runResult.ModelID,
                ModelName: runResult.ModelName,
                DriverClass: runResult.DriverClass,
                ActualCost: actualCost,
                CacheHits: reusedBySlotIndex.size,
            };
        }

        return {
            Success: true,
            BrandKitPolicy: policy,
            ...(policy.Mode === 'neutral-fallback' ? { BrandKitNotice: policy.Notice } : {}),
            Spec: specCopy,
            Iteration: iteration,
            Variants: producedVariants,
            PromptRunID: runResult.PromptRunID,
            ModelID: runResult.ModelID,
            ModelName: runResult.ModelName,
            DriverClass: runResult.DriverClass,
            ActualCost: actualCost,
            CacheHits: reusedBySlotIndex.size,
        };
    }

    private async loadActiveBrandKitCandidates(
        request: ImageProductionRequest,
        pinnedBrandKitId: string | null,
        pinnedBrandKitVersionId: string | undefined,
        provider: IMetadataProvider,
    ): Promise<BrandKitLoadOutcome> {
        if (request.ActiveBrandKits) {
            if (pinnedBrandKitVersionId) {
                const matched = request.ActiveBrandKits.find(
                    (c) =>
                        (pinnedBrandKitId && UUIDsEqual(c.BrandKit.ID, pinnedBrandKitId)) ||
                        UUIDsEqual((c as Partial<ResolvedBrandKit>).BrandKitVersion?.ID ?? '', pinnedBrandKitVersionId),
                );
                const candidateVersionId = (matched as Partial<ResolvedBrandKit> | undefined)?.BrandKitVersion?.ID;
                if (candidateVersionId && !UUIDsEqual(candidateVersionId, pinnedBrandKitVersionId)) {
                    return {
                        Success: false,
                        ErrorMessage: `Pinned Brand Kit version "${pinnedBrandKitVersionId}" does not match supplied Brand Kit version "${candidateVersionId}".`,
                    };
                }
            }
            return { Success: true, Candidates: [...request.ActiveBrandKits] };
        }

        try {
            await BrandKitEngine.Instance.Config(false, request.ContextUser, provider);
            const rawKits = request.CompanyID
                ? BrandKitEngine.Instance.GetKitsForCompany(request.CompanyID)
                : (BrandKitEngine.Instance.BrandKits ?? []).filter(
                      (k) => k?.ID && (k.Status === undefined || k.Status === 'Active'),
                  );

            const resolved: MediaBrandKitCandidate[] = [];
            let pinnedVersionResolved = false;

            for (const kit of rawKits ?? []) {
                if (!kit?.ID) {
                    continue;
                }
                const isPinnedKit = Boolean(pinnedBrandKitId && UUIDsEqual(kit.ID, pinnedBrandKitId));
                const full = await BrandKitEngine.Instance.ResolveBrandKit(
                    isPinnedKit && pinnedBrandKitVersionId
                        ? { brandKitId: kit.ID, brandKitVersionId: pinnedBrandKitVersionId }
                        : { brandKitId: kit.ID },
                );
                if (!full) {
                    const detail =
                        isPinnedKit && pinnedBrandKitVersionId
                            ? `Pinned Brand Kit "${kit.Name ?? kit.ID}" version "${pinnedBrandKitVersionId}" could not be resolved.`
                            : `Active Brand Kit "${kit.Name ?? kit.ID}" (${kit.ID}) could not be resolved.`;
                    return {
                        Success: false,
                        ErrorMessage: `${detail} Aborting before image generation so Brand Kit policy cannot be bypassed.`,
                    };
                }
                if (isPinnedKit && pinnedBrandKitVersionId) {
                    pinnedVersionResolved = true;
                }
                resolved.push(full as unknown as MediaBrandKitCandidate);
            }

            if (pinnedBrandKitVersionId && !pinnedVersionResolved) {
                const pinnedResolved = await BrandKitEngine.Instance.ResolveBrandKit({
                    ...(pinnedBrandKitId ? { brandKitId: pinnedBrandKitId } : {}),
                    brandKitVersionId: pinnedBrandKitVersionId,
                });
                if (!pinnedResolved) {
                    return {
                        Success: false,
                        ErrorMessage: `Pinned Brand Kit version "${pinnedBrandKitVersionId}" could not be resolved. Aborting before image generation.`,
                    };
                }
                const existingIdx = resolved.findIndex((c) => UUIDsEqual(c.BrandKit.ID, pinnedResolved.BrandKit.ID));
                if (existingIdx >= 0) {
                    resolved[existingIdx] = pinnedResolved as unknown as MediaBrandKitCandidate;
                } else {
                    resolved.push(pinnedResolved as unknown as MediaBrandKitCandidate);
                }
                return {
                    Success: true,
                    Candidates: resolved,
                    ResolvedPinnedKitID: pinnedResolved.BrandKit.ID,
                };
            }

            return { Success: true, Candidates: resolved };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`ImageProductionEngine failed loading Brand Kits (failing closed with 0 runner calls): ${msg}`);
            return {
                Success: false,
                ErrorMessage: `Failed loading Brand Kits; aborting before image generation so Brand Kit policy cannot be bypassed: ${msg}`,
            };
        }
    }

    private async invokeImageRunner(params: {
        request: ImageProductionRequest;
        specCopy: ImageMediaProjectSpec;
        editMode: ImageEditMode;
        variantCount: number;
        enriched: BrandEnrichedImagePromptResult;
        sourceImage?: Buffer;
        maskImage?: Buffer;
        provider: IMetadataProvider;
    }): Promise<AIImageRunResult> {
        const { request, specCopy, editMode, variantCount, enriched, sourceImage, maskImage, provider } = params;
        const runner = request.ImageRunner ?? this.createDefaultRunner(provider);
        const aspectRatio = specCopy.Image.CreativeBrief.AspectRatio;

        if (editMode === 'generate') {
            const genParams: AIImageGenerationRunParams = {
                prompt: enriched.EnrichedPrompt,
                ...(enriched.EffectiveNegativePrompt ? { negativePrompt: enriched.EffectiveNegativePrompt } : {}),
                aspectRatio,
                n: variantCount,
                ...(request.Seed !== undefined ? { seed: request.Seed } : {}),
                ...(request.ReferenceImages?.length ? { ReferenceImages: request.ReferenceImages } : {}),
                ContextUser: request.ContextUser,
                ...(request.ModelID ? { ModelID: request.ModelID } : {}),
                ...(request.PromptID ? { PromptID: request.PromptID } : {}),
                ...(request.AgentID ? { AgentID: request.AgentID } : {}),
                ...(request.AgentRunID ? { AgentRunID: request.AgentRunID } : {}),
                ...(request.TimeoutMS ? { TimeoutMS: request.TimeoutMS } : {}),
                ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
                ...(request.APIKeys ? { APIKeys: request.APIKeys } : {}),
                ...(request.CredentialScope ? { CredentialScope: request.CredentialScope } : {}),
            };
            return runner.RunImageGeneration(genParams);
        }

        if (!sourceImage || sourceImage.length === 0) {
            throw new Error(`EditMode "${editMode}" requires SourceVariantID or SourceImage.`);
        }
        const editParams: AIImageEditRunParams = {
            image: sourceImage,
            ...(maskImage ? { mask: maskImage } : {}),
            prompt: enriched.EnrichedPrompt,
            ...(enriched.EffectiveNegativePrompt ? { negativePrompt: enriched.EffectiveNegativePrompt } : {}),
            n: variantCount,
            ContextUser: request.ContextUser,
            ...(request.ModelID ? { ModelID: request.ModelID } : {}),
            ...(request.PromptID ? { PromptID: request.PromptID } : {}),
            ...(request.AgentID ? { AgentID: request.AgentID } : {}),
            ...(request.AgentRunID ? { AgentRunID: request.AgentRunID } : {}),
            ...(request.TimeoutMS ? { TimeoutMS: request.TimeoutMS } : {}),
            ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
            ...(request.APIKeys ? { APIKeys: request.APIKeys } : {}),
            ...(request.CredentialScope ? { CredentialScope: request.CredentialScope } : {}),
        };
        return runner.RunImageEdit(editParams);
    }

    private createDefaultRunner(provider: IMetadataProvider): AIImageGenerationRunner {
        const runner = new AIImageGenerationRunner();
        runner.Provider = provider;
        return runner;
    }

    private async loadEditSourceImage(
        request: ImageProductionRequest,
        spec: ImageMediaProjectSpec,
        provider: IMetadataProvider,
    ): Promise<Buffer> {
        if (request.SourceImage && request.SourceImage.length > 0) {
            return request.SourceImage;
        }
        const sourceVariantId = request.SourceVariantID?.trim();
        if (!sourceVariantId) {
            throw new Error(`EditMode "${request.EditMode}" requires SourceVariantID or SourceImage.`);
        }
        const variant = spec.Image.VariantsById[sourceVariantId];
        if (!variant || !variant.FileID?.trim()) {
            throw new Error(`SourceVariantID "${sourceVariantId}" was not found or has no backing FileID.`);
        }
        const stored = await ReadStoredFileWithType(variant.FileID, request.ContextUser, provider);
        return stored.Bytes;
    }

    private async loadEditMaskImage(
        request: ImageProductionRequest,
        provider: IMetadataProvider,
    ): Promise<Buffer | undefined> {
        if (request.MaskImage && request.MaskImage.length > 0) {
            return request.MaskImage;
        }
        const maskFileId = request.MaskFileID?.trim();
        if (!maskFileId) {
            return undefined;
        }
        const stored = await ReadStoredFileWithType(maskFileId, request.ContextUser, provider);
        return stored.Bytes;
    }

    private async prepareSidecarFileIds(
        request: ImageProductionRequest,
        provider: IMetadataProvider,
    ): Promise<string[]> {
        const ids: string[] = [];
        const addUnique = (id: string | undefined): void => {
            const trimmed = id?.trim();
            if (!trimmed || !IsValidUUID(trimmed)) {
                return;
            }
            if (!ids.some((existing) => UUIDsEqual(existing, trimmed))) {
                ids.push(trimmed);
            }
        };

        addUnique(request.MaskFileID);

        for (const sidecar of request.Sidecars ?? []) {
            if (sidecar.FileID?.trim()) {
                addUnique(sidecar.FileID);
                continue;
            }
            if (sidecar.Content && sidecar.Content.length > 0 && sidecar.FileName?.trim()) {
                const uploadedId = await StoreFile({
                    Content: sidecar.Content,
                    FileName: sidecar.FileName.trim(),
                    MimeType: sidecar.MimeType?.trim() || 'application/octet-stream',
                    Description: sidecar.Description ?? `Image production sidecar ${sidecar.FileName.trim()}`,
                    ContextUser: request.ContextUser,
                    StorageAccountID: request.StorageAccountID,
                    ArtifactID: request.ArtifactID,
                    AgentRunID: request.AgentRunID,
                    Provider: provider,
                });
                addUnique(uploadedId);
            }
        }
        return ids;
    }

    private async findExistingRendition(
        sourceArtifactVersionId: string,
        recipeKey: string,
        inputDigest: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingRenditionProjection | null> {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const filter =
            `SourceArtifactVersionID='${EscapeSQLString(sourceArtifactVersionId)}' ` +
            `AND RecipeKey='${EscapeSQLString(recipeKey)}' ` +
            `AND InputDigest='${EscapeSQLString(inputDigest)}'`;
        const res = await rv.RunView<ExistingRenditionProjection>(
            {
                EntityName: 'MJ: Artifact Renditions',
                ExtraFilter: filter,
                Fields: ['ID', 'FileID', 'Status', 'Format', 'Width', 'Height', 'SizeBytes', 'ActualCost', 'EvidenceJSON'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed querying MJ: Artifact Renditions: ${res.ErrorMessage || 'unknown error'}`);
        }
        if (!res.Results?.length) {
            return null;
        }
        return res.Results[0];
    }

    private async lookupCachedRenditionSlots(params: {
        versionId: string;
        slotSpecs: ReadonlyArray<{ Index: number; RecipeKey: string; InputDigest: string }>;
        contextUser: UserInfo;
        provider: IMetadataProvider;
    }): Promise<Map<number, ExistingRenditionProjection & { FileID: string }>> {
        const matched = new Map<number, ExistingRenditionProjection & { FileID: string }>();
        for (const slot of params.slotSpecs) {
            const row = await this.findExistingRendition(
                params.versionId,
                slot.RecipeKey,
                slot.InputDigest,
                params.contextUser,
                params.provider,
            );
            if (row && (row.Status === 'Ready' || row.Status === 'Published') && row.FileID?.trim()) {
                matched.set(slot.Index, row as ExistingRenditionProjection & { FileID: string });
            }
        }
        return matched;
    }

    private buildCachedVariantSummary(
        slot: { Index: number; RecipeKey: string; InputDigest: string },
        row: ExistingRenditionProjection & { FileID: string },
        specCopy: ImageMediaProjectSpec,
        iterationId: string,
        nowIso: string,
    ): ProducedImageVariantSummary {
        const fmt = normalizePersistedFormat(specCopy.Image.CreativeBrief.OutputFormat, row.Format ?? undefined);
        const fallbackDims = DEFAULT_FALLBACK_DIMENSIONS[specCopy.Image.CreativeBrief.AspectRatio];
        const variantId = `var-${randomUUID()}`;
        return {
            Variant: {
                VariantID: variantId,
                IterationID: iterationId,
                RenditionID: row.ID,
                FileID: row.FileID,
                Width: row.Width ?? fallbackDims.Width,
                Height: row.Height ?? fallbackDims.Height,
                Format: fmt,
                IsSelected: false,
                IsPublished: row.Status === 'Published',
                Label: `Variant ${slot.Index + 1} (cached)`,
                CreatedAt: nowIso,
            },
            RenditionID: row.ID,
            RenditionStatus: row.Status,
            FileID: row.FileID,
            RecipeKey: slot.RecipeKey,
            InputDigest: slot.InputDigest,
            SizeBytes: row.SizeBytes ?? 0,
            CacheHit: true,
            SidecarFileIDs: [],
        };
    }

    private buildAllCachedResult(params: {
        request: ImageProductionRequest;
        specCopy: ImageMediaProjectSpec;
        slotSpecs: ReadonlyArray<{ Index: number; RecipeKey: string; InputDigest: string }>;
        cachedBySlotIndex: Map<number, ExistingRenditionProjection & { FileID: string }>;
        policy: MediaBrandKitPolicyResult;
        resolvedBrandKitId?: string;
        resolvedBrandKitVersionId?: string;
        editMode: ImageEditMode;
    }): ImageProductionResult {
        const { request, specCopy, slotSpecs, cachedBySlotIndex, policy, resolvedBrandKitId, resolvedBrandKitVersionId, editMode } = params;
        const nowIso = new Date().toISOString();
        const iterationId = `iter-${randomUUID()}`;
        const producedVariants: ProducedImageVariantSummary[] = slotSpecs.map((slot) =>
            this.buildCachedVariantSummary(slot, cachedBySlotIndex.get(slot.Index)!, specCopy, iterationId, nowIso),
        );

        const iteration = this.appendIterationAndVariants(specCopy, {
            IterationID: iterationId,
            ParentIterationID: request.ParentIterationID ?? null,
            Prompt: request.Prompt.trim(),
            EditMode: editMode,
            SourceVariantID: request.SourceVariantID,
            MaskFileID: request.MaskFileID,
            RequestedModelName: request.RequestedModelName,
            CreatedAt: nowIso,
            BrandKitID: resolvedBrandKitId,
            BrandKitVersionID: resolvedBrandKitVersionId,
            ProducedVariants: producedVariants,
        });

        return {
            Success: true,
            BrandKitPolicy: policy,
            ...(policy.Mode === 'neutral-fallback' ? { BrandKitNotice: policy.Notice } : {}),
            Spec: specCopy,
            Iteration: iteration,
            Variants: producedVariants,
            CacheHits: producedVariants.length,
        };
    }

    private async resolveEffectiveDataRestriction(
        request: ImageProductionRequest,
        specCopy: ImageMediaProjectSpec,
        sidecarFileIds: readonly string[],
        provider: IMetadataProvider,
    ): Promise<MediaDataRestrictionAssessment> {
        if (request.DataRestrictionAssessment) {
            return request.DataRestrictionAssessment;
        }
        if (request.ContainsRestrictedData !== undefined) {
            return {
                Status: request.ContainsRestrictedData ? 'restricted' : 'unrestricted',
                ContainsRestrictedData: request.ContainsRestrictedData,
                ...(request.DataPolicyJSON !== undefined ? { DataPolicyJSON: request.DataPolicyJSON } : {}),
                Reasons: [],
            };
        }
        return ResolveMediaRenditionDataRestriction({
            Spec: specCopy,
            ContextUser: request.ContextUser,
            Provider: provider,
            SourceVariantID: request.SourceVariantID,
            MaskFileID: request.MaskFileID,
            AdditionalFileIDs: sidecarFileIds,
        });
    }

    private async upsertImageRendition(params: {
        SourceArtifactVersionID: string;
        RecipeKey: string;
        InputDigest: string;
        FileID: string;
        Format: ImageOutputFormat;
        Width: number;
        Height: number;
        SizeBytes: number;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
        ActualCost?: number;
        ContainsRestrictedData?: boolean;
        DataPolicyJSON?: string;
        EvidenceJSON: string;
        StartedAt: Date;
        CompletedAt: Date;
    }): Promise<UpsertImageRenditionOutcome> {
        const existing = await this.findExistingRendition(
            params.SourceArtifactVersionID,
            params.RecipeKey,
            params.InputDigest,
            params.ContextUser,
            params.Provider,
        );

        const sysUser = await WellKnownUserSource.Instance?.GetSystemUser?.(params.Provider).catch(() => null);
        const saveActor = sysUser ?? params.ContextUser;
        const entity = await params.Provider.GetEntityObject<MJArtifactRenditionEntity>(
            'MJ: Artifact Renditions',
            saveActor,
        );
        if (existing) {
            const loaded = await entity.Load(existing.ID);
            if (!loaded) {
                throw new Error(`Failed loading existing MJ: Artifact Renditions row "${existing.ID}".`);
            }
            if (entity.Status === 'Published' || existing.Status === 'Published') {
                // Never overwrite or downgrade an immutable Published rendition row; return its real state.
                return {
                    RenditionID: entity.ID || existing.ID,
                    FileID: entity.FileID?.trim() || existing.FileID?.trim() || params.FileID,
                    Status: 'Published',
                    Format: normalizePersistedFormat(params.Format, entity.Format ?? existing.Format ?? undefined),
                    Width: entity.Width ?? existing.Width ?? params.Width,
                    Height: entity.Height ?? existing.Height ?? params.Height,
                    SizeBytes: entity.SizeBytes ?? existing.SizeBytes ?? params.SizeBytes,
                    PreservedPublished: true,
                };
            }
        } else {
            entity.NewRecord();
            entity.SourceArtifactVersionID = params.SourceArtifactVersionID;
            entity.RecipeKey = params.RecipeKey;
            entity.InputDigest = params.InputDigest;
        }

        entity.FileID = params.FileID;
        entity.Status = 'Ready';
        entity.MediaKind = 'Image';
        entity.Format = params.Format;
        entity.Width = params.Width;
        entity.Height = params.Height;
        entity.SizeBytes = params.SizeBytes;
        entity.RequestedByUserID = params.ContextUser.ID;
        entity.ContainsRestrictedData = Boolean(params.ContainsRestrictedData);
        if (params.ActualCost !== undefined && Number.isFinite(params.ActualCost)) {
            entity.ActualCost = params.ActualCost;
        }
        entity.DataPolicyJSON = params.DataPolicyJSON ?? null;
        entity.EvidenceJSON = params.EvidenceJSON;
        entity.ErrorMessage = null;
        entity.StartedAt = params.StartedAt;
        entity.CompletedAt = params.CompletedAt;

        const saved = await entity.Save();
        if (saved) {
            return {
                RenditionID: entity.ID,
                FileID: params.FileID,
                Status: 'Ready',
                Format: params.Format,
                Width: params.Width,
                Height: params.Height,
                SizeBytes: params.SizeBytes,
                PreservedPublished: false,
            };
        }

        // Handle concurrent unique-constraint race idempotently ONLY when inserting a new row
        if (!existing) {
            const raceWinner = await this.findExistingRendition(
                params.SourceArtifactVersionID,
                params.RecipeKey,
                params.InputDigest,
                params.ContextUser,
                params.Provider,
            );
            if (raceWinner?.ID && (raceWinner.Status === 'Ready' || raceWinner.Status === 'Published') && raceWinner.FileID?.trim()) {
                return {
                    RenditionID: raceWinner.ID,
                    FileID: raceWinner.FileID.trim(),
                    Status: raceWinner.Status,
                    Format: normalizePersistedFormat(params.Format, raceWinner.Format ?? undefined),
                    Width: raceWinner.Width ?? params.Width,
                    Height: raceWinner.Height ?? params.Height,
                    SizeBytes: raceWinner.SizeBytes ?? params.SizeBytes,
                    PreservedPublished: raceWinner.Status === 'Published',
                };
            }
        }

        throw new Error(
            `Failed saving MJ: Artifact Renditions row: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    private async resolvePromptRunCost(
        promptRunId: string | undefined,
        directCost: number | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number | undefined> {
        if (typeof directCost === 'number' && Number.isFinite(directCost) && directCost >= 0) {
            return directCost;
        }
        const trimmed = promptRunId?.trim();
        if (!trimmed) {
            return undefined;
        }
        try {
            const rv = new RunView(provider as unknown as IRunViewProvider);
            const res = await rv.RunView<PromptRunCostProjection>(
                {
                    EntityName: 'MJ: AI Prompt Runs',
                    ExtraFilter: `ID='${EscapeSQLString(trimmed)}'`,
                    Fields: ['ID', 'Cost'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            const row = res.Success ? res.Results?.[0] : undefined;
            const cost = row?.Cost ?? row?.TotalCost;
            return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
        } catch {
            return undefined;
        }
    }

    private appendIterationAndVariants(
        specCopy: ImageMediaProjectSpec,
        input: {
            IterationID: string;
            ParentIterationID: string | null;
            Prompt: string;
            RevisedPrompt?: string;
            EditMode: ImageEditMode;
            SourceVariantID?: string;
            MaskFileID?: string;
            ModelName?: string;
            RequestedModelName?: string;
            CreatedAt: string;
            BrandKitID?: string;
            BrandKitVersionID?: string;
            ProducedVariants: ReadonlyArray<ProducedImageVariantSummary>;
        },
    ): ImageIterationSpec {
        const sortedExistingIterations = SortByOrderKey(
            Object.values(specCopy.Image.IterationsById).filter((i) => i && !i.DeletedAt),
            (a, b) => CompareOrderKeys(a.IterationID, b.IterationID),
        );
        const lastOrderKey = sortedExistingIterations.length > 0
            ? sortedExistingIterations[sortedExistingIterations.length - 1].OrderKey
            : null;

        const trimmedRequestedModel = input.RequestedModelName?.trim();
        const iteration: ImageIterationSpec = {
            IterationID: input.IterationID,
            OrderKey: GenerateOrderKeyBetween(lastOrderKey, null),
            ParentIterationID: input.ParentIterationID,
            Prompt: input.Prompt,
            ...(input.RevisedPrompt ? { RevisedPrompt: input.RevisedPrompt } : {}),
            EditMode: input.EditMode,
            ...(input.SourceVariantID ? { SourceVariantID: input.SourceVariantID } : {}),
            ...(input.MaskFileID ? { MaskFileID: input.MaskFileID } : {}),
            ...(input.ModelName ? { ModelName: input.ModelName } : {}),
            ...(trimmedRequestedModel ? { Parameters: { RequestedModelName: trimmedRequestedModel } } : {}),
            CreatedAt: input.CreatedAt,
        };

        specCopy.Image.IterationsById[iteration.IterationID] = iteration;

        const hasSelectedActiveVariant = Object.values(specCopy.Image.VariantsById).some(
            (v) => v && !v.DeletedAt && v.IsSelected,
        );
        specCopy.RenditionsById = specCopy.RenditionsById ?? {};

        input.ProducedVariants.forEach((produced, idx) => {
            const variant: ImageVariantSpec = {
                ...produced.Variant,
                IsSelected: !hasSelectedActiveVariant && idx === 0,
            };
            specCopy.Image.VariantsById[variant.VariantID] = variant;

            if (produced.RenditionID) {
                const renditionRef: MediaRenditionRef = {
                    RenditionID: produced.RenditionID,
                    FileID: produced.FileID,
                    RecipeKey: produced.RecipeKey,
                    Format: variant.Format,
                    Width: variant.Width,
                    Height: variant.Height,
                    SizeBytes: produced.SizeBytes,
                    Status: produced.RenditionStatus ?? (variant.IsPublished ? 'Published' : 'Ready'),
                    CreatedAt: input.CreatedAt,
                };
                specCopy.RenditionsById![produced.RenditionID] = renditionRef;
            }
        });

        if (input.BrandKitID) {
            specCopy.BrandKitID = input.BrandKitID;
            specCopy.Image.CreativeBrief.BrandKitID = input.BrandKitID;
        }
        if (input.BrandKitVersionID) {
            specCopy.BrandKitVersionID = input.BrandKitVersionID;
        } else if (input.BrandKitID) {
            delete specCopy.BrandKitVersionID;
        }
        // Do not persist kit-derived constraints into CreativeBrief.BrandConstraints so switching Brand Kits
        // never leaks prior kit palette/NeverInvent/AvoidSubjects terms into subsequent prompts.
        specCopy.UpdatedAt = input.CreatedAt;

        return iteration;
    }

    private buildFailure(specCopy: ImageMediaProjectSpec, message: string): ImageProductionResult {
        return {
            Success: false,
            ErrorMessage: message,
            Spec: specCopy,
            Variants: [],
            CacheHits: 0,
        };
    }
}
