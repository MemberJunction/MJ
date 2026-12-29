/**
 * Final audio stage of a Video Studio render (§8, §9): after HyperFrames writes the picture, this
 * builds the soundtrack from the request's `AudioMix` plan (or keeps the composition's own audio when
 * there is no plan), normalizes loudness with two-pass `loudnorm`, muxes the delivered MP4, and runs
 * the deterministic audio checks on the result.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
    DEFAULT_AUDIO_CHECK_THRESHOLDS,
    DEFAULT_LOUDNESS_TARGET,
    type RenderAudioCheckThresholds,
    type RenderAudioLoudnessRecovery,
    type RenderAudioMeasurements,
    type RenderAudioMixPlan,
    type RenderAudioReport,
} from '@memberjunction/video-studio-core';
import {
    EvaluateAudioChecks,
    FindUnexpectedLinePauses,
    SILENT_MIX_LUFS,
    type LineMaskingMeasurement,
    type UnexpectedLinePause,
} from '../checks/audio-checks.js';
import { ResolveInsideBundleRoot } from '../bundle.js';
import {
    ApplyPeakLimitingGain,
    BuildLoudnormFilter,
    DecodeAudioToPcm,
    DetectSilences,
    EncodeStandaloneAudio,
    EncodeWavFloat32,
    MeasureDeliveredAudio,
    MeasureLoudnorm,
    MuxFinalAudio,
    type DeliveredAudioMeasurement,
    type FfmpegRunner,
} from './ffmpeg-audio.js';
import { BuildMixStems, MeasureLineMasking, MixStemsToStereo, type DecodedMixSources, type MixStems } from './mixer.js';
import { MIX_SAMPLE_RATE, type StereoBuffer } from './synth.js';

/** Seconds of silence appended to the mix so it never ends before the picture. */
export const MIX_TAIL_PAD_SECONDS = 0.25;

/**
 * Lower TP bound (in dBTP) accepted by ffmpeg's `loudnorm` filter (`TP` in `[-9, 0]`).
 */
export const LOUDNORM_MIN_TRUE_PEAK_DB = -9; // ffmpeg loudnorm TP lower bound [-9, 0] dBTP

/**
 * Safety margin (in dB) subtracted from `target.TruePeakDb` before lossy 192 kbps AAC encoding
 * (`-c:a aac`), clamped at {@link LOUDNORM_MIN_TRUE_PEAK_DB}, so MDCT transform coding overshoot
 * (~0.5–0.9 dB on synthesized transients) keeps the delivered MP4's measured `TruePeakDb` below
 * `Target.TruePeakDb + TruePeakToleranceDb` (default `-1.5` targets `-2.5 dBTP` during loudnorm).
 */
export const AAC_TRUE_PEAK_HEADROOM_DB = 1.0; // Headroom subtracted from target.TruePeakDb before loudnorm to keep encoded AAC below ceiling
/**
 * Quarter-LU safety band above `target - tolerance` (at default -14 ± 1.5 LU, triggers recovery below
 * -15.25 LUFS) so small encoder/measurement variance cannot push a borderline pass over -15.5 LUFS.
 */
const LOUDNESS_RECOVERY_GUARD_LU = 0.25;
/**
 * Pre-limiter gain multiplier per LU of shortfall (`2.5x`): lookahead limiting attenuates sparse loud
 * SFX peaks alongside the boost, so lifting integrated loudness by 1 LU requires roughly 2.5 dB of
 * bed gain on wide-LRA mixes.
 */
const PEAK_LIMIT_SHORTFALL_MULTIPLIER = 2.5;
/**
 * Fixed 1.5 dB extra pre-limiter offset so even a small shortfall (1–2 LU) raises quiet bed energy
 * cleanly past EBU R128's dynamic-gating window before the second `loudnorm` pass.
 */
const PEAK_LIMIT_EXTRA_DRIVE_DB = 1.5;
/** Decimal scaling factor for two-decimal dB telemetry values on `RenderAudioLoudnessRecovery`. */
const TELEMETRY_TWO_DECIMAL_SCALE = 100;

/** Input to {@link MixAudioPlanToWav} (decoupled from any video path or Chromium runtime). */
export interface MixAudioPlanParams {
    /** ffmpeg runner. */
    Ffmpeg: FfmpegRunner;
    /** Staged bundle directory (plan `Src` paths resolve inside it). */
    RootDir: string;
    /** Soundtrack plan to decode and mix. */
    Plan: RenderAudioMixPlan;
    /** Directory for intermediate WAV files (defaults to `RootDir`). */
    WorkDir?: string;
    /** Optional trailing silence padding in seconds (defaults to {@link MIX_TAIL_PAD_SECONDS}). */
    TailPadSeconds?: number;
}

/** Result returned by {@link MixAudioPlanToWav}. */
export interface MixAudioPlanResult {
    MixWavPath: string;
    Stems: MixStems;
    MixStereo: StereoBuffer;
    MissingSources: string[];
    Pauses: UnexpectedLinePause[];
    Masking: LineMaskingMeasurement[];
}

/** Output target mode for {@link NormalizeAndEncodeAudio}: video muxing or standalone audio encoding. */
export type NormalizeAudioTargetMode =
    | { Kind: 'mux-video'; VideoPath: string }
    | { Kind: 'standalone'; Format: 'mp3' | 'wav'; OutputPath: string; BitrateKbps?: number };

/** Parameters for {@link NormalizeAndEncodeAudio}. */
export interface NormalizeAndEncodeAudioParams {
    Ffmpeg: FfmpegRunner;
    AudioPath: string;
    WorkDir: string;
    Target: RenderAudioMixPlan['Loudness'];
    Thresholds: RenderAudioCheckThresholds;
    AllowRecovery: boolean;
    Mode: NormalizeAudioTargetMode;
}

/** Outcome of {@link NormalizeAndEncodeAudio}. */
export interface NormalizeAndEncodeAudioResult {
    OutputPath: string;
    Normalized: boolean;
    Delivered: DeliveredAudioMeasurement;
    LoudnessRecovery?: RenderAudioLoudnessRecovery;
}

/** Input to {@link FinalizeRenderAudio}. `VideoPath` is optional when producing standalone audio. */
export interface FinalizeRenderAudioParams {
    /** ffmpeg runner. */
    Ffmpeg: FfmpegRunner;
    /** Staged bundle directory (plan `Src` paths resolve inside it). */
    RootDir: string;
    /** MP4 written by the renderer (omitted when rendering standalone audio without video). */
    VideoPath?: string;
    /** Whether `VideoPath` has an audio stream. */
    VideoHasAudio?: boolean;
    /** Film or briefing duration in seconds. */
    DurationSeconds: number;
    /** Optional soundtrack plan. */
    Plan?: RenderAudioMixPlan;
    /** Directory for intermediate files (defaults to `RootDir`). */
    WorkDir?: string;
    /** Optional standalone audio container (`'mp3'` or `'wav'`) used when `VideoPath` is absent. */
    StandaloneOutputFormat?: 'mp3' | 'wav';
    /** Optional explicit output path for standalone audio encoding. */
    StandaloneOutputPath?: string;
    /** Optional MP3 bitrate in kbps when `StandaloneOutputFormat === 'mp3'`. */
    StandaloneBitrateKbps?: number;
}

/** Result of {@link FinalizeRenderAudio}. */
export interface FinalizeRenderAudioResult {
    /** Delivered MP4 path (equal to `VideoPath` when nothing had to change). */
    OutputPath: string;
    /** Audio report for the render result. */
    Report: RenderAudioReport;
}

/**
 * Converts delivered-audio measurements into report measurements, dropping non-finite values (a
 * silent mix measures `-inf`, which JSON cannot carry).
 */
export function BuildAudioMeasurements(
    delivered: DeliveredAudioMeasurement,
    minNarrationToMusicDb?: number,
): RenderAudioMeasurements {
    const measurements: RenderAudioMeasurements = {};
    const set = (key: keyof RenderAudioMeasurements, value: number | undefined): void => {
        if (typeof value === 'number' && Number.isFinite(value)) {
            measurements[key] = value;
        }
    };
    set('IntegratedLufs', delivered.Loudness.IntegratedLufs);
    set('LoudnessRangeLu', delivered.Loudness.LoudnessRangeLu);
    set('TruePeakDb', delivered.Loudness.TruePeakDb);
    set('SamplePeakDb', delivered.Peaks.PeakLevelDb);
    if ((delivered.Peaks.PeakLevelDb ?? Number.NEGATIVE_INFINITY) >= -0.01) {
        set('ClippedSamples', delivered.Peaks.PeakCount);
    }
    set('MinNarrationToMusicDb', minNarrationToMusicDb);
    return measurements;
}

function planExpectsAudio(plan: RenderAudioMixPlan): boolean {
    return plan.Narration.length > 0 || Boolean(plan.Music) || plan.Sfx.length > 0;
}

async function tryDecode(
    ffmpeg: FfmpegRunner,
    rootDir: string,
    src: string,
    channels: 1 | 2,
    missing: string[],
    signal?: AbortSignal,
): Promise<Float32Array[] | null> {
    try {
        const filePath = ResolveInsideBundleRoot(rootDir, src);
        await fs.access(filePath);
        return await DecodeAudioToPcm(ffmpeg, filePath, channels, signal);
    } catch (error) {
        if (signal?.aborted) {
            throw error;
        }
        if (!missing.includes(src)) {
            missing.push(src);
        }
        return null;
    }
}

async function decodePlanSources(
    params: Pick<MixAudioPlanParams, 'Ffmpeg' | 'RootDir'>,
    plan: RenderAudioMixPlan,
    missing: string[],
    signal?: AbortSignal,
): Promise<DecodedMixSources> {
    const sources: DecodedMixSources = { Narration: new Map(), Sfx: new Map() };
    for (const line of plan.Narration) {
        const pcm = await tryDecode(params.Ffmpeg, params.RootDir, line.Src, 1, missing, signal);
        if (pcm) {
            sources.Narration.set(line.Key, pcm[0]);
        }
    }
    if (plan.Music?.Src) {
        const pcm = await tryDecode(params.Ffmpeg, params.RootDir, plan.Music.Src, 2, missing, signal);
        if (pcm) {
            sources.Music = { Left: pcm[0], Right: pcm[1] };
        }
    }
    for (const sfx of plan.Sfx) {
        if (sfx.Src) {
            const pcm = await tryDecode(params.Ffmpeg, params.RootDir, sfx.Src, 1, missing, signal);
            if (pcm) {
                sources.Sfx.set(sfx.Key, pcm[0]);
            }
        }
    }
    return sources;
}

async function findLinePauses(
    ffmpeg: FfmpegRunner,
    plan: RenderAudioMixPlan,
    stems: MixStems,
    workDir: string,
    signal?: AbortSignal,
): Promise<UnexpectedLinePause[]> {
    if (plan.Narration.length === 0) {
        return [];
    }
    const narrationPath = path.join(workDir, 'mj-narration-stem.wav');
    await fs.writeFile(narrationPath, EncodeWavFloat32([stems.Narration], stems.Narration.length));
    const silences = await DetectSilences(
        ffmpeg,
        narrationPath,
        plan.Checks.SilenceThresholdDb,
        plan.Checks.MinLinePauseSeconds,
        plan.DurationSeconds,
        signal,
    );
    return FindUnexpectedLinePauses(plan.Narration, silences, plan.Checks.MinLinePauseSeconds);
}

/**
 * Decodes all plan sources, builds narration/music/SFX stems with ducking, mixes to stereo WAV,
 * detects unexpected speech pauses, and measures line-to-music masking — completely decoupled from
 * any video file or Chromium browser process.
 */
export async function MixAudioPlanToWav(
    params: MixAudioPlanParams,
    signal?: AbortSignal,
): Promise<MixAudioPlanResult> {
    const workDir = params.WorkDir ?? params.RootDir;
    const missing: string[] = [];
    const sources = await decodePlanSources(params, params.Plan, missing, signal);
    const stems = BuildMixStems(params.Plan, sources);
    const mix = MixStemsToStereo(stems);
    const mixPath = path.join(workDir, 'mj-mix.wav');
    const tailPad = params.TailPadSeconds ?? MIX_TAIL_PAD_SECONDS;
    const paddedFrames = mix.Left.length + Math.max(0, Math.round(tailPad * MIX_SAMPLE_RATE));
    await fs.writeFile(mixPath, EncodeWavFloat32([mix.Left, mix.Right], paddedFrames));

    const pauses = await findLinePauses(params.Ffmpeg, params.Plan, stems, workDir, signal);
    const masking: LineMaskingMeasurement[] = MeasureLineMasking(params.Plan.Narration, stems);

    return {
        MixWavPath: mixPath,
        Stems: stems,
        MixStereo: mix,
        MissingSources: missing,
        Pauses: pauses,
        Masking: masking,
    };
}

/**
 * True when a non-silent delivered loudness falls below `targetLufs - (toleranceLu - 0.25)`.
 */
export function NeedsLoudnessShortfallRecovery(
    deliveredLufs: number | undefined,
    targetLufs: number,
    toleranceLu: number,
): deliveredLufs is number {
    if (typeof deliveredLufs !== 'number' || !Number.isFinite(deliveredLufs) || deliveredLufs < SILENT_MIX_LUFS) {
        return false;
    }
    const recoveryFloor = targetLufs - Math.max(0, toleranceLu - LOUDNESS_RECOVERY_GUARD_LU);
    return deliveredLufs < recoveryFloor;
}

/**
 * Computes linear pre-gain (in dB) fed into `alimiter` so wide-LRA mixes clear EBU R128 gating cleanly.
 */
export function ComputeShortfallPreGainDb(
    measuredInputI: number,
    deliveredLufs: number,
    targetLufs: number,
): number {
    const shortfallDb = targetLufs - deliveredLufs;
    return targetLufs - measuredInputI + shortfallDb * PEAK_LIMIT_SHORTFALL_MULTIPLIER + PEAK_LIMIT_EXTRA_DRIVE_DB;
}

/**
 * Keeps the peak-limited recovery output only when it is finite, non-silent, lands strictly closer
 * to `targetLufs` than the initial mux, and does not regress true-peak compliance.
 */
export function ShouldSelectRecoveredAudio(
    targetLufs: number,
    truePeakCeilingDb: number,
    initial: DeliveredAudioMeasurement,
    recovered: DeliveredAudioMeasurement,
): boolean {
    const initLufs = initial.Loudness.IntegratedLufs;
    const recLufs = recovered.Loudness.IntegratedLufs;
    if (typeof recLufs !== 'number' || !Number.isFinite(recLufs) || recLufs < SILENT_MIX_LUFS) {
        return false;
    }
    const recTp = recovered.Loudness.TruePeakDb;
    const initTp = initial.Loudness.TruePeakDb;
    const recTpExceeds = typeof recTp === 'number' && Number.isFinite(recTp) && recTp > truePeakCeilingDb;
    const initTpExceeds = typeof initTp === 'number' && Number.isFinite(initTp) && initTp > truePeakCeilingDb;
    if (recTpExceeds && !initTpExceeds) {
        return false;
    }
    if (typeof initLufs !== 'number' || !Number.isFinite(initLufs) || initLufs < SILENT_MIX_LUFS) {
        return true;
    }
    return Math.abs(recLufs - targetLufs) < Math.abs(initLufs - targetLufs);
}

async function encodeAudioToTarget(
    ffmpeg: FfmpegRunner,
    audioPath: string,
    outputPath: string,
    audioFilter: string | undefined,
    mode: NormalizeAudioTargetMode,
    signal?: AbortSignal,
): Promise<void> {
    if (mode.Kind === 'mux-video') {
        await MuxFinalAudio(
            ffmpeg,
            {
                VideoPath: mode.VideoPath,
                AudioPath: audioPath,
                OutputPath: outputPath,
                ...(audioFilter ? { AudioFilter: audioFilter } : {}),
            },
            signal,
        );
        return;
    }

    await EncodeStandaloneAudio(
        ffmpeg,
        {
            AudioPath: audioPath,
            OutputPath: outputPath,
            Format: mode.Format,
            ...(audioFilter ? { AudioFilter: audioFilter } : {}),
            ...(mode.BitrateKbps !== undefined ? { BitrateKbps: mode.BitrateKbps } : {}),
        },
        signal,
    );
}

/**
 * Runs two-pass EBU R128 `loudnorm`, encodes either into a video MP4 (`mux-video`) or a
 * standalone MP3/WAV (`standalone`), measures delivered loudness/peaks, and applies sparse-transient
 * peak-limited recovery when needed.
 */
export async function NormalizeAndEncodeAudio(
    params: NormalizeAndEncodeAudioParams,
    signal?: AbortSignal,
): Promise<NormalizeAndEncodeAudioResult> {
    const { Ffmpeg, AudioPath, WorkDir, Target, Thresholds, AllowRecovery, Mode } = params;
    const outputPath =
        Mode.Kind === 'mux-video' ? path.join(WorkDir, 'mj-final-audio.mp4') : Mode.OutputPath;
    const recoveredPath =
        Mode.Kind === 'mux-video'
            ? path.join(WorkDir, 'mj-final-audio-recovered.mp4')
            : path.join(WorkDir, `mj-standalone-recovered.${Mode.Format}`);

    // Apply 1.0 dB encoder true-peak headroom for lossy codecs (AAC/MP3); lossless WAV needs 0 dB headroom.
    const needsLossyHeadroom = Mode.Kind === 'mux-video' || Mode.Format === 'mp3';
    const loudnormTarget: RenderAudioMixPlan['Loudness'] =
        Target.Enabled && needsLossyHeadroom
            ? {
                  ...Target,
                  TruePeakDb: Math.max(
                      LOUDNORM_MIN_TRUE_PEAK_DB,
                      Target.TruePeakDb - AAC_TRUE_PEAK_HEADROOM_DB,
                  ),
              }
            : Target;

    const measured = Target.Enabled ? await MeasureLoudnorm(Ffmpeg, AudioPath, loudnormTarget, signal) : null;
    await encodeAudioToTarget(
        Ffmpeg,
        AudioPath,
        outputPath,
        Target.Enabled ? BuildLoudnormFilter(loudnormTarget, measured) : undefined,
        Mode,
        signal,
    );
    const initialDelivered = await MeasureDeliveredAudio(Ffmpeg, outputPath, signal);

    if (
        !AllowRecovery ||
        !Target.Enabled ||
        measured === null ||
        !NeedsLoudnessShortfallRecovery(
            initialDelivered.Loudness.IntegratedLufs,
            Target.IntegratedLufs,
            Thresholds.LoudnessToleranceLu,
        )
    ) {
        return { OutputPath: outputPath, Normalized: Target.Enabled, Delivered: initialDelivered };
    }

    const preGainDb = ComputeShortfallPreGainDb(
        measured.InputI,
        initialDelivered.Loudness.IntegratedLufs,
        Target.IntegratedLufs,
    );
    const tamedPath = path.join(WorkDir, 'mj-loudnorm-tamed.wav');
    let recoveredDelivered: DeliveredAudioMeasurement;
    try {
        await ApplyPeakLimitingGain(
            Ffmpeg,
            AudioPath,
            tamedPath,
            preGainDb,
            loudnormTarget.TruePeakDb,
            signal,
        );
        const tamedMeasured = await MeasureLoudnorm(Ffmpeg, tamedPath, loudnormTarget, signal);
        await encodeAudioToTarget(
            Ffmpeg,
            tamedPath,
            recoveredPath,
            BuildLoudnormFilter(loudnormTarget, tamedMeasured),
            Mode,
            signal,
        );
        recoveredDelivered = await MeasureDeliveredAudio(Ffmpeg, recoveredPath, signal);
    } finally {
        await fs.rm(tamedPath, { force: true });
    }

    const applyRecovered = ShouldSelectRecoveredAudio(
        Target.IntegratedLufs,
        Target.TruePeakDb + Thresholds.TruePeakToleranceDb,
        initialDelivered,
        recoveredDelivered,
    );
    if (applyRecovered && Mode.Kind === 'standalone') {
        await fs.rename(recoveredPath, outputPath);
    } else {
        const losingPath = applyRecovered ? outputPath : recoveredPath;
        await fs.rm(losingPath, { force: true });
    }

    const roundTwoDecimals = (value: number): number =>
        Math.round(value * TELEMETRY_TWO_DECIMAL_SCALE) / TELEMETRY_TWO_DECIMAL_SCALE;

    return {
        OutputPath: Mode.Kind === 'standalone' ? outputPath : applyRecovered ? recoveredPath : outputPath,
        Normalized: true,
        Delivered: applyRecovered ? recoveredDelivered : initialDelivered,
        LoudnessRecovery: {
            Attempted: true,
            Applied: applyRecovered,
            PreGainDb: roundTwoDecimals(preGainDb),
            LimiterLimitDb: roundTwoDecimals(loudnormTarget.TruePeakDb),
            InitialMeasurements: BuildAudioMeasurements(initialDelivered),
            RecoveredMeasurements: BuildAudioMeasurements(recoveredDelivered),
        },
    };
}

function resolveFinalizeTargetMode(
    params: FinalizeRenderAudioParams,
    workDir: string,
): NormalizeAudioTargetMode {
    if (params.VideoPath && params.VideoPath.trim().length > 0) {
        return { Kind: 'mux-video', VideoPath: params.VideoPath };
    }
    const format = params.StandaloneOutputFormat ?? 'mp3';
    const outputPath = params.StandaloneOutputPath ?? path.join(workDir, `mj-final-audio.${format}`);
    return {
        Kind: 'standalone',
        Format: format,
        OutputPath: outputPath,
        ...(params.StandaloneBitrateKbps !== undefined ? { BitrateKbps: params.StandaloneBitrateKbps } : {}),
    };
}

async function finalizeWithPlan(params: FinalizeRenderAudioParams, plan: RenderAudioMixPlan, signal?: AbortSignal): Promise<FinalizeRenderAudioResult> {
    const workDir = params.WorkDir ?? params.RootDir;
    const mixed = await MixAudioPlanToWav(
        { Ffmpeg: params.Ffmpeg, RootDir: params.RootDir, Plan: plan, WorkDir: workDir },
        signal,
    );
    const mode = resolveFinalizeTargetMode(params, workDir);
    const encoded = await NormalizeAndEncodeAudio(
        {
            Ffmpeg: params.Ffmpeg,
            AudioPath: mixed.MixWavPath,
            WorkDir: workDir,
            Target: plan.Loudness,
            Thresholds: plan.Checks,
            AllowRecovery: true,
            Mode: mode,
        },
        signal,
    );
    const delivered = encoded.Delivered;

    const issues = EvaluateAudioChecks({
        AudioExpected: planExpectsAudio(plan),
        HasAudioStream: true,
        MissingSources: mixed.MissingSources,
        Loudness: delivered.Loudness,
        Peaks: delivered.Peaks,
        Target: plan.Loudness,
        Masking: mixed.Masking,
        LinePauses: mixed.Pauses,
        Thresholds: plan.Checks,
    });
    const finiteRatios = mixed.Masking.map((m) => m.RatioDb).filter((r) => Number.isFinite(r));
    return {
        OutputPath: encoded.OutputPath,
        Report: {
            Mixed: true,
            Normalized: encoded.Normalized,
            Measurements: BuildAudioMeasurements(
                delivered,
                finiteRatios.length > 0 ? Math.round(Math.min(...finiteRatios) * 10) / 10 : undefined,
            ),
            Issues: issues,
            Synthesized: mixed.Stems.Synthesized,
            ...(encoded.LoudnessRecovery ? { LoudnessRecovery: encoded.LoudnessRecovery } : {}),
        },
    };
}

async function finalizeWithoutPlan(params: FinalizeRenderAudioParams, signal?: AbortSignal): Promise<FinalizeRenderAudioResult> {
    if (!params.VideoPath || !params.VideoHasAudio) {
        return {
            OutputPath: params.VideoPath ?? '',
            Report: { Mixed: false, Normalized: false, Measurements: {}, Issues: [], Synthesized: [] },
        };
    }
    const workDir = params.WorkDir ?? params.RootDir;
    const encoded = await NormalizeAndEncodeAudio(
        {
            Ffmpeg: params.Ffmpeg,
            AudioPath: params.VideoPath,
            WorkDir: workDir,
            Target: DEFAULT_LOUDNESS_TARGET,
            Thresholds: DEFAULT_AUDIO_CHECK_THRESHOLDS,
            AllowRecovery: false,
            Mode: { Kind: 'mux-video', VideoPath: params.VideoPath },
        },
        signal,
    );
    const delivered = encoded.Delivered;
    const issues = EvaluateAudioChecks({
        AudioExpected: false,
        HasAudioStream: true,
        MissingSources: [],
        Loudness: delivered.Loudness,
        Peaks: delivered.Peaks,
        Target: DEFAULT_LOUDNESS_TARGET,
        Masking: [],
        LinePauses: [],
        Thresholds: DEFAULT_AUDIO_CHECK_THRESHOLDS,
    });
    return {
        OutputPath: encoded.OutputPath,
        Report: {
            Mixed: false,
            Normalized: encoded.Normalized,
            Measurements: BuildAudioMeasurements(delivered),
            Issues: issues,
            Synthesized: [],
        },
    };
}

/**
 * Builds, normalizes, muxes, and checks the delivered soundtrack:
 * - with a plan: the soundtrack is rebuilt from the plan (the composition's own audio is replaced),
 *   normalized, and checked for loudness, peaks, clipping, masking, unexpected pauses, and missing audio;
 * - without a plan: the composition's audio (if any) is normalized and checked for loudness and peaks.
 */
export async function FinalizeRenderAudio(params: FinalizeRenderAudioParams, signal?: AbortSignal): Promise<FinalizeRenderAudioResult> {
    if (params.Plan && planExpectsAudio(params.Plan)) {
        return finalizeWithPlan(params, params.Plan, signal);
    }
    return finalizeWithoutPlan(params, signal);
}
