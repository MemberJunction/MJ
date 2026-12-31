import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { IRemoteOperationProvider, RemoteOpInvokeOptions, RemoteOpResult } from '@memberjunction/core';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import { BytesToBase64 } from '@memberjunction/global';
import {
    GraphQLNotetakerTransport,
    NotetakerTransportError,
} from '../lib/notetaker/graphql-notetaker-transport';
import {
    BuildScratchpadAnchorDisplays,
    ComputeSha256Hex,
    ExtractScratchpadLineAtOffset,
    FormatNotetakerDurationMs,
    FormatNotetakerTimestampMs,
    NOTETAKER_REMOTE_OP_KEYS,
    ResolveNotetakerStatusBadgeVariant,
} from '../lib/notetaker/notetaker-types';

function makeShardBytes(shardIndex = 0): Uint8Array {
    return EncodeRecordingShard({
        ShardIndex: shardIndex,
        StartSample: shardIndex * 960,
        SampleCount: 960,
        PacketCount: 1,
        Packets: [new Uint8Array([0x48, 0x10, 0x20, 0x30])],
    });
}

function sha256Hex(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

describe('GraphQLNotetakerTransport', () => {
    it('routes all 6 Notetaker.* remote operations with expected wire shapes', async () => {
        const calls: Array<{ Key: string; Input: unknown }> = [];
        const shardBytes = makeShardBytes(2);
        const expectedSha = sha256Hex(shardBytes);

        const mockProvider: IRemoteOperationProvider = {
            async RouteOperation<TInput = unknown, TOutput = unknown>(
                operationKey: string,
                input: TInput,
                _options?: RemoteOpInvokeOptions,
            ): Promise<RemoteOpResult<TOutput>> {
                calls.push({ Key: operationKey, Input: input });
                switch (operationKey) {
                    case NOTETAKER_REMOTE_OP_KEYS.START_SESSION:
                        return {
                            Success: true,
                            Output: {
                                SessionID: '11111111-1111-1111-1111-111111111111',
                                OwnerUserID: '22222222-2222-2222-2222-222222222222',
                                Status: 'Recording',
                                DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                                DisclosurePostedAt: '2026-12-08T10:00:00.000Z',
                                StartedAt: '2026-12-08T10:00:01.000Z',
                                AudioRetentionPolicy: 'Delete After Transcription',
                                VisibilityScope: 'Private',
                            } as TOutput,
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.INGEST_SHARD:
                        return {
                            Success: true,
                            Output: {
                                ShardID: '33333333-3333-3333-3333-333333333333',
                                ShardIndex: 2,
                                Sha256: expectedSha,
                                Deduplicated: false,
                            } as TOutput,
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.APPEND_SCRATCHPAD_ANCHOR:
                        return {
                            Success: true,
                            Output: {
                                anchorId: 'anchor-1',
                                charOffset: 0,
                                timestampMs: 12_500,
                            } as TOutput,
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.FINALIZE_AND_TRANSCRIBE:
                        return {
                            Success: true,
                            Output: {
                                SessionID: '11111111-1111-1111-1111-111111111111',
                                TranscriptID: '44444444-4444-4444-4444-444444444444',
                                TranscriptionRunID: '55555555-5555-5555-5555-555555555555',
                                SegmentCount: 8,
                                WordCount: 142,
                                DurationMs: 45_000,
                                DiarizationMethod: 'DualTrack',
                                ShardsPurgedCount: 6,
                                AudioFileID: null,
                            } as TOutput,
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.GENERATE_ENHANCED_NOTES:
                        return {
                            Success: true,
                            Output: {
                                NoteID: '66666666-6666-6666-6666-666666666666',
                                VersionNumber: 1,
                                MarkdownBody: '# Meeting Summary\n- Agreed on Q3 launch.',
                                Citations: [],
                                AIPromptRunID: null,
                                ScratchpadPreserved: true,
                                TranscriptTruncated: false,
                            } as TOutput,
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.PUBLISH_NOTE_TO_ARTIFACT:
                        return {
                            Success: true,
                            Output: {
                                NoteID: '66666666-6666-6666-6666-666666666666',
                                ArtifactID: '77777777-7777-7777-7777-777777777777',
                                DelegateEntityID: '88888888-8888-8888-8888-888888888888',
                                DelegateRecordID: '11111111-1111-1111-1111-111111111111',
                            } as TOutput,
                        };
                    default:
                        return { Success: false, ResultCode: 'UNKNOWN_OP', ErrorMessage: 'Unknown' };
                }
            },
        };

        const onShardUploaded = vi.fn();
        const onAnchorAppended = vi.fn();
        const transport = new GraphQLNotetakerTransport(mockProvider, {
            OnShardUploaded: onShardUploaded,
            OnAnchorAppended: onAnchorAppended,
        });

        // 1. StartSession
        const started = await transport.StartServerSession({
            Title: 'Design Review',
            NotetakerTypeCode: 'Standard',
            TemplateId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            DisclosureMethod: 'Spoken Notice Confirmed By Owner',
            DisclosureNoticeText: 'Participants notified verbally.',
            DisclosurePostedAtIso: '2026-12-08T10:00:00.000Z',
        });
        expect(started.SessionId).toBe('11111111-1111-1111-1111-111111111111');
        expect(calls[0]).toEqual({
            Key: 'Notetaker.StartSession',
            Input: expect.objectContaining({
                Title: 'Design Review',
                CaptureSurface: 'Web',
                BotJoin: false,
                TemplateID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            }),
        });

        // 2. IngestShard
        await transport.UploadShard({
            SessionId: started.SessionId,
            AudioChannel: 'Mic',
            ShardIndex: 2,
            ShardBytes: shardBytes,
            RecordedAtIso: '2026-12-08T10:00:05.000Z',
        });
        expect(calls[1]).toEqual({
            Key: 'Notetaker.IngestShard',
            Input: {
                SessionID: started.SessionId,
                AudioChannel: 'Mic',
                ShardDataBase64: BytesToBase64(shardBytes),
                RecordedAt: '2026-12-08T10:00:05.000Z',
            },
        });
        expect(onShardUploaded).toHaveBeenCalledWith(expect.objectContaining({ Sha256: expectedSha }));

        // 3. AppendScratchpadAnchor
        await transport.AppendScratchpadAnchor({
            SessionId: started.SessionId,
            NoteLine: 'Ship on Friday',
            RecordingOffsetMs: 12_500.7,
        });
        expect(calls[2]).toEqual({
            Key: 'Notetaker.AppendScratchpadAnchor',
            Input: {
                SessionID: started.SessionId,
                NoteLine: 'Ship on Friday',
                RecordingOffsetMs: 12_500,
            },
        });
        expect(onAnchorAppended).toHaveBeenCalledWith(
            expect.objectContaining({ anchorId: 'anchor-1', timestampMs: 12_500 }),
            'Ship on Friday',
        );

        // 4. FinalizeAndTranscribe
        const finalized = await transport.FinalizeAndTranscribe(started.SessionId);
        expect(finalized.SegmentCount).toBe(8);
        expect(finalized.DiarizationMethod).toBe('DualTrack');

        // 5. GenerateEnhancedNotes
        const enhanced = await transport.GenerateEnhancedNotes({
            SessionID: started.SessionId,
            TemplateID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            Kind: 'Enhanced',
            Title: 'Design Review',
        });
        expect(enhanced.NoteID).toBe('66666666-6666-6666-6666-666666666666');
        expect(enhanced.ScratchpadPreserved).toBe(true);

        // 6. PublishNoteToArtifact
        const published = await transport.PublishNoteToArtifact(enhanced.NoteID);
        expect(published.ArtifactID).toBe('77777777-7777-7777-7777-777777777777');
        expect(calls.map((c) => c.Key)).toEqual([
            'Notetaker.StartSession',
            'Notetaker.IngestShard',
            'Notetaker.AppendScratchpadAnchor',
            'Notetaker.FinalizeAndTranscribe',
            'Notetaker.GenerateEnhancedNotes',
            'Notetaker.PublishNoteToArtifact',
        ]);
    });

    it('rejects with SHARD_HASH_MISMATCH when server SHA-256 disagrees with local digest', async () => {
        const shardBytes = makeShardBytes(0);
        const provider: IRemoteOperationProvider = {
            async RouteOperation<TInput = unknown, TOutput = unknown>(): Promise<RemoteOpResult<TOutput>> {
                return {
                    Success: true,
                    Output: {
                        ShardID: '33333333-3333-3333-3333-333333333333',
                        ShardIndex: 0,
                        Sha256: '0000000000000000000000000000000000000000000000000000000000000000',
                        Deduplicated: false,
                    } as TOutput,
                };
            },
        };

        const transport = new GraphQLNotetakerTransport(provider);
        await expect(
            transport.UploadShard({
                SessionId: '11111111-1111-1111-1111-111111111111',
                AudioChannel: 'Mic',
                ShardIndex: 0,
                ShardBytes: shardBytes,
                RecordedAtIso: '2026-12-08T10:00:05.000Z',
            }),
        ).rejects.toMatchObject({
            name: 'NotetakerTransportError',
            Code: 'SHARD_HASH_MISMATCH',
            OperationKey: 'Notetaker.IngestShard',
        });
    });

    it('surfaces NotetakerTransportError on remote failure or unsupported provider', async () => {
        const failingProvider: IRemoteOperationProvider = {
            async RouteOperation<TInput = unknown, TOutput = unknown>(): Promise<RemoteOpResult<TOutput>> {
                return {
                    Success: false,
                    ResultCode: 'DISCLOSURE_REQUIRED',
                    ErrorMessage: 'Disclosure notice is required.',
                };
            },
        };
        const transport = new GraphQLNotetakerTransport(failingProvider);
        await expect(transport.FinalizeAndTranscribe('11111111-1111-1111-1111-111111111111')).rejects.toThrow(
            NotetakerTransportError,
        );

        const nonRemoteProvider = {} as IRemoteOperationProvider;
        const unsupportedTransport = new GraphQLNotetakerTransport(nonRemoteProvider);
        await expect(
            unsupportedTransport.PublishNoteToArtifact('66666666-6666-6666-6666-666666666666'),
        ).rejects.toMatchObject({
            Code: 'PROVIDER_UNSUPPORTED',
        });
    });
});

describe('Notetaker pure formatting and crypto helpers', () => {
    it('computes SHA-256 hex matching Node crypto', async () => {
        const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const hex = await ComputeSha256Hex(payload);
        expect(hex).toBe(sha256Hex(payload));
    });

    it('formats timestamps, durations, status variants, and scratchpad anchors', () => {
        expect(FormatNotetakerTimestampMs(0)).toBe('00:00');
        expect(FormatNotetakerTimestampMs(65_000)).toBe('01:05');
        expect(FormatNotetakerTimestampMs(3_661_000)).toBe('01:01:01');
        expect(FormatNotetakerTimestampMs(-10)).toBe('00:00');

        expect(FormatNotetakerDurationMs(null)).toBe('—');
        expect(FormatNotetakerDurationMs(12_000)).toBe('12s');
        expect(FormatNotetakerDurationMs(125_000)).toBe('2m 05s');
        expect(FormatNotetakerDurationMs(3_720_000)).toBe('1h 2m');

        expect(ResolveNotetakerStatusBadgeVariant('Completed')).toBe('success');
        expect(ResolveNotetakerStatusBadgeVariant('Recording')).toBe('error');
        expect(ResolveNotetakerStatusBadgeVariant('Transcribing')).toBe('info');
        expect(ResolveNotetakerStatusBadgeVariant('Paused')).toBe('warning');
        expect(ResolveNotetakerStatusBadgeVariant('Cancelled')).toBe('neutral');

        const md = 'Intro line\nKey decision made\nFollow up next week';
        expect(ExtractScratchpadLineAtOffset(md, 11)).toBe('Key decision made');
        const displays = BuildScratchpadAnchorDisplays(md, [
            { anchorId: 'b', charOffset: 29, timestampMs: 90_000 },
            { anchorId: 'a', charOffset: 11, timestampMs: 15_000, transcriptSegmentId: 'seg-1' },
        ]);
        expect(displays).toEqual([
            {
                AnchorID: 'a',
                TimestampMs: 15_000,
                TimestampLabel: '00:15',
                NoteLine: 'Key decision made',
                TranscriptSegmentID: 'seg-1',
            },
            {
                AnchorID: 'b',
                TimestampMs: 90_000,
                TimestampLabel: '01:30',
                NoteLine: 'Follow up next week',
                TranscriptSegmentID: null,
            },
        ]);
    });
});
