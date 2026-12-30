/**
 * @fileoverview Cohesive helpers for {@link ServerMediaToolRuntimeHost}:
 * - Input-based SHA-256 digests and structural fingerprints for Audio and Video renditions (F-3, F-8)
 * - Published-preserving idempotent `MJ: Artifact Renditions` lookup & upsert (F-8)
 * - Automatic default speaker resolution from Brand Kit TTS voice or active TTS models (F-4)
 * - Image iteration `ModelName` -> active `MJ: AI Models.ID` resolution (F-7)
 * - Stem-digest filename extraction and slotted-edit diffing (F-1, F-3)
 *
 * @module @memberjunction/video-studio
 */

import { createHash } from 'node:crypto';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJArtifactRenditionEntity,
    MJFileEntity,
    MJFileEntityRecordLinkEntity,
    type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CompareOrderKeys,
    SortByOrderKey,
    type AudioMediaProjectSpec,
    type ImageIterationSpec,
    type ImageMediaProjectSpec,
    type MediaBrandKitPolicyResult,
    type MediaSpeakerSpec,
    type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import type {
    BeatSlotEdit,
    SlottedBeatModuleSpec,
    VideoCompositionSource,
    VideoFormat,
    VideoGenerationSpec,
    VideoGateId,
} from '@memberjunction/video-studio-core';
import { NARRATION_STEM_FILE_PREFIX } from '../narration/narration-stem-cache.js';

/** Default ElevenLabs Rachel voice ID used when ElevenLabs is the active TTS provider with no explicit voice pinned. */
const DEFAULT_ELEVENLABS_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';

/** Default OpenAI TTS voice ID used when OpenAI is the active TTS provider with no explicit voice pinned. */
const DEFAULT_OPENAI_VOICE_ID = 'coral';

/** Default Google Gemini TTS voice ID used when Google Gemini is the active TTS provider with no explicit voice pinned. */
const DEFAULT_GEMINI_VOICE_ID = 'Kore';

/** Archived `Output.Source` payload stored in `MJ: Files` so slot-only edits re-render without LLMs. */
export interface ArchivedVideoSourceBundle {
    Source: Partial<Record<VideoFormat, VideoCompositionSource>>;
    LastRenderedSlotValuesByModuleId?: Record<string, Record<string, unknown>>;
}

/** Existing `MJ: Artifact Renditions` row projection returned by {@link FindExistingMediaRendition}. */
export interface ExistingMediaRenditionRow {
    ID: string;
    FileID?: string | null;
    Status: MJArtifactRenditionEntity['Status'];
    Format?: string | null;
    Width?: number | null;
    Height?: number | null;
    DurationSeconds?: number | null;
    SizeBytes?: number | null;
    EvidenceJSON?: string | null;
}

/** Outcome returned by {@link UpsertMediaRenditionRow}, preserving immutable `Published` renditions. */
export interface UpsertMediaRenditionOutcome {
    RenditionID: string;
    FileID: string;
    Status: MJArtifactRenditionEntity['Status'];
    PreservedPublished: boolean;
}

/** Computes a 64-character lowercase SHA-256 hex digest over raw bytes. */
export function ComputeBufferSha256(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

/** Extracts a 64-character SHA-256 stem digest from a `narration-stem-<digest>.mp3` path or file name. */
export function ExtractStemDigestFromFileName(fileNameOrPath: string | null | undefined): string | null {
    if (typeof fileNameOrPath !== 'string' || !fileNameOrPath.trim()) {
        return null;
    }
    const base = fileNameOrPath.trim().split('/').pop() ?? '';
    if (!base.startsWith(NARRATION_STEM_FILE_PREFIX) || !base.endsWith('.mp3')) {
        return null;
    }
    const inner = base.slice(NARRATION_STEM_FILE_PREFIX.length, -4).toLowerCase();
    return /^[a-f0-9]{64}$/.test(inner) ? inner : null;
}

function canonicalizeObjectKeys(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalizeObjectKeys);
    }
    if (value !== null && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(record).sort()) {
            const child = record[key];
            if (child !== undefined) {
                out[key] = canonicalizeObjectKeys(child);
            }
        }
        return out;
    }
    return value;
}

/**
 * Computes a deterministic SHA-256 structural fingerprint of a `VideoMediaProjectSpec` excluding
 * editable `SlotValues`, `RenditionsById`, `OutputManifest`, and timestamps.
 *
 * When two video specs share the same structural fingerprint and a prior `SourceArchiveFileID` exists,
 * only slot values changed so rendering can run deterministically via `ApplySlottedBeatEditsWithoutLlm`
 * with zero LLM/agent calls.
 */
export function ComputeVideoStructuralFingerprint(spec: VideoMediaProjectSpec): string {
    const activeBeats = SortByOrderKey(
        Object.values(spec.Video.BeatsById).filter((b) => b && !b.DeletedAt),
        (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
    ).map((b) => ({
        BeatID: b.BeatID,
        OrderKey: b.OrderKey,
        Label: b.Label,
        DurationTicks: b.DurationTicks,
        GapBeforeTicks: b.GapBeforeTicks ?? null,
        StartTicksOverride: b.StartTicksOverride ?? null,
        Purpose: b.Purpose ?? null,
        OnScreenText: b.OnScreenText ?? [],
        DataRefs: b.DataRefs ?? [],
        AssetRefs: b.AssetRefs ?? [],
        NarrationKey: b.NarrationKey ?? null,
    }));

    const activeLines = SortByOrderKey(
        Object.values(spec.Video.LineMetaById).filter((m) => m && !m.DeletedAt),
        (a, b) => CompareOrderKeys(a.LineID, b.LineID),
    ).map((m) => ({
        LineID: m.LineID,
        BeatID: m.BeatID,
        OrderKey: m.OrderKey,
        SpeakerID: m.SpeakerID ?? null,
        Text: spec.Video.NarrationLinesById[m.LineID] ?? '',
        SpokenText: m.SpokenText ?? null,
        AudioFileID: m.AudioFileID ?? null,
        DurationTicks: m.DurationTicks ?? null,
        PauseBeforeTicks: m.PauseBeforeTicks ?? null,
        PauseAfterTicks: m.PauseAfterTicks ?? null,
    }));

    const activeSpeakers = Object.values(spec.Video.SpeakersById)
        .filter((s) => s && !s.DeletedAt)
        .sort((a, b) => CompareOrderKeys(a.SpeakerID, b.SpeakerID));

    const activeTracks = SortByOrderKey(
        Object.values(spec.Video.AudioTracksById).filter((t) => t && !t.DeletedAt),
        (a, b) => CompareOrderKeys(a.TrackID, b.TrackID),
    );

    const activeSources = Object.values(spec.SourcesById)
        .filter((s) => s && !s.DeletedAt)
        .sort((a, b) => CompareOrderKeys(a.SourceID, b.SourceID));

    const activeBindings = Object.values(spec.DataBindingsById)
        .filter((b) => b && !b.DeletedAt)
        .sort((a, b) => CompareOrderKeys(a.BindingID, b.BindingID));

    const moduleStructures = Object.entries(spec.Video.SlottedModulesById ?? {})
        .filter(([, m]) => Boolean(m))
        .sort(([a], [b]) => CompareOrderKeys(a, b))
        .map(([id, m]) => ({
            ModuleID: id,
            BeatKey: m.BeatKey,
            EntryFile: m.EntryFile ?? null,
            TemplateKind: m.TemplateKind ?? null,
            SlotSchema: m.SlotSchema,
        }));

    const payload = canonicalizeObjectKeys({
        BrandKitID: spec.BrandKitID ?? null,
        BrandKitVersionID: spec.BrandKitVersionID ?? null,
        CompanyID: spec.Video.CompanyID ?? null,
        Brief: spec.Video.Brief,
        CaptionsMode: spec.Video.CaptionsMode,
        NarrationEnabled: spec.Video.NarrationEnabled ?? null,
        NarrationSettings: spec.Video.NarrationSettings ?? null,
        Style: spec.Video.Style ?? null,
        Render: spec.Video.Render ?? null,
        Deliverables: spec.Video.Deliverables ?? null,
        DataSnapshot: spec.Video.DataSnapshot ?? null,
        Sources: activeSources,
        DataBindings: activeBindings,
        Beats: activeBeats,
        Lines: activeLines,
        Speakers: activeSpeakers,
        Tracks: activeTracks,
        ModuleStructures: moduleStructures,
    });

    return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

/**
 * Computes a deterministic input-only SHA-256 `InputDigest` for a Video Production format BEFORE
 * rendering (including structural inputs, all current beat/module `SlotValues`, `RecipeKey`,
 * and `Format` — never the output video `FileID` or mutable source-archive pointer).
 */
export function ComputeVideoRenditionInputDigest(
    spec: VideoMediaProjectSpec,
    format: VideoFormat,
    recipeKey: string,
): string {
    const structural = ComputeVideoStructuralFingerprint(spec);
    const moduleSlots = Object.entries(spec.Video.SlottedModulesById ?? {})
        .filter(([, m]) => Boolean(m))
        .sort(([a], [b]) => CompareOrderKeys(a, b))
        .map(([id, m]) => [id, canonicalizeObjectKeys(m.SlotValues ?? {})]);
    const beatSlots = SortByOrderKey(
        Object.values(spec.Video.BeatsById).filter((b) => b && !b.DeletedAt && b.SlotValues !== undefined),
        (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
    ).map((b) => [b.BeatID, canonicalizeObjectKeys(b.SlotValues ?? {})]);

    return createHash('sha256')
        .update(
            JSON.stringify([
                recipeKey,
                format,
                structural,
                moduleSlots,
                beatSlots,
            ]),
            'utf8',
        )
        .digest('hex');
}

/** Captures a deep snapshot of current `SlotValues` per module ID for source-bundle archiving. */
export function SnapshotSlotValuesByModuleId(
    modulesById: Record<string, SlottedBeatModuleSpec> | undefined,
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [moduleId, mod] of Object.entries(modulesById ?? {})) {
        if (mod) {
            out[moduleId] = structuredClone(mod.SlotValues ?? {}) as Record<string, unknown>;
        }
    }
    return out;
}

/**
 * Builds {@link BeatSlotEdit} entries ONLY for slotted modules whose `SlotValues` changed relative
 * to `previousSlotValuesByModuleId`, keeping untouched beat modules completely unmodified.
 */
export function CollectChangedBeatSlotEdits(
    modulesById: Record<string, SlottedBeatModuleSpec> | undefined,
    previousSlotValuesByModuleId?: Record<string, Record<string, unknown>>,
): BeatSlotEdit[] {
    const edits: BeatSlotEdit[] = [];
    for (const [moduleId, mod] of Object.entries(modulesById ?? {})) {
        if (!mod) continue;
        const nextCanonical = JSON.stringify(canonicalizeObjectKeys(mod.SlotValues ?? {}));
        const prevValues = previousSlotValuesByModuleId?.[moduleId];
        const prevCanonical =
            prevValues !== undefined ? JSON.stringify(canonicalizeObjectKeys(prevValues)) : undefined;
        if (prevCanonical === undefined || nextCanonical !== prevCanonical) {
            edits.push({
                ModuleID: moduleId,
                BeatKey: mod.BeatKey,
                SlotValues: structuredClone(mod.SlotValues ?? {}),
            });
        }
    }
    return edits;
}

/** Looks up an existing `MJ: Artifact Renditions` row by `(SourceArtifactVersionID, RecipeKey, InputDigest)`. */
export async function FindExistingMediaRendition(
    sourceArtifactVersionId: string,
    recipeKey: string,
    inputDigest: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ExistingMediaRenditionRow | null> {
    const rv = new RunView(provider as unknown as IRunViewProvider);
    const filter =
        `SourceArtifactVersionID='${EscapeSQLString(sourceArtifactVersionId)}' ` +
        `AND RecipeKey='${EscapeSQLString(recipeKey)}' ` +
        `AND InputDigest='${EscapeSQLString(inputDigest)}'`;
    const res = await rv.RunView<ExistingMediaRenditionRow>(
        {
            EntityName: 'MJ: Artifact Renditions',
            ExtraFilter: filter,
            Fields: ['ID', 'FileID', 'Status', 'Format', 'Width', 'Height', 'DurationSeconds', 'SizeBytes', 'EvidenceJSON'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed querying MJ: Artifact Renditions: ${res.ErrorMessage || 'unknown error'}`);
    }
    return res.Results?.length ? res.Results[0] : null;
}

/**
 * Idempotently upserts an `MJ: Artifact Renditions` row while strictly preserving any existing
 * `Published` rendition (never downgrading `Published` to `Ready` or overwriting its published `FileID`).
 */
export async function UpsertMediaRenditionRow(params: {
    SourceArtifactVersionID: string;
    RecipeKey: string;
    InputDigest: string;
    FileID: string;
    MediaKind: MJArtifactRenditionEntity['MediaKind'];
    Format: string;
    DurationSeconds?: number;
    Width?: number;
    Height?: number;
    SizeBytes: number;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    ContainsRestrictedData: boolean;
    DataPolicyJSON?: string | null;
    EvidenceJSON: string;
    StartedAt: Date;
    CompletedAt: Date;
}): Promise<UpsertMediaRenditionOutcome> {
    const existing = await FindExistingMediaRendition(
        params.SourceArtifactVersionID,
        params.RecipeKey,
        params.InputDigest,
        params.ContextUser,
        params.Provider,
    );

    const systemUser = await WellKnownUserSource.Instance?.GetSystemUser?.(params.Provider).catch(() => null);
    const saveActor = systemUser ?? params.ContextUser;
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
            return {
                RenditionID: entity.ID || existing.ID,
                FileID: entity.FileID?.trim() || existing.FileID?.trim() || params.FileID,
                Status: 'Published',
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
    entity.MediaKind = params.MediaKind;
    entity.Format = params.Format;
    if (params.Width !== undefined) entity.Width = params.Width;
    if (params.Height !== undefined) entity.Height = params.Height;
    if (params.DurationSeconds !== undefined && Number.isFinite(params.DurationSeconds)) {
        entity.DurationSeconds = Number(params.DurationSeconds.toFixed(3));
    }
    entity.SizeBytes = params.SizeBytes;
    entity.RequestedByUserID = params.ContextUser.ID;
    entity.ContainsRestrictedData = params.ContainsRestrictedData;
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
            PreservedPublished: false,
        };
    }

    if (!existing) {
        const raceRow = await FindExistingMediaRendition(
            params.SourceArtifactVersionID,
            params.RecipeKey,
            params.InputDigest,
            params.ContextUser,
            params.Provider,
        );
        if (raceRow && (raceRow.Status === 'Ready' || raceRow.Status === 'Published') && raceRow.FileID?.trim()) {
            return {
                RenditionID: raceRow.ID,
                FileID: raceRow.FileID.trim(),
                Status: raceRow.Status,
                PreservedPublished: raceRow.Status === 'Published',
            };
        }
    }
    throw new Error(
        `Failed saving MJ: Artifact Renditions row: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
}

const STALE_RERUN_VIDEO_GATES: ReadonlySet<VideoGateId> = new Set(['G3', 'G4', 'G5', 'G6']);
const POST_COMPOSE_VIDEO_STATUSES: ReadonlySet<VideoGenerationSpec['Status']> = new Set([
    'Composed',
    'RoughCut',
    'Reviewed',
    'Delivered',
]);

/**
 * Clears stale render, contact-sheet, poster, metadata, and `G3`–`G6` / Critic review evidence
 * from a `VideoGenerationSpec` before passing it into a full `Video Studio` re-render run so the
 * orchestrator cannot short-circuit `validateSuccessNextStep` with stale prior outputs.
 */
export function ClearStaleVideoRenderEvidenceForReRun(spec: VideoGenerationSpec): VideoGenerationSpec {
    const cleaned = structuredClone(spec);
    if (cleaned.Output) {
        delete (cleaned.Output as Partial<NonNullable<VideoGenerationSpec['Output']>>).Videos;
        delete cleaned.Output.ContactSheetFileIDs;
        delete cleaned.Output.PosterFileID;
        delete (cleaned.Output as Partial<NonNullable<VideoGenerationSpec['Output']>>).RenderMetadata;
        delete cleaned.Output.CaptionsFileID;
        delete cleaned.Output.CriticRounds;
        delete cleaned.Output.Source;
        if (!cleaned.Output.GenerationProvenance) {
            delete cleaned.Output;
        }
    }
    if (cleaned.Review) {
        cleaned.Review = {
            Gates: Array.isArray(cleaned.Review.Gates)
                ? cleaned.Review.Gates.filter((g) => Boolean(g) && !STALE_RERUN_VIDEO_GATES.has(g.Gate))
                : [],
            Rounds: [],
        };
    }
    if (POST_COMPOSE_VIDEO_STATUSES.has(cleaned.Status)) {
        cleaned.Status = 'PreProduced';
    }
    return cleaned;
}

/**
 * Extracts an explicit user-requested model name from an `ImageIterationSpec` without confusing
 * the answering model (`iteration.ModelName` populated after generation) for an explicit pin.
 *
 * Precedence:
 * 1. `iteration.Parameters?.RequestedModelName` (explicitly recorded when a model was chosen)
 * 2. `iteration.ModelName` ONLY when the iteration has not yet produced any variants in
 *    `spec.Image.VariantsById` (unrendered proposed iteration)
 */
export function ResolveExplicitRequestedImageModelName(
    spec: ImageMediaProjectSpec,
    iteration: ImageIterationSpec | undefined,
): string | undefined {
    if (!iteration) {
        return undefined;
    }
    const explicitRequested = iteration.Parameters?.['RequestedModelName'];
    if (typeof explicitRequested === 'string' && explicitRequested.trim().length > 0) {
        return explicitRequested.trim();
    }
    const hasProducedVariants = Object.values(spec.Image.VariantsById).some(
        (v) => Boolean(v && v.IterationID === iteration.IterationID),
    );
    if (!hasProducedVariants && iteration.ModelName?.trim()) {
        return iteration.ModelName.trim();
    }
    return undefined;
}

/**
 * Resolves an iteration's requested `ModelName` (or `ModelID` UUID) against active image generation
 * models in `AIEngineBase`. Returns an explicit error when the requested model does not exist or is
 * inactive so the host never silently ignores `iteration.ModelName`.
 */
export async function ResolveImageModelIdByName(
    modelName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ ModelID?: string; ErrorMessage?: string }> {
    const trimmed = modelName.trim();
    if (!trimmed) {
        return {};
    }
    try {
        await AIEngineBase.Instance.Config(false, contextUser, provider);
    } catch (err) {
        return {
            ErrorMessage: `Failed loading AI model catalog to resolve image model "${trimmed}": ${
                err instanceof Error ? err.message : String(err)
            }`,
        };
    }

    const lower = trimmed.toLowerCase();
    const isUuid = IsValidUUID(trimmed);
    const models = AIEngineBase.Instance.Models ?? [];
    const matched = models.find((m) => {
        if (!m || m.IsActive === false) return false;
        const typeLower = (m.AIModelType ?? '').trim().toLowerCase();
        if (typeLower && !typeLower.includes('image')) return false;
        if (isUuid && UUIDsEqual(m.ID, trimmed)) return true;
        return (
            (m.Name ?? '').trim().toLowerCase() === lower ||
            (m.APIName ?? '').trim().toLowerCase() === lower
        );
    });

    if (!matched?.ID) {
        return {
            ErrorMessage: `Requested image model "${trimmed}" was not found or is not an active image generation model.`,
        };
    }
    return { ModelID: matched.ID };
}

function defaultVoiceForVendor(vendorName: string): string {
    const envVoice = process.env['MJ_DEFAULT_TTS_VOICE_ID']?.trim();
    if (envVoice) {
        return envVoice;
    }
    const norm = vendorName.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm.includes('openai')) {
        return process.env['OPENAI_DEFAULT_TTS_VOICE']?.trim() || DEFAULT_OPENAI_VOICE_ID;
    }
    if (norm.includes('elevenlabs')) {
        return process.env['ELEVENLABS_DEFAULT_VOICE_ID']?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
    }
    if (norm.includes('google') || norm.includes('gemini') || norm.includes('vertex')) {
        return process.env['GEMINI_DEFAULT_TTS_VOICE']?.trim() || DEFAULT_GEMINI_VOICE_ID;
    }
    return 'default';
}

/**
 * Resolves a default TTS speaker for an Audio Production in priority order:
 * 1. Explicit production-level `spec.Audio.NarrationSettings` (when not inheriting from Brand Kit)
 * 2. First active speaker in `spec.Audio.SpeakersById` with valid `Provider` (or `TTSModelID`) & `VoiceID`
 * 3. Active/pinned Brand Kit TTS `Voice` (`Provider`, `VoiceID`, optional `Settings`)
 * 4. Explicit environment defaults (`MJ_DEFAULT_TTS_PROVIDER` + `MJ_DEFAULT_TTS_VOICE_ID`) or
 *    highest-`PowerRank` active TTS model in `AIEngineBase` with an active inference vendor
 */
export async function ResolveDefaultAudioSpeaker(
    spec: AudioMediaProjectSpec,
    policy: MediaBrandKitPolicyResult,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ Speaker: MediaSpeakerSpec; FromFallback: boolean } | null> {
    const ns = spec.Audio.NarrationSettings;
    if (
        ns &&
        ns.InheritFromBrandKit !== true &&
        Boolean(ns.VoiceID?.trim()) &&
        Boolean(ns.TTSModelID?.trim() || ns.TTSVendorName?.trim())
    ) {
        return {
            FromFallback: true,
            Speaker: {
                SpeakerID: 'production-narrator',
                Name: ns.VoiceName?.trim() || 'Production Narrator',
                Role: 'Narrator',
                Provider: ns.TTSVendorName?.trim() || '',
                VoiceID: ns.VoiceID!.trim(),
                ...(ns.VoiceName?.trim() ? { VoiceName: ns.VoiceName.trim() } : {}),
                ...(ns.TTSModelID?.trim() ? { TTSModelID: ns.TTSModelID.trim() } : {}),
                ...(ns.TTSModelName?.trim() ? { TTSModelName: ns.TTSModelName.trim() } : {}),
                ...(ns.TTSVendorID?.trim() ? { TTSVendorID: ns.TTSVendorID.trim() } : {}),
                ...(ns.TTSVendorName?.trim() ? { TTSVendorName: ns.TTSVendorName.trim() } : {}),
                ...(typeof ns.Speed === 'number' ? { SpeakingRate: ns.Speed } : {}),
                ...(typeof ns.Stability === 'number' ? { Stability: ns.Stability } : {}),
                ...(typeof ns.SimilarityBoost === 'number' ? { SimilarityBoost: ns.SimilarityBoost } : {}),
                ...(typeof ns.Style === 'number' ? { Style: ns.Style } : {}),
                ...(typeof ns.UseSpeakerBoost === 'boolean' ? { UseSpeakerBoost: ns.UseSpeakerBoost } : {}),
                ...(ns.Instructions?.trim() ? { Instructions: ns.Instructions.trim() } : {}),
            },
        };
    }

    const existing = Object.values(spec.Audio.SpeakersById).find(
        (s) =>
            s &&
            !s.DeletedAt &&
            Boolean(s.VoiceID?.trim()) &&
            Boolean(s.Provider?.trim() || s.TTSModelID?.trim()),
    );
    if (existing) {
        return { Speaker: existing, FromFallback: false };
    }

    if (policy.Mode === 'pinned' || policy.Mode === 'auto-applied') {
        const brandVoice = (policy.BrandKit as Partial<ResolvedBrandKit>).Voice;
        if (brandVoice?.Provider?.trim() && brandVoice?.VoiceID?.trim()) {
            const rawSpeed = brandVoice.Settings?.['speed'];
            const speakingRate =
                typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed > 0
                    ? rawSpeed
                    : undefined;
            const rawStability = brandVoice.Settings?.['stability'];
            const rawSimilarity = brandVoice.Settings?.['similarity_boost'] ?? brandVoice.Settings?.['similarityBoost'];
            const rawStyle = brandVoice.Settings?.['style'];
            const rawBoost = brandVoice.Settings?.['use_speaker_boost'] ?? brandVoice.Settings?.['useSpeakerBoost'];
            const rawInstructions = brandVoice.Settings?.['instructions'];
            return {
                FromFallback: true,
                Speaker: {
                    SpeakerID: 'brand-narrator',
                    Name: `${policy.BrandKit.BrandKit.Name?.trim() || 'Brand'} Narrator`,
                    Role: 'Narrator',
                    Provider: brandVoice.Provider.trim(),
                    VoiceID: brandVoice.VoiceID.trim(),
                    ...(speakingRate !== undefined ? { SpeakingRate: speakingRate } : {}),
                    ...(typeof rawStability === 'number' && Number.isFinite(rawStability) ? { Stability: rawStability } : {}),
                    ...(typeof rawSimilarity === 'number' && Number.isFinite(rawSimilarity) ? { SimilarityBoost: rawSimilarity } : {}),
                    ...(typeof rawStyle === 'number' && Number.isFinite(rawStyle) ? { Style: rawStyle } : {}),
                    ...(typeof rawBoost === 'boolean' ? { UseSpeakerBoost: rawBoost } : {}),
                    ...(typeof rawInstructions === 'string' && rawInstructions.trim() ? { Instructions: rawInstructions.trim() } : {}),
                },
            };
        }
    }

    const envProvider = process.env['MJ_DEFAULT_TTS_PROVIDER']?.trim();
    const envVoice = process.env['MJ_DEFAULT_TTS_VOICE_ID']?.trim();
    if (envProvider && envVoice) {
        return {
            FromFallback: true,
            Speaker: {
                SpeakerID: 'default-narrator',
                Name: 'Default Narrator',
                Role: 'Narrator',
                Provider: envProvider,
                VoiceID: envVoice,
            },
        };
    }

    try {
        await AIEngineBase.Instance.Config(false, contextUser, provider);
        const engine = AIEngineBase.Instance;
        const ttsCandidates = (engine.Models ?? [])
            .filter(
                (m) =>
                    m?.IsActive &&
                    ((m.AIModelType ?? '').trim().toLowerCase() === 'tts' ||
                        (m.AIModelType ?? '').trim().toLowerCase() === 'audio generation') &&
                    Array.isArray(m.ModelVendors) &&
                    m.ModelVendors.some((mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv)),
            )
            .sort((a, b) => (b.PowerRank ?? 0) - (a.PowerRank ?? 0));

        const topModel = ttsCandidates[0];
        const activeVendor = topModel?.ModelVendors?.find(
            (mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv) && Boolean(mv.Vendor?.trim()),
        );
        if (activeVendor?.Vendor?.trim()) {
            const vendorName = activeVendor.Vendor.trim();
            return {
                FromFallback: true,
                Speaker: {
                    SpeakerID: 'default-narrator',
                    Name: 'Default Narrator',
                    Role: 'Narrator',
                    Provider: vendorName,
                    VoiceID: defaultVoiceForVendor(vendorName),
                    TTSModelID: topModel.ID,
                    TTSModelName: topModel.Name,
                    TTSVendorID: activeVendor.VendorID,
                    TTSVendorName: vendorName,
                },
            };
        }
    } catch {
        // Ignore catalog lookup error when no TTS metadata is available in isolated tests.
    }

    return null;
}


/**
 * Best-effort cleanup removing an unlinked `MJ: Files` row if persisting its owning
 * `MJ: Artifact Renditions` record fails or is rejected by the restricted-data guard (H5).
 */
export async function DeleteOrphanedStoredFile(
    fileId: string | null | undefined,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    const trimmed = fileId?.trim();
    if (!trimmed) {
        return;
    }
    try {
        const systemUser = await WellKnownUserSource.Instance?.GetSystemUser?.(provider).catch(() => null);
        const actor = systemUser ?? contextUser;
        // Pass2-M3: Remove any MJ: File Entity Record Links (e.g. AgentRunID link) before deleting MJ: Files.
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const linksRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: File Entity Record Links',
                    ExtraFilter: `FileID = '${EscapeSQLString(trimmed)}'`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                },
                actor,
            );
            if (linksRes.Success && Array.isArray(linksRes.Results)) {
                for (const row of linksRes.Results) {
                    if (!row?.ID) continue;
                    const linkEntity = await provider.GetEntityObject<MJFileEntityRecordLinkEntity>(
                        'MJ: File Entity Record Links',
                        actor,
                    );
                    if (await linkEntity.Load(row.ID)) {
                        await linkEntity.Delete();
                    }
                }
            }
        } catch {
            // Best-effort link cleanup before file deletion
        }

        const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', actor);
        const loaded = await fileEntity.Load(trimmed);
        if (loaded) {
            await fileEntity.Delete();
        }
    } catch {
        // Best-effort cleanup; never mask the primary failure reason.
    }
}
