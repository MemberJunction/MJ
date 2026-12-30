/**
 * @fileoverview Cohesive schema definitions, input parsing/validation helpers, and artifact
 * type/synthesis routing utilities for {@link MediaToolLibrary} and the media artifact family.
 *
 * Extracted from `MediaToolLibrary.ts`, `GovernedArtifactService.ts`, and `ArtifactToolManager.ts`
 * to keep each module focused and well within the repository file-size standard.
 */

import { createHash, randomUUID } from 'node:crypto';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseArtifactToolLibrary,
    type ArtifactJsonValue,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    ArtifactSynthesisEngine,
    type ArtifactSynthesisTargetKind,
} from '@memberjunction/core-entities';
import {
    CompareOrderKeys,
    ContainsProhibitedMediaDataUri,
    ContainsProhibitedRawHtmlBlob,
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    GenerateOrderKeyBetween,
    IsMediaArtifactTypeName,
    SortByOrderKey,
    ValidateMediaProjectSpec,
    type MediaBeatSlotDefinition,
    type MediaBeatSlotValue,
    type MediaKind,
    type MediaProjectSpec,
    type MediaSpeakerSpec,
} from '@memberjunction/artifacts-core';

const CONTENT_HASH_HEX_LENGTH = 16; // 64-bit SHA-256 prefix matching other ArtifactToolLibrary revision hashes

/** Static JSON schema definitions for all semantic {@link MediaToolLibrary} tools. */
export const MEDIA_TOOL_DEFINITIONS: readonly ArtifactToolDefinition[] = [
    {
        name: 'get_media_project',
        Mutates: false,
        Permission: 'read',
        description:
            'Passive read returning the structured MediaProjectSpec summary, Brand Kit metadata, derived timeline (for Video/Audio), or iterations/variants/annotations (for Image). Never triggers paid rendering, TTS, or image generation.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'set_brief',
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        name: 'set_speaker',
        Mutates: true,
        Permission: 'edit',
        description:
            'Creates, updates, or soft-deletes a voice speaker (TTS model, vendor, Provider, VoiceID, optional tuning) on a Video or Audio production. Never invokes paid TTS.',
        inputSchema: {
            type: 'object',
            properties: {
                speakerId: { type: 'string', description: 'Stable SpeakerID (generated when omitted).' },
                name: { type: 'string', description: 'Human-readable speaker name (e.g. "Host", "Narrator").' },
                role: { type: 'string' },
                provider: { type: 'string', description: 'TTS provider name (e.g. "ElevenLabs", "OpenAI", "Google").' },
                voiceId: { type: 'string', description: 'Provider-specific voice identifier.' },
                voiceName: { type: 'string', description: 'Optional human-readable voice display name.' },
                ttsModelId: { type: 'string', description: 'Optional MJ: AI Models.ID pinning the TTS model for this speaker.' },
                ttsModelName: { type: 'string', description: 'Optional display name matching ttsModelId.' },
                ttsVendorId: { type: 'string', description: 'Optional MJ: AI Vendors.ID when multiple vendors serve the model.' },
                ttsVendorName: { type: 'string', description: 'Optional display name matching ttsVendorId.' },
                language: { type: 'string' },
                speakingRate: { type: 'number', exclusiveMinimum: 0 },
                stability: { type: 'number', minimum: 0, maximum: 1 },
                similarityBoost: { type: 'number', minimum: 0, maximum: 1 },
                style: { type: 'number', minimum: 0, maximum: 1 },
                useSpeakerBoost: { type: 'boolean' },
                instructions: { type: 'string', description: 'Optional delivery/tone instructions for instruction-capable TTS models.' },
                deletedAt: { type: ['string', 'null'] },
                expectedRevisionHash: { type: 'string' },
            },
        },
    },
    {
        name: 'set_narration_settings',
        Mutates: true,
        Permission: 'edit',
        description:
            'Configures production-level TTS model, vendor, voice, Brand Kit inheritance, and audio tuning settings on a Video or Audio production without invoking paid TTS.',
        inputSchema: {
            type: 'object',
            properties: {
                inheritFromBrandKit: { type: 'boolean', description: 'When true, inherit default voice/model from the active Brand Kit.' },
                ttsModelId: { type: 'string', description: 'MJ: AI Models.ID for the chosen active TTS model.' },
                ttsModelName: { type: 'string' },
                ttsVendorId: { type: 'string', description: 'Optional preferred MJ: AI Vendors.ID.' },
                ttsVendorName: { type: 'string' },
                provider: { type: 'string' },
                voiceId: { type: 'string' },
                voiceName: { type: 'string' },
                speed: { type: 'number', minimum: 0.5, maximum: 2.0 },
                stability: { type: 'number', minimum: 0, maximum: 1 },
                similarityBoost: { type: 'number', minimum: 0, maximum: 1 },
                style: { type: 'number', minimum: 0, maximum: 1 },
                useSpeakerBoost: { type: 'boolean' },
                instructions: { type: 'string' },
                expectedRevisionHash: { type: 'string' },
            },
        },
    },
    {
        name: 'propose_image_iteration',
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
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
        Mutates: true,
        Permission: 'edit',
        description:
            'Explicitly requests a paid rendition (Image generation/edit, Video render, or Audio briefing export) through the registered Media runtime host after validating the spec and Brand Kit policy.',
        inputSchema: {
            type: 'object',
            properties: {
                recipeKey: { type: 'string', description: 'Optional target recipe key (e.g. image-16x9-png, video-16x9-final, audio-mp3-briefing).' },
                format: { type: 'string', description: 'Optional output format override (png, webp, mp4, mp3, wav).' },
                variantCount: { type: 'integer', minimum: 1, maximum: 4 },
                iterationId: { type: 'string' },
            },
        },
    },
    {
        name: 'validate_media_project',
        Mutates: false,
        Permission: 'read',
        description:
            'Passive read validating the MediaProjectSpec against schema, 512 KiB size cap, zero-base64/zero-HTML rules, fractional OrderKeys, and Phase 1 audio duration bounds. Never triggers paid rendering.',
        inputSchema: { type: 'object', properties: {} },
    },
];

export function ReadMediaToolString(val: ArtifactJsonValue | undefined): string | undefined {
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function ReadMediaToolNumber(val: ArtifactJsonValue | undefined): number | undefined {
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function ReadMediaToolInteger(val: ArtifactJsonValue | undefined): number | undefined {
    return typeof val === 'number' && Number.isInteger(val) ? val : undefined;
}

export function ReadMediaToolStringArray(val: ArtifactJsonValue | undefined): string[] | undefined {
    if (!Array.isArray(val)) return undefined;
    return val.filter((item): item is string => typeof item === 'string');
}

export function ReadMediaToolPlainRecord(
    val: ArtifactJsonValue | undefined,
): Record<string, ArtifactJsonValue | undefined> | undefined {
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, ArtifactJsonValue | undefined>;
    }
    return undefined;
}

export function ParseMediaProjectSpecContent(content: string | Buffer): MediaProjectSpec {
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

export function ComputeMediaContentHash(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, CONTENT_HASH_HEX_LENGTH);
}

export function EnsureMediaEditAuthorized(
    toolName: string,
    context?: ArtifactToolExecutionContext,
): string | null {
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

export function CheckMediaOptimisticRevision(
    input: ArtifactToolArgs,
    rawContent: string,
): string | null {
    const expected = ReadMediaToolString(input.expectedRevisionHash);
    if (!expected) {
        return null;
    }
    const actual = ComputeMediaContentHash(rawContent);
    if (expected !== actual) {
        return `Revision conflict: expectedRevisionHash "${expected}" does not match current revision "${actual}". Re-read with get_media_project and retry.`;
    }
    return null;
}

export function ResolveMediaOrderKeyBetweenIds<T extends { OrderKey: string; DeletedAt?: string | null }>(
    itemsById: Record<string, T>,
    idSelector: (item: T) => string,
    afterId?: string,
    beforeId?: string,
    existingOrderKey?: string,
    movingItemId?: string,
): string {
    if (!afterId && !beforeId && existingOrderKey) {
        return existingOrderKey;
    }
    const active = SortByOrderKey(
        Object.values(itemsById).filter((item) => item && !item.DeletedAt && (!movingItemId || idSelector(item) !== movingItemId)),
        (a, b) => CompareOrderKeys(idSelector(a), idSelector(b)),
    );
    if (afterId || beforeId) {
        let afterIdx = -1;
        let beforeIdx = -1;
        if (afterId) {
            afterIdx = active.findIndex((item) => idSelector(item) === afterId);
            if (afterIdx === -1) {
                throw new Error(`Anchor ID "${afterId}" does not exist or is soft-deleted.`);
            }
        }
        if (beforeId) {
            beforeIdx = active.findIndex((item) => idSelector(item) === beforeId);
            if (beforeIdx === -1) {
                throw new Error(`Anchor ID "${beforeId}" does not exist or is soft-deleted.`);
            }
        }
        if (afterIdx !== -1 && beforeIdx !== -1) {
            if (afterIdx >= beforeIdx) {
                throw new Error(`Anchor "${afterId}" must precede anchor "${beforeId}".`);
            }
            return GenerateOrderKeyBetween(active[afterIdx].OrderKey, active[beforeIdx].OrderKey);
        }
        if (afterIdx !== -1) {
            const lower = active[afterIdx].OrderKey;
            const upper = afterIdx + 1 < active.length ? active[afterIdx + 1].OrderKey : null;
            return GenerateOrderKeyBetween(lower, upper);
        }
        const lower = beforeIdx > 0 ? active[beforeIdx - 1].OrderKey : null;
        const upper = active[beforeIdx].OrderKey;
        return GenerateOrderKeyBetween(lower, upper);
    }
    const last = active.length > 0 ? active[active.length - 1] : undefined;
    return GenerateOrderKeyBetween(last?.OrderKey ?? null, null);
}

export function ValidateMediaSlotValueAgainstSchema(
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

export function FinalizeValidatedMediaMutation(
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
            revisionHash: ComputeMediaContentHash(updatedContent),
        },
    };
}

const MEDIA_CANONICAL_TYPE_ALIAS_MAP: Readonly<Record<string, string>> = {
    'image production': 'Image Production',
    image: 'Image Production',
    'video production': 'Video Production',
    video: 'Video Production',
    'audio production': 'Audio Production',
    audio: 'Audio Production',
    'audio briefing': 'Audio Production',
    media: 'Media',
};

/** Maps lower-cased media artifact aliases onto canonical `MJ: Artifact Types` names. */
export function ResolveMediaCanonicalArtifactTypeName(lowerName: string): string | null {
    return MEDIA_CANONICAL_TYPE_ALIAS_MAP[lowerName] ?? null;
}

/** Resolves `MediaToolLibrary` through `ClassFactory` (or fallback factory) for any Media type name. */
export function ResolveMediaArtifactToolLibraryFallback(
    typeName: string,
    fallbackFactory: () => BaseArtifactToolLibrary,
): BaseArtifactToolLibrary | null {
    if (!IsMediaArtifactTypeName(typeName)) {
        return null;
    }
    const mediaLib = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
        BaseArtifactToolLibrary,
        'MediaToolLibrary',
    );
    return mediaLib ?? fallbackFactory();
}

/** Result of normalizing a synthesis target kind from untrusted tool input. */
export interface SynthesisTargetKindResolution {
    TargetKind?: ArtifactSynthesisTargetKind;
    ErrorMessage?: string;
}

/** Normalizes a synthesis `targetKind` tool argument without throwing into tool callers. */
export function NormalizeSynthesisTargetKindSafe(rawTargetKind: unknown): SynthesisTargetKindResolution {
    try {
        const targetKind = ArtifactSynthesisEngine.Instance.NormalizeTargetKind(
            typeof rawTargetKind === 'string' ? rawTargetKind : 'presentation',
        );
        return { TargetKind: targetKind };
    } catch (err) {
        return {
            ErrorMessage: err instanceof Error ? err.message : 'Unsupported targetKind for synthesis.',
        };
    }
}

const MEDIA_MIME_TYPE_BY_ARTIFACT_TYPE: Readonly<Record<string, { MimeType: string; ExpectedKind?: MediaKind }>> = {
    'Image Production': { MimeType: 'application/vnd.mj.image-production+json', ExpectedKind: 'image' },
    'Video Production': { MimeType: 'application/vnd.mj.video-production+json', ExpectedKind: 'video' },
    'Audio Production': { MimeType: 'application/vnd.mj.audio-production+json', ExpectedKind: 'audio' },
    Media: { MimeType: 'application/vnd.mj.media+json' },
};

const DEFAULT_INITIAL_VIDEO_DURATION_TICKS = 30_000; // Standard 30-second initial Video Production target duration

/**
 * Builds and validates initial `MediaProjectSpec` JSON + canonical MIME type for Media-family
 * artifacts (`Image Production`, `Video Production`, `Audio Production`, `Media`).
 * Returns `null` when `normalizedTypeName` is not a Media artifact type.
 */
export function BuildInitialMediaContent(
    normalizedTypeName: string,
    title: string,
    providedContent?: string | ArtifactToolArgs,
): { content: string; mimeType: string } | null {
    const entry = MEDIA_MIME_TYPE_BY_ARTIFACT_TYPE[normalizedTypeName];
    if (!entry) {
        return null;
    }

    const hasStringContent = typeof providedContent === 'string' && providedContent.trim().length > 0;
    const hasObjectContent = Boolean(providedContent && typeof providedContent === 'object');
    if (hasStringContent || hasObjectContent) {
        const rawJson = hasStringContent ? (providedContent as string) : JSON.stringify(providedContent);
        const parsed = ParseMediaProjectSpecContent(rawJson);
        if (entry.ExpectedKind && parsed.MediaKind !== entry.ExpectedKind) {
            throw new Error(
                `Invalid ${normalizedTypeName} content: expected MediaKind "${entry.ExpectedKind}" but received "${parsed.MediaKind}".`,
            );
        }
        const validation = ValidateMediaProjectSpec(parsed);
        if (!validation.Valid) {
            throw new Error(
                `Invalid ${normalizedTypeName} content: ${validation.Errors.map((e) => `${e.Path}: ${e.Message}`).join('; ')}`,
            );
        }
        return { content: JSON.stringify(parsed, null, 2), mimeType: entry.MimeType };
    }

    const cleanTitle = title.trim() || `Untitled ${normalizedTypeName}`;
    const targetKind: MediaKind = entry.ExpectedKind ?? 'image';
    const projectId = `media-${targetKind}-${randomUUID().slice(0, 8)}`;
    let spec: MediaProjectSpec;
    if (targetKind === 'video') {
        spec = CreateVideoMediaProjectSpec(projectId, cleanTitle, {
            OneSentence: cleanTitle,
            Audience: 'General',
            Purpose: cleanTitle,
            TargetDurationTicks: DEFAULT_INITIAL_VIDEO_DURATION_TICKS,
            Formats: ['16:9'],
        });
    } else if (targetKind === 'audio') {
        spec = CreateAudioMediaProjectSpec(projectId, cleanTitle, {
            Title: cleanTitle,
            Objective: cleanTitle,
            Audience: 'General',
            FormatStyle: 'briefing',
        });
    } else {
        spec = CreateImageMediaProjectSpec(projectId, cleanTitle, {
            Objective: cleanTitle,
            Audience: 'General',
            Subject: cleanTitle,
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
    }
    return { content: JSON.stringify(spec, null, 2), mimeType: entry.MimeType };
}

function readUnitRangeNumber(
    raw: ArtifactJsonValue | undefined,
    fieldName: string,
    toolName: string,
): { Value?: number; Error?: string } {
    if (raw === undefined) {
        return {};
    }
    const num = ReadMediaToolNumber(raw);
    if (num === undefined || num < 0 || num > 1) {
        return { Error: `${toolName} ${fieldName} must be a finite number between 0 and 1.` };
    }
    return { Value: num };
}

/** Applies the `set_speaker` tool mutation on Video or Audio productions and invalidates stale line audio when voice settings change. */
export function ApplySetSpeakerMutation(
    spec: MediaProjectSpec,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    if (spec.MediaKind === 'image') {
        return { success: false, data: null, errorMessage: 'set_speaker is only valid for Video or Audio productions.' };
    }
    const speakersById = spec.MediaKind === 'video' ? spec.Video.SpeakersById : spec.Audio.SpeakersById;
    const lineMetaById = spec.MediaKind === 'video' ? spec.Video.LineMetaById : spec.Audio.LineMetaById;

    const speakerId = ReadMediaToolString(input.speakerId) ?? `speaker-${randomUUID().slice(0, 8)}`;
    const existing = speakersById[speakerId];
    const name = ReadMediaToolString(input.name) ?? existing?.Name ?? speakerId;
    const ttsModelId = ReadMediaToolString(input.ttsModelId) ?? existing?.TTSModelID;
    const ttsModelName = ReadMediaToolString(input.ttsModelName) ?? existing?.TTSModelName;
    const ttsVendorId = ReadMediaToolString(input.ttsVendorId) ?? existing?.TTSVendorID;
    const ttsVendorName = ReadMediaToolString(input.ttsVendorName) ?? existing?.TTSVendorName;
    const provider = ReadMediaToolString(input.provider) ?? ttsVendorName ?? existing?.Provider;
    const voiceId = ReadMediaToolString(input.voiceId) ?? existing?.VoiceID;
    const voiceName = ReadMediaToolString(input.voiceName) ?? existing?.VoiceName;

    if ((!provider && !ttsModelId) || !voiceId) {
        return {
            success: false,
            data: null,
            errorMessage: 'set_speaker requires non-empty provider (or ttsModelId) and voiceId.',
        };
    }

    const speakingRate = ReadMediaToolNumber(input.speakingRate);
    if (input.speakingRate !== undefined && (speakingRate === undefined || speakingRate <= 0)) {
        return {
            success: false,
            data: null,
            errorMessage: 'set_speaker speakingRate must be a finite positive number.',
        };
    }

    const stability = readUnitRangeNumber(input.stability, 'stability', 'set_speaker');
    if (stability.Error) return { success: false, data: null, errorMessage: stability.Error };
    const similarityBoost = readUnitRangeNumber(input.similarityBoost, 'similarityBoost', 'set_speaker');
    if (similarityBoost.Error) return { success: false, data: null, errorMessage: similarityBoost.Error };
    const style = readUnitRangeNumber(input.style, 'style', 'set_speaker');
    if (style.Error) return { success: false, data: null, errorMessage: style.Error };
    const useSpeakerBoost = typeof input.useSpeakerBoost === 'boolean' ? input.useSpeakerBoost : undefined;
    const instructions = ReadMediaToolString(input.instructions);

    const voiceChanged =
        Boolean(existing) &&
        (existing.Provider !== (provider ?? '') ||
            existing.VoiceID !== voiceId ||
            (ttsModelId !== undefined && ttsModelId !== existing.TTSModelID) ||
            (ttsVendorId !== undefined && ttsVendorId !== existing.TTSVendorID) ||
            (speakingRate !== undefined && speakingRate !== existing.SpeakingRate) ||
            (stability.Value !== undefined && stability.Value !== existing.Stability) ||
            (similarityBoost.Value !== undefined && similarityBoost.Value !== existing.SimilarityBoost) ||
            (style.Value !== undefined && style.Value !== existing.Style) ||
            (useSpeakerBoost !== undefined && useSpeakerBoost !== existing.UseSpeakerBoost) ||
            (instructions !== undefined && instructions !== existing.Instructions));

    const nextSpeaker: MediaSpeakerSpec = {
        ...(existing ?? {}),
        SpeakerID: speakerId,
        Name: name,
        Provider: provider ?? '',
        VoiceID: voiceId,
        ...(voiceName !== undefined ? { VoiceName: voiceName } : {}),
        ...(ttsModelId !== undefined ? { TTSModelID: ttsModelId } : {}),
        ...(ttsModelName !== undefined ? { TTSModelName: ttsModelName } : {}),
        ...(ttsVendorId !== undefined ? { TTSVendorID: ttsVendorId } : {}),
        ...(ttsVendorName !== undefined ? { TTSVendorName: ttsVendorName } : {}),
        ...(ReadMediaToolString(input.role) !== undefined ? { Role: ReadMediaToolString(input.role) } : {}),
        ...(ReadMediaToolString(input.language) !== undefined ? { Language: ReadMediaToolString(input.language) } : {}),
        ...(speakingRate !== undefined ? { SpeakingRate: speakingRate } : {}),
        ...(stability.Value !== undefined ? { Stability: stability.Value } : {}),
        ...(similarityBoost.Value !== undefined ? { SimilarityBoost: similarityBoost.Value } : {}),
        ...(style.Value !== undefined ? { Style: style.Value } : {}),
        ...(useSpeakerBoost !== undefined ? { UseSpeakerBoost: useSpeakerBoost } : {}),
        ...(instructions !== undefined ? { Instructions: instructions } : {}),
        ...(input.deletedAt !== undefined
            ? { DeletedAt: typeof input.deletedAt === 'string' ? input.deletedAt : null }
            : {}),
    };
    speakersById[speakerId] = nextSpeaker;

    if (voiceChanged) {
        const activeSpeakers = Object.values(speakersById).filter((s) => s && !s.DeletedAt);
        const isSoleDefaultSpeaker = activeSpeakers.length === 1 && activeSpeakers[0]?.SpeakerID === speakerId;
        for (const meta of Object.values(lineMetaById)) {
            if (!meta || meta.DeletedAt) continue;
            if (meta.SpeakerID === speakerId || (!meta.SpeakerID && isSoleDefaultSpeaker)) {
                delete meta.AudioFileID;
                delete meta.StagedPath;
                delete meta.DurationTicks;
            }
        }
    }

    return FinalizeValidatedMediaMutation(spec, {
        speaker: nextSpeaker,
        ttsInvoked: false,
    });
}

/** Applies the `set_narration_settings` tool mutation on Video or Audio productions and invalidates stale line audio. */
export function ApplySetNarrationSettingsMutation(
    spec: MediaProjectSpec,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    if (spec.MediaKind === 'image') {
        return { success: false, data: null, errorMessage: 'set_narration_settings is only valid for Video or Audio productions.' };
    }
    const speed = ReadMediaToolNumber(input.speed);
    if (input.speed !== undefined && (speed === undefined || speed < 0.5 || speed > 2.0)) {
        return { success: false, data: null, errorMessage: 'set_narration_settings speed must be between 0.5 and 2.0.' };
    }
    const stability = readUnitRangeNumber(input.stability, 'stability', 'set_narration_settings');
    if (stability.Error) return { success: false, data: null, errorMessage: stability.Error };
    const similarityBoost = readUnitRangeNumber(input.similarityBoost, 'similarityBoost', 'set_narration_settings');
    if (similarityBoost.Error) return { success: false, data: null, errorMessage: similarityBoost.Error };
    const style = readUnitRangeNumber(input.style, 'style', 'set_narration_settings');
    if (style.Error) return { success: false, data: null, errorMessage: style.Error };

    const targetContainer = spec.MediaKind === 'video' ? spec.Video : spec.Audio;
    const prev = targetContainer.NarrationSettings ?? {};
    const nextVendorName = ReadMediaToolString(input.ttsVendorName) ?? ReadMediaToolString(input.provider);
    const next = {
        ...prev,
        ...(typeof input.inheritFromBrandKit === 'boolean' ? { InheritFromBrandKit: input.inheritFromBrandKit } : {}),
        ...(ReadMediaToolString(input.ttsModelId) !== undefined ? { TTSModelID: ReadMediaToolString(input.ttsModelId) } : {}),
        ...(ReadMediaToolString(input.ttsModelName) !== undefined ? { TTSModelName: ReadMediaToolString(input.ttsModelName) } : {}),
        ...(ReadMediaToolString(input.ttsVendorId) !== undefined ? { TTSVendorID: ReadMediaToolString(input.ttsVendorId) } : {}),
        ...(nextVendorName !== undefined ? { TTSVendorName: nextVendorName } : {}),
        ...(ReadMediaToolString(input.voiceId) !== undefined ? { VoiceID: ReadMediaToolString(input.voiceId) } : {}),
        ...(ReadMediaToolString(input.voiceName) !== undefined ? { VoiceName: ReadMediaToolString(input.voiceName) } : {}),
        ...(speed !== undefined ? { Speed: speed } : {}),
        ...(stability.Value !== undefined ? { Stability: stability.Value } : {}),
        ...(similarityBoost.Value !== undefined ? { SimilarityBoost: similarityBoost.Value } : {}),
        ...(style.Value !== undefined ? { Style: style.Value } : {}),
        ...(typeof input.useSpeakerBoost === 'boolean' ? { UseSpeakerBoost: input.useSpeakerBoost } : {}),
        ...(ReadMediaToolString(input.instructions) !== undefined ? { Instructions: ReadMediaToolString(input.instructions) } : {}),
    };

    const changed = JSON.stringify(prev) !== JSON.stringify(next);
    targetContainer.NarrationSettings = next;

    if (changed) {
        const lineMetaById = targetContainer.LineMetaById;
        for (const meta of Object.values(lineMetaById)) {
            if (!meta || meta.DeletedAt) continue;
            delete meta.AudioFileID;
            delete meta.StagedPath;
            delete meta.DurationTicks;
        }
    }

    return FinalizeValidatedMediaMutation(spec, {
        narrationSettings: next,
        ttsInvoked: false,
    });
}

/** Collects non-empty warning strings surfaced on tool step result payloads (e.g. partial rendition failures). */
export function CollectStepResultWarnings(
    stepResults: ReadonlyArray<{ data: ArtifactToolResult['data'] }>,
): string[] {
    const warnings: string[] = [];
    for (const step of stepResults) {
        if (step.data && typeof step.data === 'object' && !Array.isArray(step.data)) {
            const rawWarnings = (step.data as ArtifactToolArgs).warnings;
            if (Array.isArray(rawWarnings)) {
                for (const warning of rawWarnings) {
                    if (typeof warning === 'string' && warning.trim().length > 0) {
                        warnings.push(warning);
                    }
                }
            }
        }
    }
    return warnings;
}
