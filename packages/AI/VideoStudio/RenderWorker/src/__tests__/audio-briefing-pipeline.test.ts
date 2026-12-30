import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_AUDIO_CHECK_THRESHOLDS,
    DEFAULT_DUCKING_SETTINGS,
    DEFAULT_LOUDNESS_TARGET,
    type RenderAudioMixPlan,
} from '@memberjunction/video-studio-core';
import {
    AUDIO_BRIEFING_DEFAULT_LOUDNESS_LUFS,
    AUDIO_BRIEFING_MAX_DURATION_SECONDS,
    AudioBriefingRenderer,
    BuildAudioBriefingWebVtt,
    ComputeWaveformPeaks,
    CreateFfmpegRunner,
    EncodeWavFloat32,
    MIX_SAMPLE_RATE,
    RenderStandaloneAudioBriefing,
    ValidateAudioBriefingDuration,
    type FfmpegRunner,
} from '../index.js';

function resolveBinary(envVar: string, candidates: string[]): string | null {
    const fromEnv = process.env[envVar];
    if (fromEnv && existsSync(fromEnv)) {
        return fromEnv;
    }
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

const FFMPEG_BIN = resolveBinary('FFMPEG_PATH', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
const FFPROBE_BIN = resolveBinary('FFPROBE_PATH', ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe']);
const HAS_REAL_FFMPEG = Boolean(FFMPEG_BIN && FFPROBE_BIN);

function buildSamplePlan(overrides: Partial<RenderAudioMixPlan> = {}): RenderAudioMixPlan {
    return {
        DurationSeconds: 5,
        Seed: 42,
        Narration: [
            {
                Key: 'line-1',
                BeatKey: 'beat-1',
                Src: 'audio/line-1.wav',
                StartSeconds: 0.25,
                DurationSeconds: 2.0,
                Text: 'Welcome to the quarterly executive audio briefing.',
            },
            {
                Key: 'line-2',
                BeatKey: 'beat-2',
                Src: 'audio/line-2.wav',
                StartSeconds: 2.5,
                DurationSeconds: 2.0,
                Text: 'Revenue grew 42% with strong net retention.',
            },
        ],
        Music: {
            Synthesized: { Mood: 'Calm', Bpm: 92 },
            GainDb: -16,
        },
        Sfx: [{ Key: 'chime-end', StartSeconds: 4.5, Synth: 'Chime', GainDb: -8 }],
        MusicEvents: [],
        Ducking: { ...DEFAULT_DUCKING_SETTINGS },
        Loudness: {
            ...DEFAULT_LOUDNESS_TARGET,
            IntegratedLufs: AUDIO_BRIEFING_DEFAULT_LOUDNESS_LUFS,
        },
        Checks: { ...DEFAULT_AUDIO_CHECK_THRESHOLDS },
        ...overrides,
    };
}

describe('AudioBriefingRenderer & RenderStandaloneAudioBriefing (unit)', () => {
    it('enforces the 15-minute (900s) Phase 1 duration guard before touching FFmpeg', async () => {
        const ffmpegSpy = vi.fn<FfmpegRunner>();
        const renderer = new AudioBriefingRenderer();

        expect(() => ValidateAudioBriefingDuration(buildSamplePlan({ DurationSeconds: 900 }))).not.toThrow();
        expect(() => ValidateAudioBriefingDuration(buildSamplePlan({ DurationSeconds: 901 }))).toThrow(/900s/);
        expect(() => ValidateAudioBriefingDuration(buildSamplePlan({ DurationSeconds: 0 }))).toThrow(/positive finite/);

        // Even if DurationSeconds <= 900, an overflowing narration line trips the 900s guard
        const overflowingPlan = buildSamplePlan({
            DurationSeconds: 880,
            Narration: [
                {
                    Key: 'late',
                    Src: 'audio/late.wav',
                    StartSeconds: 890,
                    DurationSeconds: 20,
                    Text: 'Too long',
                },
            ],
        });
        await expect(
            renderer.RenderStandaloneAudioBriefing({
                Ffmpeg: ffmpegSpy,
                RootDir: os.tmpdir(),
                Plan: overflowingPlan,
            }),
        ).rejects.toThrow(/900s/);
        expect(ffmpegSpy).not.toHaveBeenCalled();

        // Caller cannot raise the cap above Phase 1's 900s ceiling
        expect(() =>
            ValidateAudioBriefingDuration(buildSamplePlan({ DurationSeconds: 950 }), 1800),
        ).toThrow(new RegExp(`${AUDIO_BRIEFING_MAX_DURATION_SECONDS}s`));
    });

    it('computes normalized [0..1] stereo waveform peaks and RMS buckets deterministically', () => {
        const frames = MIX_SAMPLE_RATE * 2;
        const left = new Float32Array(frames);
        const right = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
            const amp = i < frames / 2 ? 0.5 : 0.25;
            left[i] = amp * Math.sin((2 * Math.PI * 440 * i) / MIX_SAMPLE_RATE);
            right[i] = left[i];
        }

        const peaks = ComputeWaveformPeaks({ Left: left, Right: right }, 40, MIX_SAMPLE_RATE);
        expect(peaks.Version).toBe(1);
        expect(peaks.BinCount).toBe(40);
        expect(peaks.Peaks).toHaveLength(40);
        expect(peaks.Rms).toHaveLength(40);
        expect(peaks.DurationSeconds).toBeCloseTo(2, 2);
        expect(peaks.Peaks[5]).toBeGreaterThan(0.45);
        expect(peaks.Peaks[30]).toBeLessThan(0.3);
        expect(peaks.Peaks.every((p) => p >= 0 && p <= 1)).toBe(true);
    });

    it('builds WebVTT captions using word timings or per-line fallback spans', () => {
        const vtt = BuildAudioBriefingWebVtt([
            {
                Key: 'l1',
                Src: 'audio/l1.wav',
                StartSeconds: 1.0,
                DurationSeconds: 2.5,
                Text: 'Q4 revenue & margin grew.',
                WordTimings: [
                    { Word: 'Q4', StartSeconds: 1.0, EndSeconds: 1.4 },
                    { Word: 'revenue', StartSeconds: 1.4, EndSeconds: 1.9 },
                    { Word: '&', StartSeconds: 1.9, EndSeconds: 2.1 },
                    { Word: 'margin', StartSeconds: 2.1, EndSeconds: 2.6 },
                    { Word: 'grew.', StartSeconds: 2.6, EndSeconds: 3.1 },
                ],
            },
            {
                Key: 'l2',
                Src: 'audio/l2.wav',
                StartSeconds: 4.0,
                DurationSeconds: 1.5,
                Text: 'Watch <details> next.',
            },
        ]);

        expect(vtt).toContain('WEBVTT');
        expect(vtt).toContain('00:00:01.000 --> 00:00:03.100\nQ4 revenue &amp; margin grew.');
        expect(vtt).toContain('00:00:04.000 --> 00:00:05.500\nWatch &lt;details&gt; next.');
    });

    it('runs decoupled audio-only pipeline with mocked FFmpeg without VideoPath or Chromium', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-audio-briefing-mock-'));
        try {
            const ffmpegCalls: string[][] = [];
            const mockFfmpeg: FfmpegRunner = async (args) => {
                ffmpegCalls.push(args);
                const filterIdx = args.indexOf('-af');
                const filterVal = filterIdx >= 0 ? args[filterIdx + 1] ?? '' : '';
                if (filterVal.includes('print_format=json')) {
                    return {
                        Stdout: Buffer.alloc(0),
                        Stderr: JSON.stringify({
                            input_i: '-20.0',
                            input_tp: '-3.0',
                            input_lra: '6.0',
                            input_thresh: '-30.0',
                            target_offset: '0.2',
                        }),
                    };
                }
                if (filterVal.includes('ebur128')) {
                    return {
                        Stdout: Buffer.alloc(0),
                        Stderr: [
                            'Summary:',
                            '  Integrated loudness:',
                            '    I:         -16.1 LUFS',
                            '    LRA:         6.2 LU',
                            '  True peak:',
                            '    Peak:       -2.1 dBFS',
                            '[Parsed_astats_1] Overall',
                            'Peak level dB: -2.1',
                            'Peak count: 0',
                        ].join('\n'),
                    };
                }
                if (filterVal.includes('silencedetect')) {
                    return { Stdout: Buffer.alloc(0), Stderr: '' };
                }
                if (args.includes('pipe:1')) {
                    // Return tiny valid stereo float32 PCM (100 frames)
                    return { Stdout: Buffer.alloc(100 * 2 * 4), Stderr: '' };
                }
                // Standalone encode output file
                const outPath = args[args.length - 1]!;
                await fs.writeFile(outPath, Buffer.from('FAKE-MP3-AUDIO-BYTES'));
                return { Stdout: Buffer.alloc(0), Stderr: '' };
            };

            const plan = buildSamplePlan({ Narration: [] });
            const result = await RenderStandaloneAudioBriefing({
                Ffmpeg: mockFfmpeg,
                RootDir: tmpDir,
                Plan: plan,
                OutputFormat: 'mp3',
                PeakBinCount: 32,
            });

            expect(result.UsedChromium).toBe(false);
            expect(result.Format).toBe('mp3');
            expect(result.MimeType).toBe('audio/mpeg');
            expect(result.AudioBytes.toString()).toBe('FAKE-MP3-AUDIO-BYTES');
            expect(result.WaveformPeaks?.BinCount).toBe(32);
            expect(result.CaptionsVtt).toBe('WEBVTT\n');
            expect(result.Report.Mixed).toBe(true);
            expect(result.Report.Normalized).toBe(true);
            expect(result.Report.Measurements.IntegratedLufs).toBeCloseTo(-16.1, 1);

            // Confirm zero video stream flags (-c:v / 0:v:0) were ever passed to FFmpeg
            const encodeCall = ffmpegCalls.find((c) => c.includes('libmp3lame'));
            expect(encodeCall).toBeDefined();
            expect(encodeCall).not.toContain('-c:v');
            expect(encodeCall).not.toContain('0:v:0');
        } finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('extends mix allocation when narration exceeds Plan.DurationSeconds so late speech is not truncated (F-8)', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-audio-briefing-overflow-'));
        try {
            await fs.mkdir(path.join(tmpDir, 'audio'), { recursive: true });
            const lineFrames = MIX_SAMPLE_RATE * 2;
            const tone = new Float32Array(lineFrames);
            for (let i = 0; i < lineFrames; i++) {
                tone[i] = 0.4 * Math.sin((2 * Math.PI * 330 * i) / MIX_SAMPLE_RATE);
            }
            const wavBuf = EncodeWavFloat32([tone], lineFrames);
            await fs.writeFile(path.join(tmpDir, 'audio/late-line.wav'), wavBuf);

            const mockFfmpeg: FfmpegRunner = async (args) => {
                const filterIdx = args.indexOf('-af');
                const filterVal = filterIdx >= 0 ? args[filterIdx + 1] ?? '' : '';
                if (filterVal.includes('print_format=json')) {
                    return {
                        Stdout: Buffer.alloc(0),
                        Stderr: JSON.stringify({
                            input_i: '-18.0',
                            input_tp: '-2.0',
                            input_lra: '5.0',
                            input_thresh: '-28.0',
                            target_offset: '0.0',
                        }),
                    };
                }
                if (filterVal.includes('ebur128')) {
                    return {
                        Stdout: Buffer.alloc(0),
                        Stderr: [
                            'Summary:',
                            '  Integrated loudness:',
                            '    I:         -16.0 LUFS',
                            '    LRA:         5.0 LU',
                            '  True peak:',
                            '    Peak:       -2.0 dBFS',
                            '[Parsed_astats_1] Overall',
                            'Peak level dB: -2.0',
                            'Peak count: 0',
                        ].join('\n'),
                    };
                }
                if (filterVal.includes('silencedetect')) {
                    return { Stdout: Buffer.alloc(0), Stderr: '' };
                }
                if (args.includes('pipe:1')) {
                    const inputIdx = args.indexOf('-i');
                    const inputFile = inputIdx >= 0 ? args[inputIdx + 1] ?? '' : '';
                    if (inputFile.endsWith('late-line.wav')) {
                        // Return raw mono float32 PCM for the 2s narration clip
                        return { Stdout: Buffer.from(tone.buffer, tone.byteOffset, tone.byteLength), Stderr: '' };
                    }
                    // Force delivered decode fallback to mixed stereo so we inspect the mixed stereo length & energy directly
                    throw new Error('decode-fallback-to-mixed');
                }
                const outPath = args[args.length - 1]!;
                await fs.writeFile(outPath, Buffer.from('FAKE-WAV'));
                return { Stdout: Buffer.alloc(0), Stderr: '' };
            };

            // Plan says DurationSeconds=4, but narration spans 4.0s..6.0s
            const plan = buildSamplePlan({
                DurationSeconds: 4,
                Music: undefined,
                Sfx: [],
                Narration: [
                    {
                        Key: 'late-line',
                        BeatKey: 'beat-2',
                        Src: 'audio/late-line.wav',
                        StartSeconds: 4.0,
                        DurationSeconds: 2.0,
                        Text: 'Late speech must not be truncated.',
                    },
                ],
            });

            const res = await RenderStandaloneAudioBriefing({
                Ffmpeg: mockFfmpeg,
                RootDir: tmpDir,
                Plan: plan,
                OutputFormat: 'wav',
                PeakBinCount: 6,
            });

            expect(res.DurationSeconds).toBeCloseTo(6, 2);
            expect(res.WaveformPeaks?.DurationSeconds).toBeCloseTo(6, 2);
            // Bins 0..3 cover 0..4s (silent), bins 4..5 cover 4..6s (active speech!)
            expect(res.WaveformPeaks!.Peaks[4]).toBeGreaterThan(0.3);
            expect(res.WaveformPeaks!.Peaks[5]).toBeGreaterThan(0.3);
        } finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
        }
    });
});

describe.skipIf(!HAS_REAL_FFMPEG)('RenderStandaloneAudioBriefing (real FFmpeg, zero Chromium)', () => {
    let workRoot = '';

    beforeAll(async () => {
        workRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-audio-briefing-real-'));
        await fs.mkdir(path.join(workRoot, 'audio'), { recursive: true });
        const frames = MIX_SAMPLE_RATE * 2;
        const speech1 = new Float32Array(frames);
        const speech2 = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
            const t = i / MIX_SAMPLE_RATE;
            speech1[i] = 0.25 * Math.sin(2 * Math.PI * 220 * t) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 3.5 * t));
            speech2[i] = 0.25 * Math.sin(2 * Math.PI * 260 * t) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 4.0 * t));
        }
        await fs.writeFile(path.join(workRoot, 'audio/line-1.wav'), EncodeWavFloat32([speech1], frames));
        await fs.writeFile(path.join(workRoot, 'audio/line-2.wav'), EncodeWavFloat32([speech2], frames));
    });

    afterAll(async () => {
        if (workRoot) {
            await fs.rm(workRoot, { recursive: true, force: true });
        }
    });

    it('renders normalized MP3 + WAV + peaks.json + captions.vtt with zero video streams and zero Chromium', async () => {
        const ffmpeg = CreateFfmpegRunner(FFMPEG_BIN!);
        const plan = buildSamplePlan();

        const mp3Res = await RenderStandaloneAudioBriefing({
            Ffmpeg: ffmpeg,
            RootDir: workRoot,
            WorkDir: path.join(workRoot, 'out-mp3'),
            Plan: plan,
            OutputFormat: 'mp3',
            PeakBinCount: 64,
        });

        expect(mp3Res.UsedChromium).toBe(false);
        expect(mp3Res.Format).toBe('mp3');
        expect(mp3Res.SizeBytes).toBeGreaterThan(5000);
        expect(mp3Res.WaveformPeaks?.BinCount).toBe(64);
        expect(mp3Res.WaveformPeaks?.Peaks.some((p) => p > 0.1)).toBe(true);
        expect(mp3Res.CaptionsVtt).toContain('Welcome to the quarterly executive audio briefing.');
        expect(mp3Res.Report.Normalized).toBe(true);
        expect(Math.abs((mp3Res.Report.Measurements.IntegratedLufs ?? 0) - -16)).toBeLessThanOrEqual(1.5);

        // Verify via ffprobe that the output contains 1 audio stream and 0 video streams
        const streams = execFileSync(FFPROBE_BIN!, [
            '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', mp3Res.OutputPath,
        ]).toString().trim().split('\n');
        expect(streams).toEqual(['audio']);

        const wavRes = await RenderStandaloneAudioBriefing({
            Ffmpeg: ffmpeg,
            RootDir: workRoot,
            WorkDir: path.join(workRoot, 'out-wav'),
            Plan: plan,
            OutputFormat: 'wav',
            PeakBinCount: 32,
        });
        expect(wavRes.UsedChromium).toBe(false);
        expect(wavRes.Format).toBe('wav');
        expect(wavRes.MimeType).toBe('audio/wav');
        expect(wavRes.AudioBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(Math.abs((wavRes.Report.Measurements.IntegratedLufs ?? 0) - -16)).toBeLessThanOrEqual(1.5);

        // F-8 real FFmpeg check: narration extends past Plan.DurationSeconds (3s nominal, line ends at 5s)
        const overflowPlan = buildSamplePlan({
            DurationSeconds: 3,
            Music: undefined,
            Sfx: [],
            Narration: [
                {
                    Key: 'line-2',
                    BeatKey: 'beat-2',
                    Src: 'audio/line-2.wav',
                    StartSeconds: 3.0,
                    DurationSeconds: 2.0,
                    Text: 'Delivered audio extends cleanly past Plan.DurationSeconds.',
                },
            ],
        });
        const overflowRes = await RenderStandaloneAudioBriefing({
            Ffmpeg: ffmpeg,
            RootDir: workRoot,
            WorkDir: path.join(workRoot, 'out-overflow-wav'),
            Plan: overflowPlan,
            OutputFormat: 'wav',
            PeakBinCount: 10,
        });
        const probedDuration = Number(
            execFileSync(FFPROBE_BIN!, [
                '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', overflowRes.OutputPath,
            ])
                .toString()
                .trim(),
        );
        expect(probedDuration).toBeGreaterThanOrEqual(4.95);
        expect(overflowRes.DurationSeconds).toBeCloseTo(probedDuration, 1);
        // Late bins (3..5s = bins 6..9) carry non-silent speech energy
        expect(overflowRes.WaveformPeaks!.Peaks.slice(6).some((p) => p > 0.1)).toBe(true);
    }, 60_000);
});
