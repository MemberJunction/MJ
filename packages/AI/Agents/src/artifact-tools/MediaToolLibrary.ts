/**
 * @fileoverview Semantic artifact tool library for the unified `Media` artifact family
 * (`Media`, `Image Production`, `Video Production`, and `Audio Production`).
 *
 * Mirrors {@link WorkflowToolLibrary}'s dependency-inverted runtime host pattern
 * (`IMediaToolRuntimeHost` / `RegisterMediaToolRuntimeHost`) and cleanly overrides inherited
 * `JSONToolLibrary` tools via `OverridesInheritedToolLibraries = true`.
 *
 * Security & spend safety invariant:
 * - Passive reads (`get_full`, `get_media_project`, `validate_media_project`) and collaborative
 *   spec edits / proposals (`set_brief`, `upsert_beat`, `update_beat_slots`, `set_narration_line`,
 *   `propose_image_iteration`, `select_image_variant`, `set_brand_kit`, `add_region_annotation`)
 *   NEVER auto-trigger paid rendering, TTS, or image generation.
 * - Paid renditions execute ONLY via an explicit `request_rendition` invocation authorized with
 *   authenticated caller edit access (`context.isEditor === true`) and Brand Kit policy enforcement.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash, randomUUID } from 'node:crypto';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BaseArtifactToolLibrary,
    type ArtifactJsonValue,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    CompareOrderKeys,
    ComputeMediaMasterTimeline,
    ContainsProhibitedMediaDataUri,
    ContainsProhibitedRawHtmlBlob,
    GenerateOrderKeyBetween,
    ResolveMediaBrandKitPolicy,
    SortByOrderKey,
    ValidateMediaImageRegionAnchor,
    ValidateMediaProjectSpec,
    type ImageAspectRatio,
    type ImageEditMode,
    type ImageIterationSpec,
    type ImageMediaProjectSpec,
    type ImageOutputFormat,
    type ImageRegionAnnotation,
    type ImageStylePreset,
    type MediaBeatSlotDefinition,
    type MediaBeatSlotValue,
    type MediaBeatSlotValueMap,
    type MediaBeatSpec,
    type MediaBrandConstraints,
    type MediaBrandKitCandidate,
    type MediaNarrationLineMeta,
    type MediaProjectSpec,
    type MediaSlottedBeatModuleSpec,
    type MediaVideoFormat,
} from '@memberjunction/artifacts-core';

const GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST = '__MJ_MEDIA_TOOL_RUNTIME_HOST__';

/** Request passed to {@link IMediaToolRuntimeHost.RequestRendition} on explicit `request_rendition` calls. */
export interface MediaRenditionToolRequest {
    Spec: MediaProjectSpec;
    ArtifactID: string;
    RecipeKey?: string;
    Format?: string;
    VariantCount?: number;
    IterationID?: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    AgentRunID?: string;
    AgentName?: string;
}

/** Structured receipt returned by {@link IMediaToolRuntimeHost.RequestRendition}. */
export interface MediaRenditionToolResult {
    Queued: boolean;
    RenditionID?: string;
    Status: string;
    RecipeKey?: string;
    EstimatedCost?: number;
    Message: string;
    BrandKitSelectionRequired?: boolean;
    BrandKitCandidates?: Array<{ ID: string; Name: string }>;
}

/** Lookup request passed to {@link IMediaToolRuntimeHost.ResolveBrandKits}. */
export interface MediaBrandKitLookupRequest {
    BrandKitID?: string;
    CompanyID?: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}

/**
 * Dependency-inverted runtime host bridging `MediaToolLibrary` (in `@memberjunction/ai-agents`)
 * to server-side production pipelines (`ImageProductionEngine`, Video Studio renderers, and
 * `AudioBriefingRenderer`) without introducing circular package dependencies.
 */
export interface IMediaToolRuntimeHost {
    /**
     * Explicitly queues or runs a paid rendition (Image generation/edit, Video render, or Audio export).
     * Never called by passive reads, spec mutations, or suggestion acceptance.
     */
    RequestRendition(request: MediaRenditionToolRequest): Promise<MediaRenditionToolResult>;
    /**
     * Optional hook resolving active Brand Kits so `set_brand_kit` and `request_rendition` enforce
     * `ResolveMediaBrandKitPolicy` before spending.
     */
    ResolveBrandKits?(request: MediaBrandKitLookupRequest): Promise<MediaBrandKitCandidate[]>;
}

function mediaRuntimeRegistry(): Record<string, unknown> {
    const store = GetGlobalObjectStore();
    if (!store) {
        throw new Error('Media tool runtime registry unavailable.');
    }
    return store;
}

/** Registers (or clears when `null`) the process-wide {@link IMediaToolRuntimeHost}. */
export function RegisterMediaToolRuntimeHost(host: IMediaToolRuntimeHost | null): void {
    const registry = mediaRuntimeRegistry();
    if (host) {
        registry[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST] = host;
    } else {
        delete registry[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST];
    }
}

/** Returns the currently registered {@link IMediaToolRuntimeHost}, if any. */
export function GetMediaToolRuntimeHost(): IMediaToolRuntimeHost | undefined {
    const store = GetGlobalObjectStore();
    const candidate = store?.[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST];
    return candidate && typeof candidate === 'object' ? (candidate as IMediaToolRuntimeHost) : undefined;
}

const VALID_IMAGE_STYLE_PRESETS = new Set<ImageStylePreset>([
    'photorealistic',
    'editorial',
    'illustration',
    'isometric',
    'product-hero',
    'diagram-visual',
    'custom',
]);
const VALID_IMAGE_ASPECT_RATIOS = new Set<ImageAspectRatio>(['16:9', '1:1', '4:5', '9:16', '3:2', '21:9']);
const VALID_IMAGE_OUTPUT_FORMATS = new Set<ImageOutputFormat>(['png', 'webp', 'svg']);
const VALID_IMAGE_EDIT_MODES = new Set<ImageEditMode>(['generate', 'variation', 'inpaint', 'restyle']);
const VALID_VIDEO_FORMATS = new Set<MediaVideoFormat>(['16:9', '9:16', '1:1']);

function readString(val: ArtifactJsonValue | undefined): string | undefined {
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function readNumber(val: ArtifactJsonValue | undefined): number | undefined {
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function readInteger(val: ArtifactJsonValue | undefined): number | undefined {
    return typeof val === 'number' && Number.isInteger(val) ? val : undefined;
}

function readStringArray(val: ArtifactJsonValue | undefined): string[] | undefined {
    if (!Array.isArray(val)) return undefined;
    return val.filter((item): item is string => typeof item === 'string');
}

function readPlainRecord(val: ArtifactJsonValue | undefined): Record<string, ArtifactJsonValue | undefined> | undefined {
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, ArtifactJsonValue | undefined>;
    }
    return undefined;
}

function parseMediaProjectSpec(content: string | Buffer): MediaProjectSpec {
    const raw = typeof content === 'string' ? content : content.toString('utf8');
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('Invalid Media artifact JSON: failed to parse MediaProjectSpec.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Media artifact content must be a JSON object.');
    }
    const spec = parsed as Record<string, unknown>;
    if (spec.MediaKind !== 'image' && spec.MediaKind !== 'video' && spec.MediaKind !== 'audio') {
        throw new Error(
            `Expected a unified MediaProjectSpec with MediaKind "image", "video", or "audio" (received "${String(spec.MediaKind)}").`,
        );
    }
    return parsed as MediaProjectSpec;
}

function computeContentHash(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16);
}

function ensureEditAuthorized(toolName: string, context?: ArtifactToolExecutionContext): string | null {
    if (!context) {
        return null;
    }
    if (context.artifactId && !context.contextUser?.ID) {
        return `Authenticated user context is required to invoke "${toolName}" on a persisted Media artifact.`;
    }
    if (context.isEditor === false) {
        return `Permission denied: edit access is required to invoke "${toolName}".`;
    }
    return null;
}

function checkOptimisticRevision(
    input: ArtifactToolArgs,
    rawContent: string,
): string | null {
    const expected = readString(input.expectedRevisionHash);
    if (!expected) {
        return null;
    }
    const actual = computeContentHash(rawContent);
    if (expected !== actual) {
        return `Revision conflict: expectedRevisionHash "${expected}" does not match current revision "${actual}". Re-read with get_media_project and retry.`;
    }
    return null;
}

function resolveOrderKeyBetweenIds<T extends { OrderKey: string; DeletedAt?: string | null }>(
    itemsById: Record<string, T>,
    idSelector: (item: T) => string,
    afterId?: string,
    beforeId?: string,
    existingOrderKey?: string,
): string {
    if (!afterId && !beforeId && existingOrderKey) {
        return existingOrderKey;
    }
    const active = SortByOrderKey(
        Object.values(itemsById).filter((item) => item && !item.DeletedAt),
        (a, b) => CompareOrderKeys(idSelector(a), idSelector(b)),
    );
    if (afterId || beforeId) {
        const afterItem = afterId ? itemsById[afterId] : undefined;
        const beforeItem = beforeId ? itemsById[beforeId] : undefined;
        return GenerateOrderKeyBetween(afterItem?.OrderKey ?? null, beforeItem?.OrderKey ?? null);
    }
    const last = active.length > 0 ? active[active.length - 1] : undefined;
    return GenerateOrderKeyBetween(last?.OrderKey ?? null, null);
}

function validateSlotValueAgainstSchema(
    def: MediaBeatSlotDefinition,
    value: MediaBeatSlotValue,
): string | null {
    if (typeof value === 'string') {
        if (ContainsProhibitedMediaDataUri(value)) {
            return `Slot "${def.Key}" cannot contain inline base64 media data URIs.`;
        }
        if (ContainsProhibitedRawHtmlBlob(value)) {
            return `Slot "${def.Key}" cannot contain raw HTML/SVG markup.`;
        }
    }
    if (def.Type === 'text' || def.Type === 'color' || def.Type === 'asset' || def.Type === 'data-binding') {
        if (typeof value !== 'string') return `Slot "${def.Key}" expects a string (${def.Type}).`;
        if (def.Type === 'text' && typeof def.MaxLength === 'number' && value.length > def.MaxLength) {
            return `Slot "${def.Key}" exceeds MaxLength (${def.MaxLength}).`;
        }
        return null;
    }
    if (def.Type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) return `Slot "${def.Key}" expects a finite number.`;
        if (typeof def.Min === 'number' && value < def.Min) return `Slot "${def.Key}" is below Min (${def.Min}).`;
        if (typeof def.Max === 'number' && value > def.Max) return `Slot "${def.Key}" exceeds Max (${def.Max}).`;
        return null;
    }
    if (def.Type === 'boolean') {
        return typeof value === 'boolean' ? null : `Slot "${def.Key}" expects a boolean.`;
    }
    if (def.Type === 'enum') {
        const allowed = def.AllowedValues ?? [];
        if ((typeof value !== 'string' && typeof value !== 'number') || (allowed.length > 0 && !allowed.includes(value))) {
            return `Slot "${def.Key}" value "${String(value)}" is not in AllowedValues.`;
        }
    }
    return null;
}

function finalizeValidatedMutation(
    spec: MediaProjectSpec,
    extra: Record<string, ArtifactJsonValue | object | undefined>,
): ArtifactToolResult {
    spec.UpdatedAt = new Date().toISOString();
    const validation = ValidateMediaProjectSpec(spec);
    if (!validation.Valid) {
        return {
            success: false,
            data: { validationErrors: validation.Errors },
            errorMessage: `MediaProjectSpec validation failed: ${validation.Errors.map((e) => `${e.Path}: ${e.Message}`).join('; ')}`,
        };
    }
    const updatedContent = JSON.stringify(spec, null, 2);
    return {
        success: true,
        data: {
            ...extra,
            updatedContent,
            revisionHash: computeContentHash(updatedContent),
        },
    };
}

/**
 * Semantic tool library for `Media`, `Image Production`, `Video Production`, and `Audio Production`
 * artifacts. Cleanly overrides inherited `JSONToolLibrary` tools via `OverridesInheritedToolLibraries`.
 */
@RegisterClass(BaseArtifactToolLibrary, 'MediaToolLibrary')
export class MediaToolLibrary extends BaseArtifactToolLibrary {
    public override get OverridesInheritedToolLibraries(): boolean {
        return true;
    }

    public ComputeRevisionHash(content: string): string {
        return computeContentHash(content);
    }

    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        return [
            {
                name: 'get_media_project',
                description:
                    'Passive read returning the structured MediaProjectSpec summary, Brand Kit metadata, derived timeline (for Video/Audio), or iterations/variants/annotations (for Image). Never triggers paid rendering, TTS, or image generation.',
                inputSchema: { type: 'object', properties: {} },
            },
            {
                name: 'set_brief',
                description:
                    'Updates the project Title and modality-specific creative/production brief (Image.CreativeBrief, Video.Brief, or Audio.Brief). Does not trigger rendering or generation.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        title: { type: 'string', description: 'Optional updated project title.' },
                        brief: { type: 'object', description: 'Partial modality brief fields to merge.' },
                        expectedRevisionHash: { type: 'string', description: 'Optional optimistic concurrency revision hash.' },
                    },
                },
            },
            {
                name: 'upsert_beat',
                description:
                    'Inserts or updates a narrative beat/chapter in a Video or Audio production using fractional OrderKey and integer tick duration. Does not trigger rendering or TTS.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        beatId: { type: 'string', description: 'Stable BeatID (generated when omitted).' },
                        label: { type: 'string', description: 'Human-readable beat or chapter label.' },
                        durationTicks: { type: 'integer', minimum: 0, description: 'Nominal duration in integer ticks (1000 ticks = 1 second).' },
                        afterBeatId: { type: 'string', description: 'Optional neighbor BeatID to position this beat after.' },
                        beforeBeatId: { type: 'string', description: 'Optional neighbor BeatID to position this beat before.' },
                        purpose: { type: 'string' },
                        onScreenText: { type: 'array', items: { type: 'string' } },
                        slotModuleId: { type: 'string' },
                        notes: { type: 'string' },
                        deletedAt: { type: ['string', 'null'] },
                        expectedRevisionHash: { type: 'string' },
                    },
                },
            },
            {
                name: 'update_beat_slots',
                description:
                    'Updates typed editable SlotValues on a Video Production beat slotted module (MJVideo.OnFrame) without invoking LLMs or triggering paid rendering.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        beatId: { type: 'string', description: 'Target BeatID owning the slotted module.' },
                        moduleId: { type: 'string', description: 'Optional explicit SlottedModulesById key.' },
                        slotValues: { type: 'object', description: 'Map of slot keys to updated typed values.' },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['slotValues'],
                },
            },
            {
                name: 'set_narration_line',
                description:
                    'Creates or updates a spoken narration line on a Video or Audio production timeline. Strictly passive text/timing update — never invokes paid TTS.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        lineId: { type: 'string', description: 'Stable LineID (generated when omitted).' },
                        beatId: { type: 'string', description: 'Owning BeatID on the timeline.' },
                        text: { type: 'string', description: 'Display/script text for the narration line.' },
                        speakerId: { type: 'string' },
                        spokenText: { type: 'string' },
                        durationTicks: { type: 'integer', minimum: 0 },
                        pauseBeforeTicks: { type: 'integer', minimum: 0 },
                        pauseAfterTicks: { type: 'integer', minimum: 0 },
                        afterLineId: { type: 'string' },
                        beforeLineId: { type: 'string' },
                        deletedAt: { type: ['string', 'null'] },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['beatId', 'text'],
                },
            },
            {
                name: 'propose_image_iteration',
                description:
                    'Records a planned image generation or edit prompt iteration in Image.IterationsById without executing paid image generation. Call request_rendition explicitly to render.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        iterationId: { type: 'string' },
                        parentIterationId: { type: ['string', 'null'] },
                        prompt: { type: 'string', description: 'Image generation or edit prompt.' },
                        editMode: { type: 'string', enum: ['generate', 'variation', 'inpaint', 'restyle'] },
                        sourceVariantId: { type: 'string' },
                        maskFileId: { type: 'string' },
                        modelName: { type: 'string' },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['prompt'],
                },
            },
            {
                name: 'select_image_variant',
                description:
                    'Marks a generated Image Production variant as the active selection (`IsSelected = true`) and optionally records review notes or label. Never triggers paid generation or publishing.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        variantId: { type: 'string', description: 'Target active VariantID in Image.VariantsById.' },
                        label: { type: 'string' },
                        reviewNotes: { type: 'string' },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['variantId'],
                },
            },
            {
                name: 'set_brand_kit',
                description:
                    'Pins or clears the BrandKitID (and optional BrandKitVersionID / BrandConstraints) on the Media production.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        brandKitId: { type: ['string', 'null'], description: 'MJ: Brand Kits UUID to pin, or null to clear.' },
                        brandKitVersionId: { type: ['string', 'null'] },
                        brandConstraints: { type: 'object' },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['brandKitId'],
                },
            },
            {
                name: 'add_region_annotation',
                description:
                    'Pins a normalized [0..1] region annotation (point or bounding box) onto an active Image Production variant for visual review or @Agent feedback.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        annotationId: { type: 'string' },
                        variantId: { type: 'string' },
                        x: { type: 'number', minimum: 0, maximum: 1 },
                        y: { type: 'number', minimum: 0, maximum: 1 },
                        width: { type: 'number', minimum: 0, maximum: 1 },
                        height: { type: 'number', minimum: 0, maximum: 1 },
                        label: { type: 'string' },
                        note: { type: 'string' },
                        expectedRevisionHash: { type: 'string' },
                    },
                    required: ['variantId', 'x', 'y'],
                },
            },
            {
                name: 'request_rendition',
                description:
                    'Explicitly requests a paid rendition (Image generation/edit, Video render, or Audio briefing export) through the registered Media runtime host after validating the spec and Brand Kit policy.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        recipeKey: { type: 'string', description: 'Optional target recipe key (e.g. image-16x9-png, video-16x9-final, audio-mp3-briefing).' },
                        format: { type: 'string', description: 'Optional output format override (png, webp, svg, mp4, mp3, wav).' },
                        variantCount: { type: 'integer', minimum: 1, maximum: 4 },
                        iterationId: { type: 'string' },
                    },
                },
            },
            {
                name: 'validate_media_project',
                description:
                    'Passive read validating the MediaProjectSpec against schema, 512 KiB size cap, zero-base64/zero-HTML rules, fractional OrderKeys, and Phase 1 audio duration bounds. Never triggers paid rendering.',
                inputSchema: { type: 'object', properties: {} },
            },
        ];
    }

    protected override async invokeSubclassTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext,
    ): Promise<ArtifactToolResult> {
        try {
            const rawStr = typeof artifactContent === 'string' ? artifactContent : artifactContent.toString('utf8');
            const spec = parseMediaProjectSpec(rawStr);

            if (toolName === 'get_media_project') {
                return this.handleGetMediaProject(spec, rawStr);
            }
            if (toolName === 'validate_media_project') {
                return this.handleValidateMediaProject(spec);
            }

            const authError = ensureEditAuthorized(toolName, context);
            if (authError) {
                return { success: false, data: null, errorMessage: authError };
            }

            if (toolName === 'request_rendition') {
                return await this.handleRequestRendition(spec, input, context);
            }

            const revError = checkOptimisticRevision(input, rawStr);
            if (revError) {
                return { success: false, data: null, errorMessage: revError };
            }

            switch (toolName) {
                case 'set_brief':
                    return this.handleSetBrief(spec, input);
                case 'upsert_beat':
                    return this.handleUpsertBeat(spec, input);
                case 'update_beat_slots':
                    return this.handleUpdateBeatSlots(spec, input);
                case 'set_narration_line':
                    return this.handleSetNarrationLine(spec, input);
                case 'propose_image_iteration':
                    return this.handleProposeImageIteration(spec, input);
                case 'select_image_variant':
                    return this.handleSelectImageVariant(spec, input);
                case 'set_brand_kit':
                    return await this.handleSetBrandKit(spec, input, context);
                case 'add_region_annotation':
                    return this.handleAddRegionAnnotation(spec, input);
                default:
                    return { success: false, data: null, errorMessage: `Unknown MediaToolLibrary tool: "${toolName}".` };
            }
        } catch (err) {
            return {
                success: false,
                data: null,
                errorMessage: err instanceof Error ? err.message : 'Media tool execution failed.',
            };
        }
    }

    private handleGetMediaProject(spec: MediaProjectSpec, rawStr: string): ArtifactToolResult {
        if (spec.MediaKind === 'image') {
            return {
                success: true,
                data: {
                    spec,
                    revisionHash: computeContentHash(rawStr),
                    imageSummary: {
                        iterationCount: Object.values(spec.Image.IterationsById).filter((i) => !i.DeletedAt).length,
                        variantCount: Object.values(spec.Image.VariantsById).filter((v) => !v.DeletedAt).length,
                        annotationCount: Object.values(spec.Image.RegionAnnotations).filter((a) => !a.DeletedAt).length,
                    },
                },
            };
        }
        const timeline = ComputeMediaMasterTimeline(spec);
        return {
            success: true,
            data: {
                spec,
                revisionHash: computeContentHash(rawStr),
                timeline: {
                    totalDurationTicks: timeline.TotalDurationTicks,
                    totalDurationSeconds: timeline.TotalDurationSeconds,
                    beatCount: timeline.Beats.length,
                    lineCount: timeline.Lines.length,
                    trackCount: timeline.Tracks.length,
                },
            },
        };
    }

    private handleValidateMediaProject(spec: MediaProjectSpec): ArtifactToolResult {
        const validation = ValidateMediaProjectSpec(spec);
        const timeline = spec.MediaKind === 'image' ? null : ComputeMediaMasterTimeline(spec);
        return {
            success: true,
            data: {
                valid: validation.Valid,
                errors: validation.Errors,
                serializedByteLength: validation.SerializedByteLength,
                mediaKind: spec.MediaKind,
                totalDurationSeconds: timeline ? timeline.TotalDurationSeconds : 0,
            },
        };
    }

    private handleSetBrief(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        const title = readString(input.title);
        if (title) {
            spec.Title = title;
        }
        const briefPatch = readPlainRecord(input.brief);
        if (briefPatch) {
            if (spec.MediaKind === 'image') {
                this.mergeImageBrief(spec, briefPatch);
            } else if (spec.MediaKind === 'audio') {
                this.mergeAudioBrief(spec, briefPatch);
            } else {
                this.mergeVideoBrief(spec, briefPatch);
            }
        }
        return finalizeValidatedMutation(spec, {
            mediaKind: spec.MediaKind,
            title: spec.Title,
        });
    }

    private mergeImageBrief(spec: ImageMediaProjectSpec, patch: Record<string, ArtifactJsonValue | undefined>): void {
        const brief = spec.Image.CreativeBrief;
        const obj = readString(patch.Objective ?? patch.objective);
        const aud = readString(patch.Audience ?? patch.audience);
        const sub = readString(patch.Subject ?? patch.subject);
        const style = readString(patch.StylePreset ?? patch.stylePreset);
        const ratio = readString(patch.AspectRatio ?? patch.aspectRatio);
        const fmt = readString(patch.OutputFormat ?? patch.outputFormat);
        const neg = patch.NegativePrompt ?? patch.negativePrompt;

        if (obj) brief.Objective = obj;
        if (aud) brief.Audience = aud;
        if (sub) brief.Subject = sub;
        if (style) {
            if (!VALID_IMAGE_STYLE_PRESETS.has(style as ImageStylePreset)) {
                throw new Error(`Invalid Image StylePreset "${style}".`);
            }
            brief.StylePreset = style as ImageStylePreset;
        }
        if (ratio) {
            if (!VALID_IMAGE_ASPECT_RATIOS.has(ratio as ImageAspectRatio)) {
                throw new Error(`Invalid Image AspectRatio "${ratio}".`);
            }
            brief.AspectRatio = ratio as ImageAspectRatio;
        }
        if (fmt) {
            if (!VALID_IMAGE_OUTPUT_FORMATS.has(fmt as ImageOutputFormat)) {
                throw new Error(`Invalid Image OutputFormat "${fmt}".`);
            }
            brief.OutputFormat = fmt as ImageOutputFormat;
        }
        if (typeof neg === 'string') {
            brief.NegativePrompt = neg;
        }
    }

    private mergeAudioBrief(
        spec: Extract<MediaProjectSpec, { MediaKind: 'audio' }>,
        patch: Record<string, ArtifactJsonValue | undefined>,
    ): void {
        const brief = spec.Audio.Brief;
        const title = readString(patch.Title ?? patch.title);
        const obj = readString(patch.Objective ?? patch.objective);
        const aud = readString(patch.Audience ?? patch.audience);
        const lang = readString(patch.Language ?? patch.language);
        const style = readString(patch.FormatStyle ?? patch.formatStyle);
        if (title) brief.Title = title;
        if (obj) brief.Objective = obj;
        if (aud) brief.Audience = aud;
        if (lang) brief.Language = lang;
        if (style && ['briefing', 'executive-summary', 'podcast', 'narration', 'custom'].includes(style)) {
            brief.FormatStyle = style as typeof brief.FormatStyle;
        }
    }

    private mergeVideoBrief(
        spec: Extract<MediaProjectSpec, { MediaKind: 'video' }>,
        patch: Record<string, ArtifactJsonValue | undefined>,
    ): void {
        const brief = spec.Video.Brief;
        const oneSentence = readString(patch.OneSentence ?? patch.oneSentence);
        const aud = readString(patch.Audience ?? patch.audience);
        const purpose = readString(patch.Purpose ?? patch.purpose);
        const lang = readString(patch.Language ?? patch.language);
        const targetTicks = readInteger(patch.TargetDurationTicks ?? patch.targetDurationTicks);
        const formats = readStringArray(patch.Formats ?? patch.formats);
        if (oneSentence) brief.OneSentence = oneSentence;
        if (aud) brief.Audience = aud;
        if (purpose) brief.Purpose = purpose;
        if (lang) brief.Language = lang;
        if (targetTicks !== undefined && targetTicks > 0) brief.TargetDurationTicks = targetTicks;
        if (formats && formats.length > 0) {
            const valid = formats.filter((f): f is MediaVideoFormat => VALID_VIDEO_FORMATS.has(f as MediaVideoFormat));
            if (valid.length === 0) {
                throw new Error('Video Brief.Formats must contain valid formats ("16:9", "9:16", "1:1").');
            }
            brief.Formats = valid;
        }
    }

    private handleUpsertBeat(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind === 'image') {
            return { success: false, data: null, errorMessage: 'upsert_beat is only valid for Video or Audio productions.' };
        }
        const beatsById = spec.MediaKind === 'video' ? spec.Video.BeatsById : spec.Audio.BeatsById;
        const beatId = readString(input.beatId) ?? `beat-${randomUUID().slice(0, 8)}`;
        const existing = beatsById[beatId];
        const label = readString(input.label) ?? existing?.Label;
        if (!label) {
            return { success: false, data: null, errorMessage: 'upsert_beat requires a non-empty label for a new beat.' };
        }
        const durationTicks = readInteger(input.durationTicks) ?? existing?.DurationTicks ?? 4000;
        if (durationTicks < 0) {
            return { success: false, data: null, errorMessage: 'durationTicks must be a non-negative integer.' };
        }

        const orderKey = resolveOrderKeyBetweenIds(
            beatsById,
            (b) => b.BeatID,
            readString(input.afterBeatId),
            readString(input.beforeBeatId),
            existing?.OrderKey,
        );

        const nextBeat: MediaBeatSpec = {
            ...(existing ?? {}),
            BeatID: beatId,
            OrderKey: orderKey,
            Label: label,
            DurationTicks: durationTicks,
            ...(readString(input.purpose) !== undefined ? { Purpose: readString(input.purpose) } : {}),
            ...(readStringArray(input.onScreenText) !== undefined ? { OnScreenText: readStringArray(input.onScreenText) } : {}),
            ...(readString(input.slotModuleId) !== undefined ? { SlotModuleID: readString(input.slotModuleId) } : {}),
            ...(typeof input.notes === 'string' ? { Notes: input.notes } : {}),
            ...(input.deletedAt !== undefined
                ? { DeletedAt: typeof input.deletedAt === 'string' ? input.deletedAt : null }
                : {}),
        };
        beatsById[beatId] = nextBeat;

        const timeline = ComputeMediaMasterTimeline(spec);
        return finalizeValidatedMutation(spec, {
            beat: nextBeat,
            timelineDurationSeconds: timeline.TotalDurationSeconds,
        });
    }

    private handleUpdateBeatSlots(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind !== 'video') {
            return { success: false, data: null, errorMessage: 'update_beat_slots is only valid for Video productions.' };
        }
        const rawSlotValues = readPlainRecord(input.slotValues);
        if (!rawSlotValues || Object.keys(rawSlotValues).length === 0) {
            return { success: false, data: null, errorMessage: 'update_beat_slots requires a non-empty slotValues object.' };
        }

        spec.Video.SlottedModulesById = spec.Video.SlottedModulesById ?? {};
        const modulesById = spec.Video.SlottedModulesById;
        const requestedModuleId = readString(input.moduleId);
        const requestedBeatId = readString(input.beatId);

        let targetModule: MediaSlottedBeatModuleSpec | undefined =
            requestedModuleId ? modulesById[requestedModuleId] : undefined;
        if (!targetModule && requestedBeatId) {
            const beat = spec.Video.BeatsById[requestedBeatId];
            if (beat?.SlotModuleID && modulesById[beat.SlotModuleID]) {
                targetModule = modulesById[beat.SlotModuleID];
            } else {
                targetModule = Object.values(modulesById).find((m) => m && m.BeatKey === requestedBeatId);
            }
        }
        if (!targetModule) {
            return {
                success: false,
                data: null,
                errorMessage: `No slotted beat module found for moduleId="${requestedModuleId ?? ''}" / beatId="${requestedBeatId ?? ''}".`,
            };
        }

        const schemaByKey = new Map(targetModule.SlotSchema.map((s) => [s.Key, s]));
        const nextValues: MediaBeatSlotValueMap = { ...(targetModule.SlotValues ?? {}) };
        for (const [key, rawVal] of Object.entries(rawSlotValues)) {
            const def = schemaByKey.get(key);
            if (schemaByKey.size > 0 && !def) {
                return {
                    success: false,
                    data: null,
                    errorMessage: `Unknown slot "${key}" on slotted module "${targetModule.ModuleID}".`,
                };
            }
            const castVal = rawVal as MediaBeatSlotValue;
            if (def) {
                const err = validateSlotValueAgainstSchema(def, castVal);
                if (err) {
                    return { success: false, data: null, errorMessage: err };
                }
            }
            nextValues[key] = castVal;
        }

        targetModule.SlotValues = nextValues;
        const owningBeat = spec.Video.BeatsById[targetModule.BeatKey];
        if (owningBeat) {
            owningBeat.SlotModuleID = targetModule.ModuleID;
            owningBeat.SlotValues = { ...nextValues };
        }

        return finalizeValidatedMutation(spec, {
            moduleId: targetModule.ModuleID,
            beatId: targetModule.BeatKey,
            slotValues: nextValues,
            requiresLlmRecompose: false,
        });
    }

    private handleSetNarrationLine(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind === 'image') {
            return { success: false, data: null, errorMessage: 'set_narration_line is only valid for Video or Audio productions.' };
        }
        const beatId = readString(input.beatId);
        const text = typeof input.text === 'string' ? input.text : undefined;
        if (!beatId || text === undefined) {
            return { success: false, data: null, errorMessage: 'set_narration_line requires beatId and text.' };
        }

        const beatsById = spec.MediaKind === 'video' ? spec.Video.BeatsById : spec.Audio.BeatsById;
        const linesById = spec.MediaKind === 'video' ? spec.Video.NarrationLinesById : spec.Audio.NarrationLinesById;
        const lineMetaById = spec.MediaKind === 'video' ? spec.Video.LineMetaById : spec.Audio.LineMetaById;

        const targetBeat = beatsById[beatId];
        if (!targetBeat || targetBeat.DeletedAt) {
            return { success: false, data: null, errorMessage: `Target beatId "${beatId}" does not exist or is soft-deleted.` };
        }

        const lineId = readString(input.lineId) ?? `line-${randomUUID().slice(0, 8)}`;
        const existingMeta = lineMetaById[lineId];
        const orderKey = resolveOrderKeyBetweenIds(
            lineMetaById,
            (m) => m.LineID,
            readString(input.afterLineId),
            readString(input.beforeLineId),
            existingMeta?.OrderKey,
        );

        const nextMeta: MediaNarrationLineMeta = {
            ...(existingMeta ?? {}),
            LineID: lineId,
            BeatID: beatId,
            OrderKey: orderKey,
            ...(readString(input.speakerId) !== undefined ? { SpeakerID: readString(input.speakerId) } : {}),
            ...(typeof input.spokenText === 'string' ? { SpokenText: input.spokenText } : {}),
            ...(readInteger(input.durationTicks) !== undefined ? { DurationTicks: readInteger(input.durationTicks) } : {}),
            ...(readInteger(input.pauseBeforeTicks) !== undefined ? { PauseBeforeTicks: readInteger(input.pauseBeforeTicks) } : {}),
            ...(readInteger(input.pauseAfterTicks) !== undefined ? { PauseAfterTicks: readInteger(input.pauseAfterTicks) } : {}),
            ...(input.deletedAt !== undefined
                ? { DeletedAt: typeof input.deletedAt === 'string' ? input.deletedAt : null }
                : {}),
        };

        linesById[lineId] = text;
        lineMetaById[lineId] = nextMeta;

        return finalizeValidatedMutation(spec, {
            lineId,
            beatId,
            text,
            meta: nextMeta,
            ttsInvoked: false,
        });
    }

    private handleProposeImageIteration(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind !== 'image') {
            return { success: false, data: null, errorMessage: 'propose_image_iteration is only valid for Image productions.' };
        }
        const prompt = readString(input.prompt);
        if (!prompt) {
            return { success: false, data: null, errorMessage: 'propose_image_iteration requires a non-empty prompt.' };
        }
        const rawMode = readString(input.editMode) ?? 'generate';
        if (!VALID_IMAGE_EDIT_MODES.has(rawMode as ImageEditMode)) {
            return { success: false, data: null, errorMessage: `Invalid editMode "${rawMode}".` };
        }

        const sourceVariantId = readString(input.sourceVariantId);
        if (sourceVariantId) {
            const sourceVar = spec.Image.VariantsById[sourceVariantId];
            if (!sourceVar || sourceVar.DeletedAt) {
                return {
                    success: false,
                    data: null,
                    errorMessage: `SourceVariantID "${sourceVariantId}" does not exist or is soft-deleted.`,
                };
            }
        }

        const iterationId = readString(input.iterationId) ?? `iter-${randomUUID().slice(0, 8)}`;
        const orderKey = resolveOrderKeyBetweenIds(spec.Image.IterationsById, (i) => i.IterationID);
        const iteration: ImageIterationSpec = {
            IterationID: iterationId,
            OrderKey: orderKey,
            ParentIterationID:
                input.parentIterationId === null ? null : (readString(input.parentIterationId) ?? null),
            Prompt: prompt,
            EditMode: rawMode as ImageEditMode,
            ...(sourceVariantId ? { SourceVariantID: sourceVariantId } : {}),
            ...(readString(input.maskFileId) ? { MaskFileID: readString(input.maskFileId) } : {}),
            ...(readString(input.modelName) ? { ModelName: readString(input.modelName) } : {}),
            CreatedAt: new Date().toISOString(),
        };

        spec.Image.IterationsById[iterationId] = iteration;

        return finalizeValidatedMutation(spec, {
            iteration,
            imageGenerationInvoked: false,
            requiresExplicitRenditionRequest: true,
        });
    }

    private handleSelectImageVariant(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind !== 'image') {
            return { success: false, data: null, errorMessage: 'select_image_variant is only valid for Image productions.' };
        }
        const variantId = readString(input.variantId);
        if (!variantId) {
            return { success: false, data: null, errorMessage: 'select_image_variant requires variantId.' };
        }
        const target = spec.Image.VariantsById[variantId];
        if (!target || target.DeletedAt) {
            return {
                success: false,
                data: null,
                errorMessage: `Variant "${variantId}" does not exist or is soft-deleted.`,
            };
        }

        for (const variant of Object.values(spec.Image.VariantsById)) {
            if (!variant) continue;
            variant.IsSelected = variant.VariantID === variantId;
        }
        const label = readString(input.label);
        if (label !== undefined) {
            target.Label = label;
        }
        if (typeof input.reviewNotes === 'string') {
            target.ReviewNotes = input.reviewNotes;
        }

        return finalizeValidatedMutation(spec, {
            selectedVariantId: variantId,
            variant: target,
        });
    }

    private async handleSetBrandKit(
        spec: MediaProjectSpec,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext,
    ): Promise<ArtifactToolResult> {
        const rawKitId = input.brandKitId;
        if (rawKitId === null) {
            delete spec.BrandKitID;
            delete spec.BrandKitVersionID;
            if (spec.MediaKind === 'image') delete spec.Image.CreativeBrief.BrandKitID;
            if (spec.MediaKind === 'audio') delete spec.Audio.Brief.BrandKitID;
            return finalizeValidatedMutation(spec, { brandKitId: null });
        }

        const brandKitId = readString(rawKitId);
        if (!brandKitId || !IsValidUUID(brandKitId)) {
            return { success: false, data: null, errorMessage: 'set_brand_kit requires a valid BrandKitID UUID or null.' };
        }

        const host = GetMediaToolRuntimeHost();
        if (host?.ResolveBrandKits && context?.contextUser && context?.provider) {
            const kits = await host.ResolveBrandKits({
                BrandKitID: brandKitId,
                ContextUser: context.contextUser,
                Provider: context.provider,
            });
            const found = kits.find((k) => UUIDsEqual(k.BrandKit.ID, brandKitId));
            if (!found) {
                return {
                    success: false,
                    data: null,
                    errorMessage: `Brand Kit "${brandKitId}" was not found or is not active.`,
                };
            }
        }

        spec.BrandKitID = brandKitId;
        const versionId = input.brandKitVersionId === null ? undefined : readString(input.brandKitVersionId);
        if (versionId) {
            spec.BrandKitVersionID = versionId;
        } else if (input.brandKitVersionId === null) {
            delete spec.BrandKitVersionID;
        }

        const constraints = readPlainRecord(input.brandConstraints) as MediaBrandConstraints | undefined;
        if (spec.MediaKind === 'image') {
            spec.Image.CreativeBrief.BrandKitID = brandKitId;
            if (constraints) spec.Image.CreativeBrief.BrandConstraints = constraints;
        } else if (spec.MediaKind === 'audio') {
            spec.Audio.Brief.BrandKitID = brandKitId;
            if (constraints) spec.Audio.Brief.BrandConstraints = constraints;
        } else if (constraints) {
            spec.Video.Brief.BrandConstraints = constraints;
        }

        return finalizeValidatedMutation(spec, {
            brandKitId,
            brandKitVersionId: spec.BrandKitVersionID ?? null,
        });
    }

    private handleAddRegionAnnotation(spec: MediaProjectSpec, input: ArtifactToolArgs): ArtifactToolResult {
        if (spec.MediaKind !== 'image') {
            return { success: false, data: null, errorMessage: 'add_region_annotation is only valid for Image productions.' };
        }
        const variantId = readString(input.variantId);
        const x = readNumber(input.x);
        const y = readNumber(input.y);
        const width = readNumber(input.width);
        const height = readNumber(input.height);

        const anchorCheck = ValidateMediaImageRegionAnchor(
            {
                AnchorType: 'ImageRegion',
                VariantID: variantId ?? '',
                X: x,
                Y: y,
                ...(width !== undefined ? { Width: width } : {}),
                ...(height !== undefined ? { Height: height } : {}),
            },
            spec,
        );
        if (!anchorCheck.Valid) {
            return {
                success: false,
                data: null,
                errorMessage: `Invalid ImageRegion annotation: ${anchorCheck.Errors.join('; ')}`,
            };
        }

        const annotationId = readString(input.annotationId) ?? `ann-${randomUUID().slice(0, 8)}`;
        const variant = spec.Image.VariantsById[variantId!];
        const annotation: ImageRegionAnnotation = {
            AnnotationID: annotationId,
            VariantID: variantId!,
            ...(variant?.RenditionID ? { RenditionID: variant.RenditionID } : {}),
            X: x!,
            Y: y!,
            ...(width !== undefined ? { Width: width } : {}),
            ...(height !== undefined ? { Height: height } : {}),
            ...(readString(input.label) ? { Label: readString(input.label) } : {}),
            ...(typeof input.note === 'string' ? { Note: input.note } : {}),
            CreatedAt: new Date().toISOString(),
        };
        spec.Image.RegionAnnotations[annotationId] = annotation;

        return finalizeValidatedMutation(spec, { annotation });
    }

    private async handleRequestRendition(
        spec: MediaProjectSpec,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext,
    ): Promise<ArtifactToolResult> {
        if (!context?.contextUser?.ID || !context.provider || !context.artifactId) {
            return {
                success: false,
                data: null,
                errorMessage: 'request_rendition requires an authenticated caller, provider, and saved Media artifactId.',
            };
        }
        if (context.isEditor !== true) {
            return {
                success: false,
                data: null,
                errorMessage: 'Permission denied: explicit editor permission is required to request a paid rendition.',
            };
        }

        const validation = ValidateMediaProjectSpec(spec);
        if (!validation.Valid) {
            return {
                success: false,
                data: { validationErrors: validation.Errors },
                errorMessage: `Cannot request rendition: MediaProjectSpec is invalid (${validation.Errors.map((e) => e.Message).join('; ')}).`,
            };
        }

        const host = GetMediaToolRuntimeHost();
        if (!host) {
            return {
                success: false,
                data: null,
                errorMessage: 'Media rendition runtime host is not registered.',
            };
        }

        // Enforce Brand Kit selection policy BEFORE spending when host supplies Brand Kit lookup
        if (host.ResolveBrandKits) {
            const activeKits = await host.ResolveBrandKits({
                BrandKitID: spec.BrandKitID,
                ContextUser: context.contextUser,
                Provider: context.provider,
            });
            const policy = ResolveMediaBrandKitPolicy(activeKits, spec.BrandKitID ?? null);
            if (policy.Mode === 'selection-required') {
                return {
                    success: true,
                    data: {
                        Queued: false,
                        Status: 'BrandKitSelectionRequired',
                        BrandKitSelectionRequired: true,
                        BrandKitCandidates: policy.Candidates.map((c) => ({
                            ID: c.BrandKit.ID,
                            Name: c.BrandKit.Name ?? c.BrandKit.ID,
                        })),
                        Message: policy.Notice,
                    },
                };
            }
        }

        const outcome = await host.RequestRendition({
            Spec: spec,
            ArtifactID: context.artifactId,
            ...(readString(input.recipeKey) ? { RecipeKey: readString(input.recipeKey) } : {}),
            ...(readString(input.format) ? { Format: readString(input.format) } : {}),
            ...(readInteger(input.variantCount) !== undefined ? { VariantCount: readInteger(input.variantCount) } : {}),
            ...(readString(input.iterationId) ? { IterationID: readString(input.iterationId) } : {}),
            ContextUser: context.contextUser,
            Provider: context.provider,
            AgentRunID: context.agentRunId,
            AgentName: context.agentName,
        });

        return {
            success: true,
            data: outcome,
        };
    }
}

/** Tree-shaking prevention loader for {@link MediaToolLibrary}. */
export function LoadMediaToolLibrary(): void {
    void MediaToolLibrary;
}
