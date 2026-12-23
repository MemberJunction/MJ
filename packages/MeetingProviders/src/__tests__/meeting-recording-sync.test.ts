import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    type MJMeetingProviderAccountEntity,
    type MJMeetingProviderEntity,
} from '@memberjunction/core-entities';
import type { FileStorageBase } from '@memberjunction/storage';
import {
    ClearGoogleMeetTranscriptTokenCache,
    ClearTeamsTranscriptTokenCache,
    ClearZoomTranscriptTokenCache,
    GoogleMeetTranscriptSource,
    MeetingRecordingSyncService,
    MergeRecordingStorageOptionsWithAccount,
    TeamsTranscriptSource,
    TranscriptAuthorizationError,
    ZoomTranscriptSource,
    type IMeetingCredentialResolver,
    type IMeetingRecordingStorageAdapter,
    type ResolvedMeetingCredential,
    type ResolvedRecordingStorageTarget,
} from '../index.js';

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email } as UserInfo;
}

function makeProvider(
    id: string,
    code: string,
    name: string,
    driverClass: string
): MJMeetingProviderEntity {
    return {
        ID: id,
        Code: code,
        Name: name,
        ConnectedAccountProvider: code === 'Teams' ? 'Microsoft 365' : code === 'GoogleMeet' ? 'Google' : 'Zoom',
        TranscriptDriverClass: driverClass,
        IsActive: true,
    } as MJMeetingProviderEntity;
}

class InMemoryStorageAdapter implements IMeetingRecordingStorageAdapter {
    public readonly Uploaded = new Map<string, { Data: Buffer; MimeType?: string }>();
    public readonly RegisteredFiles: Array<{ FileName: string; StoragePath: string; MimeType: string }> = [];
    public readonly ExistingPaths = new Set<string>();
    public PutObjectCalls = 0;
    public DeleteObjectCalls = 0;
    public FailRegisterCount = 0;
    public FailDeleteObject = false;

    public readonly MockDriver = {
        ObjectExists: async (objectName: string): Promise<boolean> =>
            this.ExistingPaths.has(objectName) || this.Uploaded.has(objectName),
        PutObject: async (objectName: string, data: Buffer, contentType?: string): Promise<boolean> => {
            this.PutObjectCalls += 1;
            this.Uploaded.set(objectName, { Data: data, MimeType: contentType });
            return true;
        },
        DeleteObject: async (objectName: string): Promise<boolean> => {
            this.DeleteObjectCalls += 1;
            if (this.FailDeleteObject) {
                throw new Error('Transient delete failure');
            }
            this.Uploaded.delete(objectName);
            this.ExistingPaths.delete(objectName);
            return true;
        },
        NormalizeObjectKey: (key: string): string => key.replace(/^\/+|\/+$/g, ''),
    } as unknown as FileStorageBase;

    public async ResolveTarget(): Promise<ResolvedRecordingStorageTarget> {
        return {
            AccountID: 'STORAGE-ACCT-001',
            AccountName: 'Recordings Bucket',
            ProviderID: 'STORAGE-PROV-001',
            Driver: this.MockDriver,
        };
    }

    public async AssertPathWritable(): Promise<void> {
        // Authorized in test adapter
    }

    public async FindExistingMJFile(_providerID: string, storagePath: string): Promise<string | null> {
        const idx = this.RegisteredFiles.findIndex((f) => f.StoragePath === storagePath);
        return idx >= 0 ? `MJ-FILE-${idx + 1}` : null;
    }

    public async RegisterMJFile(input: {
        FileName: string;
        StoragePath: string;
        MimeType: string;
    }): Promise<string | null> {
        if (this.FailRegisterCount > 0) {
            this.FailRegisterCount -= 1;
            throw new Error('Transient MJ: Files DB write failure');
        }
        this.RegisteredFiles.push({
            FileName: input.FileName,
            StoragePath: input.StoragePath,
            MimeType: input.MimeType,
        });
        return `MJ-FILE-${this.RegisteredFiles.length}`;
    }
}

describe('MeetingRecordingSyncService & Platform Connectors', () => {
    const caller = makeUser('USER-100', 'alice@corp.example');

    beforeEach(() => {
        vi.restoreAllMocks();
        ClearZoomTranscriptTokenCache();
        ClearTeamsTranscriptTokenCache();
        ClearGoogleMeetTranscriptTokenCache();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('Zoom: parses audio_only (M4A) + MP4 catalog, respects MediaSelection, SkipExisting, and registers MJ: Files', async () => {
        const zoomProvider = makeProvider(MEETING_PROVIDER_IDS.ZOOM, 'Zoom', 'Zoom', 'ZoomTranscriptSource');
        const userCred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: zoomProvider,
            UserAccessToken: 'zoom-user-token-xyz',
        };
        const credResolver: IMeetingCredentialResolver = {
            ResolveForProvider: vi.fn().mockResolvedValue(userCred),
        };

        const audioBytes = Buffer.from('FAKE_M4A_AUDIO_BYTES');
        const videoBytes = Buffer.from('FAKE_MP4_VIDEO_BYTES_LONGER');

        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.includes('/v2/meetings/zoom-occ-uuid-1/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122233,
                        uuid: 'zoom-occ-uuid-1',
                        topic: 'Weekly Exec Sync',
                        recording_files: [
                            {
                                id: 'rec-audio-1',
                                file_type: 'M4A',
                                recording_type: 'audio_only',
                                status: 'completed',
                                file_size: audioBytes.byteLength,
                                download_url: 'https://us02web.zoom.us/rec/download/audio1',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                            {
                                id: 'rec-video-1',
                                file_type: 'MP4',
                                recording_type: 'shared_screen_with_speaker_view',
                                status: 'completed',
                                file_size: videoBytes.byteLength,
                                download_url: 'https://us02web.zoom.us/rec/download/video1',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                            {
                                id: 'rec-vtt-1',
                                file_type: 'TRANSCRIPT',
                                recording_type: 'audio_transcript',
                                status: 'completed',
                                download_url: 'https://us02web.zoom.us/rec/download/vtt1',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://us02web.zoom.us/rec/download/audio1') {
                expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer zoom-user-token-xyz');
                return new Response(audioBytes, { status: 200, headers: { 'content-type': 'audio/mp4' } });
            }
            if (url === 'https://us02web.zoom.us/rec/download/video1') {
                return new Response(videoBytes, { status: 200, headers: { 'content-type': 'video/mp4' } });
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const storageAdapter = new InMemoryStorageAdapter();
        const service = new MeetingRecordingSyncService(storageAdapter);
        const zoomDriver = new ZoomTranscriptSource();

        // 1. Sync audio only
        const audioOnly = await service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122233', Title: 'Weekly Exec Sync' },
            caller,
            {
                SourceDriver: zoomDriver,
                PreAuthorizedSession: {
                    Status: 'Authorized',
                    Credential: userCred,
                    CredentialMode: 'UserOAuth',
                    PinnedInstance: { InstanceID: 'zoom-occ-uuid-1', Title: 'Weekly Exec Sync' },
                    MeetingProviderID: zoomProvider.ID,
                    Attempts: 1,
                    Message: 'ok',
                },
                Storage: {
                    MediaSelection: 'audio',
                    StorageAccountID: 'STORAGE-ACCT-001',
                    BaseDirectory: 'meetings/zoom',
                    CreateMeetingDirectory: true,
                    RegisterMJFile: true,
                    SkipExisting: true,
                },
                Retrieval: { CredentialResolver: credResolver },
            }
        );

        expect(audioOnly.Status).toBe('Synced');
        expect(audioOnly.Synced).toHaveLength(1);
        expect(audioOnly.Synced[0].MediaKind).toBe('audio');
        expect(audioOnly.Synced[0].StoragePath).toBe(
            'meetings/zoom/2026-12-09_Weekly_Exec_Sync/Weekly_Exec_Sync_audio_2026-12-09.m4a'
        );
        expect(audioOnly.Synced[0].MJFileID).toBe('MJ-FILE-1');
        expect(audioOnly.TotalBytesUploaded).toBe(audioBytes.byteLength);

        // 2. Sync 'both' with SkipExisting=true -> audio skipped, video uploaded
        const bothSecondRun = await service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122233', Title: 'Weekly Exec Sync' },
            caller,
            {
                SourceDriver: zoomDriver,
                PreAuthorizedSession: {
                    Status: 'Authorized',
                    Credential: userCred,
                    CredentialMode: 'UserOAuth',
                    PinnedInstance: { InstanceID: 'zoom-occ-uuid-1', Title: 'Weekly Exec Sync' },
                    MeetingProviderID: zoomProvider.ID,
                    Attempts: 1,
                    Message: 'ok',
                },
                Storage: {
                    MediaSelection: 'both',
                    StorageAccountID: 'STORAGE-ACCT-001',
                    BaseDirectory: 'meetings/zoom',
                    CreateMeetingDirectory: true,
                    RegisterMJFile: false,
                    SkipExisting: true,
                },
            }
        );

        expect(bothSecondRun.Status).toBe('Synced');
        expect(bothSecondRun.Skipped).toHaveLength(1);
        expect(bothSecondRun.Skipped[0].Reason).toBe('AlreadyExists');
        expect(bothSecondRun.Synced).toHaveLength(1);
        expect(bothSecondRun.Synced[0].MediaKind).toBe('video');
        expect(bothSecondRun.Synced[0].MJFileID).toBeNull();
        expect(storageAdapter.RegisteredFiles).toHaveLength(1);
    });

    it('Teams: fetches Graph /recordings, strips Bearer token on verified SharePoint redirect, and rejects evil redirect hosts', async () => {
        const teamsProvider = makeProvider(
            MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            'Teams',
            'Microsoft Teams',
            'TeamsTranscriptSource'
        );
        const cred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: teamsProvider,
            UserAccessToken: 'teams-graph-secret-token',
        };
        const mp4Bytes = Buffer.from('TEAMS_MP4_PAYLOAD');

        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            const auth = (init?.headers as Record<string, string>)?.Authorization;
            if (url === 'https://graph.microsoft.com/v1.0/me/onlineMeetings/mtg-1') {
                return new Response(
                    JSON.stringify({ id: 'mtg-1', subject: 'Product Demo' }),
                    { status: 200 }
                );
            }
            if (url === 'https://graph.microsoft.com/v1.0/me/onlineMeetings/mtg-1/recordings') {
                return new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'teams-rec-1',
                                createdDateTime: '2026-12-09T10:00:00Z',
                                endDateTime: '2026-12-09T10:45:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://graph.microsoft.com/v1.0/me/onlineMeetings/mtg-1/recordings/teams-rec-1/content') {
                expect(auth).toBe('Bearer teams-graph-secret-token');
                return new Response(null, {
                    status: 302,
                    headers: { location: 'https://contoso.sharepoint.com/signed-download/rec1.mp4?sig=abc' },
                });
            }
            if (url === 'https://contoso.sharepoint.com/signed-download/rec1.mp4?sig=abc') {
                // CRITICAL SECURITY ASSERTION: Graph Bearer token MUST NOT be sent to SharePoint redirect!
                expect(auth).toBeUndefined();
                return new Response(mp4Bytes, { status: 200, headers: { 'content-type': 'video/mp4' } });
            }
            throw new Error(`Unexpected URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const teams = new TeamsTranscriptSource();
        const catalog = await teams.FetchRecordingCatalog(
            { ExternalMeetingID: 'mtg-1', Title: 'Product Demo' },
            cred,
            caller
        );
        expect(catalog).toHaveLength(1);
        expect(catalog[0].MediaKind).toBe('video');
        expect(catalog[0].FileExtension).toBe('mp4');

        const downloaded = await teams.DownloadRecordingContent(catalog[0], cred, caller);
        expect(downloaded.Buffer.equals(mp4Bytes)).toBe(true);
        expect(downloaded.MimeType).toBe('video/mp4');

        // SSRF check: evil host must be rejected BEFORE any fetch
        await expect(
            teams.DownloadRecordingContent(
                { ...catalog[0], DownloadUrl: 'https://attacker.evil.example/steal' },
                cred,
                caller
            )
        ).rejects.toThrow(/untrusted host/i);
    });

    it('Google Meet: queries conferenceRecords/recordings, inspects Drive metadata, classifies audio/video, and enforces MaxFileSizeBytes', async () => {
        const meetProvider = makeProvider(
            MEETING_PROVIDER_IDS.GOOGLE_MEET,
            'GoogleMeet',
            'Google Meet',
            'GoogleMeetTranscriptSource'
        );
        const cred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: meetProvider,
            UserAccessToken: 'google-oauth-token',
        };
        const largeChunkA = Buffer.alloc(60, 0x41);
        const largeChunkB = Buffer.alloc(60, 0x42);

        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            const auth = (init?.headers as Record<string, string>)?.Authorization;
            if (url === 'https://meet.googleapis.com/v2/conferenceRecords/conf-42/recordings') {
                return new Response(
                    JSON.stringify({
                        recordings: [
                            {
                                name: 'conferenceRecords/conf-42/recordings/r1',
                                state: 'FILE_GENERATED',
                                startTime: '2026-12-09T11:00:00Z',
                                endTime: '2026-12-09T11:20:00Z',
                                driveDestination: { file: 'driveFile123' },
                            },
                            {
                                name: 'conferenceRecords/conf-42/recordings/r2',
                                state: 'STARTED',
                                driveDestination: { file: 'stillProcessing' },
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/drive/v3/files/driveFile123?fields=id,name,mimeType,size') {
                expect(auth).toBe('Bearer google-oauth-token');
                return new Response(
                    JSON.stringify({
                        id: 'driveFile123',
                        name: 'standup-recording.mp4',
                        mimeType: 'video/mp4',
                        size: '120',
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/drive/v3/files/driveFile123?alt=media') {
                expect(auth).toBe('Bearer google-oauth-token');
                // Stream 120 bytes without Content-Length header to prove incremental byte-counter enforcement
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(largeChunkA);
                        controller.enqueue(largeChunkB);
                        controller.close();
                    },
                });
                return new Response(stream, { status: 200, headers: { 'content-type': 'video/mp4' } });
            }
            throw new Error(`Unexpected URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const meet = new GoogleMeetTranscriptSource();
        const catalog = await meet.FetchRecordingCatalog(
            { ExternalMeetingID: 'conferenceRecords/conf-42' },
            cred,
            caller,
            { InstanceID: 'conferenceRecords/conf-42', Title: 'Daily Standup' }
        );

        expect(catalog).toHaveLength(1);
        expect(catalog[0].MediaKind).toBe('video');
        expect(catalog[0].SizeBytes).toBe(120);

        // Stream cap enforcement: 120 bytes > 100-byte cap MUST throw RecordingFileSizeLimitError
        await expect(meet.DownloadRecordingContent(catalog[0], cred, caller, 100)).rejects.toThrow(
            /exceeds maximum permitted file size/i
        );

        // Within cap succeeds
        const ok = await meet.DownloadRecordingContent(catalog[0], cred, caller, 200);
        expect(ok.SizeBytes).toBe(120);
    });

    it('merges MeetingProviderAccount defaults beneath explicit MeetingRecordingStorageOptions', () => {
        const account = {
            ID: 'ACCT-1',
            DefaultStorageAccountID: 'DEFAULT-STORAGE-1',
            DefaultBaseDirectory: 'org/meetings',
            Configuration: JSON.stringify({
                DirectoryMode: 'per-date',
                AudioFileNameTemplate: 'corp_{{title}}',
                AppendDate: false,
                MaxFileSizeBytes: 1024 * 1024,
            }),
        } as MJMeetingProviderAccountEntity;

        const merged = MergeRecordingStorageOptionsWithAccount(
            {
                MediaSelection: 'audio',
                DirectoryMode: 'per-meeting', // overrides account 'per-date'
            },
            account
        );

        expect(merged.StorageAccountID).toBe('DEFAULT-STORAGE-1');
        expect(merged.BaseDirectory).toBe('org/meetings');
        expect(merged.DirectoryMode).toBe('per-meeting');
        expect(merged.AudioFileNameTemplate).toBe('corp_{{title}}');
        expect(merged.AppendDate).toBe(false);
        expect(merged.MaxFileSizeBytes).toBe(1024 * 1024);
    });

    it('enforces authenticated contextUser before touching provider or storage', async () => {
        const service = new MeetingRecordingSyncService(new InMemoryStorageAdapter());
        await expect(
            service.SyncRecordings(
                { JoinUrl: 'https://us02web.zoom.us/j/12345678901' },
                {} as UserInfo,
                { Storage: { MediaSelection: 'audio', StorageAccountID: 'S1' } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);
    });

    it('rolls back uploaded blob when RegisterMJFile fails so retry with SkipExisting=true does not report Synced without an MJ: Files row', async () => {
        const zoomProvider = makeProvider(MEETING_PROVIDER_IDS.ZOOM, 'Zoom', 'Zoom', 'ZoomTranscriptSource');
        const userCred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: zoomProvider,
            UserAccessToken: 'zoom-token-orphan-1',
        };
        const audioBytes = Buffer.from('AUDIO_ORPHAN_TEST');

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('/v2/meetings/zoom-occ-orphan/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122244,
                        uuid: 'zoom-occ-orphan',
                        topic: 'Orphan Test',
                        recording_files: [
                            {
                                id: 'rec-audio-orphan',
                                file_type: 'M4A',
                                recording_type: 'audio_only',
                                status: 'completed',
                                file_size: audioBytes.byteLength,
                                download_url: 'https://us02web.zoom.us/rec/download/orphan-audio',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://us02web.zoom.us/rec/download/orphan-audio') {
                return new Response(audioBytes, { status: 200, headers: { 'content-type': 'audio/mp4' } });
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const storageAdapter = new InMemoryStorageAdapter();
        storageAdapter.FailRegisterCount = 1;
        const service = new MeetingRecordingSyncService(storageAdapter);
        const zoomDriver = new ZoomTranscriptSource();
        const session = {
            Status: 'Authorized' as const,
            Credential: userCred,
            CredentialMode: 'UserOAuth' as const,
            PinnedInstance: { InstanceID: 'zoom-occ-orphan', Title: 'Orphan Test' },
            MeetingProviderID: zoomProvider.ID,
            Attempts: 1,
            Message: 'ok',
        };
        const storageOpts = {
            MediaSelection: 'audio' as const,
            StorageAccountID: 'STORAGE-ACCT-001',
            BaseDirectory: 'meetings/zoom',
            CreateMeetingDirectory: true,
            RegisterMJFile: true,
            SkipExisting: true,
        };

        // Run 1: PutObject succeeds, RegisterMJFile throws -> compensating DeleteObject must clean up blob
        const run1 = await service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122244', Title: 'Orphan Test' },
            caller,
            { SourceDriver: zoomDriver, PreAuthorizedSession: session, Storage: storageOpts }
        );
        expect(run1.Status).toBe('PartialSuccess');
        expect(run1.Failed).toHaveLength(1);
        expect(storageAdapter.DeleteObjectCalls).toBe(1);
        expect(storageAdapter.Uploaded.size).toBe(0);
        expect(storageAdapter.RegisteredFiles).toHaveLength(0);

        // Run 2: Retry with SkipExisting=true now succeeds and registers MJ: Files row
        const run2 = await service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122244', Title: 'Orphan Test' },
            caller,
            { SourceDriver: zoomDriver, PreAuthorizedSession: session, Storage: storageOpts }
        );
        expect(run2.Status).toBe('Synced');
        expect(run2.Synced).toHaveLength(1);
        expect(storageAdapter.RegisteredFiles).toHaveLength(1);
    });

    it('registers missing MJ: Files row for pre-existing orphaned blob instead of falsely skipping as AlreadyExists', async () => {
        const zoomProvider = makeProvider(MEETING_PROVIDER_IDS.ZOOM, 'Zoom', 'Zoom', 'ZoomTranscriptSource');
        const userCred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: zoomProvider,
            UserAccessToken: 'zoom-token-orphan-2',
        };

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('/v2/meetings/zoom-occ-orphan-2/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122255,
                        uuid: 'zoom-occ-orphan-2',
                        topic: 'Orphan Repair',
                        recording_files: [
                            {
                                id: 'rec-audio-orphan-2',
                                file_type: 'M4A',
                                recording_type: 'audio_only',
                                status: 'completed',
                                file_size: 1024,
                                download_url: 'https://us02web.zoom.us/rec/download/orphan-audio-2',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const storageAdapter = new InMemoryStorageAdapter();
        // Simulate a blob left in storage from a crash or failed rollback, with NO MJ: Files row
        storageAdapter.ExistingPaths.add(
            'meetings/zoom/2026-12-09_Orphan_Repair/Orphan_Repair_audio_2026-12-09.m4a'
        );

        const service = new MeetingRecordingSyncService(storageAdapter);
        const zoomDriver = new ZoomTranscriptSource();
        const result = await service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122255', Title: 'Orphan Repair' },
            caller,
            {
                SourceDriver: zoomDriver,
                PreAuthorizedSession: {
                    Status: 'Authorized',
                    Credential: userCred,
                    CredentialMode: 'UserOAuth',
                    PinnedInstance: { InstanceID: 'zoom-occ-orphan-2', Title: 'Orphan Repair' },
                    MeetingProviderID: zoomProvider.ID,
                    Attempts: 1,
                    Message: 'ok',
                },
                Storage: {
                    MediaSelection: 'audio',
                    StorageAccountID: 'STORAGE-ACCT-001',
                    BaseDirectory: 'meetings/zoom',
                    CreateMeetingDirectory: true,
                    RegisterMJFile: true,
                    SkipExisting: true,
                },
            }
        );

        expect(result.Status).toBe('Synced');
        expect(storageAdapter.RegisteredFiles).toHaveLength(1);
        expect(storageAdapter.PutObjectCalls).toBe(0);
    });

    it('keeps a recording that was already registered at the path when re-registering fails with SkipExisting=false', async () => {
        const zoomProvider = makeProvider(MEETING_PROVIDER_IDS.ZOOM, 'Zoom', 'Zoom', 'ZoomTranscriptSource');
        const userCred: ResolvedMeetingCredential = {
            Mode: 'UserOAuth',
            Provider: zoomProvider,
            UserAccessToken: 'zoom-token-orphan-1',
        };
        const audioBytes = Buffer.from('AUDIO_ORPHAN_TEST');

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('/v2/meetings/zoom-occ-orphan/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122244,
                        uuid: 'zoom-occ-orphan',
                        topic: 'Orphan Test',
                        recording_files: [
                            {
                                id: 'rec-audio-orphan',
                                file_type: 'M4A',
                                recording_type: 'audio_only',
                                status: 'completed',
                                file_size: audioBytes.byteLength,
                                download_url: 'https://us02web.zoom.us/rec/download/orphan-audio',
                                recording_start: '2026-12-09T15:00:00Z',
                                recording_end: '2026-12-09T15:30:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://us02web.zoom.us/rec/download/orphan-audio') {
                return new Response(audioBytes, { status: 200, headers: { 'content-type': 'audio/mp4' } });
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        const storageAdapter = new InMemoryStorageAdapter();

        const service = new MeetingRecordingSyncService(storageAdapter);
        const zoomDriver = new ZoomTranscriptSource();
        const session = {
            Status: 'Authorized' as const,
            Credential: userCred,
            CredentialMode: 'UserOAuth' as const,
            PinnedInstance: { InstanceID: 'zoom-occ-orphan', Title: 'Orphan Test' },
            MeetingProviderID: zoomProvider.ID,
            Attempts: 1,
            Message: 'ok',
        };
        const storageOpts = {
            MediaSelection: 'audio' as const,
            StorageAccountID: 'STORAGE-ACCT-001',
            BaseDirectory: 'meetings/zoom',
            CreateMeetingDirectory: true,
            RegisterMJFile: true,
            SkipExisting: false,
        };

        const run = () => service.SyncRecordings(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122244', Title: 'Orphan Test' },
            caller,
            { SourceDriver: zoomDriver, PreAuthorizedSession: session, Storage: storageOpts }
        );
        expect((await run()).Status).toBe('Synced');
        const path = storageAdapter.RegisteredFiles[0].StoragePath;
        storageAdapter.FailRegisterCount = 1;
        await run();
        expect(storageAdapter.RegisteredFiles).toHaveLength(1);
        expect(storageAdapter.Uploaded.has(path)).toBe(true);
    });
});
