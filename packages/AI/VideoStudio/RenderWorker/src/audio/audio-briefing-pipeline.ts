import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
/**
 * Standalone FFmpeg Audio Briefing producer (`AudioBriefingRenderer` & `RenderStandaloneAudioBriefing`).
 *
 * Generates broadcast-ready MP3 or WAV audio briefings, normalized waveform `peaks.json`, and
 * WebVTT `captions.vtt` with two-pass EBU R128 loudness normalization, enforcing the Phase 1
 * 15-minute (900s) duration ceiling and launching strictly ZERO Chromium or browser processes.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
    NarrationWordTiming,
    RenderAudioMixPlan,
    RenderAudioNarrationTrack,
    RenderAudioReport,
} from '@memberjunction/video-studio-core';
import { RenderWorkerError } from '../backend.js';
import { EvaluateAudioChecks } from '../checks/audio-checks.js';
import {
    BuildAudioMeasurements,
    MixAudioPlanToWav,
    NormalizeAndEncodeAudio,
} from './audio-pipeline.js';
import { DecodeAudioToPcm, type FfmpegRunner } from './ffmpeg-audio.js';
import { MIX_SAMPLE_RATE, type StereoBuffer } from './synth.js';

/** Hard Phase 1 duration ceiling for standalone audio briefings: 15 minutes (900 seconds). */
export const AUDIO_BRIEFING_MAX_DURATION_SECONDS = 900; // Phase 1 duration guard (15 minutes = 900s)

/** Default stereo podcast/web integrated loudness target in LUFS when caller does not override. */
export const AUDIO_BRIEFING_DEFAULT_LOUDNESS_LUFS = -16; // Standard podcast/web stereo loudness (-16 LUFS)

/** Default waveform peak bucket count emitted in `peaks.json` for timeline scrubbing UIs. */
export const AUDIO_BRIEFING_DEFAULT_PEAK_BINS = 200; // Default scrubbing waveform bucket resolution

/** Maximum waveform peak buckets accepted to keep `peaks.json` compact and deterministic. */
const AUDIO_BRIEFING_MAX_PEAK_BINS = 4096; // Upper cap preventing oversized waveform JSON files

/** Maximum number of words per WebVTT caption cue for readable pacing. */
const AUDIO_BRIEFING_MAX_CAPTION_WORDS = 7; // Standard broadcast caption word grouping limit

/** Maximum characters per WebVTT caption cue line. */
const AUDIO_BRIEFING_MAX_CAPTION_CHARS = 42; // Standard broadcast caption line width limit

/** Rounding scale for 4-decimal normalized `[0..1]` waveform peak/RMS samples. */
const WAVEFORM_ROUND_SCALE = 10_000; // 4-decimal precision for compact deterministic peaks.json

const SENTENCE_END_PATTERN = /[.?!]['"”’)\]]*$/;

/** Compact waveform peaks JSON document emitted alongside rendered audio briefings (`peaks.json`). */
export interface WaveformPeaksDocument {
    Version: 1;
    SampleRate: number;
    Channels: number;
    DurationSeconds: number;
    BinCount: number;
    Peaks: number[];
    Rms: number[];
}

/** Input parameters for {@link RenderStandaloneAudioBriefing} and {@link AudioBriefingRenderer}. */
export interface StandaloneAudioBriefingParams {
    /** FFmpeg process runner (zero Chromium / zero browser binaries). */
    Ffmpeg: FfmpegRunner;
    /** Staged bundle root directory containing narration/music/SFX source files. */
    RootDir: string;
    /** Optional working directory for output and intermediate files (defaults to `RootDir`). */
    WorkDir?: string;
    /** Complete audio mix plan (narration clips, music bed, SFX, ducking, loudness, checks). */
    Plan: RenderAudioMixPlan;
    /** Output audio format: `'mp3'` (default) or `'wav'`. */
    OutputFormat?: 'mp3' | 'wav';
    /** Optional base file name stem (defaults to `'audio-briefing'`). */
    OutputFileStem?: string;
    /** Optional caller duration cap (clamped to {@link AUDIO_BRIEFING_MAX_DURATION_SECONDS} = 900s). */
    MaxDurationSeconds?: number;
    /** Optional number of waveform peak buckets (defaults to {@link AUDIO_BRIEFING_DEFAULT_PEAK_BINS}). */
    PeakBinCount?: number;
    /** Whether to generate `captions.vtt` (defaults to `true`). */
    IncludeCaptions?: boolean;
    /** Whether to generate `peaks.json` (defaults to `true`). */
    IncludeWaveformPeaks?: boolean;
    /** Optional MP3 encoding bitrate in kbps when `OutputFormat === 'mp3'` (defaults to 192). */
    BitrateKbps?: number;
}

/** Output bundle returned by {@link RenderStandaloneAudioBriefing}. */
export interface StandaloneAudioBriefingResult {
    OutputPath: string;
    Format: 'mp3' | 'wav';
    MimeType: 'audio/mpeg' | 'audio/wav';
    AudioBytes: Buffer;
    SizeBytes: number;
    DurationSeconds: number;
    WaveformPeaks?: WaveformPeaksDocument;
    WaveformPeaksPath?: string;
    WaveformPeaksJson?: string;
    CaptionsVtt?: string;
    CaptionsPath?: string;
    Report: RenderAudioReport;
    /** Structural proof that zero Chromium/browser processes were launched. */
    UsedChromium: false;
}

/**
 * Computes effective duration across the mix plan and enforces the Phase 1 15-minute (900s) cap.
 * Throws a {@link RenderWorkerError} (`'InvalidRequest'`) if duration is invalid or exceeds the cap.
 */
export function ValidateAudioBriefingDuration(
    plan: RenderAudioMixPlan,
    requestedMaxDurationSeconds?: number,
): number {
    if (!plan || typeof plan.DurationSeconds !== 'number' || !Number.isFinite(plan.DurationSeconds) || plan.DurationSeconds <= 0) {
        throw new RenderWorkerError(
            'InvalidRequest',
            `Audio briefing requires a positive finite DurationSeconds (received ${String(plan?.DurationSeconds)}).`,
        );
    }

    const hardCap =
        typeof requestedMaxDurationSeconds === 'number' &&
        Number.isFinite(requestedMaxDurationSeconds) &&
        requestedMaxDurationSeconds > 0
            ? Math.min(requestedMaxDurationSeconds, AUDIO_BRIEFING_MAX_DURATION_SECONDS)
            : AUDIO_BRIEFING_MAX_DURATION_SECONDS;

    let effectiveDuration = plan.DurationSeconds;
    for (const line of plan.Narration ?? []) {
        const end = (line.StartSeconds ?? 0) + (line.DurationSeconds ?? 0);
        if (Number.isFinite(end) && end > effectiveDuration) {
            effectiveDuration = end;
        }
    }
    for (const sfx of plan.Sfx ?? []) {
        const end = (sfx.StartSeconds ?? 0) + (sfx.DurationSeconds ?? 0);
        if (Number.isFinite(end) && end > effectiveDuration) {
            effectiveDuration = end;
        }
    }
    for (const event of plan.MusicEvents ?? []) {
        const end = (event.StartSeconds ?? 0) + (event.DurationSeconds ?? 0);
        if (Number.isFinite(end) && end > effectiveDuration) {
            effectiveDuration = end;
        }
    }

    if (effectiveDuration > hardCap) {
        throw new RenderWorkerError(
            'InvalidRequest',
            `Audio briefing duration (${effectiveDuration.toFixed(2)}s) exceeds the Phase 1 maximum of ${hardCap}s (15 minutes).`,
        );
    }

    return effectiveDuration;
}

/**
 * Computes normalized `[0..1]` stereo waveform peak and RMS buckets from a PCM {@link StereoBuffer}.
 * Pure TypeScript math — zero FFmpeg or Chromium processes required.
 */
export function ComputeWaveformPeaks(
    stereo: StereoBuffer,
    binCount = AUDIO_BRIEFING_DEFAULT_PEAK_BINS,
    sampleRate = MIX_SAMPLE_RATE,
): WaveformPeaksDocument {
    const totalFrames = Math.min(stereo.Left.length, stereo.Right.length);
    const safeBins = Math.max(
        1,
        Math.min(
            AUDIO_BRIEFING_MAX_PEAK_BINS,
            Number.isFinite(binCount) ? Math.floor(binCount) : AUDIO_BRIEFING_DEFAULT_PEAK_BINS,
        ),
    );
    const peaks = new Array<number>(safeBins).fill(0);
    const rms = new Array<number>(safeBins).fill(0);

    if (totalFrames > 0) {
        for (let b = 0; b < safeBins; b++) {
            const start = Math.floor((b * totalFrames) / safeBins);
            const end = Math.max(start + 1, Math.floor(((b + 1) * totalFrames) / safeBins));
            const clampedEnd = Math.min(totalFrames, end);
            let maxAbs = 0;
            let sumSquares = 0;
            let count = 0;

            for (let i = start; i < clampedEnd; i++) {
                const l = stereo.Left[i] ?? 0;
                const r = stereo.Right[i] ?? 0;
                const absL = Math.abs(l);
                const absR = Math.abs(r);
                const samplePeak = absL > absR ? absL : absR;
                if (samplePeak > maxAbs) {
                    maxAbs = samplePeak;
                }
                sumSquares += (l * l + r * r) * 0.5;
                count++;
            }

            const clampedPeak = Math.min(1, maxAbs);
            const clampedRms = count > 0 ? Math.min(1, Math.sqrt(sumSquares / count)) : 0;
            peaks[b] = Math.round(clampedPeak * WAVEFORM_ROUND_SCALE) / WAVEFORM_ROUND_SCALE;
            rms[b] = Math.round(clampedRms * WAVEFORM_ROUND_SCALE) / WAVEFORM_ROUND_SCALE;
        }
    }

    const durationSeconds = sampleRate > 0 ? Number((totalFrames / sampleRate).toFixed(3)) : 0;
    return {
        Version: 1,
        SampleRate: sampleRate,
        Channels: 2,
        DurationSeconds: durationSeconds,
        BinCount: safeBins,
        Peaks: peaks,
        Rms: rms,
    };
}

/** Formats seconds into a WebVTT timestamp (`HH:MM:SS.mmm`). */
export function FormatAudioBriefingVttTimestamp(seconds: number): string {
    const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const totalMs = Math.round(safeSeconds * 1000);
    const hours = Math.floor(totalMs / 3_600_000);
    const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
    const secs = Math.floor((totalMs % 60_000) / 1_000);
    const ms = totalMs % 1_000;
    return (
        `${String(hours).padStart(2, '0')}:` +
        `${String(minutes).padStart(2, '0')}:` +
        `${String(secs).padStart(2, '0')}.` +
        `${String(ms).padStart(3, '0')}`
    );
}

function escapeVttText(raw: string): string {
    return raw
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

interface BriefingVttCue {
    StartSeconds: number;
    EndSeconds: number;
    Text: string;
}

function appendWordTimingCues(wordTimings: readonly NarrationWordTiming[], cues: BriefingVttCue[]): void {
    const group: NarrationWordTiming[] = [];
    let charLen = 0;

    const flush = (): void => {
        if (group.length === 0) {
            return;
        }
        cues.push({
            StartSeconds: group[0].StartSeconds,
            EndSeconds: group[group.length - 1].EndSeconds,
            Text: escapeVttText(group.map((w) => w.Word).join(' ')),
        });
        group.length = 0;
        charLen = 0;
    };

    for (const wt of wordTimings) {
        const word = wt.Word.trim();
        if (!word) {
            continue;
        }
        const projected = group.length === 0 ? word.length : charLen + 1 + word.length;
        if (group.length > 0 && (group.length >= AUDIO_BRIEFING_MAX_CAPTION_WORDS || projected > AUDIO_BRIEFING_MAX_CAPTION_CHARS)) {
            flush();
        }
        group.push({ Word: word, StartSeconds: wt.StartSeconds, EndSeconds: wt.EndSeconds });
        charLen = group.length === 1 ? word.length : charLen + 1 + word.length;
        if (
            SENTENCE_END_PATTERN.test(word) ||
            group.length >= AUDIO_BRIEFING_MAX_CAPTION_WORDS ||
            charLen >= AUDIO_BRIEFING_MAX_CAPTION_CHARS
        ) {
            flush();
        }
    }
    flush();
}

/**
 * Generates a valid WebVTT captions document (`WEBVTT\n...`) from narration tracks in a standalone
 * audio briefing plan, using word timings when present or falling back to per-line spans.
 */
export function BuildAudioBriefingWebVtt(lines: ReadonlyArray<RenderAudioNarrationTrack>): string {
    if (!lines || lines.length === 0) {
        return 'WEBVTT\n';
    }

    const cues: BriefingVttCue[] = [];
    for (const line of lines) {
        if (Array.isArray(line.WordTimings) && line.WordTimings.length > 0) {
            appendWordTimingCues(line.WordTimings, cues);
            continue;
        }
        const text = escapeVttText(line.Text ?? '');
        if (text && Number.isFinite(line.DurationSeconds) && line.DurationSeconds > 0) {
            const start = Number.isFinite(line.StartSeconds) && line.StartSeconds >= 0 ? line.StartSeconds : 0;
            cues.push({
                StartSeconds: start,
                EndSeconds: start + line.DurationSeconds,
                Text: text,
            });
        }
    }

    if (cues.length === 0) {
        return 'WEBVTT\n';
    }

    const blocks = cues.map(
        (cue) =>
            `${FormatAudioBriefingVttTimestamp(cue.StartSeconds)} --> ${FormatAudioBriefingVttTimestamp(cue.EndSeconds)}\n${cue.Text}`,
    );
    return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

function planHasAnyAudioSource(plan: RenderAudioMixPlan): boolean {
    return plan.Narration.length > 0 || Boolean(plan.Music) || plan.Sfx.length > 0;
}

async function resolveDeliveredStereo(
    ffmpeg: FfmpegRunner,
    outputPath: string,
    fallbackStereo: StereoBuffer,
    signal?: AbortSignal,
): Promise<{ Stereo: StereoBuffer; DecodedFromDelivered: boolean }> {
    try {
        const decoded = await DecodeAudioToPcm(ffmpeg, outputPath, 2, signal);
        if (decoded.length >= 2 && decoded[0].length > 0) {
            return { Stereo: { Left: decoded[0], Right: decoded[1] }, DecodedFromDelivered: true };
        }
    } catch {
        // Fall back to the pre-encoded mixed stereo buffer when running with a minimal mocked runner.
    }
    return { Stereo: fallbackStereo, DecodedFromDelivered: false };
}

function measureStereoDurationSeconds(stereo: StereoBuffer, sampleRate = MIX_SAMPLE_RATE): number {
    const totalFrames = Math.min(stereo.Left.length, stereo.Right.length);
    return sampleRate > 0 ? Number((totalFrames / sampleRate).toFixed(3)) : 0;
}

/**
 * Renders a standalone MP3 or WAV audio briefing with EBU R128 loudness normalization,
 * waveform `peaks.json`, and WebVTT `captions.vtt` using strictly FFmpeg + TypeScript PCM mixing
 * (ZERO Chromium/browser processes) while enforcing the Phase 1 900s (15-minute) duration cap.
 */
export async function RenderStandaloneAudioBriefing(
    params: StandaloneAudioBriefingParams,
    signal?: AbortSignal,
): Promise<StandaloneAudioBriefingResult> {
    const effectiveDuration = ValidateAudioBriefingDuration(params.Plan, params.MaxDurationSeconds);
    const effectivePlan: RenderAudioMixPlan =
        effectiveDuration > params.Plan.DurationSeconds
            ? { ...params.Plan, DurationSeconds: effectiveDuration }
            : params.Plan;
    const workDir = params.WorkDir ?? params.RootDir;
    await fs.mkdir(workDir, { recursive: true });

    const format = params.OutputFormat ?? 'mp3';
    const stem = (params.OutputFileStem ?? 'audio-briefing').trim().replace(/[^a-zA-Z0-9_-]+/g, '-') || 'audio-briefing';
    const outputPath = path.join(workDir, `${stem}.${format}`);

    const mixed = await MixAudioPlanToWav(
        {
            Ffmpeg: params.Ffmpeg,
            RootDir: params.RootDir,
            Plan: effectivePlan,
            WorkDir: workDir,
            TailPadSeconds: 0,
        },
        signal,
    );

    const encoded = await NormalizeAndEncodeAudio(
        {
            Ffmpeg: params.Ffmpeg,
            AudioPath: mixed.MixWavPath,
            WorkDir: workDir,
            Target: effectivePlan.Loudness,
            Thresholds: effectivePlan.Checks,
            AllowRecovery: true,
            Mode: {
                Kind: 'standalone',
                Format: format,
                OutputPath: outputPath,
                ...(params.BitrateKbps !== undefined ? { BitrateKbps: params.BitrateKbps } : {}),
            },
        },
        signal,
    );

    const audioBytes = await fs.readFile(encoded.OutputPath);
    const delivered = encoded.Delivered;

    const issues = EvaluateAudioChecks({
        AudioExpected: planHasAnyAudioSource(effectivePlan),
        HasAudioStream: true,
        MissingSources: mixed.MissingSources,
        Loudness: delivered.Loudness,
        Peaks: delivered.Peaks,
        Target: effectivePlan.Loudness,
        Masking: mixed.Masking,
        LinePauses: mixed.Pauses,
        Thresholds: effectivePlan.Checks,
    });
    const finiteRatios = mixed.Masking.map((m) => m.RatioDb).filter((r) => Number.isFinite(r));

    const deliveredAudio = await resolveDeliveredStereo(
        params.Ffmpeg,
        encoded.OutputPath,
        mixed.MixStereo,
        signal,
    );
    const deliveredDurationSeconds = measureStereoDurationSeconds(deliveredAudio.Stereo, MIX_SAMPLE_RATE);

    const includePeaks = params.IncludeWaveformPeaks !== false;
    let waveformPeaks: WaveformPeaksDocument | undefined;
    let waveformPeaksPath: string | undefined;
    let waveformPeaksJson: string | undefined;
    if (includePeaks) {
        waveformPeaks = ComputeWaveformPeaks(deliveredAudio.Stereo, params.PeakBinCount, MIX_SAMPLE_RATE);
        waveformPeaksJson = JSON.stringify(waveformPeaks);
        waveformPeaksPath = path.join(workDir, `${stem}.peaks.json`);
        await fs.writeFile(waveformPeaksPath, waveformPeaksJson, 'utf8');
    }

    const includeCaptions = params.IncludeCaptions !== false;
    let captionsVtt: string | undefined;
    let captionsPath: string | undefined;
    if (includeCaptions) {
        captionsVtt = BuildAudioBriefingWebVtt(effectivePlan.Narration);
        captionsPath = path.join(workDir, `${stem}.captions.vtt`);
        await fs.writeFile(captionsPath, captionsVtt, 'utf8');
    }

    return {
        OutputPath: encoded.OutputPath,
        Format: format,
        MimeType: format === 'wav' ? 'audio/wav' : 'audio/mpeg',
        AudioBytes: audioBytes,
        SizeBytes: audioBytes.byteLength,
        DurationSeconds: deliveredDurationSeconds,
        ...(waveformPeaks ? { WaveformPeaks: waveformPeaks, WaveformPeaksPath: waveformPeaksPath, WaveformPeaksJson: waveformPeaksJson } : {}),
        ...(captionsVtt !== undefined ? { CaptionsVtt: captionsVtt, CaptionsPath: captionsPath } : {}),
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
        UsedChromium: false,
    };
}

/**
 * Stateless standalone FFmpeg Audio Briefing renderer (zero Chromium, zero browser dependencies).
 */
export class AudioBriefingRenderer {
    public async RenderStandaloneAudioBriefing(
        params: StandaloneAudioBriefingParams,
        signal?: AbortSignal,
    ): Promise<StandaloneAudioBriefingResult> {
        return RenderStandaloneAudioBriefing(params, signal);
    }

    public ValidateDuration(plan: RenderAudioMixPlan, maxDurationSeconds?: number): number {
        return ValidateAudioBriefingDuration(plan, maxDurationSeconds);
    }

    public ComputeWaveformPeaks(
        stereo: StereoBuffer,
        binCount = AUDIO_BRIEFING_DEFAULT_PEAK_BINS,
        sampleRate = MIX_SAMPLE_RATE,
    ): WaveformPeaksDocument {
        return ComputeWaveformPeaks(stereo, binCount, sampleRate);
    }

    public BuildWebVtt(lines: ReadonlyArray<RenderAudioNarrationTrack>): string {
        return BuildAudioBriefingWebVtt(lines);
    }
}


/** Maximum concurrent standalone Audio Briefing worker-thread mixes per process (H7). */
export const MAX_CONCURRENT_AUDIO_BRIEFING_WORKERS = 2;

let activeAudioBriefingWorkers = 0;
const audioBriefingWaitQueue: Array<() => void> = [];

async function acquireAudioBriefingSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        throw new Error('Audio Briefing render aborted while waiting for worker slot.');
    }
    if (activeAudioBriefingWorkers < MAX_CONCURRENT_AUDIO_BRIEFING_WORKERS) {
        activeAudioBriefingWorkers++;
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
            const idx = audioBriefingWaitQueue.indexOf(grant);
            if (idx >= 0) audioBriefingWaitQueue.splice(idx, 1);
            reject(new Error('Audio Briefing render aborted while waiting for worker slot.'));
        };
        const grant = (): void => {
            signal?.removeEventListener('abort', onAbort);
            activeAudioBriefingWorkers++;
            resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        audioBriefingWaitQueue.push(grant);
    });
}

function releaseAudioBriefingSlot(): void {
    activeAudioBriefingWorkers = Math.max(0, activeAudioBriefingWorkers - 1);
    const next = audioBriefingWaitQueue.shift();
    if (next) {
        next();
    }
}

export interface StandaloneAudioBriefingWorkerParams extends Omit<StandaloneAudioBriefingParams, 'Ffmpeg'> {
    FfmpegPath: string;
    FfmpegTimeoutMs?: number;
}

/**
 * Offloads {@link RenderStandaloneAudioBriefing} to a dedicated Node `worker_threads` worker
 * with bounded concurrency ({@link MAX_CONCURRENT_AUDIO_BRIEFING_WORKERS}) so long audio mixes
 * never stall the MJAPI event loop or exhaust host memory (H7).
 */
export async function RenderStandaloneAudioBriefingInWorker(
    params: StandaloneAudioBriefingWorkerParams,
    signal?: AbortSignal,
): Promise<StandaloneAudioBriefingResult> {
    await acquireAudioBriefingSlot(signal);
    let worker: Worker | null = null;
    try {
        const workerUrl = new URL('./audio-briefing-worker.js', import.meta.url);
        const workerPath = fileURLToPath(workerUrl);
        return await new Promise<StandaloneAudioBriefingResult>((resolve, reject) => {
            const { FfmpegPath, FfmpegTimeoutMs, ...rest } = params;
            const spawned = new Worker(workerPath, {
                workerData: {
                    FfmpegPath,
                    FfmpegTimeoutMs,
                    Params: rest,
                },
            });
            worker = spawned;
            let settled = false;
            let abortForceTimer: ReturnType<typeof setTimeout> | null = null;
            const cleanup = (): void => {
                signal?.removeEventListener('abort', onAbort);
                if (abortForceTimer) {
                    clearTimeout(abortForceTimer);
                    abortForceTimer = null;
                }
            };
            const onAbort = (): void => {
                if (settled) return;
                settled = true;
                cleanup();
                // Pass2-M2: Give the worker a short grace window to kill FFmpeg cleanly via AbortSignal
                // before force-terminating the worker thread.
                spawned.postMessage({ type: 'abort' });
                abortForceTimer = setTimeout(() => {
                    void spawned.terminate().catch(() => {});
                }, 2500);
                abortForceTimer.unref?.();
                reject(new Error('Audio Briefing worker render cancelled.'));
            };
            if (signal?.aborted) {
                onAbort();
                return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            spawned.on('message', (msg: { ok?: boolean; result?: StandaloneAudioBriefingResult; error?: string }) => {
                if (settled) return;
                settled = true;
                cleanup();
                if (msg?.ok && msg.result) {
                    const res = msg.result;
                    if (!(res.AudioBytes instanceof Buffer)) {
                        res.AudioBytes = Buffer.from(res.AudioBytes);
                    }
                    resolve(res);
                } else {
                    reject(new Error(msg?.error || 'Audio Briefing worker failed without error message.'));
                }
            });
            spawned.on('error', (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            });
            spawned.on('exit', (code) => {
                if (abortForceTimer) {
                    clearTimeout(abortForceTimer);
                    abortForceTimer = null;
                }
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(`Audio Briefing worker exited unexpectedly with code ${code}.`));
            });
        });
    } finally {
        // Pass2-H3: Guarantee worker thread never leaks after promise settles (if not already exited).
        if (worker && !signal?.aborted) {
            await (worker as Worker).terminate().catch(() => {});
        }
        releaseAudioBriefingSlot();
    }
}
