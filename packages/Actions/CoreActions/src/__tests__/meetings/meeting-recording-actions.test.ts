import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import * as meetingProviders from '@memberjunction/meeting-providers';
import { StorageAccountAccessDeniedError } from '@memberjunction/storage';
import {
    GetMeetingTranscriptAction,
    SyncMeetingRecordingsAction,
} from '../../custom/meetings';

function makeRunParams(entries: Record<string, unknown>, user?: UserInfo): RunActionParams {
    const params: ActionParam[] = Object.entries(entries).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: {} as MJActionEntity,
        ContextUser: user ?? ({ ID: 'USER-1', Email: 'alice@corp.example', Name: 'Alice' } as UserInfo),
        Filters: [],
        Params: params,
    };
}

describe('CoreActions meeting recording thin wrappers', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('GetMeetingTranscriptAction preserves backward compatibility when DownloadRecordings is omitted or none', async () => {
        const retrieveSpy = vi.spyOn(meetingProviders, 'RetrieveMeetingTranscript').mockResolvedValue({
            Status: 'Ready',
            TranscriptID: 'TR-1',
            TranscriptionRunID: 'RUN-1',
            MeetingProviderID: 'PROV-1',
            ExternalTranscriptKey: 'zoom:123',
            CredentialMode: 'UserOAuth',
            Deduplicated: false,
            SegmentCount: 4,
            WordCount: 42,
            DurationMs: 60000,
            Speakers: ['Alice'],
            PlainText: 'Alice: Hello world',
            Attempts: 1,
            Message: 'Retrieved transcript.',
        });
        const syncSpy = vi.spyOn(meetingProviders, 'SyncMeetingRecordings');

        const action = new GetMeetingTranscriptAction();
        const result = await action.InternalRunAction(
            makeRunParams({ JoinUrl: 'https://us02web.zoom.us/j/88811122233' })
        );

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(retrieveSpy).toHaveBeenCalledTimes(1);
        expect(syncSpy).not.toHaveBeenCalled();
        expect(result.Params?.find((p) => p.Name === 'SyncedRecordings')).toBeUndefined();
    });

    it('GetMeetingTranscriptAction opts into recording sync when DownloadRecordings is audio/video/both', async () => {
        vi.spyOn(meetingProviders, 'RetrieveMeetingTranscript').mockResolvedValue({
            Status: 'Ready',
            TranscriptID: 'TR-2',
            TranscriptionRunID: 'RUN-2',
            MeetingProviderID: 'PROV-1',
            ExternalTranscriptKey: 'zoom:456',
            CredentialMode: 'OrgCredential',
            Deduplicated: false,
            SegmentCount: 2,
            WordCount: 15,
            DurationMs: 30000,
            Speakers: ['Alice'],
            PlainText: 'Alice: Sync recordings too',
            Attempts: 1,
            Message: 'Transcript ready.',
        });
        const syncSpy = vi.spyOn(meetingProviders, 'SyncMeetingRecordings').mockResolvedValue({
            Status: 'Synced',
            MeetingProviderID: 'PROV-1',
            MeetingProviderAccountID: 'ACCT-9',
            CredentialMode: 'OrgCredential',
            StorageAccountID: 'SA-1',
            BaseDirectory: 'meetings/zoom',
            Synced: [
                {
                    ProviderRecordingID: 'rec-1',
                    MediaKind: 'audio',
                    RecordingType: 'audio_only',
                    StoragePath: 'meetings/zoom/call_audio_2026-12-09.m4a',
                    FileName: 'call_audio_2026-12-09.m4a',
                    MimeType: 'audio/mp4',
                    SizeBytes: 2048,
                    MJFileID: 'FILE-1',
                },
            ],
            Skipped: [],
            Failed: [],
            TotalBytesUploaded: 2048,
            Message: 'Synced 1 recording(s).',
        });

        const action = new GetMeetingTranscriptAction();
        const result = await action.InternalRunAction(
            makeRunParams({
                JoinUrl: 'https://us02web.zoom.us/j/88811122233',
                MeetingProviderAccountID: 'ACCT-9',
                DownloadRecordings: 'audio',
                StorageAccountName: 'Corporate S3',
                BaseDirectory: 'meetings/zoom',
                DirectoryMode: 'per-meeting',
                AppendDate: true,
                DateFormat: 'YYYY-MM-DD',
            })
        );

        expect(result.Success).toBe(true);
        expect(syncSpy).toHaveBeenCalledTimes(1);
        expect(result.Params?.find((p) => p.Name === 'SyncedRecordingCount')?.Value).toBe(1);
        expect(result.Params?.find((p) => p.Name === 'TotalBytesUploaded')?.Value).toBe(2048);
        expect(result.Params?.find((p) => p.Name === 'SyncedRecordings')?.Value).toBeDefined();
    });

    it('SyncMeetingRecordingsAction validates params, forwards options, and maps statuses/errors cleanly', async () => {
        const registered = MJGlobal.Instance.ClassFactory.CreateInstance<SyncMeetingRecordingsAction>(
            SyncMeetingRecordingsAction
        );
        expect(registered).toBeInstanceOf(SyncMeetingRecordingsAction);

        const action = new SyncMeetingRecordingsAction();

        const missingInput = await action.InternalRunAction(makeRunParams({ MediaSelection: 'both' }));
        expect(missingInput.Success).toBe(false);
        expect(missingInput.ResultCode).toBe('INVALID_PARAMS');

        const badMode = await action.InternalRunAction(
            makeRunParams({
                JoinUrl: 'https://us02web.zoom.us/j/88811122233',
                DirectoryMode: 'invalid-mode',
            })
        );
        expect(badMode.Success).toBe(false);
        expect(badMode.ResultCode).toBe('INVALID_PARAMS');

        vi.spyOn(meetingProviders, 'SyncMeetingRecordings').mockRejectedValueOnce(
            new StorageAccountAccessDeniedError()
        );
        const denied = await action.InternalRunAction(
            makeRunParams({
                JoinUrl: 'https://us02web.zoom.us/j/88811122233',
                StorageAccountName: 'Restricted S3',
            })
        );
        expect(denied.Success).toBe(false);
        expect(denied.ResultCode).toBe('NOT_AUTHORIZED');

        const syncSpy = vi.spyOn(meetingProviders, 'SyncMeetingRecordings').mockResolvedValueOnce({
            Status: 'Synced',
            MeetingProviderID: 'PROV-1',
            MeetingProviderAccountID: 'ACCT-1',
            CredentialMode: 'UserOAuth',
            StorageAccountID: 'SA-1',
            BaseDirectory: 'recordings',
            Synced: [
                {
                    ProviderRecordingID: 'r-1',
                    MediaKind: 'video',
                    RecordingType: 'teams_recording',
                    StoragePath: 'recordings/demo_video_2026-12-09.mp4',
                    FileName: 'demo_video_2026-12-09.mp4',
                    MimeType: 'video/mp4',
                    SizeBytes: 4096,
                    MJFileID: 'FILE-99',
                },
            ],
            Skipped: [],
            Failed: [],
            TotalBytesUploaded: 4096,
            Message: 'Synced 1 recording(s), skipped 0, failed 0 from Microsoft Teams.',
        });

        const ok = await action.InternalRunAction(
            makeRunParams({
                MeetingProviderCode: 'Teams',
                ExternalMeetingID: 'mtg-99',
                MeetingProviderAccountID: 'ACCT-1',
                MediaSelection: 'video',
                StorageAccountID: 'SA-1',
                BaseDirectory: 'recordings',
                VideoFileNameTemplate: '{{title}}_{{mediaType}}',
            })
        );
        expect(ok.Success).toBe(true);
        expect(ok.ResultCode).toBe('SUCCESS');
        expect(ok.Params?.find((p) => p.Name === 'SyncedCount')?.Value).toBe(1);
        expect(ok.Params?.find((p) => p.Name === 'TotalBytesUploaded')?.Value).toBe(4096);
        expect(syncSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                MeetingProviderCode: 'Teams',
                ExternalMeetingID: 'mtg-99',
                MeetingProviderAccountID: 'ACCT-1',
            }),
            expect.anything(),
            expect.objectContaining({
                Storage: expect.objectContaining({
                    MediaSelection: 'video',
                    StorageAccountID: 'SA-1',
                    BaseDirectory: 'recordings',
                    VideoFileNameTemplate: '{{title}}_{{mediaType}}',
                }),
            })
        );
    });
});
