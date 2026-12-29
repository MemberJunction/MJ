/**
 * ffmpeg I/O for the Video Studio audio pipeline (§8): decoding sources to PCM, writing WAV,
 * two-pass `loudnorm`, muxing the final MP4, and measuring it with `ebur128`, `astats`, and
 * `silencedetect`. The parsing lives in `../checks/audio-checks.ts`; this file only runs processes.
 */

import { execFile } from 'node:child_process';
import { DbToLinear, type RenderLoudnessTarget } from '@memberjunction/video-studio-core';
import {
    ParseAstatsOverall,
    ParseEbur128Summary,
    ParseLoudnormJson,
    ParseSilenceDetect,
    type AstatsSummary,
    type Ebur128Summary,
    type LoudnormMeasurement,
} from '../checks/audio-checks.js';
import { MIX_SAMPLE_RATE } from './synth.js';

/** Largest decoded PCM payload accepted from one ffmpeg call (2 GiB). */
const MAX_PCM_BYTES = 2 * 1024 * 1024 * 1024 - 1;
/** Minimum linear limit accepted by ffmpeg's `alimiter` filter (`0.0625` ≈ -24.08 dBFS). */
const ALIMITER_MIN_LIMIT_LINEAR = 0.0625;
/** Maximum linear limit accepted by ffmpeg's `alimiter` filter (`1.0` = 0 dBFS). */
const ALIMITER_MAX_LIMIT_LINEAR = 1;
/** Fast lookahead attack (ms) so transient SFX spikes are caught cleanly by `alimiter`. */
const ALIMITER_ATTACK_MS = 5;
/** Smooth release (ms) so `alimiter` restores level cleanly after short SFX transients. */
const ALIMITER_RELEASE_MS = 60;

/** Output of one ffmpeg invocation. */
export interface FfmpegRunResult {
    Stdout: Buffer;
    Stderr: string;
}

/** Runs ffmpeg with arguments; rejects when the process exits non-zero. */
export type FfmpegRunner = (args: string[], signal?: AbortSignal) => Promise<FfmpegRunResult>;

/**
 * Creates an {@link FfmpegRunner} over the ffmpeg binary at `ffmpegPath`. A failed run rejects with an
 * error carrying the tail of ffmpeg's stderr.
 */
/** Default per-invocation FFmpeg execution timeout (3 minutes) preventing hung processes (H7). */
export const DEFAULT_FFMPEG_TIMEOUT_MS = 180_000;

export interface FfmpegRunnerOptions {
    /** Hard per-process timeout in milliseconds (defaults to {@link DEFAULT_FFMPEG_TIMEOUT_MS}). */
    TimeoutMs?: number;
    /** Optional output duration cap in seconds enforced via FFmpeg `-t` when not already present. */
    MaxDurationSeconds?: number;
}

export function CreateFfmpegRunner(ffmpegPath: string, options?: FfmpegRunnerOptions): FfmpegRunner {
    const timeoutMs =
        typeof options?.TimeoutMs === 'number' && Number.isFinite(options.TimeoutMs) && options.TimeoutMs > 0
            ? Math.round(options.TimeoutMs)
            : DEFAULT_FFMPEG_TIMEOUT_MS;
    const maxDur =
        typeof options?.MaxDurationSeconds === 'number' &&
        Number.isFinite(options.MaxDurationSeconds) &&
        options.MaxDurationSeconds > 0
            ? options.MaxDurationSeconds
            : undefined;
    return (args, signal) =>
        new Promise<FfmpegRunResult>((resolve, reject) => {
            const finalArgs = ['-hide_banner', '-nostdin', ...args];
            // Enforce FFmpeg -t output duration cap whenever an output file is provided without an explicit -t flag.
            if (maxDur !== undefined && finalArgs.length >= 3 && !finalArgs.includes('-t')) {
                const outputArg = finalArgs[finalArgs.length - 1];
                if (outputArg && outputArg !== '-' && !outputArg.startsWith('-')) {
                    finalArgs.splice(finalArgs.length - 1, 0, '-t', String(maxDur));
                }
            }
            execFile(
                ffmpegPath,
                finalArgs,
                { encoding: 'buffer', maxBuffer: MAX_PCM_BYTES, signal, timeout: timeoutMs, windowsHide: true },
                (error, stdout, stderr) => {
                    const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
                    if (error) {
                        const tail = stderrText.split('\n').slice(-8).join('\n');
                        reject(new Error(`ffmpeg ${args.slice(0, 4).join(' ')} … failed: ${error.message}\n${tail}`));
                        return;
                    }
                    resolve({ Stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''), Stderr: stderrText });
                },
            );
        });
}

/**
 * Decodes an audio (or video) file's first audio stream to float PCM at {@link MIX_SAMPLE_RATE},
 * returning one `Float32Array` per channel.
 */
export async function DecodeAudioToPcm(
    ffmpeg: FfmpegRunner,
    inputPath: string,
    channels: 1 | 2,
    signal?: AbortSignal,
): Promise<Float32Array[]> {
    const { Stdout } = await ffmpeg(
        ['-v', 'error', '-i', inputPath, '-map', '0:a:0', '-f', 'f32le', '-acodec', 'pcm_f32le', '-ac', String(channels), '-ar', String(MIX_SAMPLE_RATE), 'pipe:1'],
        signal,
    );
    return DeinterleaveFloat32(Stdout, channels);
}

/** Splits interleaved little-endian float32 PCM into per-channel arrays. */
export function DeinterleaveFloat32(bytes: Buffer, channels: number): Float32Array[] {
    const frames = Math.floor(bytes.byteLength / (4 * channels));
    const out = Array.from({ length: channels }, () => new Float32Array(frames));
    for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channels; c++) {
            out[c][i] = bytes.readFloatLE((i * channels + c) * 4);
        }
    }
    return out;
}

/**
 * Encodes channels as a 32-bit float WAV (format 3) at `sampleRate`, padding or trimming every channel
 * to `frameCount` frames.
 */
export function EncodeWavFloat32(channels: readonly Float32Array[], frameCount: number, sampleRate = MIX_SAMPLE_RATE): Buffer {
    const channelCount = channels.length;
    const dataBytes = frameCount * channelCount * 4;
    const buffer = Buffer.alloc(44 + dataBytes);
    buffer.write('RIFF', 0, 'ascii');
    buffer.writeUInt32LE(36 + dataBytes, 4);
    buffer.write('WAVE', 8, 'ascii');
    buffer.write('fmt ', 12, 'ascii');
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(3, 20);
    buffer.writeUInt16LE(channelCount, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * channelCount * 4, 28);
    buffer.writeUInt16LE(channelCount * 4, 32);
    buffer.writeUInt16LE(32, 34);
    buffer.write('data', 36, 'ascii');
    buffer.writeUInt32LE(dataBytes, 40);
    for (let i = 0; i < frameCount; i++) {
        for (let c = 0; c < channelCount; c++) {
            const sample = i < channels[c].length ? channels[c][i] : 0;
            buffer.writeFloatLE(Number.isFinite(sample) ? sample : 0, 44 + (i * channelCount + c) * 4);
        }
    }
    return buffer;
}

/**
 * Builds the `loudnorm` filter. With a first-pass measurement it runs in linear mode (one gain for
 * the whole programme, so the mix balance is kept); without one it falls back to single-pass dynamic.
 */
export function BuildLoudnormFilter(target: RenderLoudnessTarget, measured: LoudnormMeasurement | null): string {
    const base = `loudnorm=I=${target.IntegratedLufs}:TP=${target.TruePeakDb}:LRA=${target.LoudnessRangeLu}`;
    if (!measured) {
        return base;
    }
    return (
        `${base}:measured_I=${measured.InputI}:measured_TP=${measured.InputTp}:measured_LRA=${measured.InputLra}` +
        `:measured_thresh=${measured.InputThresh}:offset=${measured.TargetOffset}:linear=true`
    );
}

/** First `loudnorm` pass: measures the input's first audio stream. Returns `null` when unmeasurable. */
export async function MeasureLoudnorm(
    ffmpeg: FfmpegRunner,
    inputPath: string,
    target: RenderLoudnessTarget,
    signal?: AbortSignal,
): Promise<LoudnormMeasurement | null> {
    const { Stderr } = await ffmpeg(
        ['-nostats', '-i', inputPath, '-map', '0:a:0', '-af', `${BuildLoudnormFilter(target, null)}:print_format=json`, '-f', 'null', '-'],
        signal,
    );
    return ParseLoudnormJson(Stderr);
}

/**
 * Applies linear pre-gain followed by lookahead peak limiting (`alimiter`) into a float32 WAV so
 * sparse-transient mixes with wide LRA/crest fit within the two-pass `loudnorm` headroom envelope.
 */
export async function ApplyPeakLimitingGain(
    ffmpeg: FfmpegRunner,
    inputPath: string,
    outputPath: string,
    gainDb: number,
    limitDb: number,
    signal?: AbortSignal,
): Promise<void> {
    const limitLinear = Math.min(
        ALIMITER_MAX_LIMIT_LINEAR,
        Math.max(ALIMITER_MIN_LIMIT_LINEAR, DbToLinear(limitDb)),
    );
    await ffmpeg(
        [
            '-y',
            '-v',
            'error',
            '-i',
            inputPath,
            '-map',
            '0:a:0',
            '-af',
            `volume=${gainDb.toFixed(2)}dB,alimiter=limit=${limitLinear.toFixed(4)}:attack=${ALIMITER_ATTACK_MS}:release=${ALIMITER_RELEASE_MS}:level=false`,
            '-ar',
            String(MIX_SAMPLE_RATE),
            '-acodec',
            'pcm_f32le',
            outputPath,
        ],
        signal,
    );
}

/** Parameters for {@link MuxFinalAudio}. */
export interface MuxFinalAudioParams {
    /** MP4 whose video stream is copied. */
    VideoPath: string;
    /** File whose first audio stream is used (the mix WAV, or the video itself). */
    AudioPath: string;
    /** Destination MP4. */
    OutputPath: string;
    /** Optional audio filter (e.g. the `loudnorm` filter). */
    AudioFilter?: string;
}

/**
 * Writes the delivered MP4: video stream copied, audio filtered and encoded as 48 kHz AAC, faststart.
 * `-shortest` lets the video define the end, so a mix padded slightly past it never adds black frames.
 */
export async function MuxFinalAudio(ffmpeg: FfmpegRunner, params: MuxFinalAudioParams, signal?: AbortSignal): Promise<void> {
    const sameInput = params.AudioPath === params.VideoPath;
    const args = ['-y', '-v', 'error', '-i', params.VideoPath];
    if (!sameInput) {
        args.push('-i', params.AudioPath);
    }
    args.push('-map', '0:v:0', '-map', `${sameInput ? 0 : 1}:a:0`, '-c:v', 'copy');
    if (params.AudioFilter) {
        args.push('-af', params.AudioFilter);
    }
    args.push('-ar', String(MIX_SAMPLE_RATE), '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', params.OutputPath);
    await ffmpeg(args, signal);
}

/** Parameters for {@link EncodeStandaloneAudio} (audio-only encoding with zero video/Chromium). */
export interface EncodeStandaloneAudioParams {
    /** Source mixed WAV or audio path. */
    AudioPath: string;
    /** Destination standalone MP3 or WAV file path. */
    OutputPath: string;
    /** Target standalone audio container format (`'mp3'` or `'wav'`). */
    Format: 'mp3' | 'wav';
    /** Optional FFmpeg audio filter graph (for example two-pass `loudnorm`). */
    AudioFilter?: string;
    /** Target MP3 bitrate in kbps when `Format === 'mp3'` (defaults to 192). */
    BitrateKbps?: number;
    /** Output sample rate in Hz (defaults to {@link MIX_SAMPLE_RATE}). */
    SampleRate?: number;
    /** Output channel count (defaults to 2 stereo). */
    Channels?: 1 | 2;
}

/** Default standalone MP3 encoding bitrate in kbps. */
const DEFAULT_STANDALONE_MP3_BITRATE_KBPS = 192; // Broadcast/podcast stereo MP3 bitrate (192 kbps)

/**
 * Encodes a standalone MP3 or WAV audio file directly via FFmpeg without any video input or
 * Chromium process, applying an optional audio filter (such as EBU R128 `loudnorm`).
 */
export async function EncodeStandaloneAudio(
    ffmpeg: FfmpegRunner,
    params: EncodeStandaloneAudioParams,
    signal?: AbortSignal,
): Promise<void> {
    const sampleRate =
        typeof params.SampleRate === 'number' && Number.isFinite(params.SampleRate) && params.SampleRate > 0
            ? Math.trunc(params.SampleRate)
            : MIX_SAMPLE_RATE;
    const channels = params.Channels === 1 ? 1 : 2;
    const args = ['-y', '-v', 'error', '-i', params.AudioPath, '-map', '0:a:0'];
    if (params.AudioFilter) {
        args.push('-af', params.AudioFilter);
    }
    args.push('-ar', String(sampleRate), '-ac', String(channels));
    if (params.Format === 'wav') {
        args.push('-c:a', 'pcm_s16le', params.OutputPath);
    } else {
        const bitrate =
            typeof params.BitrateKbps === 'number' && Number.isFinite(params.BitrateKbps) && params.BitrateKbps >= 64
                ? Math.trunc(params.BitrateKbps)
                : DEFAULT_STANDALONE_MP3_BITRATE_KBPS;
        args.push('-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, params.OutputPath);
    }
    await ffmpeg(args, signal);
}

/** Loudness and peak measurements of a delivered file's first audio stream. */
export interface DeliveredAudioMeasurement {
    Loudness: Ebur128Summary;
    Peaks: AstatsSummary;
}

/** Measures integrated loudness, loudness range, true peak (`ebur128`), and sample peaks (`astats`). */
export async function MeasureDeliveredAudio(ffmpeg: FfmpegRunner, inputPath: string, signal?: AbortSignal): Promise<DeliveredAudioMeasurement> {
    const { Stderr } = await ffmpeg(
        [
            '-nostats',
            '-i',
            inputPath,
            '-map',
            '0:a:0',
            '-af',
            'ebur128=peak=true:framelog=quiet,astats=measure_perchannel=none:measure_overall=Peak_level+Peak_count',
            '-f',
            'null',
            '-',
        ],
        signal,
    );
    return { Loudness: ParseEbur128Summary(Stderr), Peaks: ParseAstatsOverall(Stderr) };
}

/** Runs `silencedetect` over a file's first audio stream and returns the silent intervals. */
export async function DetectSilences(
    ffmpeg: FfmpegRunner,
    inputPath: string,
    thresholdDb: number,
    minSeconds: number,
    endSeconds: number,
    signal?: AbortSignal,
): Promise<Array<{ Start: number; End: number }>> {
    const { Stderr } = await ffmpeg(
        ['-nostats', '-i', inputPath, '-map', '0:a:0', '-af', `silencedetect=noise=${thresholdDb}dB:d=${minSeconds}`, '-f', 'null', '-'],
        signal,
    );
    return ParseSilenceDetect(Stderr, endSeconds);
}
