import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MEETING_PROVIDER_IDS, type MJMeetingProviderEntity } from '@memberjunction/core-entities';
import {
    ClearZoomTranscriptTokenCache,
    ZoomTranscriptSource,
    type IMeetingCredentialResolver,
    type ITranscriptPersistenceStore,
    type ResolvedMeetingCredential,
} from '../index.js';

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email } as UserInfo;
}

function makeZoomProvider(): MJMeetingProviderEntity {
    return {
        ID: MEETING_PROVIDER_IDS.ZOOM,
        Code: 'Zoom',
        Name: 'Zoom',
        ConnectedAccountProvider: 'Zoom',
        TranscriptDriverClass: 'ZoomTranscriptSource',
        IsActive: true,
    } as MJMeetingProviderEntity;
}

describe('ZoomTranscriptSource polling after media completes before transcript', () => {
    const caller = makeUser('USER-100', 'alice@corp.example');

    beforeEach(() => {
        vi.restoreAllMocks();
        ClearZoomTranscriptTokenCache();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('re-queries Zoom recordings in FindTranscript when media completed before VTT transcript', async () => {
        const provider = makeZoomProvider();
        const credential: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: provider,
            UserAccessToken: 'zoom-user-token-abc',
        };
        const credResolver: IMeetingCredentialResolver = {
            ResolveForProvider: vi.fn().mockResolvedValue(credential),
        };
        const persistenceStore: ITranscriptPersistenceStore = {
            FindExistingByExternalKey: vi.fn().mockResolvedValue(null),
            PersistTranscript: vi.fn().mockResolvedValue({
                TranscriptID: 'TR-100',
                TranscriptionRunID: 'RUN-100',
                SegmentCount: 1,
                WordCount: 4,
                DurationMs: 5000,
            }),
        };

        let recordingsPollCount = 0;
        const vttPayload = [
            'WEBVTT',
            '',
            '1',
            '00:00:00.000 --> 00:00:05.000',
            'Alice: Hello from Zoom.',
        ].join('\n');

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('/recordings')) {
                recordingsPollCount += 1;
                if (recordingsPollCount <= 2) {
                    // Poll 1 (ResolveMeetingInstance) & Poll 2 (first FindTranscript):
                    // MP4 media is completed, but transcript is still processing
                    return new Response(
                        JSON.stringify({
                            id: 88811122233,
                            uuid: 'zoom-occ-uuid-delayed-vtt',
                            topic: 'Weekly Sync',
                            duration: 30,
                            host_email: 'alice@corp.example',
                            recording_files: [
                                {
                                    id: 'rec-mp4-1',
                                    file_type: 'MP4',
                                    recording_type: 'shared_screen_with_speaker_view',
                                    status: 'completed',
                                    download_url: 'https://us02web.zoom.us/rec/download/mp4-1',
                                },
                                {
                                    id: 'rec-vtt-1',
                                    file_type: 'TRANSCRIPT',
                                    recording_type: 'audio_transcript',
                                    status: 'processing',
                                },
                            ],
                        }),
                        { status: 200 }
                    );
                }
                // Poll 3 (second FindTranscript retry): VTT transcript is now completed
                return new Response(
                    JSON.stringify({
                        id: 88811122233,
                        uuid: 'zoom-occ-uuid-delayed-vtt',
                        topic: 'Weekly Sync',
                        duration: 30,
                        host_email: 'alice@corp.example',
                        recording_files: [
                            {
                                id: 'rec-mp4-1',
                                file_type: 'MP4',
                                recording_type: 'shared_screen_with_speaker_view',
                                status: 'completed',
                                download_url: 'https://us02web.zoom.us/rec/download/mp4-1',
                            },
                            {
                                id: 'rec-vtt-1',
                                file_type: 'TRANSCRIPT',
                                recording_type: 'audio_transcript',
                                status: 'completed',
                                download_url: 'https://us02web.zoom.us/rec/download/vtt-1',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://us02web.zoom.us/rec/download/vtt-1') {
                return new Response(vttPayload, { status: 200, headers: { 'content-type': 'text/vtt' } });
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const source = new ZoomTranscriptSource();
        const result = await source.RetrieveAndPersist(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122233', Title: 'Weekly Sync' },
            provider,
            caller,
            {
                CredentialResolver: credResolver,
                PersistenceStore: persistenceStore,
                Retry: {
                    MaxAttempts: 4,
                    InitialDelayMs: 0,
                    MaxDelayMs: 0,
                    Sleep: async () => {},
                },
            }
        );

        expect(result.Status).toBe('Ready');
        expect(result.TranscriptID).toBe('TR-100');
        expect(recordingsPollCount).toBe(3);
    });
});
