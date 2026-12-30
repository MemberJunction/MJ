/**
 * @fileoverview Server-side production implementation of {@link IMediaToolRuntimeHost}.
 *
 * Bridges {@link MediaToolLibrary} (in `@memberjunction/ai-agents`) to MJ's real media production
 * pipelines without creating circular package dependencies:
 * - **Image Production**: {@link ImageProductionEngine} (`AIImageGenerationRunner` failover +
 *   Brand Kit policy + `MJ: Files` + `MJ: Artifact Renditions` + sidecar links)
 * - **Audio Production**: {@link RunNarrationPipeline} with stem-digest reuse via
 *   {@link StoredFileNarrationStemCache} + standalone FFmpeg `RenderStandaloneAudioBriefing`
 *   (MP3/WAV + `peaks.json` + WebVTT, ZERO Chromium)
 * - **Video Production**: Brand Kit policy + `Video Studio` agent orchestration (`AgentRunner`)
 *   merging slotted modules via `VideoGenerationSpecToMediaProjectSpec`, plus deterministic
 *   zero-LLM slot-only re-renders via `ApplySlottedBeatEditsWithoutLlm` + direct render driver
 * - **Brand Kit resolution**: fail-closed `BrandKitEngine` lookup honoring pinned `BrandKitVersionID`
 *
 * Registered automatically when `@memberjunction/video-studio` loads during server bootstrap
 * (`ServerBootstrap` and `ServerBootstrapLite` both import `@memberjunction/video-studio`).
 *
 * @module @memberjunction/video-studio
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    AgentRunner,
    RegisterMediaToolRuntimeHost,
    type IMediaToolRuntimeHost,
    type MediaBrandKitLookupRequest,
    type MediaRenditionToolRequest,
    type MediaRenditionToolResult,
} from '@memberjunction/ai-agents';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    LogError,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BrandKitEngine,
    type ResolvedBrandKit,
    CheckRestrictedRenditionAgainstExistingArtifactReaders } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CompareOrderKeys,
    ComputeAudioEffectiveDurationTicks,
    ComputeMediaMasterTimeline,
    MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
    MEDIA_TICKS_PER_SECOND,
    ResolveMediaBrandKitPolicy,
    SortByOrderKey,
    type AudioMediaProjectSpec,
    type ImageMediaProjectSpec,
    type ImageOutputFormat,
    type MediaBrandKitCandidate,
    type MediaBrandKitPolicyResult,
    type MediaNarrationLineMeta,
    type MediaRenditionRef,
    type MediaSpeakerSpec,
    type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import {
    DEFAULT_AUDIO_CHECK_THRESHOLDS,
    DEFAULT_DUCKING_SETTINGS,
    DEFAULT_LOUDNESS_TARGET,
    MediaProjectSpecToVideoGenerationSpec,
    VIDEO_STUDIO_SPEC_VERSION,
    VideoGenerationSpecToMediaProjectSpec,
    type AudioSynthKind,
    type RenderAudioMixPlan,
    type RenderAudioNarrationTrack,
    type RenderAudioReport,
    type RenderAudioSfxTrack,
    type RenderMusicGainEvent,
    type SynthesizedMusicMood,
    type VideoFormat,
    type VideoGenerationSpec,
} from '@memberjunction/video-studio-core';
import { ApplySlottedBeatEditsWithoutLlm } from '../agents/motion-engineer-agent.js';
import {
    ImageProductionEngine,
    type ImageProductionRequest,
    type ImageProductionResult,
} from '../image/image-production-engine.js';
import {
    ComputeNarrationStemDigest,
    NARRATION_OUTPUT_FORMAT,
    RunNarrationPipeline,
} from '../narration/narration-pipeline.js';
import {
    FormatNarrationStemFileName,
    ParseNarrationStemDescription,
    StoredFileNarrationStemCache,
} from '../narration/narration-stem-cache.js';
import { NormalizeNarrationText, ParsePronunciationNotes } from '../narration/pronunciation.js';
import {
    BuildRenderAudioMix,
    BuildRenderBundle,
    FrameSizeFor,
    ResolveDeliverableFormats,
    ResolveRenderParameters,
    SanitizeStageKey,
} from '../render/bundle.js';
import { VideoRenderEngine } from '../render/video-render-engine.js';
import {
    LinkFileToEntityRecord,
    ReadStoredFile,
    StoreFile,
} from '../storage.js';
import {
    ClearStaleVideoRenderEvidenceForReRun,
    CollectChangedBeatSlotEdits,
    ComputeBufferSha256,
    ComputeVideoRenditionInputDigest,
    ComputeVideoStructuralFingerprint,
    ExtractStemDigestFromFileName,
    FindExistingMediaRendition,
    ResolveDefaultAudioSpeaker,
    ResolveExplicitRequestedImageModelName,
    ResolveImageModelIdByName,
    SnapshotSlotValuesByModuleId,
    DeleteOrphanedStoredFile,
    UpsertMediaRenditionRow,
    type ArchivedVideoSourceBundle,
    type ExistingMediaRenditionRow,
} from './media-tool-runtime-helpers.js';
import { ResolveMediaRenditionDataRestriction } from './media-restricted-data.js';
import { CreateAbortError } from '../render/video-render-driver-base.js';

/** Default integrated loudness target for standalone Audio Productions in LUFS. */
const DEFAULT_AUDIO_BRIEFING_LUFS = -16; // Standard podcast/web stereo loudness target

/** Default narration line duration in seconds when a line has no measured duration yet. */
const DEFAULT_AUDIO_LINE_FALLBACK_SECONDS = 3; // Fallback line length for unmeasured scripts

/** Default music bed gain in dB under narration. */
const DEFAULT_AUDIO_MUSIC_GAIN_DB = -16; // Keeps background music clearly underneath spoken narration

/** Default SFX cue gain in dB. */
const DEFAULT_AUDIO_SFX_GAIN_DB = -8; // Balanced transition accent without clipping speech

/** Minimal render-worker audio briefing contract loaded dynamically from optional dependency. */
export interface StandaloneAudioBriefingWorkerModule {
    RenderStandaloneAudioBriefingInWorker?: typeof import('@memberjunction/video-studio-render-worker')['RenderStandaloneAudioBriefingInWorker'];
    CreateFfmpegRunner: (ffmpegPath: string) => unknown;
    RenderStandaloneAudioBriefing: (
        params: {
            Ffmpeg: unknown;
            RootDir: string;
            WorkDir?: string;
            Plan: RenderAudioMixPlan;
            OutputFormat?: 'mp3' | 'wav';
            OutputFileStem?: string;
            MaxDurationSeconds?: number;
            IncludeCaptions?: boolean;
            IncludeWaveformPeaks?: boolean;
        },
        signal?: AbortSignal,
    ) => Promise<{
        OutputPath: string;
        Format: 'mp3' | 'wav';
        MimeType: 'audio/mpeg' | 'audio/wav';
        AudioBytes: Buffer;
        SizeBytes: number;
        DurationSeconds: number;
        WaveformPeaksJson?: string;
        CaptionsVtt?: string;
        Report?: RenderAudioReport;
        UsedChromium: false;
    }>;
}

/** Result contract shared by full Video Studio agent runs and zero-LLM slotted direct renders. */
export interface VideoPipelineExecutionOutcome {
    Success: boolean;
    Spec?: Partial<VideoGenerationSpec>;
    ErrorMessage?: string;
    Unsupported?: boolean;
    Cancelled?: boolean;
}

/** Injectable dependencies for testing {@link ServerMediaToolRuntimeHost}. */
export interface ServerMediaToolRuntimeHostDependencies {
    ImageEngine?: Pick<ImageProductionEngine, 'GenerateOrEdit'>;
    LoadAudioBriefingWorker?: () => Promise<StandaloneAudioBriefingWorkerModule | null>;
    ResolveFfmpegPath?: () => string | null;
    RunVideoStudioAgent?: (params: {
        Spec: VideoGenerationSpec;
        ArtifactID: string;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
        CancellationToken?: AbortSignal;
    }) => Promise<VideoPipelineExecutionOutcome>;
    /** Optional direct render override used on zero-LLM slot-only video re-renders. */
    RenderVideoDirect?: (params: {
        Spec: VideoGenerationSpec;
        ArtifactID: string;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
        CancellationToken?: AbortSignal;
    }) => Promise<VideoPipelineExecutionOutcome>;
}

interface ArtifactVersionIdRow {
    ID: string;
}

interface StoredFileInspectionRow {
    ID: string;
    Name?: string | null;
    Description?: string | null;
}

interface VideoOutputManifestMetadata extends Record<string, unknown> {
    SourceArchiveFileID?: string;
    StructuralFingerprint?: string;
}

let cachedAudioWorkerPromise: Promise<StandaloneAudioBriefingWorkerModule | null> | null = null;

/**
 * Loads `@memberjunction/video-studio-render-worker` once (declared in `optionalDependencies`
 * of `@memberjunction/video-studio`) to execute FFmpeg audio briefings without launching Chromium.
 */
async function loadOptionalAudioBriefingWorker(): Promise<StandaloneAudioBriefingWorkerModule | null> {
    if (!cachedAudioWorkerPromise) {
        cachedAudioWorkerPromise = (async () => {
            try {
                // Optional dependency (package.json optionalDependencies): audio-only exports never load Chromium.
                const mod = (await import('@memberjunction/video-studio-render-worker')) as unknown as StandaloneAudioBriefingWorkerModule;
                if (typeof mod?.RenderStandaloneAudioBriefing === 'function' && typeof mod?.CreateFfmpegRunner === 'function') {
                    return mod;
                }
                return null;
            } catch {
                return null;
            }
        })();
    }
    return cachedAudioWorkerPromise;
}

function resolveDefaultFfmpegPath(): string | null {
    const fromEnv = process.env['FFMPEG_PATH']?.trim();
    if (fromEnv && existsSync(fromEnv)) {
        return fromEnv;
    }
    for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

interface LatestVersionLookupResult {
    Ok: boolean;
    VersionID?: string;
    ErrorMessage?: string;
}

async function resolveLatestArtifactVersionId(
    artifactId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<LatestVersionLookupResult> {
    if (!artifactId?.trim() || !IsValidUUID(artifactId)) {
        return { Ok: true, VersionID: undefined };
    }
    try {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const res = await rv.RunView<ArtifactVersionIdRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
                OrderBy: 'VersionNumber DESC',
                Fields: ['ID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            return {
                Ok: false,
                ErrorMessage: res.ErrorMessage || `Failed querying latest MJ: Artifact Versions for artifact "${artifactId}".`,
            };
        }
        return { Ok: true, VersionID: res.Results?.length ? res.Results[0].ID : undefined };
    } catch (err) {
        return {
            Ok: false,
            ErrorMessage: err instanceof Error ? err.message : String(err),
        };
    }
}

async function inspectStoredAudioFile(
    fileId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<StoredFileInspectionRow | null> {
    if (!fileId.trim() || !IsValidUUID(fileId)) {
        return null;
    }
    try {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const res = await rv.RunView<StoredFileInspectionRow>(
            {
                EntityName: 'MJ: Files',
                ExtraFilter: `ID='${EscapeSQLString(fileId)}'`,
                Fields: ['ID', 'Name', 'Description'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        return res.Success && res.Results?.length ? res.Results[0] : null;
    } catch {
        return null;
    }
}

function buildBrandKitSelectionReceipt(
    policy: Extract<MediaBrandKitPolicyResult, { Mode: 'selection-required' }>,
): MediaRenditionToolResult {
    return {
        Queued: false,
        Status: 'BrandKitSelectionRequired',
        BrandKitSelectionRequired: true,
        BrandKitCandidates: policy.Candidates.map((c) => ({
            ID: c.BrandKit.ID,
            Name: c.BrandKit.Name ?? c.BrandKit.ID,
        })),
        Message: policy.Notice,
    };
}

function isValidImageOutputFormat(fmt: string): fmt is Extract<ImageOutputFormat, 'png' | 'webp'> {
    return fmt === 'png' || fmt === 'webp';
}

function isValidAudioOutputFormat(fmt: string): fmt is 'mp3' | 'wav' {
    return fmt === 'mp3' || fmt === 'wav';
}

function normalizeSynthMood(raw: string | undefined): SynthesizedMusicMood {
    const valid: ReadonlySet<string> = new Set(['Calm', 'Uplifting', 'Corporate', 'Reflective', 'Tense']);
    return raw && valid.has(raw) ? (raw as SynthesizedMusicMood) : 'Calm';
}

function normalizeAudioSynthKind(raw: string | undefined): AudioSynthKind | undefined {
    const valid: ReadonlySet<string> = new Set(['Whoosh', 'Click', 'Tick', 'Impact', 'Chime', 'Riser']);
    return raw && valid.has(raw) ? (raw as AudioSynthKind) : undefined;
}

function isReusableRenditionRow(row: ExistingMediaRenditionRow | null): row is ExistingMediaRenditionRow & { FileID: string } {
    return Boolean(row && (row.Status === 'Ready' || row.Status === 'Published') && row.FileID?.trim());
}

const FATAL_AUDIO_REPORT_CODES: ReadonlySet<string> = new Set([
    'MJ_AUDIO_SOURCE_MISSING',
    'MJ_AUDIO_MISSING',
]);

function isAbortError(err: unknown): boolean {
    return err instanceof Error && err.name === 'AbortError';
}

function buildCancelledReceipt(message: string, recipeKey?: string): MediaRenditionToolResult {
    return {
        Queued: false,
        Status: 'Cancelled',
        ...(recipeKey ? { RecipeKey: recipeKey } : {}),
        Message: message,
    };
}

function formatAudioReportMessageSuffix(report: RenderAudioReport | undefined): string {
    if (!report) {
        return '';
    }
    const parts: string[] = [];
    const m = report.Measurements;
    if (typeof m?.IntegratedLufs === 'number' && Number.isFinite(m.IntegratedLufs)) {
        parts.push(`${m.IntegratedLufs.toFixed(1)} LUFS`);
    }
    if (typeof m?.TruePeakDb === 'number' && Number.isFinite(m.TruePeakDb)) {
        parts.push(`peak ${m.TruePeakDb.toFixed(1)} dBTP`);
    }
    const measureText = parts.length > 0 ? ` [${parts.join(', ')}]` : '';
    const issues = Array.isArray(report.Issues) ? report.Issues : [];
    const issueText =
        issues.length > 0
            ? ` Audio check issues (${issues.length}): ${issues.map((i) => `[${i.Code}] ${i.Message}`).join('; ')}.`
            : '';
    return `${measureText}${issueText}`;
}

/**
 * Production server-side {@link IMediaToolRuntimeHost} wiring `MediaToolLibrary` to
 * `BrandKitEngine`, `ImageProductionEngine`, standalone FFmpeg `AudioBriefingRenderer`,
 * zero-LLM slotted Video re-rendering, and the `Video Studio` orchestration agent.
 */
export class ServerMediaToolRuntimeHost implements IMediaToolRuntimeHost {
    private readonly imageEngine: Pick<ImageProductionEngine, 'GenerateOrEdit'>;
    private readonly loadAudioWorker: () => Promise<StandaloneAudioBriefingWorkerModule | null>;
    private readonly resolveFfmpeg: () => string | null;
    private readonly runVideoAgent?: ServerMediaToolRuntimeHostDependencies['RunVideoStudioAgent'];
    private readonly renderVideoDirect?: ServerMediaToolRuntimeHostDependencies['RenderVideoDirect'];

    public constructor(deps: ServerMediaToolRuntimeHostDependencies = {}) {
        this.imageEngine = deps.ImageEngine ?? ImageProductionEngine.Instance;
        this.loadAudioWorker = deps.LoadAudioBriefingWorker ?? loadOptionalAudioBriefingWorker;
        this.resolveFfmpeg = deps.ResolveFfmpegPath ?? resolveDefaultFfmpegPath;
        this.runVideoAgent = deps.RunVideoStudioAgent;
        this.renderVideoDirect = deps.RenderVideoDirect;
    }

    /**
     * Resolves active Brand Kits via `BrandKitEngine`, honoring pinned `BrandKitVersionID` and
     * failing closed if `BrandKitEngine` fails or any active kit cannot be resolved.
     */
    public async ResolveBrandKits(request: MediaBrandKitLookupRequest): Promise<MediaBrandKitCandidate[]> {
        await BrandKitEngine.Instance.Config(false, request.ContextUser, request.Provider);
        const rawKits = request.CompanyID
            ? BrandKitEngine.Instance.GetKitsForCompany(request.CompanyID)
            : (BrandKitEngine.Instance.BrandKits ?? []).filter(
                  (k) => k?.ID && (k.Status === undefined || k.Status === 'Active'),
              );

        const pinnedKitId = request.BrandKitID?.trim() || undefined;
        const pinnedVersionId = request.BrandKitVersionID?.trim() || undefined;
        const resolved: MediaBrandKitCandidate[] = [];
        let pinnedVersionResolved = false;

        for (const kit of rawKits ?? []) {
            if (!kit?.ID) {
                continue;
            }
            const isPinned = Boolean(pinnedKitId && UUIDsEqual(kit.ID, pinnedKitId));
            const full = await BrandKitEngine.Instance.ResolveBrandKit(
                isPinned && pinnedVersionId
                    ? { brandKitId: kit.ID, brandKitVersionId: pinnedVersionId }
                    : { brandKitId: kit.ID },
            );
            if (!full) {
                throw new Error(
                    isPinned && pinnedVersionId
                        ? `Pinned Brand Kit "${kit.Name ?? kit.ID}" version "${pinnedVersionId}" could not be resolved.`
                        : `Active Brand Kit "${kit.Name ?? kit.ID}" (${kit.ID}) could not be resolved.`,
                );
            }
            if (isPinned && pinnedVersionId) {
                pinnedVersionResolved = true;
            }
            resolved.push(full as unknown as MediaBrandKitCandidate);
        }

        if (pinnedVersionId && !pinnedVersionResolved) {
            const pinned = await BrandKitEngine.Instance.ResolveBrandKit({
                ...(pinnedKitId ? { brandKitId: pinnedKitId } : {}),
                brandKitVersionId: pinnedVersionId,
            });
            if (!pinned) {
                throw new Error(`Pinned Brand Kit version "${pinnedVersionId}" could not be resolved.`);
            }
            resolved.push(pinned as unknown as MediaBrandKitCandidate);
        }

        return resolved;
    }

    /**
     * Dispatches explicit `request_rendition` calls across Image, Audio, and Video productions,
     * returning structured receipts or structured `Unsupported` / `Failed` results.
     */
    public async RequestRendition(request: MediaRenditionToolRequest): Promise<MediaRenditionToolResult> {
        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Media rendition was cancelled before starting.', request.RecipeKey);
        }
        const sourceVersionLookup = await resolveLatestArtifactVersionId(
            request.ArtifactID,
            request.ContextUser,
            request.Provider,
        );
        if (!sourceVersionLookup.Ok) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Failed resolving source artifact version (refusing unattributed rendition): ${sourceVersionLookup.ErrorMessage ?? 'lookup error'}`,
            };
        }
        const sourceVersionId = sourceVersionLookup.VersionID;
        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Media rendition was cancelled before dispatching.', request.RecipeKey);
        }

        switch (request.Spec.MediaKind) {
            case 'image':
                return this.executeImageRendition(request, request.Spec, sourceVersionId);
            case 'audio':
                return this.executeAudioRendition(request, request.Spec, sourceVersionId);
            case 'video':
                return this.executeVideoRendition(request, request.Spec, sourceVersionId);
            default: {
                const unknownKind = (request.Spec as { MediaKind?: string }).MediaKind;
                return {
                    Queued: false,
                    Status: 'Unsupported',
                    Message: `Media rendition kind "${String(unknownKind)}" is not supported by the server Media runtime host.`,
                };
            }
        }
    }

    private async executeImageRendition(
        request: MediaRenditionToolRequest,
        spec: ImageMediaProjectSpec,
        sourceVersionId: string | undefined,
    ): Promise<MediaRenditionToolResult> {
        const specCopy = structuredClone(spec);
        if (request.Format?.trim()) {
            const normalizedFmt = request.Format.trim().toLowerCase();
            if (!isValidImageOutputFormat(normalizedFmt)) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: `Unsupported Image output format "${request.Format}". Expected png or webp.`,
                };
            }
            specCopy.Image.CreativeBrief.OutputFormat = normalizedFmt;
        }
        if (!isValidImageOutputFormat(specCopy.Image.CreativeBrief.OutputFormat)) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Unsupported Image output format "${specCopy.Image.CreativeBrief.OutputFormat}". Expected png or webp.`,
            };
        }

        const iterations = SortByOrderKey(
            Object.values(specCopy.Image.IterationsById).filter((i) => i && !i.DeletedAt),
            (a, b) => CompareOrderKeys(a.IterationID, b.IterationID),
        );

        let requestedIteration = iterations[iterations.length - 1];
        const explicitIterationId = request.IterationID?.trim();
        if (explicitIterationId) {
            const matchedIteration = specCopy.Image.IterationsById[explicitIterationId];
            if (!matchedIteration || matchedIteration.DeletedAt) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: `Requested iterationId "${explicitIterationId}" does not exist or is soft-deleted.`,
                };
            }
            requestedIteration = matchedIteration;
        }

        let resolvedModelId: string | undefined;
        const explicitRequestedModelName = ResolveExplicitRequestedImageModelName(specCopy, requestedIteration);
        if (explicitRequestedModelName) {
            const modelResolution = await ResolveImageModelIdByName(
                explicitRequestedModelName,
                request.ContextUser,
                request.Provider,
            );
            if (modelResolution.ErrorMessage) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: modelResolution.ErrorMessage,
                };
            }
            resolvedModelId = modelResolution.ModelID;
        }

        const prompt =
            requestedIteration?.Prompt?.trim() ||
            [specCopy.Image.CreativeBrief.Subject, specCopy.Image.CreativeBrief.Objective]
                .filter((part) => Boolean(part && part.trim().length > 0))
                .join(' — ');
        if (!prompt) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: 'Image rendition requires a proposed iteration prompt or populated CreativeBrief.Subject.',
            };
        }

        const dataRestriction = await ResolveMediaRenditionDataRestriction({
            Spec: specCopy,
            ContextUser: request.ContextUser,
            Provider: request.Provider,
            SourceVariantID: requestedIteration?.SourceVariantID,
            MaskFileID: requestedIteration?.MaskFileID,
        });
        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Image rendition was cancelled before generation.', request.RecipeKey);
        }

        const engineRequest: ImageProductionRequest = {
            Spec: specCopy,
            ContextUser: request.ContextUser,
            Provider: request.Provider,
            Prompt: prompt,
            EditMode: requestedIteration?.EditMode ?? 'generate',
            ParentIterationID: requestedIteration?.ParentIterationID ?? requestedIteration?.IterationID ?? null,
            ...(requestedIteration?.SourceVariantID ? { SourceVariantID: requestedIteration.SourceVariantID } : {}),
            ...(requestedIteration?.MaskFileID ? { MaskFileID: requestedIteration.MaskFileID } : {}),
            ...(resolvedModelId ? { ModelID: resolvedModelId } : {}),
            ...(explicitRequestedModelName ? { RequestedModelName: explicitRequestedModelName } : {}),
            ...(specCopy.BrandKitID ? { BrandKitID: specCopy.BrandKitID } : {}),
            ...(specCopy.BrandKitVersionID ? { BrandKitVersionID: specCopy.BrandKitVersionID } : {}),
            ...(request.VariantCount !== undefined ? { VariantCount: request.VariantCount } : {}),
            ArtifactID: request.ArtifactID,
            ...(sourceVersionId ? { SourceArtifactVersionID: sourceVersionId } : {}),
            ...(request.AgentRunID ? { AgentRunID: request.AgentRunID } : {}),
            ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
            ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
            ...(dataRestriction.DataPolicyJSON !== undefined ? { DataPolicyJSON: dataRestriction.DataPolicyJSON } : {}),
            DataRestrictionAssessment: dataRestriction,
        };

        const result: ImageProductionResult = await this.imageEngine.GenerateOrEdit(engineRequest);
        if (result.BrandKitSelectionRequired) {
            return {
                Queued: false,
                Status: 'BrandKitSelectionRequired',
                BrandKitSelectionRequired: true,
                BrandKitCandidates: result.BrandKitCandidates,
                Message: result.ErrorMessage ?? 'Multiple active Brand Kits exist; select one before generating.',
            };
        }
        if (!result.Success) {
            const partialPrimary = result.Variants[0];
            return {
                Queued: false,
                Status: result.Cancelled ? 'Cancelled' : 'Failed',
                ...(partialPrimary?.RenditionID ? { RenditionID: partialPrimary.RenditionID } : {}),
                ...(partialPrimary?.FileID ? { FileID: partialPrimary.FileID } : {}),
                ...(request.RecipeKey || partialPrimary?.RecipeKey
                    ? { RecipeKey: request.RecipeKey ?? partialPrimary?.RecipeKey }
                    : {}),
                ...(result.ActualCost !== undefined ? { EstimatedCost: result.ActualCost } : {}),
                Message: result.ErrorMessage ?? 'Image rendition failed.',
                ...(result.Variants.length > 0 ? { UpdatedSpec: result.Spec } : {}),
            };
        }

        const primary = result.Variants[0];
        return {
            Queued: false,
            Status: primary?.Variant.IsPublished ? 'Published' : 'Ready',
            ...(primary?.RenditionID ? { RenditionID: primary.RenditionID } : {}),
            ...(primary?.FileID ? { FileID: primary.FileID } : {}),
            RecipeKey: request.RecipeKey ?? primary?.RecipeKey,
            ...(result.ActualCost !== undefined ? { EstimatedCost: result.ActualCost } : {}),
            Message: `Produced ${result.Variants.length} ${specCopy.Image.CreativeBrief.OutputFormat.toUpperCase()} image variant(s)${
                result.CacheHits > 0 ? ` (${result.CacheHits} cache hit)` : ''
            }.`,
            UpdatedSpec: result.Spec,
        };
    }

    private async executeAudioRendition(
        request: MediaRenditionToolRequest,
        spec: AudioMediaProjectSpec,
        sourceVersionId: string | undefined,
    ): Promise<MediaRenditionToolResult> {
        const specCopy = structuredClone(spec);
        const requestedFormat = request.Format?.trim().toLowerCase() || specCopy.Audio.OutputFormat || 'mp3';
        if (!isValidAudioOutputFormat(requestedFormat)) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Unsupported Audio output format "${requestedFormat}". Expected mp3 or wav.`,
            };
        }

        let activeKits: MediaBrandKitCandidate[];
        try {
            activeKits = await this.ResolveBrandKits({
                BrandKitID: specCopy.BrandKitID,
                ...(specCopy.BrandKitVersionID ? { BrandKitVersionID: specCopy.BrandKitVersionID } : {}),
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
        } catch (err) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Failed resolving Brand Kits before Audio rendition: ${err instanceof Error ? err.message : String(err)}`,
            };
        }

        const policy = ResolveMediaBrandKitPolicy(activeKits, specCopy.BrandKitID ?? null);
        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Audio Briefing rendition was cancelled before starting.', request.RecipeKey);
        }
        if (policy.Mode === 'selection-required') {
            return buildBrandKitSelectionReceipt(policy);
        }

        const worker = await this.loadAudioWorker();
        if (!worker) {
            return {
                Queued: false,
                Status: 'Unsupported',
                Message: 'Standalone Audio Briefing renderer (@memberjunction/video-studio-render-worker) is not installed on this server.',
            };
        }
        const ffmpegPath = this.resolveFfmpeg();
        if (!ffmpegPath) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: 'FFmpeg binary was not found on this server; standalone Audio Briefing rendering requires FFmpeg.',
            };
        }

        const preRecipeKey = request.RecipeKey?.trim() || `audio-${requestedFormat}-briefing`;
        if (preRecipeKey.length > 128) {
            return {
                Queued: false,
                Status: 'Failed',
                RecipeKey: preRecipeKey,
                Message: `RecipeKey length (${preRecipeKey.length}) exceeds the 128-character MJ: Artifact Renditions limit.`,
            };
        }
        const preAudioRestriction = await ResolveMediaRenditionDataRestriction({
            Spec: specCopy,
            Provider: request.Provider,
            ContextUser: request.ContextUser,
        });
        const preAudioSystemUser = await WellKnownUserSource.Instance?.GetSystemUser?.(request.Provider).catch(() => null);
        if (preAudioRestriction.ContainsRestrictedData && sourceVersionId && (request.Provider.ProviderType === 'Database' || preAudioSystemUser)) {
            const audienceCheck = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
                request.Provider,
                sourceVersionId,
                null,
                preAudioRestriction.DataPolicyJSON ?? null,
                request.ContextUser,
            );
            if (!audienceCheck.Allowed) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    RecipeKey: preRecipeKey,
                    Message: audienceCheck.Reason || 'Restricted-data audience guard refused audio rendition before synthesis.',
                };
            }
        }

        const startedAt = new Date();
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-audio-briefing-host-'));
        try {
            if (request.CancellationToken?.aborted) {
                return buildCancelledReceipt('Audio Briefing rendition was cancelled before narration synthesis.');
            }
            const synthOutcome = await this.ensureAudioBriefingNarrationSynthesized(specCopy, request, policy);
            if (synthOutcome) {
                if (synthOutcome.Cancelled) {
                    return buildCancelledReceipt(synthOutcome.ErrorMessage);
                }
                return { Queued: false, Status: 'Failed', Message: synthOutcome.ErrorMessage };
            }
            if (request.CancellationToken?.aborted) {
                return buildCancelledReceipt('Audio Briefing rendition was cancelled after narration synthesis.');
            }

            const timeline = ComputeMediaMasterTimeline(specCopy);
            const effectiveDurationSeconds =
                ComputeAudioEffectiveDurationTicks(timeline) / timeline.TicksPerSecond;
            const hardCap = Math.min(
                specCopy.Audio.MaxDurationSeconds || MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
                MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
            );
            if (effectiveDurationSeconds <= 0) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: 'Audio Production has no active timeline beats, narration lines, or audio tracks to render.',
                };
            }
            if (effectiveDurationSeconds > hardCap) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: `Audio Production duration (${effectiveDurationSeconds.toFixed(2)}s) exceeds the Phase 1 cap of ${hardCap}s (15 minutes).`,
                };
            }

            const { MixPlan: mixPlan, SourceContentHashes: sourceContentHashes } =
                await this.stageAudioBriefingMixPlan(specCopy, timeline, tmpDir, request);
            if (request.CancellationToken?.aborted) {
                return buildCancelledReceipt('Audio Briefing rendition was cancelled while staging audio tracks.');
            }

            const recipeKey = request.RecipeKey?.trim() || `audio-${requestedFormat}-briefing`;
            const inputDigest = createHash('sha256')
                .update(
                    JSON.stringify([
                        recipeKey,
                        requestedFormat,
                        specCopy.BrandKitID ?? null,
                        specCopy.BrandKitVersionID ?? null,
                        specCopy.Audio.NarrationSettings ?? null,
                        specCopy.Audio.IncludeCaptions !== false,
                        specCopy.Audio.IncludeWaveformPeaks !== false,
                        mixPlan,
                        sourceContentHashes,
                    ]),
                    'utf8',
                )
                .digest('hex');

            if (sourceVersionId) {
                const existing = await FindExistingMediaRendition(
                    sourceVersionId,
                    recipeKey,
                    inputDigest,
                    request.ContextUser,
                    request.Provider,
                );
                if (isReusableRenditionRow(existing)) {
                    const nowIso = new Date().toISOString();
                    specCopy.RenditionsById = specCopy.RenditionsById ?? {};
                    specCopy.RenditionsById[existing.ID] = {
                        RenditionID: existing.ID,
                        FileID: existing.FileID,
                        RecipeKey: recipeKey,
                        Format: existing.Format ?? requestedFormat,
                        ...(typeof existing.DurationSeconds === 'number'
                            ? { DurationTicks: Math.round(existing.DurationSeconds * MEDIA_TICKS_PER_SECOND) }
                            : {}),
                        ...(typeof existing.SizeBytes === 'number' ? { SizeBytes: existing.SizeBytes } : {}),
                        Status: existing.Status,
                        CreatedAt: nowIso,
                    };
                    specCopy.UpdatedAt = nowIso;
                    return {
                        Queued: false,
                        Status: existing.Status,
                        RenditionID: existing.ID,
                        FileID: existing.FileID,
                        RecipeKey: recipeKey,
                        Message: `Reused existing ${existing.Status} Audio Briefing rendition.`,
                        UpdatedSpec: specCopy,
                    };
                }
            }

            const dataRestriction = await ResolveMediaRenditionDataRestriction({
                Spec: specCopy,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
            if (request.CancellationToken?.aborted) {
                return buildCancelledReceipt('Audio Briefing rendition was cancelled before FFmpeg mixing.', recipeKey);
            }

            const commonRenderParams = {
                RootDir: tmpDir,
                WorkDir: path.join(tmpDir, 'out'),
                Plan: mixPlan,
                OutputFormat: requestedFormat,
                OutputFileStem: SanitizeStageKey(specCopy.Title || 'audio-briefing'),
                MaxDurationSeconds: hardCap,
                IncludeCaptions: specCopy.Audio.IncludeCaptions !== false,
                IncludeWaveformPeaks: specCopy.Audio.IncludeWaveformPeaks !== false,
            };
            const rendered = typeof worker.RenderStandaloneAudioBriefingInWorker === 'function'
                ? await worker.RenderStandaloneAudioBriefingInWorker(
                      { ...commonRenderParams, FfmpegPath: ffmpegPath },
                      request.CancellationToken,
                  )
                : await worker.RenderStandaloneAudioBriefing(
                      { ...commonRenderParams, Ffmpeg: worker.CreateFfmpegRunner(ffmpegPath) },
                      request.CancellationToken,
                  );
            if (request.CancellationToken?.aborted) {
                return buildCancelledReceipt('Audio Briefing rendition was cancelled before storing output.', recipeKey);
            }

            const reportIssues = rendered.Report?.Issues ?? [];
            const fatalAudioIssues = reportIssues.filter(
                (issue) => issue.Severity === 'Error' && FATAL_AUDIO_REPORT_CODES.has(issue.Code),
            );
            if (fatalAudioIssues.length > 0) {
                const detailText = fatalAudioIssues.map((issue) => `[${issue.Code}] ${issue.Message}`).join('; ');
                return {
                    Queued: false,
                    Status: 'Failed',
                    RecipeKey: recipeKey,
                    Message: `Audio Briefing render failed audio integrity check (no Ready rendition persisted): ${detailText}`,
                };
            }

            const primaryFileId = await StoreFile({
                Content: rendered.AudioBytes,
                FileName: `${recipeKey}.${requestedFormat}`,
                MimeType: rendered.MimeType,
                Description: `Standalone FFmpeg Audio Briefing (${requestedFormat.toUpperCase()}, ${rendered.DurationSeconds}s, zero Chromium)`,
                ContextUser: request.ContextUser,
                DeferArtifactLink: true,
                AgentRunID: request.AgentRunID,
                Provider: request.Provider,
            });
            if (!primaryFileId) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: 'No active MJ File Storage account resolved for Audio Briefing output.',
                };
            }

            const sidecarFileIds: string[] = [];
            if (rendered.WaveformPeaksJson) {
                const peaksFileId = await StoreFile({
                    Content: Buffer.from(rendered.WaveformPeaksJson, 'utf8'),
                    FileName: `${recipeKey}.peaks.json`,
                    MimeType: 'application/json',
                    Description: `Waveform peaks JSON for Audio Briefing (${recipeKey})`,
                    ContextUser: request.ContextUser,
                DeferArtifactLink: true,
                    AgentRunID: request.AgentRunID,
                    Provider: request.Provider,
                });
                if (peaksFileId) sidecarFileIds.push(peaksFileId);
            }
            if (rendered.CaptionsVtt) {
                const captionsFileId = await StoreFile({
                    Content: Buffer.from(rendered.CaptionsVtt, 'utf8'),
                    FileName: `${recipeKey}.captions.vtt`,
                    MimeType: 'text/vtt',
                    Description: `WebVTT captions for Audio Briefing (${recipeKey})`,
                    ContextUser: request.ContextUser,
                DeferArtifactLink: true,
                    AgentRunID: request.AgentRunID,
                    Provider: request.Provider,
                });
                if (captionsFileId) sidecarFileIds.push(captionsFileId);
            }

            const completedAt = new Date();
            let renditionId: string | undefined;
            let finalFileId = primaryFileId;
            let finalStatus: string = 'Ready';
            if (sourceVersionId) {
                let upserted;
                try {
                    upserted = await UpsertMediaRenditionRow({
                    SourceArtifactVersionID: sourceVersionId,
                    RecipeKey: recipeKey,
                    InputDigest: inputDigest,
                    FileID: primaryFileId,
                    MediaKind: 'Audio',
                    Format: requestedFormat,
                    DurationSeconds: rendered.DurationSeconds,
                    SizeBytes: rendered.SizeBytes,
                    ContextUser: request.ContextUser,
                    Provider: request.Provider,
                    ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                    DataPolicyJSON: dataRestriction.DataPolicyJSON ?? null,
                    EvidenceJSON: JSON.stringify({
                        UsedChromium: rendered.UsedChromium,
                        SidecarFileIDs: sidecarFileIds,
                        DurationSeconds: rendered.DurationSeconds,
                        DataRestriction: {
                            Status: dataRestriction.Status,
                            ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                            Reasons: dataRestriction.Reasons,
                        },
                        ...(rendered.Report
                            ? {
                                  AudioReport: {
                                      Normalized: rendered.Report.Normalized,
                                      Measurements: rendered.Report.Measurements,
                                      Issues: reportIssues,
                                      ...(rendered.Report.LoudnessRecovery
                                          ? { LoudnessRecovery: rendered.Report.LoudnessRecovery }
                                          : {}),
                                  },
                              }
                            : {}),
                    }),
                    StartedAt: startedAt,
                    CompletedAt: completedAt,
                });
                } catch (renditionErr) {
                    for (const orphanId of [primaryFileId, ...sidecarFileIds]) {
                        await DeleteOrphanedStoredFile(orphanId, request.Provider, request.ContextUser);
                    }
                    throw renditionErr;
                }
                renditionId = upserted.RenditionID;
                finalFileId = upserted.FileID;
                finalStatus = upserted.Status;

                const linkSystemUser = await WellKnownUserSource.Instance?.GetSystemUser?.(request.Provider).catch(() => null);
                const linkSaveActor = linkSystemUser ?? request.ContextUser;
                if (!upserted.PreservedPublished) {
                    for (const sidecarId of sidecarFileIds) {
                        await LinkFileToEntityRecord({
                            FileID: sidecarId,
                            EntityName: 'MJ: Artifact Renditions',
                            RecordID: renditionId,
                            ContextUser: linkSaveActor,
                            ActingUser: request.ContextUser,
                            Provider: request.Provider,
                        });
                    }
                    if (request.ArtifactID && IsValidUUID(request.ArtifactID)) {
                        for (const fid of [primaryFileId, ...sidecarFileIds]) {
                            await LinkFileToEntityRecord({
                                FileID: fid,
                                EntityName: 'MJ: Artifacts',
                                RecordID: request.ArtifactID,
                                ContextUser: linkSaveActor,
                                ActingUser: request.ContextUser,
                                Provider: request.Provider,
                            });
                        }
                    }
                }

                specCopy.RenditionsById = specCopy.RenditionsById ?? {};
                const ref: MediaRenditionRef = {
                    RenditionID: renditionId,
                    FileID: finalFileId,
                    RecipeKey: recipeKey,
                    Format: requestedFormat,
                    DurationTicks: Math.round(rendered.DurationSeconds * MEDIA_TICKS_PER_SECOND),
                    SizeBytes: rendered.SizeBytes,
                    Status: finalStatus,
                    CreatedAt: completedAt.toISOString(),
                };
                specCopy.RenditionsById[renditionId] = ref;
            }
            specCopy.UpdatedAt = completedAt.toISOString();

            const reportSuffix = formatAudioReportMessageSuffix(rendered.Report);
            return {
                Queued: false,
                Status: finalStatus,
                ...(renditionId ? { RenditionID: renditionId } : {}),
                FileID: finalFileId,
                RecipeKey: recipeKey,
                Message: `Rendered standalone ${requestedFormat.toUpperCase()} Audio Briefing (${rendered.DurationSeconds}s) with zero Chromium processes.${reportSuffix}`,
                UpdatedSpec: specCopy,
            };
        } catch (err) {
            if (request.CancellationToken?.aborted || isAbortError(err)) {
                return buildCancelledReceipt(
                    err instanceof Error && err.message ? err.message : 'Audio Briefing rendition was cancelled.',
                    request.RecipeKey,
                );
            }
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`ServerMediaToolRuntimeHost Audio Briefing rendition failed: ${msg}`);
            return { Queued: false, Status: 'Failed', Message: msg };
        } finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
        }
    }

    private async ensureAudioBriefingNarrationSynthesized(
        spec: AudioMediaProjectSpec,
        request: MediaRenditionToolRequest,
        policy: MediaBrandKitPolicyResult,
    ): Promise<{ ErrorMessage: string; Cancelled?: boolean } | null> {
        const activeMetas = SortByOrderKey(
            Object.values(spec.Audio.LineMetaById).filter((m) => m && !m.DeletedAt),
            (a, b) => CompareOrderKeys(a.LineID, b.LineID),
        );
        const linesWithText = activeMetas.filter((m) =>
            Boolean(m.SpokenText?.trim() || spec.Audio.NarrationLinesById[m.LineID]?.trim()),
        );
        if (linesWithText.length === 0) {
            return null;
        }

        const pronunciationNotes =
            policy.Mode === 'pinned' || policy.Mode === 'auto-applied'
                ? (policy.BrandKit as Partial<ResolvedBrandKit>).Voice?.PronunciationNotes?.trim() || undefined
                : undefined;
        const pronunciationRules = ParsePronunciationNotes(pronunciationNotes).Rules;

        const defaultSpeakerOutcome = await ResolveDefaultAudioSpeaker(
            spec,
            policy,
            request.ContextUser,
            request.Provider,
        );
        const defaultSpeaker = defaultSpeakerOutcome?.Speaker;

        if (!defaultSpeaker) {
            const allHaveStoredAudio = linesWithText.every((m) => Boolean(m.AudioFileID?.trim()));
            if (allHaveStoredAudio) {
                return null;
            }
            return {
                ErrorMessage:
                    'Audio narration lines require a speaker with Provider and VoiceID (configure via set_speaker, Brand Kit TTS Voice, or an active TTS model) before rendering.',
            };
        }

        const stemCache = new StoredFileNarrationStemCache({
            ContextUser: request.ContextUser,
            Provider: request.Provider,
            ArtifactID: request.ArtifactID,
            AgentRunID: request.AgentRunID,
        });

        interface PendingLineSynthesis {
            Meta: MediaNarrationLineMeta;
            Speaker: MediaSpeakerSpec;
            EffectiveSpeechText: string;
            ExpectedDigest: string;
        }

        const toSynthesizeBySpeaker = new Map<string, PendingLineSynthesis[]>();

        for (const meta of linesWithText) {
            if (request.CancellationToken?.aborted) {
                return {
                    Cancelled: true,
                    ErrorMessage: `Audio briefing narration cancelled before preparing line "${meta.LineID}".`,
                };
            }
            const explicitSpeaker =
                meta.SpeakerID && spec.Audio.SpeakersById[meta.SpeakerID] && !spec.Audio.SpeakersById[meta.SpeakerID].DeletedAt
                    ? spec.Audio.SpeakersById[meta.SpeakerID]
                    : undefined;
            const ns = spec.Audio.NarrationSettings;
            const inheritBrandKit = ns?.InheritFromBrandKit === true;
            const baseSpeaker =
                explicitSpeaker && explicitSpeaker.VoiceID?.trim() && (explicitSpeaker.Provider?.trim() || explicitSpeaker.TTSModelID?.trim())
                    ? explicitSpeaker
                    : defaultSpeaker;
            const speaker: MediaSpeakerSpec = {
                ...baseSpeaker,
                ...(inheritBrandKit ? {} : {
                    ...(baseSpeaker.TTSModelID ? {} : ns?.TTSModelID ? { TTSModelID: ns.TTSModelID } : {}),
                    ...(baseSpeaker.TTSModelName ? {} : ns?.TTSModelName ? { TTSModelName: ns.TTSModelName } : {}),
                    ...(baseSpeaker.TTSVendorID ? {} : ns?.TTSVendorID ? { TTSVendorID: ns.TTSVendorID } : {}),
                    ...(baseSpeaker.TTSVendorName ? {} : ns?.TTSVendorName ? { TTSVendorName: ns.TTSVendorName } : {}),
                    ...(baseSpeaker.SpeakingRate !== undefined ? {} : ns?.Speed !== undefined ? { SpeakingRate: ns.Speed } : {}),
                    ...(baseSpeaker.Stability !== undefined ? {} : ns?.Stability !== undefined ? { Stability: ns.Stability } : {}),
                    ...(baseSpeaker.SimilarityBoost !== undefined ? {} : ns?.SimilarityBoost !== undefined ? { SimilarityBoost: ns.SimilarityBoost } : {}),
                    ...(baseSpeaker.Style !== undefined ? {} : ns?.Style !== undefined ? { Style: ns.Style } : {}),
                    ...(baseSpeaker.UseSpeakerBoost !== undefined ? {} : ns?.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: ns.UseSpeakerBoost } : {}),
                    ...(baseSpeaker.Instructions ? {} : ns?.Instructions ? { Instructions: ns.Instructions } : {}),
                }),
            };

            const displayText = spec.Audio.NarrationLinesById[meta.LineID]?.trim() ?? '';
            const stagedDigest = ExtractStemDigestFromFileName(meta.StagedPath);
            let explicitSpokenText = meta.SpokenText?.trim() || undefined;

            // Detect and strip legacy auto-derived SpokenText persisted by earlier versions so it is
            // never misread as a user override (which would change the stem digest and re-bill TTS or
            // speak stale text after a direct NarrationLinesById edit).
            if (explicitSpokenText && displayText) {
                const displayNormalized = NormalizeNarrationText(displayText, pronunciationRules);
                if (displayNormalized.Changed && explicitSpokenText === displayNormalized.SpokenText) {
                    explicitSpokenText = undefined;
                    delete meta.SpokenText;
                } else if (stagedDigest !== null && meta.AudioFileID?.trim()) {
                    const spokenNormalized = NormalizeNarrationText(explicitSpokenText, pronunciationRules);
                    const spokenDigest = ComputeNarrationStemDigest({
                        Text: explicitSpokenText,
                        VoiceID: speaker.VoiceID,
                        Provider: speaker.Provider,
                        ...(speaker.TTSModelID ? { ModelID: speaker.TTSModelID } : {}),
                        ...(speaker.TTSVendorID ? { VendorID: speaker.TTSVendorID } : {}),
                        Pronunciation: `${(pronunciationNotes ?? '').trim()}|${spokenNormalized.SpokenText}`,
                        Speed: speaker.SpeakingRate,
                        ...(speaker.Stability !== undefined ? { Stability: speaker.Stability } : {}),
                        ...(speaker.SimilarityBoost !== undefined ? { SimilarityBoost: speaker.SimilarityBoost } : {}),
                        ...(speaker.Style !== undefined ? { Style: speaker.Style } : {}),
                        ...(speaker.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: speaker.UseSpeakerBoost } : {}),
                        ...(speaker.Instructions ? { Instructions: speaker.Instructions } : {}),
                        OutputFormat: NARRATION_OUTPUT_FORMAT,
                    });
                    if (spokenDigest !== stagedDigest) {
                        const priorStemRow = await inspectStoredAudioFile(
                            meta.AudioFileID,
                            request.ContextUser,
                            request.Provider,
                        );
                        const priorStemMeta = priorStemRow
                            ? ParseNarrationStemDescription(priorStemRow.Description, stagedDigest)
                            : null;
                        if (priorStemMeta?.SpokenText === explicitSpokenText) {
                            explicitSpokenText = undefined;
                            delete meta.SpokenText;
                        }
                    }
                }
            }

            const effectiveSpeechText = explicitSpokenText ?? displayText;
            const normalized = NormalizeNarrationText(effectiveSpeechText, pronunciationRules);
            const pronunciationSig = `${(pronunciationNotes ?? '').trim()}|${normalized.SpokenText}`;
            const expectedDigest = ComputeNarrationStemDigest({
                Text: effectiveSpeechText,
                VoiceID: speaker.VoiceID,
                Provider: speaker.Provider,
                ...(speaker.TTSModelID ? { ModelID: speaker.TTSModelID } : {}),
                ...(speaker.TTSVendorID ? { VendorID: speaker.TTSVendorID } : {}),
                Pronunciation: pronunciationSig,
                Speed: speaker.SpeakingRate,
                ...(speaker.Stability !== undefined ? { Stability: speaker.Stability } : {}),
                ...(speaker.SimilarityBoost !== undefined ? { SimilarityBoost: speaker.SimilarityBoost } : {}),
                ...(speaker.Style !== undefined ? { Style: speaker.Style } : {}),
                ...(speaker.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: speaker.UseSpeakerBoost } : {}),
                ...(speaker.Instructions ? { Instructions: speaker.Instructions } : {}),
                OutputFormat: NARRATION_OUTPUT_FORMAT,
            });
            const canonicalStagedPath = `audio/${FormatNarrationStemFileName(expectedDigest)}`;

            // 1. Reuse immediately when StagedPath proves AudioFileID matches the current stem digest.
            if (meta.AudioFileID?.trim() && stagedDigest === expectedDigest) {
                continue;
            }

            // 2. Check durable stem cache by digest (0 TTS calls on exact cache hit).
            const cachedStem = await stemCache.Get(expectedDigest);
            if (cachedStem?.FileID?.trim()) {
                meta.AudioFileID = cachedStem.FileID;
                meta.StagedPath = canonicalStagedPath;
                if (cachedStem.DurationSeconds > 0) {
                    meta.DurationTicks = Math.round(cachedStem.DurationSeconds * MEDIA_TICKS_PER_SECOND);
                }
                continue;
            }

            // 3. When AudioFileID is present without a mismatched stem path, inspect MJ: Files to
            //    distinguish a matching stem or custom user recording from a stale stem.
            if (meta.AudioFileID?.trim() && stagedDigest === null) {
                const storedRow = await inspectStoredAudioFile(
                    meta.AudioFileID,
                    request.ContextUser,
                    request.Provider,
                );
                if (storedRow) {
                    const fileNameDigest = ExtractStemDigestFromFileName(storedRow.Name);
                    const metaDigest = ParseNarrationStemDescription(storedRow.Description, expectedDigest);
                    if (fileNameDigest === expectedDigest || metaDigest !== null) {
                        meta.StagedPath = canonicalStagedPath;
                        continue;
                    }
                    const isLegacyStemFile =
                        fileNameDigest !== null ||
                        Boolean(storedRow.Description?.includes('MJ_NARRATION_STEM_V1:'));
                    if (!isLegacyStemFile) {
                        // Custom uploaded non-stem audio clip — keep as-is.
                        continue;
                    }
                }
            }

            if (defaultSpeakerOutcome?.FromFallback && speaker.SpeakerID === defaultSpeaker.SpeakerID) {
                spec.Audio.SpeakersById[defaultSpeaker.SpeakerID] = { ...defaultSpeaker };
                if (!meta.SpeakerID) {
                    meta.SpeakerID = defaultSpeaker.SpeakerID;
                }
            }

            const speakerBatchKey = JSON.stringify([
                speaker.SpeakerID,
                speaker.TTSModelID ?? '',
                speaker.TTSVendorID ?? '',
                speaker.Provider ?? '',
                speaker.VoiceID ?? '',
                speaker.SpeakingRate ?? null,
                speaker.Stability ?? null,
                speaker.SimilarityBoost ?? null,
                speaker.Style ?? null,
                speaker.UseSpeakerBoost ?? null,
                speaker.Instructions ?? '',
            ]);
            const pendingList = toSynthesizeBySpeaker.get(speakerBatchKey) ?? [];
            pendingList.push({
                Meta: meta,
                Speaker: speaker,
                EffectiveSpeechText: effectiveSpeechText,
                ExpectedDigest: expectedDigest,
            });
            toSynthesizeBySpeaker.set(speakerBatchKey, pendingList);
        }

        if (toSynthesizeBySpeaker.size === 0) {
            return null;
        }

        for (const [, pendingItems] of toSynthesizeBySpeaker.entries()) {
            if (request.CancellationToken?.aborted) {
                return {
                    Cancelled: true,
                    ErrorMessage: 'Audio briefing narration synthesis was cancelled before TTS execution.',
                };
            }
            const speaker = pendingItems[0].Speaker;
            const pendingByLineId = new Map(pendingItems.map((item) => [item.Meta.LineID, item]));
            const tempSpec: VideoGenerationSpec = {
                SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
                Status: 'Approved',
                Archetype: { Name: 'Audio Briefing' },
                Film: {
                    OneSentence: spec.Audio.Brief.Objective || spec.Title,
                    Audience: spec.Audio.Brief.Audience || 'General',
                    Purpose: spec.Audio.Brief.Objective || spec.Title,
                    DurationSeconds: Math.max(1, pendingItems.length * DEFAULT_AUDIO_LINE_FALLBACK_SECONDS),
                    Formats: ['16:9'],
                },
                Assets: { Approved: [], Required: [], NeverInvent: [] },
                Style: {
                    Palette: [],
                    Typography: [],
                    Composition: 'Audio briefing',
                    Pacing: { AvgSecondsBetweenChanges: 4, HoldRules: 'Natural pacing' },
                    MotionRules: [],
                    Keep: [],
                    Avoid: [],
                    References: [],
                },
                Beats: pendingItems.map((item, idx) => ({
                    Key: item.Meta.BeatID,
                    Label: spec.Audio.BeatsById[item.Meta.BeatID]?.Label || item.Meta.BeatID,
                    StartSeconds: idx * DEFAULT_AUDIO_LINE_FALLBACK_SECONDS,
                    EndSeconds: (idx + 1) * DEFAULT_AUDIO_LINE_FALLBACK_SECONDS,
                    EntryState: 'audio',
                    ExitState: 'audio',
                    Purpose: 'narration',
                    OnScreenText: [],
                    DataRefs: [],
                    AssetRefs: [],
                    LayoutNotes: { '16:9': 'audio' },
                })),
                DataBindings: [],
                Audio: {
                    Narration: {
                        Enabled: true,
                        Provider: speaker.Provider,
                        VoiceID: speaker.VoiceID,
                        ...(speaker.TTSModelID ? { ModelID: speaker.TTSModelID } : {}),
                        ...(speaker.TTSModelName ? { ModelName: speaker.TTSModelName } : {}),
                        ...(speaker.TTSVendorID ? { VendorID: speaker.TTSVendorID } : {}),
                        ...(speaker.TTSVendorName ? { VendorName: speaker.TTSVendorName } : {}),
                        ...(typeof speaker.SpeakingRate === 'number' ? { Speed: speaker.SpeakingRate } : {}),
                        ...(typeof speaker.Stability === 'number' ? { Stability: speaker.Stability } : {}),
                        ...(typeof speaker.SimilarityBoost === 'number' ? { SimilarityBoost: speaker.SimilarityBoost } : {}),
                        ...(typeof speaker.Style === 'number' ? { Style: speaker.Style } : {}),
                        ...(typeof speaker.UseSpeakerBoost === 'boolean' ? { UseSpeakerBoost: speaker.UseSpeakerBoost } : {}),
                        ...(speaker.Instructions ? { Instructions: speaker.Instructions } : {}),
                        Script: pendingItems.map((item) => ({
                            Key: item.Meta.LineID,
                            BeatKey: item.Meta.BeatID,
                            Text: item.EffectiveSpeechText,
                        })),
                    },
                    Cues: [],
                    Captions: 'None',
                },
                Render: { Renderer: 'HyperFrames', RendererVersion: '0.8.134', Fps: 30, Seed: 1, Quality: 'standard' },
                Interaction: { Mode: 'Autonomous', MaxRepairRounds: 0 },
                Deliverables: { Formats: ['16:9'], Poster: false, ContactSheets: false, Source: false, Captions: false },
                Review: { Gates: [], Rounds: [] },
            };

            const narResult = await RunNarrationPipeline(tempSpec, {
                ContextUser: request.ContextUser,
                Provider: request.Provider,
                ArtifactID: request.ArtifactID,
                AgentRunID: request.AgentRunID,
                ...(speaker.TTSModelID ? { ModelID: speaker.TTSModelID } : {}),
                ...(speaker.TTSVendorID ? { VendorID: speaker.TTSVendorID } : {}),
                ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
                ...(pronunciationNotes ? { PronunciationNotes: pronunciationNotes } : {}),
                ...(typeof speaker.SpeakingRate === 'number' && speaker.SpeakingRate > 0
                    ? { Speed: speaker.SpeakingRate }
                    : {}),
                ...(typeof speaker.Stability === 'number' ? { Stability: speaker.Stability } : {}),
                ...(typeof speaker.SimilarityBoost === 'number' ? { SimilarityBoost: speaker.SimilarityBoost } : {}),
                ...(typeof speaker.Style === 'number' ? { Style: speaker.Style } : {}),
                ...(typeof speaker.UseSpeakerBoost === 'boolean' ? { UseSpeakerBoost: speaker.UseSpeakerBoost } : {}),
                ...(speaker.Instructions ? { Instructions: speaker.Instructions } : {}),
                StemCache: stemCache,
                RequireDurableStorage: true,
            });
            const cancelledIssue = narResult.Issues.find((issue) => issue.Code === 'Cancelled');
            if (cancelledIssue || request.CancellationToken?.aborted) {
                return {
                    Cancelled: true,
                    ErrorMessage: cancelledIssue?.Message ?? 'Audio briefing narration synthesis was cancelled.',
                };
            }
            const firstError = narResult.Issues.find((issue) => issue.Severity === 'Error');
            if (firstError) {
                return { ErrorMessage: `Audio briefing narration synthesis failed: ${firstError.Message}` };
            }

            for (const synthesized of narResult.Spec.Audio.Narration?.Script ?? []) {
                const targetMeta = spec.Audio.LineMetaById[synthesized.Key];
                const pending = pendingByLineId.get(synthesized.Key);
                if (!targetMeta || !pending) continue;
                if (synthesized.AudioFileID) {
                    targetMeta.AudioFileID = synthesized.AudioFileID;
                }
                if (typeof synthesized.DurationSeconds === 'number' && synthesized.DurationSeconds > 0) {
                    targetMeta.DurationTicks = Math.round(synthesized.DurationSeconds * MEDIA_TICKS_PER_SECOND);
                }
                targetMeta.StagedPath = `audio/${FormatNarrationStemFileName(pending.ExpectedDigest)}`;
                // Never persist auto-derived pronunciation rewrites into LineMeta.SpokenText:
                // SpokenText is reserved strictly for explicit user overrides.
            }
        }
        return null;
    }

    private async stageAudioBriefingMixPlan(
        spec: AudioMediaProjectSpec,
        timeline: ReturnType<typeof ComputeMediaMasterTimeline>,
        rootDir: string,
        request: MediaRenditionToolRequest,
    ): Promise<{ MixPlan: RenderAudioMixPlan; SourceContentHashes: Record<string, string> }> {
        await fs.mkdir(path.join(rootDir, 'audio'), { recursive: true });
        const narrationTracks: RenderAudioNarrationTrack[] = [];
        const sourceContentHashes: Record<string, string> = {};

        for (const line of timeline.Lines) {
            if (request.CancellationToken?.aborted) {
                throw CreateAbortError(request.CancellationToken, 'Audio Briefing staging cancelled.');
            }
            const meta = spec.Audio.LineMetaById[line.LineID];
            const audioFileId = meta?.AudioFileID?.trim();
            if (!audioFileId) {
                continue;
            }
            const relSrc = `audio/${SanitizeStageKey(line.LineID)}.mp3`;
            const bytes = await ReadStoredFile(audioFileId, request.ContextUser, request.Provider);
            sourceContentHashes[`narration:${line.LineID}`] = `${audioFileId}:${ComputeBufferSha256(bytes)}`;
            await fs.writeFile(path.join(rootDir, relSrc), bytes);
            narrationTracks.push({
                Key: line.LineID,
                BeatKey: line.BeatID,
                Src: relSrc,
                StartSeconds: line.StartSeconds,
                DurationSeconds: Math.max(0.1, line.DurationSeconds || DEFAULT_AUDIO_LINE_FALLBACK_SECONDS),
                Text: line.Text,
            });
        }

        let musicTrack: RenderAudioMixPlan['Music'];
        const sfxTracks: RenderAudioSfxTrack[] = [];
        const musicEvents: RenderMusicGainEvent[] = [];

        for (const trackEntry of timeline.Tracks) {
            if (request.CancellationToken?.aborted) {
                throw CreateAbortError(request.CancellationToken, 'Audio Briefing track staging cancelled.');
            }
            const rawTrack = spec.Audio.AudioTracksById[trackEntry.TrackID];
            if (!rawTrack || rawTrack.DeletedAt) {
                continue;
            }
            if (rawTrack.Kind === 'music' && !rawTrack.CueKind) {
                if (rawTrack.FileID?.trim()) {
                    const relSrc = `audio/music-${SanitizeStageKey(rawTrack.TrackID)}.mp3`;
                    const bytes = await ReadStoredFile(rawTrack.FileID.trim(), request.ContextUser, request.Provider);
                    sourceContentHashes[`music:${rawTrack.TrackID}`] = `${rawTrack.FileID.trim()}:${ComputeBufferSha256(bytes)}`;
                    await fs.writeFile(path.join(rootDir, relSrc), bytes);
                    musicTrack = {
                        Src: relSrc,
                        GainDb: rawTrack.GainDb ?? DEFAULT_AUDIO_MUSIC_GAIN_DB,
                    };
                } else if (rawTrack.SynthesizedMusic) {
                    sourceContentHashes[`music-synth:${rawTrack.TrackID}`] = JSON.stringify(rawTrack.SynthesizedMusic);
                    musicTrack = {
                        Synthesized: {
                            Mood: normalizeSynthMood(rawTrack.SynthesizedMusic.Mood),
                            Bpm: rawTrack.SynthesizedMusic.Bpm,
                            ...(rawTrack.SynthesizedMusic.Key ? { Key: rawTrack.SynthesizedMusic.Key } : {}),
                        },
                        GainDb: rawTrack.GainDb ?? DEFAULT_AUDIO_MUSIC_GAIN_DB,
                    };
                }
            } else if (rawTrack.CueKind === 'MusicDuck' || rawTrack.CueKind === 'MusicSwell') {
                const isDuck = rawTrack.CueKind === 'MusicDuck';
                musicEvents.push({
                    Key: rawTrack.TrackID,
                    Kind: isDuck ? 'Duck' : 'Swell',
                    StartSeconds: trackEntry.StartSeconds,
                    DurationSeconds: Math.max(0.1, trackEntry.DurationSeconds ?? 2),
                    GainDb: isDuck
                        ? -Math.abs(rawTrack.GainDb ?? 7.5)
                        : Math.abs(rawTrack.GainDb ?? 3),
                });
            } else if (rawTrack.Kind === 'sfx' || rawTrack.CueKind === 'Sfx') {
                if (rawTrack.FileID?.trim()) {
                    const relSrc = `audio/sfx-${SanitizeStageKey(rawTrack.TrackID)}.mp3`;
                    const bytes = await ReadStoredFile(rawTrack.FileID.trim(), request.ContextUser, request.Provider);
                    sourceContentHashes[`sfx:${rawTrack.TrackID}`] = `${rawTrack.FileID.trim()}:${ComputeBufferSha256(bytes)}`;
                    await fs.writeFile(path.join(rootDir, relSrc), bytes);
                    sfxTracks.push({
                        Key: rawTrack.TrackID,
                        Src: relSrc,
                        StartSeconds: trackEntry.StartSeconds,
                        ...(trackEntry.DurationSeconds ? { DurationSeconds: trackEntry.DurationSeconds } : {}),
                        GainDb: rawTrack.GainDb ?? DEFAULT_AUDIO_SFX_GAIN_DB,
                    });
                } else {
                    const synth = normalizeAudioSynthKind(rawTrack.SynthKind);
                    if (synth) {
                        sourceContentHashes[`sfx-synth:${rawTrack.TrackID}`] = synth;
                        sfxTracks.push({
                            Key: rawTrack.TrackID,
                            Synth: synth,
                            StartSeconds: trackEntry.StartSeconds,
                            ...(trackEntry.DurationSeconds ? { DurationSeconds: trackEntry.DurationSeconds } : {}),
                            GainDb: rawTrack.GainDb ?? DEFAULT_AUDIO_SFX_GAIN_DB,
                        });
                    }
                }
            }
        }

        const totalDurationSeconds =
            ComputeAudioEffectiveDurationTicks(timeline) / timeline.TicksPerSecond;

        return {
            SourceContentHashes: sourceContentHashes,
            MixPlan: {
                DurationSeconds: totalDurationSeconds,
                Seed: 1,
                Narration: narrationTracks,
                ...(musicTrack ? { Music: musicTrack } : {}),
                Sfx: sfxTracks,
                MusicEvents: musicEvents,
                Ducking: { ...DEFAULT_DUCKING_SETTINGS },
                Loudness: {
                    ...DEFAULT_LOUDNESS_TARGET,
                    IntegratedLufs: spec.Audio.TargetLoudnessLufs ?? DEFAULT_AUDIO_BRIEFING_LUFS,
                },
                Checks: { ...DEFAULT_AUDIO_CHECK_THRESHOLDS },
            },
        };
    }

    private async executeVideoRendition(
        request: MediaRenditionToolRequest,
        spec: VideoMediaProjectSpec,
        sourceVersionId: string | undefined,
    ): Promise<MediaRenditionToolResult> {
        const requestedFormat = request.Format?.trim().toLowerCase();
        if (requestedFormat && requestedFormat !== 'mp4') {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Unsupported Video output format "${request.Format}". Expected mp4 (or omit format).`,
            };
        }

        let activeKits: MediaBrandKitCandidate[];
        try {
            activeKits = await this.ResolveBrandKits({
                BrandKitID: spec.BrandKitID,
                ...(spec.BrandKitVersionID ? { BrandKitVersionID: spec.BrandKitVersionID } : {}),
                CompanyID: spec.Video.CompanyID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
        } catch (err) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: `Failed resolving Brand Kits before Video rendition: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Video rendition was cancelled before starting.', request.RecipeKey);
        }

        const policy = ResolveMediaBrandKitPolicy(activeKits, spec.BrandKitID ?? null);
        if (policy.Mode === 'selection-required') {
            return buildBrandKitSelectionReceipt(policy);
        }

        const effectiveSpec = structuredClone(spec);
        if (policy.Mode === 'auto-applied' && !effectiveSpec.BrandKitID) {
            effectiveSpec.BrandKitID = policy.BrandKit.BrandKit.ID;
        }
        const videoSpec = MediaProjectSpecToVideoGenerationSpec(effectiveSpec);

        const existingManifest = effectiveSpec.Video.OutputManifest as VideoOutputManifestMetadata | undefined;
        const existingSourceArchiveFileId =
            typeof existingManifest?.SourceArchiveFileID === 'string' && existingManifest.SourceArchiveFileID.trim()
                ? existingManifest.SourceArchiveFileID.trim()
                : undefined;
        const savedStructuralFingerprint =
            typeof existingManifest?.StructuralFingerprint === 'string'
                ? existingManifest.StructuralFingerprint
                : undefined;
        const currentStructuralFingerprint = ComputeVideoStructuralFingerprint(effectiveSpec);

        const targetFormats = ResolveDeliverableFormats(videoSpec);
        const formatPlans = targetFormats.map((fmt) => {
            const recipeKey = request.RecipeKey?.trim() || `video-${fmt.replace(':', 'x')}-final`;
            const inputDigest = ComputeVideoRenditionInputDigest(effectiveSpec, fmt, recipeKey);
            return { Format: fmt, RecipeKey: recipeKey, InputDigest: inputDigest };
        });

        // Pass2-H4: Evaluate data restrictions & existing artifact audience BEFORE Video Studio rendering.
        const preVideoRestriction = await ResolveMediaRenditionDataRestriction({
            Spec: effectiveSpec,
            Provider: request.Provider,
            ContextUser: request.ContextUser,
        });
        const preVideoSysUser = await WellKnownUserSource.Instance?.GetSystemUser?.(request.Provider).catch(() => null);
        if (
            preVideoRestriction.ContainsRestrictedData &&
            sourceVersionId &&
            (request.Provider.ProviderType === 'Database' || preVideoSysUser)
        ) {
            const vidAudienceCheck = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
                request.Provider,
                sourceVersionId,
                null,
                preVideoRestriction.DataPolicyJSON ?? null,
                request.ContextUser,
            );
            if (!vidAudienceCheck.Allowed) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: vidAudienceCheck.Reason || 'Restricted-data audience guard refused video render before spending.',
                };
            }
        }

        // Pre-render cache lookup: reuse matching Ready/Published renditions before spending or rendering.
        if (sourceVersionId && formatPlans.length > 0) {
            const reused = await this.tryReuseExistingVideoRenditions(
                effectiveSpec,
                sourceVersionId,
                formatPlans,
                request,
            );
            if (reused) {
                return reused;
            }
        }

        const hasSlottedModules = Boolean(
            effectiveSpec.Video.SlottedModulesById &&
                Object.keys(effectiveSpec.Video.SlottedModulesById).length > 0,
        );
        const isSlotOnlyFastPath =
            hasSlottedModules &&
            Boolean(existingSourceArchiveFileId) &&
            (!savedStructuralFingerprint || savedStructuralFingerprint === currentStructuralFingerprint);

        const priorVideoFileIdsByFormat = new Map<VideoFormat, string>();
        for (const [fmt, videoOut] of Object.entries(videoSpec.Output?.Videos ?? {})) {
            const trimmedId = videoOut?.FileID?.trim();
            if (trimmedId) {
                priorVideoFileIdsByFormat.set(fmt as VideoFormat, trimmedId);
            }
        }

        const startedAt = new Date();
        let runOutcome: VideoPipelineExecutionOutcome;
        let usedZeroLlmSlotFastPath = false;
        let baseVideoSpecForMerge: VideoGenerationSpec = videoSpec;

        if (request.CancellationToken?.aborted) {
            return buildCancelledReceipt('Video rendition was cancelled before rendering.', request.RecipeKey);
        }

        if (isSlotOnlyFastPath && existingSourceArchiveFileId) {
            usedZeroLlmSlotFastPath = true;
            runOutcome = await this.runSlottedEditFastPath(videoSpec, existingSourceArchiveFileId, request);
        } else {
            const specForAgent = ClearStaleVideoRenderEvidenceForReRun(videoSpec);
            baseVideoSpecForMerge = specForAgent;
            runOutcome = await this.invokeVideoStudioPipeline(specForAgent, request);
        }

        if (runOutcome.Cancelled || request.CancellationToken?.aborted) {
            return buildCancelledReceipt(
                runOutcome.ErrorMessage ?? 'Video Studio rendition was cancelled.',
                request.RecipeKey,
            );
        }
        if (runOutcome.Unsupported) {
            return {
                Queued: false,
                Status: 'Unsupported',
                Message: runOutcome.ErrorMessage ?? 'Video Studio rendition pipeline is not available on this server.',
            };
        }
        if (!runOutcome.Success || !runOutcome.Spec?.Output?.Videos) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: runOutcome.ErrorMessage ?? 'Video Studio rendition failed without producing a video output.',
            };
        }

        const mergedVideoSpec: VideoGenerationSpec = {
            ...baseVideoSpecForMerge,
            ...runOutcome.Spec,
            Film: { ...baseVideoSpecForMerge.Film, ...(runOutcome.Spec.Film ?? {}) },
            Assets: runOutcome.Spec.Assets ?? baseVideoSpecForMerge.Assets,
            Style: runOutcome.Spec.Style ?? baseVideoSpecForMerge.Style,
            Beats: runOutcome.Spec.Beats ?? baseVideoSpecForMerge.Beats,
            Audio: runOutcome.Spec.Audio ?? baseVideoSpecForMerge.Audio,
            Render: { ...baseVideoSpecForMerge.Render, ...(runOutcome.Spec.Render ?? {}) },
            Deliverables: { ...baseVideoSpecForMerge.Deliverables, ...(runOutcome.Spec.Deliverables ?? {}) },
            Review: runOutcome.Spec.Review ?? baseVideoSpecForMerge.Review,
            Output: runOutcome.Spec.Output,
            MediaExtensions: {
                ...(baseVideoSpecForMerge.MediaExtensions ?? {}),
                ...(runOutcome.Spec.MediaExtensions ?? {}),
            },
        };

        const videos = mergedVideoSpec.Output!.Videos;
        const formatEntries = Object.entries(videos).filter(
            (entry): entry is [VideoFormat, NonNullable<VideoGenerationSpec['Output']>['Videos'][VideoFormat] & { FileID: string }] =>
                Boolean(entry[1]?.FileID?.trim()),
        );
        if (formatEntries.length === 0) {
            return {
                Queued: false,
                Status: 'Failed',
                Message: 'Video Studio completed without a durable MJ: Files Video FileID.',
            };
        }

        let persistedRenditionCount = 0;
        for (const [fmt, videoOut] of formatEntries) {
            const priorFileId = priorVideoFileIdsByFormat.get(fmt);
            if (priorFileId && UUIDsEqual(videoOut.FileID, priorFileId)) {
                return {
                    Queued: false,
                    Status: 'Failed',
                    Message: `Video Studio returned the prior manifest's stale FileID "${videoOut.FileID}" for format "${fmt}" instead of a freshly rendered video.`,
                };
            }
        }

        let archivedSourceFileId = existingSourceArchiveFileId;
        let newlyStoredArchiveFileId: string | undefined;
        if (mergedVideoSpec.Output?.Source && Object.keys(mergedVideoSpec.Output.Source).length > 0) {
            const archivePayload: ArchivedVideoSourceBundle = {
                Source: mergedVideoSpec.Output.Source,
                LastRenderedSlotValuesByModuleId: SnapshotSlotValuesByModuleId(
                    mergedVideoSpec.MediaExtensions?.SlottedModulesById,
                ),
            };
            const storedArchiveId = await StoreFile({
                Content: Buffer.from(JSON.stringify(archivePayload), 'utf8'),
                FileName: `video-source-bundle-${SanitizeStageKey(effectiveSpec.Title || 'video')}.json`,
                MimeType: 'application/json',
                Description: 'Archived Video Studio composition source bundle for zero-LLM slotted re-renders',
                ContextUser: request.ContextUser,
                DeferArtifactLink: true,
                AgentRunID: request.AgentRunID,
                Provider: request.Provider,
            });
            if (storedArchiveId) {
                archivedSourceFileId = storedArchiveId;
                newlyStoredArchiveFileId = storedArchiveId;
            }
        }

        const completedAt = new Date();
        const completedIso = completedAt.toISOString();
        const mergedMediaSpec = VideoGenerationSpecToMediaProjectSpec(mergedVideoSpec, {
            ProjectID: effectiveSpec.ProjectID,
            Title: effectiveSpec.Title,
            Timestamp: completedIso,
        });
        mergedMediaSpec.CreatedAt = effectiveSpec.CreatedAt ?? completedIso;
        mergedMediaSpec.UpdatedAt = completedIso;
        if (effectiveSpec.BrandKitID && !mergedMediaSpec.BrandKitID) {
            mergedMediaSpec.BrandKitID = effectiveSpec.BrandKitID;
        }
        if (effectiveSpec.BrandKitVersionID && !mergedMediaSpec.BrandKitVersionID) {
            mergedMediaSpec.BrandKitVersionID = effectiveSpec.BrandKitVersionID;
        }
        mergedMediaSpec.RenditionsById = {
            ...(effectiveSpec.RenditionsById ?? {}),
            ...(mergedMediaSpec.RenditionsById ?? {}),
        };
        for (const [moduleId, mod] of Object.entries(mergedMediaSpec.Video.SlottedModulesById ?? {})) {
            if (!mod) continue;
            const owningBeat = mergedMediaSpec.Video.BeatsById[mod.BeatKey];
            if (owningBeat) {
                if (!owningBeat.SlotModuleID) owningBeat.SlotModuleID = moduleId;
                if (owningBeat.SlotValues === undefined) {
                    owningBeat.SlotValues = structuredClone(mod.SlotValues) as Record<string, unknown>;
                }
            }
        }

        const nextManifest: VideoOutputManifestMetadata = {
            ...((mergedMediaSpec.Video.OutputManifest as VideoOutputManifestMetadata | undefined) ?? {}),
            ...(archivedSourceFileId ? { SourceArchiveFileID: archivedSourceFileId } : {}),
            StructuralFingerprint: ComputeVideoStructuralFingerprint(mergedMediaSpec),
        };
        mergedMediaSpec.Video.OutputManifest = nextManifest;

        const planByFormat = new Map(formatPlans.map((p) => [p.Format, p]));
        let primaryRenditionId: string | undefined;
        let primaryFileId: string | undefined;
        let primaryRecipeKey: string | undefined;
        let primaryStatus: string = 'Ready';

        const sidecarIds = [
            mergedVideoSpec.Output?.PosterFileID,
            mergedVideoSpec.Output?.CaptionsFileID,
            archivedSourceFileId,
        ].filter((id): id is string => Boolean(id && IsValidUUID(id)));

        const dataRestriction = await ResolveMediaRenditionDataRestriction({
            Spec: mergedMediaSpec,
            ContextUser: request.ContextUser,
            Provider: request.Provider,
        });

        for (const [fmt, videoOut] of formatEntries) {
            const plan = planByFormat.get(fmt);
            const recipeKey = plan?.RecipeKey ?? (request.RecipeKey?.trim() || `video-${fmt.replace(':', 'x')}-final`);
            const inputDigest =
                plan?.InputDigest ?? ComputeVideoRenditionInputDigest(effectiveSpec, fmt, recipeKey);

            let renditionId: string | undefined;
            let finalFileId = videoOut.FileID;
            let finalStatus: string = 'Ready';
            if (sourceVersionId) {
                let upserted;
                try {
                    upserted = await UpsertMediaRenditionRow({
                    SourceArtifactVersionID: sourceVersionId,
                    RecipeKey: recipeKey,
                    InputDigest: inputDigest,
                    FileID: videoOut.FileID,
                    MediaKind: 'Video',
                    Format: 'mp4',
                    Width: videoOut.Width,
                    Height: videoOut.Height,
                    DurationSeconds: videoOut.DurationSeconds,
                    SizeBytes: videoOut.FileSizeBytes,
                    ContextUser: request.ContextUser,
                    Provider: request.Provider,
                    ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                    DataPolicyJSON: dataRestriction.DataPolicyJSON ?? null,
                    EvidenceJSON: JSON.stringify({
                        Format: fmt,
                        SidecarFileIDs: sidecarIds,
                        SlotOnlyZeroLlmFastPath: usedZeroLlmSlotFastPath,
                        SourceArchiveFileID: archivedSourceFileId ?? null,
                        DataRestriction: {
                            Status: dataRestriction.Status,
                            ContainsRestrictedData: dataRestriction.ContainsRestrictedData,
                            Reasons: dataRestriction.Reasons,
                        },
                    }),
                    StartedAt: startedAt,
                    CompletedAt: completedAt,
                });
                } catch (vidRendErr) {
                    if (newlyStoredArchiveFileId && persistedRenditionCount === 0) {
                        await DeleteOrphanedStoredFile(newlyStoredArchiveFileId, request.Provider, request.ContextUser);
                        newlyStoredArchiveFileId = undefined;
                    }
                    throw vidRendErr;
                }
                if (!upserted.PreservedPublished) {
                    persistedRenditionCount += 1;
                }
                renditionId = upserted.RenditionID;
                finalFileId = upserted.FileID;
                finalStatus = upserted.Status;

                const vidLinkSysUser = await WellKnownUserSource.Instance?.GetSystemUser?.(request.Provider).catch(() => null);
                const vidLinkActor = vidLinkSysUser ?? request.ContextUser;
                if (!upserted.PreservedPublished) {
                    for (const sidecarId of sidecarIds) {
                        await LinkFileToEntityRecord({
                            FileID: sidecarId,
                            EntityName: 'MJ: Artifact Renditions',
                            RecordID: renditionId,
                            ContextUser: vidLinkActor,
                            ActingUser: request.ContextUser,
                            Provider: request.Provider,
                        });
                    }
                    if (request.ArtifactID && IsValidUUID(request.ArtifactID)) {
                        const artifactLinkIds = new Set<string>([finalFileId, ...sidecarIds]);
                        for (const fid of artifactLinkIds) {
                            await LinkFileToEntityRecord({
                                FileID: fid,
                                EntityName: 'MJ: Artifacts',
                                RecordID: request.ArtifactID,
                                ContextUser: vidLinkActor,
                                ActingUser: request.ContextUser,
                                Provider: request.Provider,
                            });
                        }
                    }
                }

                mergedMediaSpec.RenditionsById[renditionId] = {
                    RenditionID: renditionId,
                    FileID: finalFileId,
                    RecipeKey: recipeKey,
                    Format: 'mp4',
                    Width: videoOut.Width,
                    Height: videoOut.Height,
                    DurationTicks: Math.round(videoOut.DurationSeconds * MEDIA_TICKS_PER_SECOND),
                    SizeBytes: videoOut.FileSizeBytes,
                    Status: finalStatus,
                    CreatedAt: completedIso,
                };
            }

            if (!primaryFileId) {
                primaryFileId = finalFileId;
                primaryRenditionId = renditionId;
                primaryRecipeKey = recipeKey;
                primaryStatus = finalStatus;
            }
        }

        if (!sourceVersionId && newlyStoredArchiveFileId && request.ArtifactID && IsValidUUID(request.ArtifactID)) {
            const fallbackSysUser = await WellKnownUserSource.Instance?.GetSystemUser?.(request.Provider).catch(() => null);
            await LinkFileToEntityRecord({
                FileID: newlyStoredArchiveFileId,
                EntityName: 'MJ: Artifacts',
                RecordID: request.ArtifactID,
                ContextUser: fallbackSysUser ?? request.ContextUser,
                ActingUser: request.ContextUser,
                Provider: request.Provider,
            });
        }

        return {
            Queued: false,
            Status: primaryStatus,
            ...(primaryRenditionId ? { RenditionID: primaryRenditionId } : {}),
            ...(primaryFileId ? { FileID: primaryFileId } : {}),
            RecipeKey: primaryRecipeKey,
            Message: usedZeroLlmSlotFastPath
                ? `Re-rendered ${formatEntries.length} slotted Video Production deliverable(s) deterministically with 0 LLM calls.`
                : `Rendered ${formatEntries.length} Video Production deliverable(s).`,
            UpdatedSpec: mergedMediaSpec,
        };
    }

    private async tryReuseExistingVideoRenditions(
        spec: VideoMediaProjectSpec,
        sourceVersionId: string,
        formatPlans: ReadonlyArray<{ Format: VideoFormat; RecipeKey: string; InputDigest: string }>,
        request: MediaRenditionToolRequest,
    ): Promise<MediaRenditionToolResult | null> {
        const matched: Array<{
            Plan: { Format: VideoFormat; RecipeKey: string; InputDigest: string };
            Row: ExistingMediaRenditionRow & { FileID: string };
        }> = [];
        for (const plan of formatPlans) {
            const row = await FindExistingMediaRendition(
                sourceVersionId,
                plan.RecipeKey,
                plan.InputDigest,
                request.ContextUser,
                request.Provider,
            );
            if (!isReusableRenditionRow(row)) {
                return null;
            }
            matched.push({ Plan: plan, Row: row });
        }

        const nowIso = new Date().toISOString();
        const updatedSpec = structuredClone(spec);
        updatedSpec.RenditionsById = updatedSpec.RenditionsById ?? {};
        for (const { Plan, Row } of matched) {
            updatedSpec.RenditionsById[Row.ID] = {
                RenditionID: Row.ID,
                FileID: Row.FileID,
                RecipeKey: Plan.RecipeKey,
                Format: Row.Format ?? 'mp4',
                ...(typeof Row.Width === 'number' ? { Width: Row.Width } : {}),
                ...(typeof Row.Height === 'number' ? { Height: Row.Height } : {}),
                ...(typeof Row.DurationSeconds === 'number'
                    ? { DurationTicks: Math.round(Row.DurationSeconds * MEDIA_TICKS_PER_SECOND) }
                    : {}),
                ...(typeof Row.SizeBytes === 'number' ? { SizeBytes: Row.SizeBytes } : {}),
                Status: Row.Status,
                CreatedAt: nowIso,
            };
        }
        updatedSpec.UpdatedAt = nowIso;

        const first = matched[0];
        return {
            Queued: false,
            Status: first.Row.Status,
            RenditionID: first.Row.ID,
            FileID: first.Row.FileID,
            RecipeKey: first.Plan.RecipeKey,
            Message: `Reused ${matched.length} existing ${first.Row.Status} Video Production rendition(s).`,
            UpdatedSpec: updatedSpec,
        };
    }

    private async runSlottedEditFastPath(
        videoSpec: VideoGenerationSpec,
        sourceArchiveFileId: string,
        request: MediaRenditionToolRequest,
    ): Promise<VideoPipelineExecutionOutcome> {
        let archived: ArchivedVideoSourceBundle;
        try {
            const archiveBytes = await ReadStoredFile(sourceArchiveFileId, request.ContextUser, request.Provider);
            archived = JSON.parse(archiveBytes.toString('utf8')) as ArchivedVideoSourceBundle;
            if (!archived?.Source || Object.keys(archived.Source).length === 0) {
                return {
                    Success: false,
                    ErrorMessage: `Archived Video Studio source bundle "${sourceArchiveFileId}" has no Source entries.`,
                };
            }
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: `Failed loading archived Video Studio source bundle "${sourceArchiveFileId}": ${
                    err instanceof Error ? err.message : String(err)
                }`,
            };
        }

        const specWithSource: VideoGenerationSpec = {
            ...structuredClone(videoSpec),
            Output: {
                Videos: {},
                RenderMetadata: videoSpec.Output?.RenderMetadata ?? {
                    Renderer: 'HyperFrames',
                    RendererVersion: videoSpec.Render.RendererVersion || '0.8.134',
                    Seed: videoSpec.Render.Seed ?? 1,
                    Fps: videoSpec.Render.Fps ?? 30,
                    DurationByFormat: {},
                    RenderedAt: '',
                },
                ...(videoSpec.Output ?? {}),
                Source: archived.Source,
            },
        };

        const changedEdits = CollectChangedBeatSlotEdits(
            specWithSource.MediaExtensions?.SlottedModulesById,
            archived.LastRenderedSlotValuesByModuleId,
        );
        const slottedOutcome = ApplySlottedBeatEditsWithoutLlm(specWithSource, changedEdits);
        if (!slottedOutcome.EditResult.Valid) {
            return {
                Success: false,
                ErrorMessage: `Slotted beat edit hydration failed: ${slottedOutcome.EditResult.Errors.join('; ')}`,
            };
        }

        return this.invokeDirectVideoRender(slottedOutcome.Spec, request);
    }

    private async invokeDirectVideoRender(
        hydratedSpec: VideoGenerationSpec,
        request: MediaRenditionToolRequest,
    ): Promise<VideoPipelineExecutionOutcome> {
        if (request.CancellationToken?.aborted) {
            return { Success: false, Cancelled: true, ErrorMessage: 'Direct slotted video render was cancelled.' };
        }
        if (this.renderVideoDirect) {
            return this.renderVideoDirect({
                Spec: hydratedSpec,
                ArtifactID: request.ArtifactID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
                ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
            });
        }

        try {
            const driver = VideoRenderEngine.Instance.Driver;
            const renderSettings = VideoRenderEngine.Instance.Settings;
            const formats = ResolveDeliverableFormats(hydratedSpec);
            const { Quality: quality, Fps: fps, DurationSeconds: resolvedDuration } = ResolveRenderParameters(hydratedSpec);
            const durationSeconds = resolvedDuration ?? hydratedSpec.Film.DurationSeconds;
            if (!(durationSeconds > 0)) {
                return { Success: false, ErrorMessage: 'Slotted video render requires positive film duration.' };
            }

            const workingSpec = structuredClone(hydratedSpec);
            workingSpec.Output = {
                ...(workingSpec.Output ?? {}),
                Videos: {},
                RenderMetadata: {
                    Renderer: 'HyperFrames',
                    RendererVersion: workingSpec.Render.RendererVersion || '',
                    Seed: workingSpec.Render.Seed ?? 1,
                    Fps: fps,
                    DurationByFormat: {},
                    RenderedAt: '',
                },
            };

            let lastRendererVersion = workingSpec.Render.RendererVersion || '';
            for (const fmt of formats) {
                if (request.CancellationToken?.aborted) {
                    return { Success: false, Cancelled: true, ErrorMessage: `Direct slotted video render cancelled before format "${fmt}".` };
                }
                const { Width, Height } = FrameSizeFor(fmt, quality);
                const bundle = await BuildRenderBundle(workingSpec, fmt, {
                    ContextUser: request.ContextUser,
                    Provider: request.Provider,
                });
                const renderResult = await driver.Render(
                    {
                        Bundle: bundle,
                        Width,
                        Height,
                        Fps: fps,
                        DurationSeconds: durationSeconds,
                        Quality: quality,
                        ...(renderSettings.Workers !== undefined ? { Workers: renderSettings.Workers } : {}),
                        AudioMix: BuildRenderAudioMix(workingSpec, durationSeconds, renderSettings.Audio),
                    },
                    undefined,
                    request.CancellationToken,
                );
                if (request.CancellationToken?.aborted) {
                    return { Success: false, Cancelled: true, ErrorMessage: `Direct slotted video render cancelled after format "${fmt}".` };
                }
                if (renderResult.RendererVersion) {
                    lastRendererVersion = renderResult.RendererVersion;
                }
                const videoBytes = Buffer.from(renderResult.Video);
                const fmtSlug = fmt.replace(':', 'x');
                const fileId = await StoreFile({
                    Content: videoBytes,
                    FileName: `video-${fmtSlug}-slotted.mp4`,
                    MimeType: renderResult.MimeType || 'video/mp4',
                    Description: `Zero-LLM slotted Video Studio render (${fmt})`,
                    ContextUser: request.ContextUser,
                    ArtifactID: request.ArtifactID,
                    AgentRunID: request.AgentRunID,
                    Provider: request.Provider,
                });
                if (!fileId) {
                    return {
                        Success: false,
                        ErrorMessage: 'No active MJ File Storage account resolved for direct slotted video render.',
                    };
                }
                workingSpec.Output.Videos[fmt] = {
                    Format: fmt,
                    FileID: fileId,
                    MimeType: renderResult.MimeType || 'video/mp4',
                    Width: renderResult.Width,
                    Height: renderResult.Height,
                    DurationSeconds: renderResult.DurationSeconds,
                    FileSizeBytes: videoBytes.byteLength,
                };
                workingSpec.Output.RenderMetadata.DurationByFormat[fmt] = renderResult.DurationSeconds;
            }

            workingSpec.Output.RenderMetadata.RendererVersion = lastRendererVersion;
            workingSpec.Output.RenderMetadata.RenderedAt = new Date().toISOString();
            return { Success: true, Spec: workingSpec };
        } catch (err) {
            if (request.CancellationToken?.aborted || isAbortError(err)) {
                return {
                    Success: false,
                    Cancelled: true,
                    ErrorMessage: err instanceof Error ? err.message : 'Direct slotted video render was cancelled.',
                };
            }
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async invokeVideoStudioPipeline(
        videoSpec: VideoGenerationSpec,
        request: MediaRenditionToolRequest,
    ): Promise<VideoPipelineExecutionOutcome> {
        if (request.CancellationToken?.aborted) {
            return { Success: false, Cancelled: true, ErrorMessage: 'Video Studio pipeline was cancelled before starting.' };
        }
        if (this.runVideoAgent) {
            return this.runVideoAgent({
                Spec: videoSpec,
                ArtifactID: request.ArtifactID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
                ...(request.CancellationToken ? { CancellationToken: request.CancellationToken } : {}),
            });
        }

        try {
            await AIEngine.Instance.Config(false, request.ContextUser, request.Provider);
            const agent = AIEngine.Instance.GetAgentByName('Video Studio');
            if (!agent?.ID) {
                return {
                    Success: false,
                    Unsupported: true,
                    ErrorMessage: 'Video Studio agent is not registered in AI metadata on this server.',
                };
            }
            const canRun = await AIAgentPermissionHelper.HasPermission(agent.ID, request.ContextUser, 'run');
            if (!canRun) {
                return {
                    Success: false,
                    Unsupported: true,
                    ErrorMessage: "Caller does not have 'run' permission on the 'Video Studio' agent.",
                };
            }
            if (request.CancellationToken?.aborted) {
                return { Success: false, Cancelled: true, ErrorMessage: 'Video Studio pipeline was cancelled before running agent.' };
            }
            const runner = new AgentRunner(request.Provider);
            const runResult = await runner.RunAgent<VideoGenerationSpec>({
                agent,
                conversationMessages: [{ role: 'user', content: `Render video production "${videoSpec.Film.OneSentence}".` }],
                payload: videoSpec,
                contextUser: request.ContextUser,
                provider: request.Provider,
                ...(request.CancellationToken ? { cancellationToken: request.CancellationToken } : {}),
            });
            const isCancelled = Boolean(
                request.CancellationToken?.aborted ||
                runResult.agentRun?.Status === 'Cancelled',
            );
            return {
                Success: runResult.success && !isCancelled,
                ...(isCancelled ? { Cancelled: true } : {}),
                Spec: runResult.payload as Partial<VideoGenerationSpec> | undefined,
                ErrorMessage: runResult.agentRun?.ErrorMessage ?? runResult.errorMessage,
            };
        } catch (err) {
            if (request.CancellationToken?.aborted || isAbortError(err)) {
                return {
                    Success: false,
                    Cancelled: true,
                    ErrorMessage: err instanceof Error ? err.message : 'Video Studio pipeline was cancelled.',
                };
            }
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }
}

/** Creates a production {@link ServerMediaToolRuntimeHost}. */
export function CreateServerMediaToolRuntimeHost(
    deps?: ServerMediaToolRuntimeHostDependencies,
): ServerMediaToolRuntimeHost {
    return new ServerMediaToolRuntimeHost(deps);
}

/**
 * Registers the default server-side {@link ServerMediaToolRuntimeHost} with `MediaToolLibrary`.
 * Safe to call repeatedly and tolerant of partially mocked `@memberjunction/ai-agents` test suites.
 */
export function RegisterDefaultMediaToolRuntimeHost(
    deps?: ServerMediaToolRuntimeHostDependencies,
): ServerMediaToolRuntimeHost | null {
    if (typeof RegisterMediaToolRuntimeHost !== 'function') {
        return null;
    }
    const host = CreateServerMediaToolRuntimeHost(deps);
    RegisterMediaToolRuntimeHost(host);
    return host;
}

// Auto-register the server-side Media tool runtime host whenever `@memberjunction/video-studio` loads
// (matching WorkflowPreviewServerOperation's registration of RegisterWorkflowToolRuntimeHost).
RegisterDefaultMediaToolRuntimeHost();
