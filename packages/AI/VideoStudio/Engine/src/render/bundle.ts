import { RunView, type IMetadataProvider, type IRunViewProvider, type UserInfo } from '@memberjunction/core';
import {
    BuildDataCheckInputs,
    BuildNarrationCueTable,
    BuildRenderDataSnapshot,
    DEFAULT_MUSIC_DUCK_DB,
    DEFAULT_MUSIC_EVENT_SECONDS,
    DEFAULT_MUSIC_GAIN_WITH_NARRATION_DB,
    DEFAULT_MUSIC_GAIN_WITHOUT_NARRATION_DB,
    DEFAULT_MUSIC_SWELL_DB,
    DEFAULT_SFX_GAIN_DB,
    FindUnresolvedNarrationCues,
    WithBeatSlots,
    WithChartKit,
    WithNarrationCues,
    type AudioCue,
    type CheckIssue,
    type NarrationLine,
    type RenderAudioMixPlan,
    type RenderAudioNarrationTrack,
    type RenderAudioSfxTrack,
    type RenderMusicGainEvent,
    type CheckRequest,
    type RenderCompositionFile,
    type RenderProjectBundle,
    type RenderStagedAsset,
    type StillCapturePoint,
    type TypeSpec,
    type VideoAsset,
    type VideoAssetKind,
    type VideoFormat,
    type VideoGenerationSpec,
    type VideoRenderQuality,
} from '@memberjunction/video-studio-core';
import { LoadDataSnapshotValues } from '../data/data-snapshot.js';
import { DEFAULT_VIDEO_STUDIO_SETTINGS, type VideoStudioSettings } from '../settings.js';
import { BuildDefaultAudioSettings, type VideoRenderAudioSettings } from './render-settings.js';
import { ReadStoredFile, ReadStoredFileWithType } from '../storage.js';

/**
 * Maximum number of still capture points emitted by {@link StillPointsFor}.
 */
export const MAX_STILL_POINTS = 48;

/**
 * Context required by {@link BuildRenderBundle}.
 */
export interface BuildRenderBundleContext {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    /**
     * Optional pre-loaded data snapshot values. Used when `spec.DataBindings` is non-empty;
     * when omitted and `spec.DataSnapshot` is present, `BuildRenderBundle` loads the values
     * via {@link LoadDataSnapshotValues}.
     */
    Values?: Record<string, unknown>;
}

const FRAME_SIZES: Record<
    VideoRenderQuality,
    Record<VideoFormat, { Width: number; Height: number }>
> = {
    draft: {
        '16:9': { Width: 1280, Height: 720 },
        '9:16': { Width: 720, Height: 1280 },
        '1:1': { Width: 720, Height: 720 },
    },
    standard: {
        '16:9': { Width: 1920, Height: 1080 },
        '9:16': { Width: 1080, Height: 1920 },
        '1:1': { Width: 1080, Height: 1080 },
    },
    high: {
        '16:9': { Width: 2560, Height: 1440 },
        '9:16': { Width: 1440, Height: 2560 },
        '1:1': { Width: 1440, Height: 1440 },
    },
};

/**
 * Resolves the pixel dimensions (`Width`, `Height`) for a given aspect format and render quality tier.
 */
export function FrameSizeFor(
    format: VideoFormat,
    quality: VideoRenderQuality,
): { Width: number; Height: number } {
    const qualityMap = FRAME_SIZES[quality] ?? FRAME_SIZES.standard;
    const size = qualityMap[format] ?? qualityMap['16:9'];
    return { Width: size.Width, Height: size.Height };
}

/**
 * Resolves effective render `Quality`, `Fps`, and `DurationSeconds` from `spec` with unified
 * fallback to `settings` (or `DEFAULT_VIDEO_STUDIO_SETTINGS`), shared across Motion Engineer
 * prompt building, lint checks/hints, and final render execution.
 */
export function ResolveRenderParameters(
    spec: Partial<VideoGenerationSpec>,
    settings?: Pick<VideoStudioSettings, 'RenderQuality' | 'Fps'>,
): { Quality: VideoRenderQuality; Fps: number; DurationSeconds: number | undefined } {
    const defaults = settings ?? DEFAULT_VIDEO_STUDIO_SETTINGS;
    const beats = Array.isArray(spec.Beats) ? spec.Beats : [];
    const lastBeatEnd = beats.length > 0 ? beats[beats.length - 1]?.EndSeconds : undefined;
    const rawDuration =
        typeof lastBeatEnd === 'number' && lastBeatEnd > 0
            ? lastBeatEnd
            : spec.Film?.DurationSeconds;
    const durationSeconds =
        typeof rawDuration === 'number' && rawDuration > 0 ? rawDuration : undefined;
    return {
        Quality: spec.Render?.Quality ?? defaults.RenderQuality,
        Fps:
            typeof spec.Render?.Fps === 'number' && spec.Render.Fps > 0
                ? spec.Render.Fps
                : defaults.Fps,
        DurationSeconds: durationSeconds,
    };
}

/**
 * Formats the exact HTML `data-*` attributes required on the single root composition element
 * for `format`, `quality`, `fps`, and optional `durationSeconds`.
 */
export function FormatRootCompositionAttributes(
    format: VideoFormat,
    quality: VideoRenderQuality,
    fps: number,
    durationSeconds?: number,
): string {
    const { Width, Height } = FrameSizeFor(format, quality);
    const durationAttr =
        typeof durationSeconds === 'number' && durationSeconds > 0
            ? ` data-duration="${durationSeconds}"`
            : '';
    return `data-composition-id="root" data-width="${Width}" data-height="${Height}" data-fps="${fps}"${durationAttr}`;
}

/**
 * Resolves the target deliverable aspect formats for `spec`, falling back to `spec.Film.Formats`
 * and finally `['16:9']` when neither list is populated.
 */
export function ResolveDeliverableFormats(
    spec: Partial<VideoGenerationSpec>,
    fallback: ReadonlyArray<VideoFormat> = ['16:9'],
): VideoFormat[] {
    if (
        Array.isArray(spec.Deliverables?.Formats) &&
        spec.Deliverables.Formats.length > 0
    ) {
        return [...spec.Deliverables.Formats];
    }
    if (Array.isArray(spec.Film?.Formats) && spec.Film.Formats.length > 0) {
        return [...spec.Film.Formats];
    }
    return [...fallback];
}


/**
 * Computes up to {@link MAX_STILL_POINTS} (48) still capture points in priority order:
 * 1. Each beat's midpoint (`Role: 'BeatMidpoint'`)
 * 2. The last frame (`Role: 'Poster'`)
 * 3. `TransitionStart` / `TransitionEnd` (`0.1` s either side of each interior beat boundary)
 */
export function StillPointsFor(
    spec: Pick<VideoGenerationSpec, 'Beats' | 'Film'> & {
        Render?: Partial<VideoGenerationSpec['Render']>;
    },
): StillCapturePoint[] {
    const beats = Array.isArray(spec.Beats) ? spec.Beats : [];
    const points: StillCapturePoint[] = [];

    // 1. Beat midpoints
    for (const beat of beats) {
        if (points.length >= MAX_STILL_POINTS) {
            return points;
        }
        const midpoint = Number(((beat.StartSeconds + beat.EndSeconds) / 2).toFixed(4));
        points.push({
            Key: `${beat.Key}-mid`,
            TimestampSeconds: Math.max(0, midpoint),
            BeatKey: beat.Key,
            Role: 'BeatMidpoint',
            Label: beat.Label || beat.Key,
        });
    }

    // 2. Last frame (Poster)
    if (points.length < MAX_STILL_POINTS) {
        const lastBeat = beats.length > 0 ? beats[beats.length - 1] : undefined;
        const durationFromFilm =
            typeof spec.Film?.DurationSeconds === 'number' && spec.Film.DurationSeconds > 0
                ? spec.Film.DurationSeconds
                : undefined;
        const posterTimestamp =
            lastBeat !== undefined
                ? lastBeat.EndSeconds
                : (durationFromFilm ?? 0);

        points.push({
            Key: 'poster',
            TimestampSeconds: Math.max(0, posterTimestamp),
            ...(lastBeat ? { BeatKey: lastBeat.Key } : {}),
            Role: 'Poster',
            Label: 'Poster',
        });
    }

    // 3. Interior beat transition boundaries (0.1 s before and after each interior boundary)
    for (let i = 0; i < beats.length - 1; i++) {
        if (points.length >= MAX_STILL_POINTS) {
            break;
        }
        const currentBeat = beats[i];
        const nextBeat = beats[i + 1];
        const boundary = currentBeat.EndSeconds;

        const startTs = Math.max(0, Number((boundary - 0.1).toFixed(4)));
        points.push({
            Key: `${currentBeat.Key}-transition-start`,
            TimestampSeconds: startTs,
            BeatKey: currentBeat.Key,
            Role: 'TransitionStart',
            Label: `${currentBeat.Key} transition start`,
        });

        if (points.length >= MAX_STILL_POINTS) {
            break;
        }

        const endTs = Math.max(0, Number((boundary + 0.1).toFixed(4)));
        points.push({
            Key: `${nextBeat.Key}-transition-end`,
            TimestampSeconds: endTs,
            BeatKey: nextBeat.Key,
            Role: 'TransitionEnd',
            Label: `${nextBeat.Key} transition end`,
        });
    }

    return points.slice(0, MAX_STILL_POINTS);
}

interface ArtifactVersionViewRow {
    ID: string;
    FileID?: string | null;
    MimeType?: string | null;
}

/**
 * Reads the binary bytes for an approved video asset from either its `FileID`
 * or a file-backed `MJ: Artifact Versions` row identified by `ArtifactVersionID`.
 * Throws an `Error` naming `asset.Key` if neither source resolves to stored bytes.
 */
export async function ReadAssetBytes(
    asset: Pick<VideoAsset, 'Key' | 'FileID' | 'ArtifactVersionID'>,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<{ Bytes: Buffer; MimeType?: string }> {
    const fileId = asset.FileID?.trim();
    if (fileId) {
        const stored = await ReadStoredFileWithType(fileId, contextUser, provider);
        const mimeType = stored.ContentType?.trim();
        return {
            Bytes: stored.Bytes,
            ...(mimeType ? { MimeType: mimeType } : {}),
        };
    }

    const artifactVersionId = asset.ArtifactVersionID?.trim();
    if (artifactVersionId) {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const escapedId = artifactVersionId.replace(/'/g, "''");
        const result = await rv.RunView<ArtifactVersionViewRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID = '${escapedId}'`,
                Fields: ['ID', 'FileID', 'MimeType'],
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success) {
            throw new Error(
                `Failed to load ArtifactVersion "${artifactVersionId}" for asset "${asset.Key}": ${result.ErrorMessage ?? 'RunView failed'}`,
            );
        }
        const row = (result.Results ?? [])[0];
        const rowFileId = row?.FileID?.trim();
        if (!row || !rowFileId) {
            throw new Error(
                `Asset "${asset.Key}" references ArtifactVersion "${artifactVersionId}" which is not backed by a FileID.`,
            );
        }
        const stored = await ReadStoredFileWithType(rowFileId, contextUser, provider);
        const mimeType = row.MimeType?.trim() || stored.ContentType?.trim();
        return {
            Bytes: stored.Bytes,
            ...(mimeType ? { MimeType: mimeType } : {}),
        };
    }

    throw new Error(
        `Asset "${asset.Key}" has neither a FileID nor an ArtifactVersionID and cannot be read.`,
    );
}

/**
 * Sanitizes an asset or narration line key into a lowercase safe filename stem (`[a-z0-9-_]`).
 */
export function SanitizeStageKey(key: string): string {
    const normalized = (key ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-');
    let start = 0;
    let end = normalized.length;
    while (start < end && normalized.charCodeAt(start) === 45) {
        start++;
    }
    while (end > start && normalized.charCodeAt(end - 1) === 45) {
        end--;
    }
    const cleaned = normalized.slice(start, end);
    return cleaned || 'item';
}

function inferMimeTypeFromPathOrKind(stagedPath: string, kind: VideoAssetKind): string {
    const lower = stagedPath.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mp3')) return 'audio/mpeg';
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.ogg')) return 'audio/ogg';
    if (lower.endsWith('.woff2')) return 'font/woff2';
    if (lower.endsWith('.woff')) return 'font/woff';
    if (lower.endsWith('.ttf')) return 'font/ttf';
    if (lower.endsWith('.otf')) return 'font/otf';
    if (lower.endsWith('.json')) return 'application/json';

    switch (kind) {
        case 'Logo':
        case 'LogoMark':
        case 'Image':
        case 'Screenshot':
            return 'image/png';
        case 'Video':
            return 'video/mp4';
        case 'Music':
        case 'SoundEffect':
            return 'audio/mpeg';
        case 'Font':
            return 'font/woff2';
        default:
            return 'application/octet-stream';
    }
}

function resolveFontFamilyForAsset(
    spec: VideoGenerationSpec,
    assetKey: string,
): string {
    const typography: readonly TypeSpec[] = Array.isArray(spec.Style?.Typography)
        ? spec.Style.Typography
        : [];
    for (const entry of typography) {
        if (entry && entry.FontAssetKey === assetKey && entry.FontFamily?.trim()) {
            return entry.FontFamily.trim();
        }
    }
    return assetKey;
}

function buildFontsCss(spec: VideoGenerationSpec, approvedAssets: readonly VideoAsset[]): string {
    const blocks: string[] = [];
    for (const asset of approvedAssets) {
        if (asset.Kind !== 'Font' || !asset.StagedPath?.trim()) {
            continue;
        }
        const family = resolveFontFamilyForAsset(spec, asset.Key);
        const stagedPath = asset.StagedPath.trim();
        blocks.push(
            `@font-face {\n  font-family: '${family}';\n  src: url('${stagedPath}');\n  font-display: block;\n}`,
        );
    }
    return blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '/* mj/fonts.css: no staged kit fonts */\n';
}

/**
 * Assembles a self-contained {@link RenderProjectBundle} for `format` without mutating `spec`:
 * - Collects `Output.Source[format].Files`
 * - Stages every approved asset with a `StagedPath` + every narration line with an `AudioFileID`
 * - Builds `DataSnapshot` via {@link BuildRenderDataSnapshot} when `spec.DataBindings` is non-empty (otherwise `{}`)
 * - Sets `Seed` from `spec.Render.Seed` (default `1`)
 * - Injects `mj/chart-kit.js` via {@link WithChartKit} and `mj/fonts.css` with one `@font-face` per staged `Font` asset
 */
export async function BuildRenderBundle(
    spec: VideoGenerationSpec,
    format: VideoFormat,
    ctx: BuildRenderBundleContext,
): Promise<RenderProjectBundle> {
    const source = spec.Output?.Source?.[format];
    if (!source || !source.Files || typeof source.Files !== 'object') {
        throw new Error(`Output.Source["${format}"] is missing or has no Files map.`);
    }

    const files: RenderCompositionFile[] = Object.entries(source.Files).map(([filePath, content]) => ({
        Path: filePath,
        Content: content,
    }));

    const assets: RenderStagedAsset[] = [];
    const approvedAssets = Array.isArray(spec.Assets?.Approved) ? spec.Assets.Approved : [];

    for (const asset of approvedAssets) {
        const stagedPath = asset.StagedPath?.trim();
        if (!stagedPath) {
            continue;
        }
        const { Bytes, MimeType } = await ReadAssetBytes(asset, ctx.ContextUser, ctx.Provider);
        assets.push({
            Key: asset.Key,
            RelativePath: stagedPath,
            DataBase64: Bytes.toString('base64'),
            MimeType: MimeType ?? inferMimeTypeFromPathOrKind(stagedPath, asset.Kind),
        });
    }

    const narrationEnabled = spec.Audio?.Narration?.Enabled !== false;
    const narrationScript =
        narrationEnabled && Array.isArray(spec.Audio?.Narration?.Script)
            ? spec.Audio.Narration.Script
            : [];
    const autoAudioTracks: Array<{
        Id: string;
        Src: string;
        StartSeconds: number;
        DurationSeconds?: number;
        Volume?: number;
    }> = [];
    const beats = Array.isArray(spec.Beats) ? spec.Beats : [];

    for (const line of narrationScript) {
        const audioFileId = line.AudioFileID?.trim();
        if (!audioFileId) {
            continue;
        }
        const bytes = await ReadStoredFile(audioFileId, ctx.ContextUser, ctx.Provider);
        const placement = resolveNarrationPlacement(line, beats);
        assets.push({
            Key: line.Key,
            RelativePath: placement.Src,
            DataBase64: bytes.toString('base64'),
            MimeType: 'audio/mpeg',
        });
        autoAudioTracks.push({
            Id: `narration-${SanitizeStageKey(line.Key)}`,
            Src: placement.Src,
            StartSeconds: placement.StartSeconds,
            DurationSeconds: placement.DurationSeconds,
            Volume: 1,
        });
    }

    const musicAssetKey = spec.Audio?.Music?.AssetKey?.trim();
    if (musicAssetKey) {
        const musicAsset = approvedAssets.find((a) => a.Key === musicAssetKey);
        const musicPath = musicAsset?.StagedPath?.trim();
        if (musicPath) {
            const gainDb = spec.Audio?.Music?.GainDb;
            const linearVol =
                typeof gainDb === 'number' && Number.isFinite(gainDb)
                    ? Math.max(0, Math.min(1, Number(Math.pow(10, gainDb / 20).toFixed(3))))
                    : narrationScript.length > 0
                      ? 0.18
                      : 0.8;
            autoAudioTracks.push({
                Id: `music-${SanitizeStageKey(musicAssetKey)}`,
                Src: musicPath,
                StartSeconds: 0,
                DurationSeconds:
                    typeof spec.Film?.DurationSeconds === 'number' && spec.Film.DurationSeconds > 0
                        ? spec.Film.DurationSeconds
                        : undefined,
                Volume: linearVol,
            });
        }
    }

    const audioCues = Array.isArray(spec.Audio?.Cues) ? spec.Audio.Cues : [];
    for (const cue of audioCues) {
        if (cue?.Kind !== 'Sfx' || !cue.AssetKey?.trim()) {
            continue;
        }
        const sfxAsset = approvedAssets.find((a) => a.Key === cue.AssetKey?.trim());
        const sfxPath = sfxAsset?.StagedPath?.trim();
        if (sfxPath) {
            autoAudioTracks.push({
                Id: `sfx-${SanitizeStageKey(cue.Key)}`,
                Src: sfxPath,
                StartSeconds:
                    typeof cue.TimestampSeconds === 'number' && Number.isFinite(cue.TimestampSeconds)
                        ? Math.max(0, cue.TimestampSeconds)
                        : 0,
                Volume: 0.9,
            });
        }
    }

    let dataSnapshot: Record<string, unknown> = {};
    if (Array.isArray(spec.DataBindings) && spec.DataBindings.length > 0) {
        if (ctx.Values !== undefined) {
            dataSnapshot = BuildRenderDataSnapshot(ctx.Values, spec.DataSnapshot?.AsOf);
        } else if (spec.DataSnapshot) {
            const loadedValues = await LoadDataSnapshotValues(spec.DataSnapshot, {
                ContextUser: ctx.ContextUser,
                Provider: ctx.Provider,
            });
            dataSnapshot = BuildRenderDataSnapshot(loadedValues, spec.DataSnapshot.AsOf);
        }
    }

    const seed = typeof spec.Render?.Seed === 'number' ? spec.Render.Seed : 1;
    const entryFile = source.EntryFile?.trim() || 'index.html';

    const withChartKit = withRuntimeHelpers(spec, {
        Format: format,
        EntryFile: entryFile,
        Files: files,
        Assets: assets,
        DataSnapshot: dataSnapshot,
        Seed: seed,
    });

    const fontsCss = buildFontsCss(spec, approvedAssets);
    const filteredFiles = withChartKit.Files.filter((f) => f.Path !== 'mj/fonts.css').map((file) => {
        if (file.Path === entryFile && autoAudioTracks.length > 0) {
            return {
                Path: file.Path,
                Content: injectMissingCompositionAudioTags(file.Content, autoAudioTracks),
            };
        }
        return file;
    });

    return {
        ...withChartKit,
        Files: [...filteredFiles, { Path: 'mj/fonts.css', Content: fontsCss }],
    };
}

/**
 * Stages the composition runtime helpers: `mj/chart-kit.js`, `mj/narration-cues.js` (word timings
 * for `window.mjCue`), and `mj/beat-slots.js` (frozen per-beat slotted module values for
 * `MJVideo.OnFrame(t)` with deterministic source hydration).
 */
function withRuntimeHelpers(spec: VideoGenerationSpec, bundle: RenderProjectBundle): RenderProjectBundle {
    return WithBeatSlots(
        WithNarrationCues(WithChartKit(bundle), spec),
        spec.MediaExtensions?.SlottedModulesById,
    );
}

/**
 * Bundle path, master-timeline start, and duration of a staged narration clip. Falls back to the
 * owning beat's start and length when Pre-Production has not resolved them.
 */
function resolveNarrationPlacement(
    line: NarrationLine,
    beats: VideoGenerationSpec['Beats'],
): { Src: string; StartSeconds: number; DurationSeconds?: number } {
    const matchingBeat = beats.find((b) => b.Key === line.BeatKey);
    const startSeconds =
        typeof line.StartSeconds === 'number' && Number.isFinite(line.StartSeconds)
            ? line.StartSeconds
            : matchingBeat?.StartSeconds ?? 0;
    const durationSeconds =
        typeof line.DurationSeconds === 'number' && line.DurationSeconds > 0
            ? line.DurationSeconds
            : matchingBeat && matchingBeat.EndSeconds > matchingBeat.StartSeconds
              ? matchingBeat.EndSeconds - matchingBeat.StartSeconds
              : undefined;
    return {
        Src: line.StagedPath?.trim() || `audio/${SanitizeStageKey(line.Key)}.mp3`,
        StartSeconds: startSeconds,
        DurationSeconds: durationSeconds,
    };
}

function buildNarrationTracks(spec: VideoGenerationSpec): RenderAudioNarrationTrack[] {
    if (spec.Audio?.Narration?.Enabled === false || !Array.isArray(spec.Audio?.Narration?.Script)) {
        return [];
    }
    const beats = Array.isArray(spec.Beats) ? spec.Beats : [];
    const tracks: RenderAudioNarrationTrack[] = [];
    for (const line of spec.Audio.Narration.Script) {
        if (!line?.AudioFileID?.trim()) {
            continue;
        }
        const placement = resolveNarrationPlacement(line, beats);
        if (placement.DurationSeconds === undefined) {
            continue;
        }
        tracks.push({
            Key: line.Key,
            ...(line.BeatKey ? { BeatKey: line.BeatKey } : {}),
            Src: placement.Src,
            StartSeconds: placement.StartSeconds,
            DurationSeconds: placement.DurationSeconds,
            Text: line.SpokenText?.trim() || line.Text,
            ...(line.WordTimings && line.WordTimings.length > 0 ? { WordTimings: line.WordTimings } : {}),
        });
    }
    return tracks;
}

function buildMusicTrack(spec: VideoGenerationSpec, hasNarration: boolean): RenderAudioMixPlan['Music'] {
    const music = spec.Audio?.Music;
    if (!music) {
        return undefined;
    }
    const gainDb =
        typeof music.GainDb === 'number' && Number.isFinite(music.GainDb)
            ? music.GainDb
            : hasNarration
              ? DEFAULT_MUSIC_GAIN_WITH_NARRATION_DB
              : DEFAULT_MUSIC_GAIN_WITHOUT_NARRATION_DB;
    const assetKey = music.AssetKey?.trim();
    if (assetKey) {
        const staged = (spec.Assets?.Approved ?? []).find((a) => a.Key === assetKey)?.StagedPath?.trim();
        return staged ? { Src: staged, GainDb: gainDb } : undefined;
    }
    return music.Synthesized ? { Synthesized: { ...music.Synthesized }, GainDb: gainDb } : undefined;
}

function buildSfxTrack(spec: VideoGenerationSpec, cue: AudioCue): RenderAudioSfxTrack | undefined {
    const base = {
        Key: cue.Key,
        StartSeconds: Math.max(0, Number.isFinite(cue.TimestampSeconds) ? cue.TimestampSeconds : 0),
        GainDb: typeof cue.GainDb === 'number' && Number.isFinite(cue.GainDb) ? cue.GainDb : DEFAULT_SFX_GAIN_DB,
        ...(typeof cue.DurationSeconds === 'number' && cue.DurationSeconds > 0 ? { DurationSeconds: cue.DurationSeconds } : {}),
    };
    const assetKey = cue.AssetKey?.trim();
    if (assetKey) {
        const staged = (spec.Assets?.Approved ?? []).find((a) => a.Key === assetKey)?.StagedPath?.trim();
        return staged ? { ...base, Src: staged } : undefined;
    }
    return cue.Synth ? { ...base, Synth: cue.Synth } : undefined;
}

function buildMusicEvent(cue: AudioCue): RenderMusicGainEvent | undefined {
    if (cue.Kind !== 'MusicDuck' && cue.Kind !== 'MusicSwell') {
        return undefined;
    }
    const isDuck = cue.Kind === 'MusicDuck';
    const gainDb = typeof cue.GainDb === 'number' && Number.isFinite(cue.GainDb) ? cue.GainDb : isDuck ? DEFAULT_MUSIC_DUCK_DB : DEFAULT_MUSIC_SWELL_DB;
    return {
        Key: cue.Key,
        Kind: isDuck ? 'Duck' : 'Swell',
        StartSeconds: Math.max(0, Number.isFinite(cue.TimestampSeconds) ? cue.TimestampSeconds : 0),
        DurationSeconds: typeof cue.DurationSeconds === 'number' && cue.DurationSeconds > 0 ? cue.DurationSeconds : DEFAULT_MUSIC_EVENT_SECONDS,
        GainDb: isDuck ? -Math.abs(gainDb) : Math.abs(gainDb),
    };
}

/**
 * True when the spec asks for any audio: narration lines, music (licensed or synthesized), or sound effects.
 * This is the one definition of "the film has sound": Render uses it to require an audio track and the
 * Critic uses it to decide whether sound sync can be judged. A `Silence` cue, a `MusicDuck` / `MusicSwell`
 * cue with no music, and an `Sfx` cue with neither `AssetKey` nor `Synth` all produce no sound.
 */
export function SpecExpectsAudio(spec: Partial<VideoGenerationSpec>): boolean {
    const narrationEnabled = spec.Audio?.Narration?.Enabled !== false;
    const hasNarration = narrationEnabled && (spec.Audio?.Narration?.Script?.length ?? 0) > 0;
    const hasMusic = Boolean(spec.Audio?.Music?.AssetKey?.trim() || spec.Audio?.Music?.Synthesized);
    const hasSfx = (spec.Audio?.Cues ?? []).some((cue) => cue?.Kind === 'Sfx' && Boolean(cue.AssetKey?.trim() || cue.Synth));
    return hasNarration || hasMusic || hasSfx;
}

/**
 * Builds the soundtrack plan sent with every render (`RenderRequest.AudioMix`, §8): staged narration
 * clips on the master timeline, music (licensed track or opt-in synthesized bed) that the worker ducks
 * under every line, sound effects (staged files or synthesized), explicit `MusicDuck` / `MusicSwell`
 * events, and the configured loudness target and audio check thresholds. Pure.
 */
export function BuildRenderAudioMix(
    spec: VideoGenerationSpec,
    durationSeconds: number,
    audioSettings: VideoRenderAudioSettings = BuildDefaultAudioSettings(),
): RenderAudioMixPlan {
    const narration = buildNarrationTracks(spec);
    const cues = Array.isArray(spec.Audio?.Cues) ? spec.Audio.Cues : [];
    const sfx: RenderAudioSfxTrack[] = [];
    const events: RenderMusicGainEvent[] = [];
    for (const cue of cues) {
        if (cue?.Kind === 'Sfx') {
            const track = buildSfxTrack(spec, cue);
            if (track) {
                sfx.push(track);
            }
        } else if (cue) {
            const event = buildMusicEvent(cue);
            if (event) {
                events.push(event);
            }
        }
    }
    const music = buildMusicTrack(spec, narration.length > 0);
    return {
        DurationSeconds: durationSeconds,
        Seed: typeof spec.Render?.Seed === 'number' ? spec.Render.Seed : 1,
        Narration: narration,
        ...(music ? { Music: music } : {}),
        Sfx: sfx,
        MusicEvents: events,
        Ducking: { ...audioSettings.Ducking },
        Loudness: { ...audioSettings.Loudness },
        Checks: { ...audioSettings.Checks },
    };
}

function injectMissingCompositionAudioTags(
    html: string,
    tracks: ReadonlyArray<{
        Id: string;
        Src: string;
        StartSeconds: number;
        DurationSeconds?: number;
        Volume?: number;
    }>,
): string {
    const missingTags: string[] = [];
    for (const track of tracks) {
        const escapedSrc = track.Src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const alreadyPresent = new RegExp(`<audio\\b[^>]*\\bsrc\\s*=\\s*["']${escapedSrc}["']`, 'i').test(html);
        if (alreadyPresent) {
            continue;
        }
        const durationAttr =
            typeof track.DurationSeconds === 'number' && track.DurationSeconds > 0
                ? ` data-duration="${Number(track.DurationSeconds.toFixed(3))}"`
                : '';
        const volumeAttr =
            typeof track.Volume === 'number' && Number.isFinite(track.Volume)
                ? ` data-volume="${track.Volume}"`
                : '';
        missingTags.push(
            `<audio id="${track.Id}" src="${track.Src}" data-start="${Number(track.StartSeconds.toFixed(3))}"${durationAttr}${volumeAttr}></audio>`,
        );
    }

    if (missingTags.length === 0) {
        return html;
    }

    const joined = missingTags.join('\n  ');
    const compRootMatch = html.match(/<([a-zA-Z][a-zA-Z0-9-]*)[^>]*\bdata-composition-id\b[^>]*>/i);
    if (compRootMatch && compRootMatch.index !== undefined) {
        const insertPos = compRootMatch.index + compRootMatch[0].length;
        return `${html.slice(0, insertPos)}\n  ${joined}${html.slice(insertPos)}`;
    }

    const bodyMatch = html.match(/<body\b[^>]*>/i);
    if (bodyMatch && bodyMatch.index !== undefined) {
        const insertPos = bodyMatch.index + bodyMatch[0].length;
        return `${html.slice(0, insertPos)}\n  ${joined}${html.slice(insertPos)}`;
    }

    return html;
}

/**
 * Builds the worker {@link CheckRequest} for `format` by combining {@link FrameSizeFor},
 * `bundle`, and {@link BuildDataCheckInputs}.
 */
export function BuildCheckRequest(
    spec: VideoGenerationSpec,
    format: VideoFormat,
    bundle: RenderProjectBundle,
    values: Record<string, unknown>,
    settings?: Pick<VideoStudioSettings, 'RenderQuality' | 'Fps'>,
): CheckRequest {
    const { Quality } = ResolveRenderParameters(spec, settings);
    const { Width, Height } = FrameSizeFor(format, Quality);
    const dataCheckInputs = BuildDataCheckInputs(spec, values);

    return {
        Bundle: bundle,
        Width,
        Height,
        ...dataCheckInputs,
    };
}

/**
 * Pure pre-render production checks that validate rules the headless browser worker does not inspect:
 * - `Provenance` / `'Error'`: any `Assets.Approved` with `Provenance === 'Generated'` missing `Generation`
 *   (or missing `ModelID`, `PromptRunID`, or `Prompt`)
 * - `Provenance` / `'Error'`: sum of `Generation.DurationSeconds` across generated `Video` assets
 *   exceeding `settings.MaxGeneratedVideoSeconds`
 * - `Audio` / `'Error'`: any narration line in `Audio.Narration.Script` missing `AudioFileID`
 * - `Audio` / `'Error'`: `Audio.Music.AssetKey` is set and the matching asset in `Assets.Approved`
 *   is missing or has no `StagedPath`
 * - `Lint` / `'Error'` (`UnresolvedNarrationCue`): a composition calls `mjCue` / `mjCueEnd` /
 *   `MJNarration.Cue` with a literal line key that does not exist, or a word that line never speaks
 */
export function CheckProductionRules(
    spec: VideoGenerationSpec,
    settings: Pick<VideoStudioSettings, 'MaxGeneratedVideoSeconds'>,
): CheckIssue[] {
    const issues: CheckIssue[] = [];
    const approvedAssets = Array.isArray(spec.Assets?.Approved) ? spec.Assets.Approved : [];

    let totalGeneratedVideoSeconds = 0;

    for (const asset of approvedAssets) {
        if (asset.Provenance === 'Generated') {
            const gen = asset.Generation;
            if (
                !gen ||
                !gen.ModelID?.trim() ||
                !gen.PromptRunID?.trim() ||
                !gen.Prompt?.trim()
            ) {
                issues.push({
                    Code: 'MissingGeneratedAssetProvenance',
                    Category: 'Provenance',
                    Severity: 'Error',
                    Message: `Generated asset "${asset.Key}" is missing required Generation provenance metadata (ModelID, PromptRunID, Prompt).`,
                });
            }
            if (asset.Kind === 'Video' && typeof gen?.DurationSeconds === 'number' && gen.DurationSeconds > 0) {
                totalGeneratedVideoSeconds += gen.DurationSeconds;
            }
        }
    }

    if (totalGeneratedVideoSeconds > settings.MaxGeneratedVideoSeconds) {
        issues.push({
            Code: 'MaxGeneratedVideoSecondsExceeded',
            Category: 'Provenance',
            Severity: 'Error',
            Message: `Total generated video duration (${totalGeneratedVideoSeconds}s) exceeds MaxGeneratedVideoSeconds (${settings.MaxGeneratedVideoSeconds}s).`,
        });
    }

    const narrationEnabled = spec.Audio?.Narration?.Enabled !== false;
    const narrationScript =
        narrationEnabled && Array.isArray(spec.Audio?.Narration?.Script)
            ? spec.Audio.Narration.Script
            : [];
    for (const line of narrationScript) {
        if (!line.AudioFileID?.trim()) {
            issues.push({
                Code: 'MissingNarrationAudio',
                Category: 'Audio',
                Severity: 'Error',
                Message: `Narration line "${line.Key}" (beat "${line.BeatKey}") has no synthesized AudioFileID.`,
            });
        }
    }

    const musicAssetKey = spec.Audio?.Music?.AssetKey?.trim();
    if (musicAssetKey) {
        const musicAsset = approvedAssets.find((a) => a.Key === musicAssetKey);
        if (!musicAsset || !musicAsset.StagedPath?.trim()) {
            issues.push({
                Code: 'UnstagedMusicAsset',
                Category: 'Audio',
                Severity: 'Error',
                Message: `Audio.Music.AssetKey "${musicAssetKey}" is not present in Assets.Approved with a StagedPath.`,
            });
        }
    }

    issues.push(...checkNarrationCueReferences(spec, narrationScript));
    return issues;
}

/**
 * Flags literal `mjCue('<line>', '<word>')` calls in the composition sources that cannot resolve, so the
 * element is not silently timed to the start of the line instead of the word.
 */
function checkNarrationCueReferences(spec: VideoGenerationSpec, narrationScript: readonly NarrationLine[]): CheckIssue[] {
    const table = BuildNarrationCueTable(narrationScript);
    const issues: CheckIssue[] = [];
    for (const [format, source] of Object.entries(spec.Output?.Source ?? {})) {
        if (!source?.Files) {
            continue;
        }
        for (const miss of FindUnresolvedNarrationCues(source.Files, table)) {
            const why =
                miss.Reason === 'UnknownLine'
                    ? `narration line "${miss.LineKey}" does not exist (or has no timing yet)`
                    : `narration line "${miss.LineKey}" never says "${miss.Phrase}"`;
            issues.push({
                Code: 'UnresolvedNarrationCue',
                Category: 'Lint',
                Severity: 'Error',
                File: miss.File,
                Line: miss.Line,
                Message: `${format} ${miss.File}:${miss.Line}: mjCue('${miss.LineKey}', '${miss.Phrase}') cannot resolve: ${why}. Use a word from that line's Audio.Narration.Script[].WordTimings.`,
            });
        }
    }
    return issues;
}
