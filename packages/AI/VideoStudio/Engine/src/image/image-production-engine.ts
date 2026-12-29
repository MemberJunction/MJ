/**
 * @fileoverview Frontier Image Production Engine (`ImageProductionEngine`).
 *
 * Wraps MJ's existing {@link AIImageGenerationRunner} (`RunImageGeneration` & `RunImageEdit`) so
 * Image Productions automatically inherit provider failover (`GeminiImage`, `OpenAIImage`,
 * `FLUXImageGenerator`), `MJ: AI Prompt Runs` cost accounting, and cancellation while enforcing:
 * - {@link ResolveMediaBrandKitPolicy} (1 active → auto-apply; >1 unpinned → structured
 *   `BrandKitSelectionRequired` without spending; 0 → WCAG AA neutral editorial fallback)
 * - Brand Kit palette, typography, logo, and `NeverInvent` prompt guardrails
 * - Direct upload of rendered PNG/WebP/SVG bytes to `MJ: Files` via `FileStorageEngine` / `StoreFile`
 *   (strictly ZERO base64 blobs in SQL or `MediaProjectSpec`)
 * - Deterministic SHA-256 `InputDigest` and idempotent upsert of `MJ: Artifact Renditions`
 * - Sidecar file linking via `MJ: File Entity Record Links`
 * - Collaborative updates to `Image.IterationsById`, `Image.VariantsById`, and `RenditionsById`
 *
 * @module @memberjunction/video-studio
 */

import { createHash, randomUUID } from 'node:crypto';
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
} from '@memberjunction/core';
import {
    BrandKitEngine,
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

/** Maximum number of image variants generated in a single turn. */
export const MAX_IMAGE_VARIANTS_PER_TURN = 4; // Caps single-turn fan-out spend while supporting multi-variant galleries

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
    MaskFileID?: string;
    BrandKitID?: string;
    BrandKitVersionID?: string;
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
    /** Optional deterministic seed recorded in `InputDigest` and variant provenance. */
    Seed?: number;
    /** Optional explicit `MJ: AI Models` ID pin (leave unset for prompt-bound provider failover). */
    ModelID?: string;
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
    /** Bypass idempotent rendition reuse and force a fresh model call. */
    ForceRegenerate?: boolean;
    /** Optional custom runner override (defaults to `new AIImageGenerationRunner()`). */
    ImageRunner?: Pick<AIImageGenerationRunner, 'RunImageGeneration' | 'RunImageEdit'>;
}

/** Per-variant persistence summary returned by {@link ImageProductionEngine.GenerateOrEdit}. */
export interface ProducedImageVariantSummary {
    Variant: ImageVariantSpec;
    RenditionID?: string;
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
    /** Newly created `ImageIterationSpec` when generation or cache reuse succeeded. */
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
 * inputs for idempotent `MJ: Artifact Renditions` lookup and deduplication.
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
        (input.MaskFileID ?? '').trim(),
        (input.BrandKitID ?? '').trim().toLowerCase(),
        (input.BrandKitVersionID ?? '').trim().toLowerCase(),
        (input.ModelID ?? '').trim().toLowerCase(),
        input.Seed ?? null,
        input.VariantIndex ?? 0,
    ]);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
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
        ProhibitedSubjects: prohibitedSubjects,
    };
}

/**
 * Enriches an image generation or edit prompt with Brand Kit palette hexes, typography mood,
 * style preset direction, logo placement rules, and negative/prohibited-motif guardrails.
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

    return {
        EnrichedPrompt: sections.join('\n'),
        ...(effectiveNegative ? { EffectiveNegativePrompt: effectiveNegative } : {}),
        AppliedBrandConstraints: Constraints,
    };
}

/**
 * Detects pixel dimensions (`Width`, `Height`) from PNG IHDR, WebP VP8/VP8L/VP8X, or SVG
 * attributes, falling back cleanly to driver metadata or aspect-ratio defaults.
 */
export function DetectImageDimensions(
    bytes: Buffer,
    format: ImageOutputFormat,
    aspectRatio: ImageAspectRatio,
    reportedWidth?: number,
    reportedHeight?: number,
): { Width: number; Height: number } {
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

    if (
        format === 'png' &&
        bytes.length >= 24 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47
    ) {
        const w = bytes.readUInt32BE(16);
        const h = bytes.readUInt32BE(20);
        if (w > 0 && h > 0) {
            return { Width: w, Height: h };
        }
    }

    if (format === 'svg') {
        const head = bytes.subarray(0, 1024).toString('utf8');
        const vbMatch = /viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(head);
        if (vbMatch) {
            const w = Math.round(Number(vbMatch[1]));
            const h = Math.round(Number(vbMatch[2]));
            if (w > 0 && h > 0) {
                return { Width: w, Height: h };
            }
        }
    }

    return DEFAULT_FALLBACK_DIMENSIONS[aspectRatio] ?? DEFAULT_FALLBACK_DIMENSIONS['16:9'];
}

function normalizeImageFormat(
    requested: ImageOutputFormat,
    reportedFormat?: string,
    bytes?: Buffer,
): ImageOutputFormat {
    const lower = (reportedFormat ?? '').trim().toLowerCase();
    if (lower === 'webp') return 'webp';
    if (lower === 'svg' || lower === 'svg+xml') return 'svg';
    if (lower === 'png') return 'png';
    if (bytes && bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
        return 'webp';
    }
    if (bytes && bytes.subarray(0, 64).toString('utf8').trimStart().startsWith('<svg')) {
        return 'svg';
    }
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

        const provider = request.Provider ?? Metadata.Provider;
        const editMode: ImageEditMode = request.EditMode ?? 'generate';
        const variantCount = Math.max(1, Math.min(Math.floor(request.VariantCount ?? 1), MAX_IMAGE_VARIANTS_PER_TURN));

        // 1. Resolve Brand Kit Policy BEFORE any paid call (Blueprint D4)
        const activeKits = await this.resolveActiveBrandKitCandidates(request, provider);
        const pinnedBrandKitId =
            request.BrandKitID !== undefined
                ? request.BrandKitID
                : (specCopy.BrandKitID ?? specCopy.Image.CreativeBrief.BrandKitID ?? null);
        const policy = ResolveMediaBrandKitPolicy(activeKits, pinnedBrandKitId);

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
            request.BrandKitVersionID ??
            (policy.Mode === 'pinned' || policy.Mode === 'auto-applied'
                ? (policy.BrandKit as Partial<ResolvedBrandKit>).BrandKitVersion?.ID
                : undefined) ??
            specCopy.BrandKitVersionID;

        const aspectRatio = specCopy.Image.CreativeBrief.AspectRatio;
        const requestedFormat = specCopy.Image.CreativeBrief.OutputFormat;

        // 2. Compute deterministic RecipeKeys + InputDigests and check idempotent rendition cache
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
                MaskFileID: request.MaskFileID,
                BrandKitID: resolvedBrandKitId,
                BrandKitVersionID: resolvedBrandKitVersionId,
                ModelID: request.ModelID,
                Seed: request.Seed,
                VariantIndex: index,
            });
            return { Index: index, RecipeKey: recipeKey, InputDigest: inputDigest };
        });

        if (request.SourceArtifactVersionID && !request.ForceRegenerate) {
            const cachedResult = await this.tryReuseCachedRenditions({
                request,
                specCopy,
                slotSpecs,
                policy,
                enriched,
                resolvedBrandKitId,
                resolvedBrandKitVersionId,
                editMode,
                provider,
            });
            if (cachedResult) {
                return cachedResult;
            }
        }

        // 3. Execute frontier image generation or edit via AIImageGenerationRunner
        const startedAt = new Date();
        const runResult = await this.invokeImageRunner({
            request,
            specCopy,
            editMode,
            variantCount,
            enriched,
            provider,
        });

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

        // 4. Upload bytes directly to MJ: Files, upsert idempotent MJ: Artifact Renditions, link sidecars
        const actualCost = await this.resolvePromptRunCost(
            runResult.PromptRunID,
            runResult.ImageResult.usage?.cost,
            request.ContextUser,
            provider,
        );
        const completedAt = new Date();
        const nowIso = completedAt.toISOString();
        const iterationId = `iter-${randomUUID()}`;
        const producedVariants: ProducedImageVariantSummary[] = [];

        const sidecarFileIds = await this.prepareSidecarFileIds(request, provider);

        const images = runResult.ImageResult.images.slice(0, variantCount);
        for (let i = 0; i < images.length; i++) {
            const generated = images[i];
            const slot = slotSpecs[i] ?? slotSpecs[0];
            const bytes = await extractImageBuffer(generated, request.CancellationToken);
            const actualFormat = normalizeImageFormat(requestedFormat, generated.format, bytes);
            const mimeType = FORMAT_TO_MIME[actualFormat] ?? 'image/png';
            const dims = DetectImageDimensions(bytes, actualFormat, aspectRatio, generated.width, generated.height);
            const variantId = `var-${randomUUID()}`;

            const fileId = await StoreFile({
                Content: bytes,
                FileName: `${slot.RecipeKey}-${variantId.slice(0, 12)}.${actualFormat}`,
                MimeType: mimeType,
                Description: `AI-generated ${actualFormat.toUpperCase()} image variant (${runResult.ModelName ?? runResult.ModelID ?? 'model'}); PromptRun ${runResult.PromptRunID ?? 'none'}`,
                ContextUser: request.ContextUser,
                StorageAccountID: request.StorageAccountID,
                ArtifactID: request.ArtifactID,
                AgentRunID: request.AgentRunID,
                Provider: provider,
            });
            if (!fileId) {
                return {
                    ...this.buildFailure(
                        specCopy,
                        'No active MJ File Storage account resolved. Image bytes are never stored as base64 in SQL or MediaProjectSpec.',
                    ),
                    BrandKitPolicy: policy,
                    PromptRunID: runResult.PromptRunID,
                    ModelID: runResult.ModelID,
                    ModelName: runResult.ModelName,
                    DriverClass: runResult.DriverClass,
                };
            }

            let renditionId: string | undefined;
            if (request.SourceArtifactVersionID) {
                renditionId = await this.upsertImageRendition({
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
                    ContainsRestrictedData: request.ContainsRestrictedData,
                    DataPolicyJSON: request.DataPolicyJSON,
                    EvidenceJSON: JSON.stringify({
                        PromptRunID: runResult.PromptRunID ?? null,
                        ModelID: runResult.ModelID ?? null,
                        ModelName: runResult.ModelName ?? null,
                        DriverClass: runResult.DriverClass ?? null,
                        IterationID: iterationId,
                        VariantID: variantId,
                        RevisedPrompt: runResult.ImageResult.revisedPrompt ?? null,
                        SidecarFileIDs: sidecarFileIds,
                    }),
                    StartedAt: startedAt,
                    CompletedAt: completedAt,
                });

                for (const sidecarFileId of sidecarFileIds) {
                    await LinkFileToEntityRecord({
                        FileID: sidecarFileId,
                        EntityName: 'MJ: Artifact Renditions',
                        RecordID: renditionId,
                        ContextUser: request.ContextUser,
                        Provider: provider,
                    });
                }
            }

            const variantSpec: ImageVariantSpec = {
                VariantID: variantId,
                IterationID: iterationId,
                ...(renditionId ? { RenditionID: renditionId } : {}),
                FileID: fileId,
                Width: dims.Width,
                Height: dims.Height,
                Format: actualFormat,
                IsSelected: false,
                IsPublished: false,
                Label: `Variant ${i + 1}`,
                Provenance: {
                    ...(runResult.PromptRunID ? { PromptRunID: runResult.PromptRunID } : {}),
                    ...(runResult.ModelID ? { ModelID: runResult.ModelID } : {}),
                    ...(runResult.ModelName ? { ModelName: runResult.ModelName } : {}),
                    ...(request.Seed !== undefined ? { Seed: request.Seed } : {}),
                    ...(actualCost !== undefined ? { Cost: actualCost / images.length } : {}),
                },
                CreatedAt: nowIso,
            };

            producedVariants.push({
                Variant: variantSpec,
                RenditionID: renditionId,
                FileID: fileId,
                RecipeKey: slot.RecipeKey,
                InputDigest: slot.InputDigest,
                SizeBytes: bytes.byteLength,
                CacheHit: false,
                SidecarFileIDs: sidecarFileIds,
            });
        }

        // 5. Commit Brand Kit metadata, Iteration, Variants, and Rendition refs onto specCopy
        const iteration = this.appendIterationAndVariants(specCopy, {
            IterationID: iterationId,
            ParentIterationID: request.ParentIterationID ?? null,
            Prompt: trimmedPrompt,
            RevisedPrompt: runResult.ImageResult.revisedPrompt,
            EditMode: editMode,
            SourceVariantID: request.SourceVariantID,
            MaskFileID: request.MaskFileID,
            ModelName: runResult.ModelName,
            CreatedAt: nowIso,
            BrandKitID: resolvedBrandKitId,
            BrandKitVersionID: resolvedBrandKitVersionId,
            BrandConstraints: enriched.AppliedBrandConstraints,
            ProducedVariants: producedVariants,
        });

        const validation = ValidateMediaProjectSpec(specCopy);
        if (!validation.Valid) {
            return {
                ...this.buildFailure(
                    specCopy,
                    `Updated ImageMediaProjectSpec failed validation: ${validation.Errors.map((e) => e.Message).join('; ')}`,
                ),
                BrandKitPolicy: policy,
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
            CacheHits: 0,
        };
    }

    private async resolveActiveBrandKitCandidates(
        request: ImageProductionRequest,
        provider: IMetadataProvider,
    ): Promise<MediaBrandKitCandidate[]> {
        if (request.ActiveBrandKits) {
            return [...request.ActiveBrandKits];
        }
        try {
            await BrandKitEngine.Instance.Config(false, request.ContextUser, provider);
            const rawKits = request.CompanyID
                ? BrandKitEngine.Instance.GetKitsForCompany(request.CompanyID)
                : BrandKitEngine.Instance.BrandKits;
            const resolved: MediaBrandKitCandidate[] = [];
            for (const kit of rawKits ?? []) {
                if (!kit?.ID) {
                    continue;
                }
                const full = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kit.ID });
                if (full) {
                    resolved.push(full as unknown as MediaBrandKitCandidate);
                }
            }
            return resolved;
        } catch (err) {
            LogError(
                `ImageProductionEngine failed loading Brand Kits (falling back to neutral editorial theme): ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
            return [];
        }
    }

    private async invokeImageRunner(params: {
        request: ImageProductionRequest;
        specCopy: ImageMediaProjectSpec;
        editMode: ImageEditMode;
        variantCount: number;
        enriched: BrandEnrichedImagePromptResult;
        provider: IMetadataProvider;
    }): Promise<AIImageRunResult> {
        const { request, specCopy, editMode, variantCount, enriched, provider } = params;
        const runner = request.ImageRunner ?? this.createDefaultRunner(provider);
        const aspectRatio = specCopy.Image.CreativeBrief.AspectRatio;

        if (editMode === 'generate') {
            const genParams: AIImageGenerationRunParams = {
                prompt: enriched.EnrichedPrompt,
                ...(enriched.EffectiveNegativePrompt ? { negativePrompt: enriched.EffectiveNegativePrompt } : {}),
                aspectRatio,
                n: variantCount,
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

        const sourceImage = await this.loadEditSourceImage(request, specCopy, provider);
        const maskImage = await this.loadEditMaskImage(request, provider);
        const editParams: AIImageEditRunParams = {
            image: sourceImage,
            ...(maskImage ? { mask: maskImage } : {}),
            prompt: enriched.EnrichedPrompt,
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
        if (!res.Success || !res.Results?.length) {
            return null;
        }
        return res.Results[0];
    }

    private async tryReuseCachedRenditions(params: {
        request: ImageProductionRequest;
        specCopy: ImageMediaProjectSpec;
        slotSpecs: ReadonlyArray<{ Index: number; RecipeKey: string; InputDigest: string }>;
        policy: MediaBrandKitPolicyResult;
        enriched: BrandEnrichedImagePromptResult;
        resolvedBrandKitId?: string;
        resolvedBrandKitVersionId?: string;
        editMode: ImageEditMode;
        provider: IMetadataProvider;
    }): Promise<ImageProductionResult | null> {
        const { request, specCopy, slotSpecs, policy, enriched, resolvedBrandKitId, resolvedBrandKitVersionId, editMode, provider } = params;
        const versionId = request.SourceArtifactVersionID!;
        const matches: Array<{ Slot: { Index: number; RecipeKey: string; InputDigest: string }; Row: ExistingRenditionProjection }> = [];

        for (const slot of slotSpecs) {
            const row = await this.findExistingRendition(
                versionId,
                slot.RecipeKey,
                slot.InputDigest,
                request.ContextUser,
                provider,
            );
            if (!row || (row.Status !== 'Ready' && row.Status !== 'Published') || !row.FileID?.trim()) {
                return null;
            }
            matches.push({ Slot: slot, Row: row });
        }

        const nowIso = new Date().toISOString();
        const iterationId = `iter-${randomUUID()}`;
        const producedVariants: ProducedImageVariantSummary[] = matches.map(({ Slot, Row }, idx) => {
            const fmt = normalizeImageFormat(specCopy.Image.CreativeBrief.OutputFormat, Row.Format ?? undefined);
            const fallbackDims = DEFAULT_FALLBACK_DIMENSIONS[specCopy.Image.CreativeBrief.AspectRatio];
            const variantId = `var-${randomUUID()}`;
            return {
                Variant: {
                    VariantID: variantId,
                    IterationID: iterationId,
                    RenditionID: Row.ID,
                    FileID: Row.FileID!,
                    Width: Row.Width ?? fallbackDims.Width,
                    Height: Row.Height ?? fallbackDims.Height,
                    Format: fmt,
                    IsSelected: false,
                    IsPublished: Row.Status === 'Published',
                    Label: `Variant ${idx + 1} (cached)`,
                    CreatedAt: nowIso,
                },
                RenditionID: Row.ID,
                FileID: Row.FileID!,
                RecipeKey: Slot.RecipeKey,
                InputDigest: Slot.InputDigest,
                SizeBytes: Row.SizeBytes ?? 0,
                CacheHit: true,
                SidecarFileIDs: [],
            };
        });

        const iteration = this.appendIterationAndVariants(specCopy, {
            IterationID: iterationId,
            ParentIterationID: request.ParentIterationID ?? null,
            Prompt: request.Prompt.trim(),
            EditMode: editMode,
            SourceVariantID: request.SourceVariantID,
            MaskFileID: request.MaskFileID,
            CreatedAt: nowIso,
            BrandKitID: resolvedBrandKitId,
            BrandKitVersionID: resolvedBrandKitVersionId,
            BrandConstraints: enriched.AppliedBrandConstraints,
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
    }): Promise<string> {
        const existing = await this.findExistingRendition(
            params.SourceArtifactVersionID,
            params.RecipeKey,
            params.InputDigest,
            params.ContextUser,
            params.Provider,
        );

        const entity = await params.Provider.GetEntityObject<MJArtifactRenditionEntity>(
            'MJ: Artifact Renditions',
            params.ContextUser,
        );
        if (existing) {
            const loaded = await entity.Load(existing.ID);
            if (!loaded) {
                throw new Error(`Failed loading existing MJ: Artifact Renditions row "${existing.ID}".`);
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
        if (params.DataPolicyJSON !== undefined) {
            entity.DataPolicyJSON = params.DataPolicyJSON;
        }
        entity.EvidenceJSON = params.EvidenceJSON;
        entity.ErrorMessage = null;
        entity.StartedAt = params.StartedAt;
        entity.CompletedAt = params.CompletedAt;

        const saved = await entity.Save();
        if (saved) {
            return entity.ID;
        }

        // Handle concurrent unique-constraint race idempotently
        const raceWinner = await this.findExistingRendition(
            params.SourceArtifactVersionID,
            params.RecipeKey,
            params.InputDigest,
            params.ContextUser,
            params.Provider,
        );
        if (raceWinner?.ID) {
            return raceWinner.ID;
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
            CreatedAt: string;
            BrandKitID?: string;
            BrandKitVersionID?: string;
            BrandConstraints: MediaBrandConstraints;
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
                    Status: variant.IsPublished ? 'Published' : 'Ready',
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
        }
        specCopy.Image.CreativeBrief.BrandConstraints = input.BrandConstraints;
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
