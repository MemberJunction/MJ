import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    RunView,
    type IMetadataProvider,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_CODES,
    MEETING_PROVIDER_IDS,
    type MJFileEntity,
    type MJMeetingEntity,
    type MJMeetingProviderEntity,
} from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    BaseMeetingProvider,
    BaseTranscriptSource,
    LoadMJMeetProvider,
    MeetingProviderEngine,
    MeetingProviderOperationError,
    MJMeetProvider,
    MJMeetTranscriptSource,
    MJ_MEET_JOIN_CODE_LENGTH,
    ResolveMeetingProviderDriver,
    ResolveMeetingProviderIDFromJoinUrl,
    ResolveTranscriptSourceDriver,
    ZoomMeetingProvider,
    type IMeetingCredentialResolver,
    type ITranscriptPersistenceStore,
} from '../index.js';

function makeUser(id: string, email: string, type: string = 'User'): UserInfo {
    return { ID: id, Email: email, Name: email, Type: type } as UserInfo;
}

function makeMJMeetProviderEntity(
    overrides: Partial<MJMeetingProviderEntity> = {}
): MJMeetingProviderEntity {
    return {
        ID: MEETING_PROVIDER_IDS.MJ_MEET,
        Code: MEETING_PROVIDER_CODES.MJ_MEET,
        Name: 'MJ Meet',
        ConnectedAccountProvider: null,
        UserCredentialTypeID: null,
        OrgCredentialTypeID: null,
        MeetingDriverClass: 'MJMeetProvider',
        TranscriptDriverClass: 'MJMeetTranscriptSource',
        DefaultConfiguration: JSON.stringify({
            publicBaseUrl: 'https://app.mj.dev',
            defaultAccessPolicy: 'Open',
            defaultWaitingRoomEnabled: false,
            defaultRecordingPolicy: 'Allowed',
        }),
        IsActive: true,
        ...overrides,
    } as MJMeetingProviderEntity;
}

interface FakeMeetingRecord {
    ID: string;
    Title: string;
    Description: string | null;
    HostUserID: string;
    RoomName: string;
    Status: MJMeetingEntity['Status'];
    ScheduledStartAt: Date | null;
    ScheduledEndAt: Date | null;
    JoinCode: string | null;
    AccessPolicy: MJMeetingEntity['AccessPolicy'];
    WaitingRoomEnabled: boolean;
    RecordingPolicy: MJMeetingEntity['RecordingPolicy'];
    AllowPhoneDialIn: boolean;
    DialInPhoneNumberID: string | null;
    DialInPhoneNumber: string | null;
    DialInCode: string | null;
    SourceEntityID: string | null;
    SourceRecordID: string | null;
    TranscriptID: string | null;
    CaptionsFileID: string | null;
    ConversationID: string | null;
    StartedAt: Date | null;
    EndedAt: Date | null;
}

function createFakeMetadataProvider(store: Map<string, FakeMeetingRecord>): IMetadataProvider {
    let nextSeq = 1;
    const buildEntityProxy = (backing?: FakeMeetingRecord): MJMeetingEntity => {
        const state: FakeMeetingRecord = backing ?? {
            ID: `00000000-0000-4000-8000-${String(nextSeq++).padStart(12, '0')}`,
            Title: '',
            Description: null,
            HostUserID: '',
            RoomName: '',
            Status: 'Scheduled',
            ScheduledStartAt: null,
            ScheduledEndAt: null,
            JoinCode: null,
            AccessPolicy: 'Open',
            WaitingRoomEnabled: false,
            RecordingPolicy: 'Allowed',
            AllowPhoneDialIn: false,
            DialInPhoneNumberID: null,
            DialInPhoneNumber: null,
            DialInCode: null,
            SourceEntityID: null,
            SourceRecordID: null,
            TranscriptID: null,
            CaptionsFileID: null,
            ConversationID: null,
            StartedAt: null,
            EndedAt: null,
        };
        const entity = {
            ...state,
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                // initialized above
            },
            async Load(id: string) {
                const found = store.get(id.toLowerCase());
                if (!found) return false;
                Object.assign(entity, found);
                return true;
            },
            async Save() {
                const snapshot: FakeMeetingRecord = {
                    ID: entity.ID,
                    Title: entity.Title,
                    Description: entity.Description,
                    HostUserID: entity.HostUserID,
                    RoomName: entity.RoomName,
                    Status: entity.Status,
                    ScheduledStartAt: entity.ScheduledStartAt,
                    ScheduledEndAt: entity.ScheduledEndAt,
                    JoinCode: entity.JoinCode,
                    AccessPolicy: entity.AccessPolicy,
                    WaitingRoomEnabled: entity.WaitingRoomEnabled,
                    RecordingPolicy: entity.RecordingPolicy,
                    AllowPhoneDialIn: entity.AllowPhoneDialIn,
                    DialInPhoneNumberID: entity.DialInPhoneNumberID,
                    DialInPhoneNumber: entity.DialInPhoneNumber,
                    DialInCode: entity.DialInCode,
                    SourceEntityID: entity.SourceEntityID,
                    SourceRecordID: entity.SourceRecordID,
                    TranscriptID: entity.TranscriptID,
                    CaptionsFileID: entity.CaptionsFileID,
                    ConversationID: entity.ConversationID,
                    StartedAt: entity.StartedAt,
                    EndedAt: entity.EndedAt,
                };
                store.set(snapshot.ID.toLowerCase(), snapshot);
                return true;
            },
        };
        return entity as unknown as MJMeetingEntity;
    };

    return {
        GetEntityObject: async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Meetings') {
                return buildEntityProxy() as unknown as T;
            }
            if (entityName === 'MJ: Files') {
                const fileEntity = {
                    ID: 'FILE-CAPTIONS-1',
                    Name: 'captions.vtt',
                    ContentType: 'text/vtt',
                    ProviderID: 'STORAGE-PROV-1',
                    ProviderKey: 'meetings/captions.vtt',
                    async Load(id: string) {
                        return id === 'FILE-CAPTIONS-1';
                    },
                };
                return fileEntity as unknown as T;
            }
            throw new Error(`Unexpected entity '${entityName}'`);
        },
    } as unknown as IMetadataProvider;
}

describe('MJMeetProvider & BaseMeetingProvider.RequiresProviderCredentials', () => {
    const hostUser = makeUser('11111111-1111-4111-8111-111111111111', 'host@mj.dev');
    const otherUser = makeUser('22222222-2222-4222-8222-222222222222', 'other@mj.dev');
    const providerEntity = makeMJMeetProviderEntity();

    beforeEach(() => {
        vi.restoreAllMocks();
        LoadMJMeetProvider();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves MJMeetProvider and MJMeetTranscriptSource via ClassFactory and reports RequiresProviderCredentials accurately', () => {
        const meetingDriver = ResolveMeetingProviderDriver('MJMeetProvider');
        expect(meetingDriver).toBeInstanceOf(MJMeetProvider);
        expect(meetingDriver?.RequiresProviderCredentials).toBe(false);

        const transcriptDriver = ResolveTranscriptSourceDriver('MJMeetTranscriptSource');
        expect(transcriptDriver).toBeInstanceOf(MJMeetTranscriptSource);
        expect(transcriptDriver?.RequiresProviderCredentials).toBe(false);
        expect(transcriptDriver?.TranscriptSourceKind).toBe('LiveKit');

        // Default on external providers (e.g. Zoom) remains true
        const zoomDriver = new ZoomMeetingProvider();
        expect(zoomDriver.RequiresProviderCredentials).toBe(true);

        // ClassFactory direct resolution
        expect(
            MJGlobal.Instance.ClassFactory.CreateInstance<BaseMeetingProvider>(
                BaseMeetingProvider,
                'MJMeetProvider'
            )
        ).toBeInstanceOf(MJMeetProvider);
        expect(
            MJGlobal.Instance.ClassFactory.CreateInstance<BaseTranscriptSource>(
                BaseTranscriptSource,
                'MJMeetTranscriptSource'
            )
        ).toBeInstanceOf(MJMeetTranscriptSource);

        // Engine helper respects RequiresProviderCredentials
        expect(MeetingProviderEngine.Instance.ProviderRequiresCredentials(providerEntity)).toBe(false);
        expect(
            MeetingProviderEngine.Instance.ProviderRequiresCredentials({
                MeetingDriverClass: 'ZoomMeetingProvider',
                TranscriptDriverClass: 'ZoomTranscriptSource',
                ConnectedAccountProvider: 'Zoom',
                UserCredentialTypeID: 'u-cred',
                OrgCredentialTypeID: 'o-cred',
            })
        ).toBe(true);

        // URL classifier maps /meet/<JoinCode> to MJ_MEET
        expect(ResolveMeetingProviderIDFromJoinUrl('https://app.mj.dev/meet/ABCD234567')).toBe(
            MEETING_PROVIDER_IDS.MJ_MEET
        );
        expect(ResolveMeetingProviderIDFromJoinUrl('/meet/ABCD234567')).toBe(
            MEETING_PROVIDER_IDS.MJ_MEET
        );
    });

    it('IsConfigured returns true for active MJMeet without calling CredentialResolver', async () => {
        const resolveSpy = vi.fn();
        const fakeResolver: IMeetingCredentialResolver = {
            ResolveForProvider: resolveSpy,
        };
        const driver = new MJMeetProvider();

        expect(
            await driver.IsConfigured(providerEntity, hostUser, { CredentialResolver: fakeResolver })
        ).toBe(true);
        expect(resolveSpy).not.toHaveBeenCalled();

        expect(
            await driver.IsConfigured(
                makeMJMeetProviderEntity({ IsActive: false }),
                hostUser,
                { CredentialResolver: fakeResolver }
            )
        ).toBe(false);
    });

    it('creates, retrieves, updates, and cancels Core MJ: Meetings with provenance, JoinCode, and tel:+1...,,PIN# dial-in', async () => {
        const store = new Map<string, FakeMeetingRecord>();
        const fakeMd = createFakeMetadataProvider(store);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                const match = params.ExtraFilter?.match(/JoinCode = '([^']+)'/);
                if (match) {
                    const code = match[1];
                    const found = [...store.values()].filter((m) => m.JoinCode === code);
                    return { Success: true, Results: found } as RunViewResult;
                }
                return { Success: true, Results: [] } as RunViewResult;
            }),
        } as unknown as RunView);

        const resolveSpy = vi.fn();
        const fakeResolver: IMeetingCredentialResolver = {
            ResolveForProvider: resolveSpy,
        };

        const driver = new MJMeetProvider();
        const startsAt = new Date('2026-12-20T16:00:00.000Z');
        const endsAt = new Date('2026-12-20T16:45:00.000Z');
        const created = await driver.CreateMeeting(
            providerEntity,
            {
                Title: 'Deal Review Call',
                Description: 'Discuss enterprise rollout.',
                StartsAt: startsAt,
                EndsAt: endsAt,
                TimeZone: 'America/New_York',
                SourceEntityID: '33333333-3333-4333-8333-333333333333',
                SourceRecordID: 'DEAL-9001',
                AccessPolicy: 'Passcode',
                WaitingRoomEnabled: true,
                RecordingPolicy: 'Automatic',
                AllowPhoneDialIn: true,
                DialInPhoneNumberID: '44444444-4444-4444-8444-444444444444',
                DialInPhoneNumber: '+1 (555) 234-5678',
                DialInCode: '654321',
            },
            hostUser,
            { CredentialResolver: fakeResolver, MetadataProvider: fakeMd }
        );

        expect(resolveSpy).not.toHaveBeenCalled();
        expect(created.CredentialMode).toBe('Native');
        expect(created.MeetingProviderID).toBe(MEETING_PROVIDER_IDS.MJ_MEET);
        expect(created.JoinURL).toMatch(/^https:\/\/app\.mj\.dev\/meet\/[A-Z0-9]{10}$/);
        expect(created.DialInDetails).toContain('tel:+15552345678,,654321#');

        const persisted = store.get(created.ProviderMeetingID.toLowerCase());
        expect(persisted).toBeDefined();
        expect(persisted?.JoinCode?.length).toBe(MJ_MEET_JOIN_CODE_LENGTH);
        expect(persisted?.SourceEntityID).toBe('33333333-3333-4333-8333-333333333333');
        expect(persisted?.SourceRecordID).toBe('DEAL-9001');
        expect(persisted?.WaitingRoomEnabled).toBe(true);

        // Populate DialInPhoneNumber view field as SQL view would
        if (persisted) {
            persisted.DialInPhoneNumber = '+15552345678';
        }

        const fetched = await driver.GetMeeting(providerEntity, created.ProviderMeetingID, hostUser, {
            CredentialResolver: fakeResolver,
            MetadataProvider: fakeMd,
        });
        expect(fetched?.Title).toBe('Deal Review Call');
        expect(fetched?.DialInTelUri).toBe('tel:+15552345678,,654321#');
        expect(fetched?.SourceRecordID).toBe('DEAL-9001');

        // Update by host succeeds
        await driver.UpdateMeeting(
            providerEntity,
            created.ProviderMeetingID,
            {
                Title: 'Deal Review Call (Updated)',
                StartsAt: new Date('2026-12-20T17:00:00.000Z'),
                EndsAt: new Date('2026-12-20T17:30:00.000Z'),
            },
            hostUser,
            { CredentialResolver: fakeResolver, MetadataProvider: fakeMd }
        );
        expect(store.get(created.ProviderMeetingID.toLowerCase())?.Title).toBe(
            'Deal Review Call (Updated)'
        );

        // Update by non-host non-Owner fails closed
        await expect(
            driver.UpdateMeeting(
                providerEntity,
                created.ProviderMeetingID,
                {
                    Title: 'Hijacked',
                    StartsAt: startsAt,
                    EndsAt: endsAt,
                },
                otherUser,
                { CredentialResolver: fakeResolver, MetadataProvider: fakeMd }
            )
        ).rejects.toBeInstanceOf(MeetingProviderOperationError);

        // Delete/Cancel sets Status = 'Cancelled'
        await driver.DeleteMeeting(providerEntity, created.ProviderMeetingID, hostUser, {
            CredentialResolver: fakeResolver,
            MetadataProvider: fakeMd,
        });
        expect(store.get(created.ProviderMeetingID.toLowerCase())?.Status).toBe('Cancelled');
    });
});

describe('MJMeetTranscriptSource', () => {
    const hostUser = makeUser('11111111-1111-4111-8111-111111111111', 'host@mj.dev');
    const providerEntity = makeMJMeetProviderEntity();

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('retrieves Core MJ: Transcripts and MJ: Transcript Segments without OAuth lookup and resolves MJ Storage recording URLs', async () => {
        const meetingId = 'aaaaaaaa-1111-4111-8111-111111111111';
        const transcriptId = 'bbbbbbbb-2222-4222-8222-222222222222';
        const store = new Map<string, FakeMeetingRecord>();
        const fakeMd = createFakeMetadataProvider(store);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Meetings') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: meetingId,
                                Title: 'Weekly Engineering Sync',
                                JoinCode: 'ABCD234567',
                                TranscriptID: transcriptId,
                                CaptionsFileID: 'FILE-CAPTIONS-1',
                                ConversationID: null,
                                StartedAt: new Date('2026-12-15T15:00:00.000Z'),
                                EndedAt: new Date('2026-12-15T15:30:00.000Z'),
                            },
                        ],
                    } as RunViewResult;
                }
                if (params.EntityName === 'MJ: Transcripts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: transcriptId,
                                Title: 'Weekly Engineering Sync Transcript',
                                LanguageCode: 'en-US',
                                DurationMs: 42000,
                                Status: 'Ready',
                                ActiveTranscriptionRunID: 'RUN-1',
                            },
                        ],
                    } as RunViewResult;
                }
                if (params.EntityName === 'MJ: Transcript Segments') {
                    return {
                        Success: true,
                        Results: [
                            {
                                Sequence: 0,
                                StartMs: 0,
                                EndMs: 4500,
                                SpeakerLabel: 'Alice',
                                SpeakerKey: 'SPEAKER_1',
                                Text: 'Welcome to the weekly engineering sync.',
                            },
                            {
                                Sequence: 1,
                                StartMs: 5000,
                                EndMs: 12000,
                                SpeakerLabel: 'Bob',
                                SpeakerKey: 'SPEAKER_2',
                                Text: 'All Slice 8 widgets are passing cleanly.',
                            },
                        ],
                    } as RunViewResult;
                }
                return { Success: true, Results: [] } as RunViewResult;
            }),
        } as unknown as RunView);

        const resolveCredSpy = vi.fn();
        const fakeCredResolver: IMeetingCredentialResolver = {
            ResolveForProvider: resolveCredSpy,
        };
        const fakePersistence: ITranscriptPersistenceStore = {
            FindExistingByExternalKey: vi.fn().mockResolvedValue(null),
            PersistTranscript: vi.fn(async (input) => ({
                TranscriptID: transcriptId,
                TranscriptionRunID: 'RUN-PERSIST-1',
                SegmentCount: input.Parsed.Segments.length,
                WordCount: input.Parsed.WordCount,
                DurationMs: input.Parsed.DurationMs,
                Speakers: input.Parsed.Speakers,
                PlainText: input.Parsed.PlainText,
            })),
        };

        const source = new MJMeetTranscriptSource(fakeMd);
        const result = await source.RetrieveAndPersist(
            {
                JoinUrl: 'https://app.mj.dev/meet/ABCD234567',
                MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET,
            },
            providerEntity,
            hostUser,
            {
                CredentialResolver: fakeCredResolver,
                PersistenceStore: fakePersistence,
                MetadataProvider: fakeMd,
                Retry: { MaxAttempts: 1, InitialDelayMs: 0 },
            }
        );

        expect(resolveCredSpy).not.toHaveBeenCalled();
        expect(result.Status).toBe('Ready');
        expect(result.SegmentCount).toBe(2);
        expect(result.Speakers).toEqual(['Alice', 'Bob']);
        expect(result.PlainText).toContain('Alice: Welcome to the weekly engineering sync.');
        expect(result.PlainText).toContain('Bob: All Slice 8 widgets are passing cleanly.');

        // Verify FetchRecordingCatalog resolves MJ Storage URLs strictly under contextUser
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
            ObjectKey: 'meetings/captions.vtt',
            Driver: {
                CreatePreAuthDownloadUrl: vi.fn().mockResolvedValue('https://storage.mj.dev/signed/captions.vtt'),
                GetObject: vi.fn().mockResolvedValue(Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello')),
            },
        } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.ResolveFileObject>>);

        const catalog = await source.FetchRecordingCatalog(
            { ExternalMeetingID: meetingId },
            null,
            hostUser
        );
        expect(catalog).toHaveLength(1);
        expect(catalog[0].DownloadUrl).toBe('https://storage.mj.dev/signed/captions.vtt');
        expect(catalog[0].MediaKind).toBe('transcript');

        // Confirm MJFileEntity type import stays used cleanly
        const sampleFileCheck: Pick<MJFileEntity, 'ID'> = { ID: catalog[0].ProviderRecordingID };
        expect(sampleFileCheck.ID).toBe('FILE-CAPTIONS-1');
    });
});
