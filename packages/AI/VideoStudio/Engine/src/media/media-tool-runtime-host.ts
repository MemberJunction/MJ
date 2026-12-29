/**
 * @fileoverview Server-side production implementation of {@link IMediaToolRuntimeHost}.
 *
 * Bridges {@link MediaToolLibrary} (in `@memberjunction/ai-agents`) to MJ's real media production
 * pipelines without creating circular package dependencies:
 * - **Image Production**: {@link ImageProductionEngine} (`AIImageGenerationRunner` failover +
 *   Brand Kit policy + `MJ: Files` + `MJ: Artifact Renditions` + sidecar links)
 * - **Audio Production**: {@link RunNarrationPipeline} with durable {@link StoredFileNarrationStemCache}
 *   + standalone FFmpeg `RenderStandaloneAudioBriefing` (MP3/WAV + `peaks.json` + WebVTT, ZERO Chromium)
 * - **Video Production**: Brand Kit policy + `Video Studio` agent orchestration (`AgentRunner`)
 *   persisting rendered MP4 renditions, or a structured `Unsupported` result when the agent is
 *   unavailable or unpermitted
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
} from '@memberjunction/core';
import {
    BrandKitEngine,
    MJArtifactRenditionEntity,
    type ResolvedBrandKit,
} from '@memberjunction/core-entities';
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
    type MediaRenditionRef,
    type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import {
    DEFAULT_AUDIO_CHECK_THRESHOLDS,
    DEFAULT_DUCKING_SETTINGS,
    DEFAULT_LOUDNESS_TARGET,
    MediaProjectSpecToVideoGenerationSpec,
    VIDEO_STUDIO_SPEC_VERSION,
    type AudioSynthKind,
    type RenderAudioMixPlan,
    type RenderAudioNarrationTrack,
    type RenderAudioSfxTrack,
    type RenderMusicGainEvent,
    type SynthesizedMusicMood,
    type VideoFormat,
    type VideoGenerationSpec,
} from '@memberjunction/video-studio-core';
import {
    ImageProductionEngine,
    type ImageProductionRequest,
    type ImageProductionResult,
} from '../image/image-production-engine.js';
import { RunNarrationPipeline } from '../narration/narration-pipeline.js';
import { StoredFileNarrationStemCache } from '../narration/narration-stem-cache.js';
import { SanitizeStageKey } from '../render/bundle.js';
import {
    LinkFileToEntityRecord,
    ReadStoredFile,
    StoreFile,
} from '../storage.js';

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
    CreateFfmpegRunner: (ffmpegPath: string) => unknown;
    RenderStandaloneAudioBriefing: (params: {
        Ffmpeg: unknown;
        RootDir: string;
        WorkDir?: string;
        Plan: RenderAudioMixPlan;
        OutputFormat?: 'mp3' | 'wav';
        OutputFileStem?: string;
        MaxDurationSeconds?: number;
        IncludeCaptions?: boolean;
        IncludeWaveformPeaks?: boolean;
    }) => Promise<{
        OutputPath: string;
        Format: 'mp3' | 'wav';
        MimeType: 'audio/mpeg' | 'audio/wav';
        AudioBytes: Buffer;
        SizeBytes: number;
        DurationSeconds: number;
        WaveformPeaksJson?: string;
        CaptionsVtt?: string;
        UsedChromium: false;
    }>;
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
    }) => Promise<{ Success: boolean; Spec?: Partial<VideoGenerationSpec>; ErrorMessage?: string; Unsupported?: boolean }>;
}

interface ArtifactVersionIdRow {
    ID: string;
}

interface ExistingRenditionIdRow {
    ID: string;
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

async function resolveLatestArtifactVersionId(
    artifactId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | undefined> {
    if (!artifactId?.trim() || !IsValidUUID(artifactId)) {
        return undefined;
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
        return res.Success && res.Results?.length ? res.Results[0].ID : undefined;
    } catch {
        return undefined;
    }
}

async function upsertMediaRenditionRow(params: {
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
    EvidenceJSON: string;
    StartedAt: Date;
    CompletedAt: Date;
}): Promise<string> {
    const rv = new RunView(params.Provider as unknown as IRunViewProvider);
    const filter =
        `SourceArtifactVersionID='${EscapeSQLString(params.SourceArtifactVersionID)}' ` +
        `AND RecipeKey='${EscapeSQLString(params.RecipeKey)}' ` +
        `AND InputDigest='${EscapeSQLString(params.InputDigest)}'`;
    const existingRes = await rv.RunView<ExistingRenditionIdRow>(
        {
            EntityName: 'MJ: Artifact Renditions',
            ExtraFilter: filter,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    const existingId = existingRes.Success && existingRes.Results?.length ? existingRes.Results[0].ID : undefined;

    const entity = await params.Provider.GetEntityObject<MJArtifactRenditionEntity>(
        'MJ: Artifact Renditions',
        params.ContextUser,
    );
    if (existingId) {
        const loaded = await entity.Load(existingId);
        if (!loaded) {
            throw new Error(`Failed loading existing MJ: Artifact Renditions row "${existingId}".`);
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
    entity.ContainsRestrictedData = false;
    entity.EvidenceJSON = params.EvidenceJSON;
    entity.ErrorMessage = null;
    entity.StartedAt = params.StartedAt;
    entity.CompletedAt = params.CompletedAt;

    const saved = await entity.Save();
    if (saved) {
        return entity.ID;
    }

    const raceRes = await rv.RunView<ExistingRenditionIdRow>(
        {
            EntityName: 'MJ: Artifact Renditions',
            ExtraFilter: filter,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    if (raceRes.Success && raceRes.Results?.length) {
        return raceRes.Results[0].ID;
    }
    throw new Error(
        `Failed saving MJ: Artifact Renditions row: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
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

function isValidImageOutputFormat(fmt: string): fmt is ImageOutputFormat {
    return fmt === 'png' || fmt === 'webp' || fmt === 'svg';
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

/**
 * Production server-side {@link IMediaToolRuntimeHost} wiring `MediaToolLibrary` to
 * `BrandKitEngine`, `ImageProductionEngine`, standalone FFmpeg `AudioBriefingRenderer`, and
 * the `Video Studio` orchestration agent.
 */
export class ServerMediaToolRuntimeHost implements IMediaToolRuntimeHost {
    private readonly imageEngine: Pick<ImageProductionEngine, 'GenerateOrEdit'>;
    private readonly loadAudioWorker: () => Promise<StandaloneAudioBriefingWorkerModule | null>;
    private readonly resolveFfmpeg: () => string | null;
    private readonly runVideoAgent?: ServerMediaToolRuntimeHostDependencies['RunVideoStudioAgent'];

    public constructor(deps: ServerMediaToolRuntimeHostDependencies = {}) {
        this.imageEngine = deps.ImageEngine ?? ImageProductionEngine.Instance;
        this.loadAudioWorker = deps.LoadAudioBriefingWorker ?? loadOptionalAudioBriefingWorker;
        this.resolveFfmpeg = deps.ResolveFfmpegPath ?? resolveDefaultFfmpegPath;
        this.runVideoAgent = deps.RunVideoStudioAgent;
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
        const sourceVersionId = await resolveLatestArtifactVersionId(
            request.ArtifactID,
            request.ContextUser,
            request.Provider,
        );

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
                    Message: `Unsupported Image output format "${request.Format}". Expected png, webp, or svg.`,
                };
            }
            specCopy.Image.CreativeBrief.OutputFormat = normalizedFmt;
        }

        const iterations = SortByOrderKey(
            Object.values(specCopy.Image.IterationsById).filter((i) => i && !i.DeletedAt),
            (a, b) => CompareOrderKeys(a.IterationID, b.IterationID),
        );
        const requestedIteration = request.IterationID?.trim()
            ? specCopy.Image.IterationsById[request.IterationID.trim()]
            : iterations[iterations.length - 1];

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

        const engineRequest: ImageProductionRequest = {
            Spec: specCopy,
            ContextUser: request.ContextUser,
            Provider: request.Provider,
            Prompt: prompt,
            EditMode: requestedIteration?.EditMode ?? 'generate',
            ParentIterationID: requestedIteration?.ParentIterationID ?? requestedIteration?.IterationID ?? null,
            ...(requestedIteration?.SourceVariantID ? { SourceVariantID: requestedIteration.SourceVariantID } : {}),
            ...(requestedIteration?.MaskFileID ? { MaskFileID: requestedIteration.MaskFileID } : {}),
            ...(specCopy.BrandKitID ? { BrandKitID: specCopy.BrandKitID } : {}),
            ...(specCopy.BrandKitVersionID ? { BrandKitVersionID: specCopy.BrandKitVersionID } : {}),
            ...(request.VariantCount !== undefined ? { VariantCount: request.VariantCount } : {}),
            ArtifactID: request.ArtifactID,
            ...(sourceVersionId ? { SourceArtifactVersionID: sourceVersionId } : {}),
            ...(request.AgentRunID ? { AgentRunID: request.AgentRunID } : {}),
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
            return {
                Queued: false,
                Status: result.Cancelled ? 'Cancelled' : 'Failed',
                Message: result.ErrorMessage ?? 'Image rendition failed.',
                ...(result.Variants.length > 0 ? { UpdatedSpec: result.Spec } : {}),
            };
        }

        const primary = result.Variants[0];
        return {
            Queued: false,
            Status: 'Ready',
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
        const requestedFormat = (request.Format?.trim().toLowerCase() || specCopy.Audio.OutputFormat || 'mp3');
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

        const startedAt = new Date();
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-audio-briefing-host-'));
        try {
            const pronunciationNotes =
                policy.Mode === 'pinned' || policy.Mode === 'auto-applied'
                    ? (policy.BrandKit as Partial<ResolvedBrandKit>).Voice?.PronunciationNotes?.trim() || undefined
                    : undefined;
            const synthError = await this.ensureAudioBriefingNarrationSynthesized(
                specCopy,
                request,
                pronunciationNotes,
            );
            if (synthError) {
                return { Queued: false, Status: 'Failed', Message: synthError };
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

            const mixPlan = await this.stageAudioBriefingMixPlan(specCopy, timeline, tmpDir, request);
            const rendered = await worker.RenderStandaloneAudioBriefing({
                Ffmpeg: worker.CreateFfmpegRunner(ffmpegPath),
                RootDir: tmpDir,
                WorkDir: path.join(tmpDir, 'out'),
                Plan: mixPlan,
                OutputFormat: requestedFormat,
                OutputFileStem: SanitizeStageKey(specCopy.Title || 'audio-briefing'),
                MaxDurationSeconds: hardCap,
                IncludeCaptions: specCopy.Audio.IncludeCaptions !== false,
                IncludeWaveformPeaks: specCopy.Audio.IncludeWaveformPeaks !== false,
            });

            const recipeKey = request.RecipeKey?.trim() || `audio-${requestedFormat}-briefing`;
            const inputDigest = createHash('sha256')
                .update(
                    JSON.stringify([
                        recipeKey,
                        requestedFormat,
                        specCopy.BrandKitID ?? null,
                        specCopy.BrandKitVersionID ?? null,
                        mixPlan,
                    ]),
                    'utf8',
                )
                .digest('hex');

            const primaryFileId = await StoreFile({
                Content: rendered.AudioBytes,
                FileName: `${recipeKey}.${requestedFormat}`,
                MimeType: rendered.MimeType,
                Description: `Standalone FFmpeg Audio Briefing (${requestedFormat.toUpperCase()}, ${rendered.DurationSeconds}s, zero Chromium)`,
                ContextUser: request.ContextUser,
                ArtifactID: request.ArtifactID,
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
                    ArtifactID: request.ArtifactID,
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
                    ArtifactID: request.ArtifactID,
                    AgentRunID: request.AgentRunID,
                    Provider: request.Provider,
                });
                if (captionsFileId) sidecarFileIds.push(captionsFileId);
            }

            const completedAt = new Date();
            let renditionId: string | undefined;
            if (sourceVersionId) {
                renditionId = await upsertMediaRenditionRow({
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
                    EvidenceJSON: JSON.stringify({
                        UsedChromium: rendered.UsedChromium,
                        SidecarFileIDs: sidecarFileIds,
                        DurationSeconds: rendered.DurationSeconds,
                    }),
                    StartedAt: startedAt,
                    CompletedAt: completedAt,
                });

                for (const sidecarId of sidecarFileIds) {
                    await LinkFileToEntityRecord({
                        FileID: sidecarId,
                        EntityName: 'MJ: Artifact Renditions',
                        RecordID: renditionId,
                        ContextUser: request.ContextUser,
                        Provider: request.Provider,
                    });
                }

                specCopy.RenditionsById = specCopy.RenditionsById ?? {};
                const ref: MediaRenditionRef = {
                    RenditionID: renditionId,
                    FileID: primaryFileId,
                    RecipeKey: recipeKey,
                    Format: requestedFormat,
                    DurationTicks: Math.round(rendered.DurationSeconds * MEDIA_TICKS_PER_SECOND),
                    SizeBytes: rendered.SizeBytes,
                    Status: 'Ready',
                    CreatedAt: completedAt.toISOString(),
                };
                specCopy.RenditionsById[renditionId] = ref;
            }
            specCopy.UpdatedAt = completedAt.toISOString();

            return {
                Queued: false,
                Status: 'Ready',
                ...(renditionId ? { RenditionID: renditionId } : {}),
                FileID: primaryFileId,
                RecipeKey: recipeKey,
                Message: `Rendered standalone ${requestedFormat.toUpperCase()} Audio Briefing (${rendered.DurationSeconds}s) with zero Chromium processes.`,
                UpdatedSpec: specCopy,
            };
        } catch (err) {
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
        pronunciationNotes?: string,
    ): Promise<string | null> {
        const activeMetas = SortByOrderKey(
            Object.values(spec.Audio.LineMetaById).filter((m) => m && !m.DeletedAt),
            (a, b) => CompareOrderKeys(a.LineID, b.LineID),
        );
        const missingLines = activeMetas.filter(
            (m) => !m.AudioFileID?.trim() && Boolean(spec.Audio.NarrationLinesById[m.LineID]?.trim()),
        );
        if (missingLines.length === 0) {
            return null;
        }

        const speakers = Object.values(spec.Audio.SpeakersById).filter((s) => s && !s.DeletedAt);
        const defaultSpeaker = speakers[0];
        if (!defaultSpeaker?.Provider?.trim() || !defaultSpeaker?.VoiceID?.trim()) {
            return 'Audio narration lines require a speaker with Provider and VoiceID (or pre-stored AudioFileIDs) before rendering.';
        }

        const stemCache = new StoredFileNarrationStemCache({
            ContextUser: request.ContextUser,
            Provider: request.Provider,
            ArtifactID: request.ArtifactID,
            AgentRunID: request.AgentRunID,
        });

        // Group unsynthesized lines by speaker so each speaker's voice, provider, and SpeakingRate apply faithfully.
        const bySpeaker = new Map<string, typeof missingLines>();
        for (const meta of missingLines) {
            const speakerKey = meta.SpeakerID && spec.Audio.SpeakersById[meta.SpeakerID]
                ? meta.SpeakerID
                : defaultSpeaker.SpeakerID;
            const list = bySpeaker.get(speakerKey) ?? [];
            list.push(meta);
            bySpeaker.set(speakerKey, list);
        }

        for (const [speakerKey, metas] of bySpeaker.entries()) {
            const speaker = spec.Audio.SpeakersById[speakerKey] ?? defaultSpeaker;
            const tempSpec: VideoGenerationSpec = {
                SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
                Status: 'Approved',
                Archetype: { Name: 'Audio Briefing' },
                Film: {
                    OneSentence: spec.Audio.Brief.Objective || spec.Title,
                    Audience: spec.Audio.Brief.Audience || 'General',
                    Purpose: spec.Audio.Brief.Objective || spec.Title,
                    DurationSeconds: Math.max(1, metas.length * DEFAULT_AUDIO_LINE_FALLBACK_SECONDS),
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
                Beats: metas.map((m, idx) => ({
                    Key: m.BeatID,
                    Label: spec.Audio.BeatsById[m.BeatID]?.Label || m.BeatID,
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
                        Script: metas.map((m) => ({
                            Key: m.LineID,
                            BeatKey: m.BeatID,
                            Text: spec.Audio.NarrationLinesById[m.LineID] ?? '',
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
                ...(pronunciationNotes ? { PronunciationNotes: pronunciationNotes } : {}),
                ...(typeof speaker.SpeakingRate === 'number' && speaker.SpeakingRate > 0
                    ? { Speed: speaker.SpeakingRate }
                    : {}),
                StemCache: stemCache,
                RequireDurableStorage: true,
            });
            const firstError = narResult.Issues.find((issue) => issue.Severity === 'Error');
            if (firstError) {
                return `Audio briefing narration synthesis failed: ${firstError.Message}`;
            }

            for (const synthesized of narResult.Spec.Audio.Narration?.Script ?? []) {
                const targetMeta = spec.Audio.LineMetaById[synthesized.Key];
                if (!targetMeta) continue;
                if (synthesized.AudioFileID) {
                    targetMeta.AudioFileID = synthesized.AudioFileID;
                }
                if (typeof synthesized.DurationSeconds === 'number' && synthesized.DurationSeconds > 0) {
                    targetMeta.DurationTicks = Math.round(synthesized.DurationSeconds * MEDIA_TICKS_PER_SECOND);
                }
                if (synthesized.SpokenText) {
                    targetMeta.SpokenText = synthesized.SpokenText;
                }
            }
        }
        return null;
    }

    private async stageAudioBriefingMixPlan(
        spec: AudioMediaProjectSpec,
        timeline: ReturnType<typeof ComputeMediaMasterTimeline>,
        rootDir: string,
        request: MediaRenditionToolRequest,
    ): Promise<RenderAudioMixPlan> {
        await fs.mkdir(path.join(rootDir, 'audio'), { recursive: true });
        const narrationTracks: RenderAudioNarrationTrack[] = [];

        for (const line of timeline.Lines) {
            const meta = spec.Audio.LineMetaById[line.LineID];
            const audioFileId = meta?.AudioFileID?.trim();
            if (!audioFileId) {
                continue;
            }
            const relSrc = `audio/${SanitizeStageKey(line.LineID)}.mp3`;
            const bytes = await ReadStoredFile(audioFileId, request.ContextUser, request.Provider);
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
            const rawTrack = spec.Audio.AudioTracksById[trackEntry.TrackID];
            if (!rawTrack || rawTrack.DeletedAt) {
                continue;
            }
            if (rawTrack.Kind === 'music' && !rawTrack.CueKind) {
                if (rawTrack.FileID?.trim()) {
                    const relSrc = `audio/music-${SanitizeStageKey(rawTrack.TrackID)}.mp3`;
                    const bytes = await ReadStoredFile(rawTrack.FileID.trim(), request.ContextUser, request.Provider);
                    await fs.writeFile(path.join(rootDir, relSrc), bytes);
                    musicTrack = {
                        Src: relSrc,
                        GainDb: rawTrack.GainDb ?? DEFAULT_AUDIO_MUSIC_GAIN_DB,
                    };
                } else if (rawTrack.SynthesizedMusic) {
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
        };
    }

    private async executeVideoRendition(
        request: MediaRenditionToolRequest,
        spec: VideoMediaProjectSpec,
        sourceVersionId: string | undefined,
    ): Promise<MediaRenditionToolResult> {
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

        const policy = ResolveMediaBrandKitPolicy(activeKits, spec.BrandKitID ?? null);
        if (policy.Mode === 'selection-required') {
            return buildBrandKitSelectionReceipt(policy);
        }

        const videoSpec = MediaProjectSpecToVideoGenerationSpec(spec);
        if (policy.Mode === 'auto-applied' && !videoSpec.BrandKitID) {
            videoSpec.BrandKitID = policy.BrandKit.BrandKit.ID;
        }

        const startedAt = new Date();
        const runOutcome = await this.invokeVideoStudioPipeline(videoSpec, request);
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

        const videos = runOutcome.Spec.Output.Videos;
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

        const specCopy = structuredClone(spec);
        specCopy.RenditionsById = specCopy.RenditionsById ?? {};
        const completedAt = new Date();
        let primaryRenditionId: string | undefined;
        let primaryFileId: string | undefined;
        let primaryRecipeKey: string | undefined;

        const sidecarIds = [
            runOutcome.Spec.Output.PosterFileID,
            runOutcome.Spec.Output.CaptionsFileID,
        ].filter((id): id is string => Boolean(id && IsValidUUID(id)));

        for (const [fmt, videoOut] of formatEntries) {
            const recipeKey = request.RecipeKey?.trim() || `video-${fmt.replace(':', 'x')}-final`;
            const inputDigest = createHash('sha256')
                .update(JSON.stringify([recipeKey, fmt, videoOut.FileID, specCopy.BrandKitID ?? null, specCopy.BrandKitVersionID ?? null]), 'utf8')
                .digest('hex');

            let renditionId: string | undefined;
            if (sourceVersionId) {
                renditionId = await upsertMediaRenditionRow({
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
                    EvidenceJSON: JSON.stringify({
                        Format: fmt,
                        SidecarFileIDs: sidecarIds,
                    }),
                    StartedAt: startedAt,
                    CompletedAt: completedAt,
                });

                for (const sidecarId of sidecarIds) {
                    await LinkFileToEntityRecord({
                        FileID: sidecarId,
                        EntityName: 'MJ: Artifact Renditions',
                        RecordID: renditionId,
                        ContextUser: request.ContextUser,
                        Provider: request.Provider,
                    });
                }

                specCopy.RenditionsById[renditionId] = {
                    RenditionID: renditionId,
                    FileID: videoOut.FileID,
                    RecipeKey: recipeKey,
                    Format: 'mp4',
                    Width: videoOut.Width,
                    Height: videoOut.Height,
                    DurationTicks: Math.round(videoOut.DurationSeconds * MEDIA_TICKS_PER_SECOND),
                    SizeBytes: videoOut.FileSizeBytes,
                    Status: 'Ready',
                    CreatedAt: completedAt.toISOString(),
                };
            }

            if (!primaryFileId) {
                primaryFileId = videoOut.FileID;
                primaryRenditionId = renditionId;
                primaryRecipeKey = recipeKey;
            }
        }
        specCopy.UpdatedAt = completedAt.toISOString();

        return {
            Queued: false,
            Status: 'Ready',
            ...(primaryRenditionId ? { RenditionID: primaryRenditionId } : {}),
            ...(primaryFileId ? { FileID: primaryFileId } : {}),
            RecipeKey: primaryRecipeKey,
            Message: `Rendered ${formatEntries.length} Video Production deliverable(s).`,
            UpdatedSpec: specCopy,
        };
    }

    private async invokeVideoStudioPipeline(
        videoSpec: VideoGenerationSpec,
        request: MediaRenditionToolRequest,
    ): Promise<{ Success: boolean; Spec?: Partial<VideoGenerationSpec>; ErrorMessage?: string; Unsupported?: boolean }> {
        if (this.runVideoAgent) {
            return this.runVideoAgent({
                Spec: videoSpec,
                ArtifactID: request.ArtifactID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
        }

        try {
            await AIEngine.Instance.Config(false, request.ContextUser, request.Provider);
            const agent = AIEngine.Instance.GetAgentByName('Video Studio');
            if (!agent?.ID) {
                return {
                    Success: false,
                    Unsupported: true,
                    ErrorMessage: "Video Studio agent is not registered in AI metadata on this server.",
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
            const runner = new AgentRunner(request.Provider);
            const runResult = await runner.RunAgent<VideoGenerationSpec>({
                agent,
                conversationMessages: [{ role: 'user', content: `Render video production "${videoSpec.Film.OneSentence}".` }],
                payload: videoSpec,
                contextUser: request.ContextUser,
                provider: request.Provider,
            });
            return {
                Success: runResult.success,
                Spec: runResult.payload as Partial<VideoGenerationSpec> | undefined,
                ErrorMessage: runResult.agentRun?.ErrorMessage ?? runResult.errorMessage,
            };
        } catch (err) {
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
