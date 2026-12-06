import { describe, it, expect, vi } from 'vitest';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import {
    BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS,
    NotetakerBrowserCaptureSession,
    type IBrowserNotetakerMediaHost,
    type IBrowserNotetakerTransport,
} from '../session/NotetakerBrowserCaptureSession';

describe('NotetakerBrowserCaptureSession (Wave 7 §8 MJExplorer fallback)', () => {
    it('enumerates all 10 server-managed fields and rejects every one of them in client patches', () => {
        expect(BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS).toHaveLength(10);
        for (const field of BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS) {
            expect(NotetakerBrowserCaptureSession.FindForbiddenClientMutationField({ [field]: 'forged' })).toBe(field);
        }
        expect(NotetakerBrowserCaptureSession.FindForbiddenClientMutationField({ Title: 'Allowed', ScratchpadMarkdown: '- hi' })).toBeNull();
    });

    it('enforces mandatory disclosure, refuses bot-join, streams validated MJOPUS1 shards, and timestamps scratchpad anchors', async () => {
        let nowMs = Date.parse('2026-12-05T16:00:00.000Z');
        let emitShard: ((track: 'Mic' | 'System' | 'Mixed', bytes: Uint8Array, recordedAt: Date) => Promise<void> | void) | null = null;

        const mediaHost: IBrowserNotetakerMediaHost = {
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: true })),
            Start: vi.fn(async (cb) => {
                emitShard = cb;
            }),
            Pause: vi.fn(async () => {}),
            Resume: vi.fn(async () => {}),
            Stop: vi.fn(async () => {
                emitShard = null;
            }),
        };

        const transport: IBrowserNotetakerTransport = {
            StartServerSession: vi.fn(async (input) => ({
                SessionId: 'web-sess-1',
                DisclosurePostedAtIso: input.DisclosurePostedAtIso,
            })),
            UploadShard: vi.fn(async () => {}),
            AppendScratchpadAnchor: vi.fn(async () => {}),
        };

        const session = new NotetakerBrowserCaptureSession({
            MediaHost: mediaHost,
            Transport: transport,
            Now: () => new Date(nowMs),
        });

        await expect(
            session.Start({
                Title: 'Fallback Call',
                BotJoin: true,
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording.',
                DisclosurePostedAt: new Date(nowMs),
            })
        ).rejects.toThrow(/Bot-join/);

        await expect(
            session.Start({
                Title: 'Fallback Call',
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: '   ',
                DisclosurePostedAt: new Date(nowMs),
            })
        ).rejects.toThrow(/Mandatory disclosure/);

        const started = await session.Start({
            Title: 'Fallback Call',
            CaptureMic: true,
            CaptureTabAudio: true,
            DisclosureMethod: 'Posted To Meeting',
            DisclosureNoticeText: 'Capturing private meeting notes.',
            DisclosurePostedAt: new Date(nowMs),
        });
        expect(started.SessionId).toBe('web-sess-1');

        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([7, 8, 9])],
        });
        nowMs += 12_000;
        await emitShard!('Mic', shardBytes, new Date(nowMs));
        expect(session.UploadedShards).toBe(1);

        await session.AddScratchpadAnchor('- Follow up on Q1 budget');
        expect(transport.AppendScratchpadAnchor).toHaveBeenCalledWith({
            SessionId: 'web-sess-1',
            NoteLine: '- Follow up on Q1 budget',
            RecordingOffsetMs: 12_000,
        });

        await session.Stop();
        expect(session.State).toBe('stopped');
    });
});
