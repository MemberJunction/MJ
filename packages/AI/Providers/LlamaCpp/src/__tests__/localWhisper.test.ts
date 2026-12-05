import { describe, it, expect, vi } from 'vitest';
import { SpeechToTextParams } from '@memberjunction/ai';
import { BenchmarkLocalWhisper, LocalWhisperSpeechToText } from '../models/local-whisper';

describe('LocalWhisperSpeechToText', () => {
    it('parses whisper.cpp transcription items with tinydiarize [SPEAKER_TURN] markers', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(init.method).toBe('POST');
            return new Response(
                JSON.stringify({
                    transcription: [
                        { offsets: { from: 0, to: 1800 }, text: 'Welcome everyone to the review. [SPEAKER_TURN]' },
                        { offsets: { from: 1900, to: 4200 }, text: 'Thanks for hosting today.' },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        });

        const driver = new LocalWhisperSpeechToText('local', {
            EndpointUrl: 'http://127.0.0.1:8080/inference',
            FetchFn: fetchMock,
        });

        const params = new SpeechToTextParams();
        params.audioData = Buffer.from('RIFF....WAVE');
        params.Diarize = true;
        params.SpeakerCountHint = 2;

        const res = await driver.SpeechToText(params);
        expect(res.success).toBe(true);
        expect(res.DiarizationMethod).toBe('LocalDiarization');
        expect(res.Segments).toHaveLength(2);
        expect(res.Segments?.[0]).toMatchObject({
            StartMs: 0,
            EndMs: 1800,
            SpeakerKey: 'SPEAKER_00',
            Text: 'Welcome everyone to the review.',
        });
        expect(res.Segments?.[1]).toMatchObject({
            StartMs: 1900,
            EndMs: 4200,
            SpeakerKey: 'SPEAKER_01',
            Text: 'Thanks for hosting today.',
        });
        expect(res.usage?.unitKind).toBe('Seconds');
        expect(res.usage?.inputUnits).toBe(4.2);
    });

    it('parses OpenAI-compatible verbose_json segments with explicit speakers and words', async () => {
        const fetchMock = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    text: 'Ship the build.',
                    duration: 2.5,
                    segments: [
                        {
                            start: 0.2,
                            end: 2.4,
                            speaker: 'SPEAKER_A',
                            text: 'Ship the build.',
                            words: [
                                { word: 'Ship', start: 0.2, end: 0.6, probability: 0.99 },
                                { word: 'build.', start: 1.5, end: 2.4, probability: 0.95 },
                            ],
                        },
                    ],
                }),
                { status: 200 }
            )
        );

        const driver = new LocalWhisperSpeechToText('local', { FetchFn: fetchMock });
        const params = new SpeechToTextParams();
        params.audioData = Buffer.from('RIFF....WAVE');
        params.Diarize = true;

        const res = await driver.SpeechToText(params);
        expect(res.success).toBe(true);
        expect(res.Segments?.[0].SpeakerKey).toBe('SPEAKER_A');
        expect(res.Segments?.[0].Words).toHaveLength(2);
        expect(res.usage?.unitKind).toBe('Seconds');
        expect(res.usage?.inputUnits).toBe(2.5);
    });

    it('BenchmarkLocalWhisper runs a synthetic WAV and computes positive RTF', async () => {
        const fetchMock = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    text: 'Synthetic benchmark clip.',
                    duration: 2.0,
                    segments: [{ start: 0, end: 2.0, speaker: 'SPEAKER_00', text: 'Synthetic benchmark clip.' }],
                }),
                { status: 200 }
            )
        );
        const driver = new LocalWhisperSpeechToText('local', { FetchFn: fetchMock });
        const bench = await BenchmarkLocalWhisper(driver, { DurationMs: 2_000, Diarize: true });
        expect(bench.Success).toBe(true);
        expect(bench.AudioDurationMs).toBe(2_000);
        expect(bench.SegmentCount).toBe(1);
        expect(bench.RealTimeFactor).toBeGreaterThan(0);
    });
});
