import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    type MJMeetingParticipantEntity,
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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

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
            defaultAccessPolicy: 'AuthenticatedOnly',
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

interface FakeParticipantRecord {
    ID: string;
    MeetingID: string;
    UserID: string | null;
    ExternalEmail: string | null;
    ExternalName: string | null;
    Role: MJMeetingParticipantEntity['Role'];
    InviteStatus: MJMeetingParticipantEntity['InviteStatus'];
}

interface FakeProviderOptions {
    failHostParticipantSave?: boolean;
    meetingsEntityId?: string;
}

function createFakeMetadataProvider(
    store: Map<string, FakeMeetingRecord>,
    participants: FakeParticipantRecord[] = [],
    options: FakeProviderOptions = {}
): IMetadataProvider {
    let nextSeq = 1;
    let nextParticipantSeq = 1;
    const buildMeetingProxy = (backing?: FakeMeetingRecord): MJMeetingEntity => {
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
            AccessPolicy: 'AuthenticatedOnly',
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
            async Delete() {
                store.delete(entity.ID.toLowerCase());
                return true;
            },
        };
        return entity as unknown as MJMeetingEntity;
    };

    const buildParticipantProxy = (): MJMeetingParticipantEntity => {
        const entity = {
            ID: `10000000-0000-4000-8000-${String(nextParticipantSeq++).padStart(12, '0')}`,
            MeetingID: '',
            UserID: null as string | null,
            ExternalEmail: null as string | null,
            ExternalName: null as string | null,
            Role: 'Attendee' as MJMeetingParticipantEntity['Role'],
            InviteStatus: 'Invited' as MJMeetingParticipantEntity['InviteStatus'],
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                // initialized above
            },
            async Save() {
                if (options.failHostParticipantSave && entity.Role === 'Host') {
                    entity.LatestResult = { CompleteMessage: 'Simulated host participant save error' };
                    return false;
                }
                participants.push({
                    ID: entity.ID,
                    MeetingID: entity.MeetingID,
                    UserID: entity.UserID,
                    ExternalEmail: entity.ExternalEmail,
                    ExternalName: entity.ExternalName,
                    Role: entity.Role,
                    InviteStatus: entity.InviteStatus,
                });
                return true;
            },
        };
        return entity as unknown as MJMeetingParticipantEntity;
    };

    return {
        EntityByName: (name: string) => {
            if (name === 'MJ: Meetings' && options.meetingsEntityId) {
                return { ID: options.meetingsEntityId, Name: 'MJ: Meetings' };
            }
            return undefined;
        },
        GetEntityObject: async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Meetings') {
                return buildMeetingProxy() as unknown as T;
            }
            if (entityName === 'MJ: Meeting Participants') {
                return buildParticipantProxy() as unknown as T;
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
    const internalAttendeeUser = makeUser('55555555-5555-4555-8555-555555555555', 'teammate@mj.dev');
    const providerEntity = makeMJMeetProviderEntity();
    const activePhoneId = '44444444-4444-4444-8444-444444444444';

    beforeEach(() => {
        vi.restoreAllMocks();
        LoadMJMeetProvider();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('enforces layering: MeetingProviders has no livekit-room-core dependency and ServerBootstrap manifests exclude ai-realtime-client (P1-8)', () => {
        const pkgJson = JSON.parse(
            fs.readFileSync(path.join(REPO_ROOT, 'packages/MeetingProviders/package.json'), 'utf-8')
        ) as { dependencies?: Record<string, string> };
        expect(pkgJson.dependencies?.['@memberjunction/livekit-room-core']).toBeUndefined();

        const serverManifest = fs.readFileSync(
            path.join(REPO_ROOT, 'packages/ServerBootstrap/src/generated/mj-class-registrations.ts'),
            'utf-8'
        );
        const liteManifest = fs.readFileSync(
            path.join(REPO_ROOT, 'packages/ServerBootstrapLite/src/generated/mj-class-registrations.ts'),
            'utf-8'
        );
        expect(serverManifest).not.toContain('@memberjunction/ai-realtime-client');
        expect(liteManifest).not.toContain('@memberjunction/ai-realtime-client');
        expect(serverManifest).toContain('MJMeetProvider');
        expect(serverManifest).toContain('MJMeetTranscriptSource');
        expect(liteManifest).toContain('MJMeetProvider');
        expect(liteManifest).toContain('MJMeetTranscriptSource');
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

    it('defaults AccessPolicy to AuthenticatedOnly and rejects Passcode policy without hashed passcode (P1-1)', async () => {
        const store = new Map<string, FakeMeetingRecord>();
        const participants: FakeParticipantRecord[] = [];
        const fakeMd = createFakeMetadataProvider(store, participants);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [] } as RunViewResult)),
        } as unknown as RunView);

        const driver = new MJMeetProvider();
        const startsAt = new Date('2026-12-20T16:00:00.000Z');
        const endsAt = new Date('2026-12-20T16:45:00.000Z');

        // Default when provider DefaultConfiguration omits defaultAccessPolicy
        const bareProvider = makeMJMeetProviderEntity({ DefaultConfiguration: '{}' });
        const created = await driver.CreateMeeting(
            bareProvider,
            {
                Title: 'Secure Default Meeting',
                StartsAt: startsAt,
                EndsAt: endsAt,
            },
            hostUser,
            { MetadataProvider: fakeMd }
        );
        const persisted = store.get(created.ProviderMeetingID.toLowerCase());
        expect(persisted?.AccessPolicy).toBe('AuthenticatedOnly');
        expect(persisted?.AllowPhoneDialIn).toBe(false);
        expect(persisted?.DialInPhoneNumberID).toBeNull();
        expect(persisted?.DialInCode).toBeNull();

        // Passcode on CreateMeeting MUST be rejected
        await expect(
            driver.CreateMeeting(
                providerEntity,
                {
                    Title: 'Invalid Passcode Meeting',
                    StartsAt: startsAt,
                    EndsAt: endsAt,
                    AccessPolicy: 'Passcode',
                },
                hostUser,
                { MetadataProvider: fakeMd }
            )
        ).rejects.toMatchObject({
            name: 'MeetingProviderOperationError',
            Code: 'INVALID_INPUT',
        });

        // Passcode on UpdateMeeting MUST also be rejected
        await expect(
            driver.UpdateMeeting(
                providerEntity,
                created.ProviderMeetingID,
                {
                    Title: 'Escalated to Passcode',
                    StartsAt: startsAt,
                    EndsAt: endsAt,
                    AccessPolicy: 'Passcode',
                },
                hostUser,
                { MetadataProvider: fakeMd }
            )
        ).rejects.toMatchObject({
            name: 'MeetingProviderOperationError',
            Code: 'INVALID_INPUT',
        });
    });

    it('ignores caller DialInCode, allocates server-generated unique PIN, writes Host + Attendee participants, and supports update/cancel (P1-2, P1-3)', async () => {
        const store = new Map<string, FakeMeetingRecord>();
        const participants: FakeParticipantRecord[] = [];
        const fakeMd = createFakeMetadataProvider(store, participants);
        let dialInPinProbes = 0;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Phone Numbers') {
                    return {
                        Success: true,
                        Results: [{ ID: activePhoneId, Number: '+15552345678' }],
                    } as RunViewResult;
                }
                if (params.EntityName === 'MJ: Users') {
                    return {
                        Success: true,
                        Results: [{ ID: internalAttendeeUser.ID, Email: internalAttendeeUser.Email }],
                    } as RunViewResult;
                }
                if (params.EntityName === 'MJ: Meetings') {
                    if (params.ExtraFilter?.includes('DialInCode =')) {
                        dialInPinProbes++;
                        // Simulate one PIN collision on first probe, clean on second
                        if (dialInPinProbes === 1) {
                            return { Success: true, Results: [{ ID: 'existing-active-meeting' }] } as RunViewResult;
                        }
                        return { Success: true, Results: [] } as RunViewResult;
                    }
                    const match = params.ExtraFilter?.match(/JoinCode = '([^']+)'/);
                    if (match) {
                        const code = match[1];
                        const found = [...store.values()].filter((m) => m.JoinCode === code);
                        return { Success: true, Results: found } as RunViewResult;
                    }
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
                AccessPolicy: 'InvitedOnly',
                WaitingRoomEnabled: true,
                RecordingPolicy: 'Automatic',
                AllowPhoneDialIn: true,
                // Caller tries to supply a hijack PIN — MUST be ignored
                DialInCode: '000000',
                Attendees: [
                    { Email: hostUser.Email, FullName: 'Duplicate Host' },
                    { Email: internalAttendeeUser.Email, FullName: 'Teammate' },
                    { Email: 'guest@partner.example', FullName: 'External Partner' },
                    { Email: 'GUEST@partner.example', FullName: 'Duplicate External' },
                ],
            },
            hostUser,
            { CredentialResolver: fakeResolver, MetadataProvider: fakeMd }
        );

        expect(resolveSpy).not.toHaveBeenCalled();
        expect(created.CredentialMode).toBe('Native');
        expect(created.MeetingProviderID).toBe(MEETING_PROVIDER_IDS.MJ_MEET);
        expect(created.JoinURL).toMatch(/^https:\/\/app\.mj\.dev\/meet\/[A-Z0-9]{10}$/);

        const persisted = store.get(created.ProviderMeetingID.toLowerCase());
        expect(persisted).toBeDefined();
        expect(persisted?.JoinCode?.length).toBe(MJ_MEET_JOIN_CODE_LENGTH);
        expect(persisted?.SourceEntityID).toBe('33333333-3333-4333-8333-333333333333');
        expect(persisted?.SourceRecordID).toBe('DEAL-9001');
        expect(persisted?.WaitingRoomEnabled).toBe(true);
        expect(persisted?.AccessPolicy).toBe('InvitedOnly');
        expect(persisted?.AllowPhoneDialIn).toBe(true);
        expect(persisted?.DialInPhoneNumberID).toBe(activePhoneId);
        expect(persisted?.DialInCode).toMatch(/^\d{6}$/);
        expect(persisted?.DialInCode).not.toBe('000000');
        expect(dialInPinProbes).toBe(2);
        expect(created.DialInDetails).toContain(`tel:+15552345678,,${persisted!.DialInCode}#`);

        // Verify Host + internal Attendee + external Guest participant rows were written
        expect(participants).toHaveLength(3);
        expect(participants[0]).toMatchObject({
            MeetingID: created.ProviderMeetingID,
            UserID: hostUser.ID,
            Role: 'Host',
            InviteStatus: 'Accepted',
        });
        expect(participants[1]).toMatchObject({
            MeetingID: created.ProviderMeetingID,
            UserID: internalAttendeeUser.ID,
            Role: 'Attendee',
            InviteStatus: 'Invited',
        });
        expect(participants[2]).toMatchObject({
            MeetingID: created.ProviderMeetingID,
            UserID: null,
            ExternalEmail: 'guest@partner.example',
            ExternalName: 'External Partner',
            Role: 'Attendee',
            InviteStatus: 'Invited',
        });

        // Populate DialInPhoneNumber view field as SQL view would
        if (persisted) {
            persisted.DialInPhoneNumber = '+15552345678';
        }

        const fetched = await driver.GetMeeting(providerEntity, created.ProviderMeetingID, hostUser, {
            CredentialResolver: fakeResolver,
            MetadataProvider: fakeMd,
        });
        expect(fetched?.Title).toBe('Deal Review Call');
        expect(fetched?.DialInTelUri).toBe(`tel:+15552345678,,${persisted!.DialInCode}#`);
        expect(fetched?.SourceRecordID).toBe('DEAL-9001');

        // Update disabling phone dial-in MUST clear both DialInPhoneNumberID and DialInCode
        await driver.UpdateMeeting(
            providerEntity,
            created.ProviderMeetingID,
            {
                Title: 'Deal Review Call (Updated)',
                StartsAt: new Date('2026-12-20T17:00:00.000Z'),
                EndsAt: new Date('2026-12-20T17:30:00.000Z'),
                AllowPhoneDialIn: false,
                DialInCode: '999999',
            },
            hostUser,
            { CredentialResolver: fakeResolver, MetadataProvider: fakeMd }
        );
        const updated = store.get(created.ProviderMeetingID.toLowerCase());
        expect(updated?.Title).toBe('Deal Review Call (Updated)');
        expect(updated?.AllowPhoneDialIn).toBe(false);
        expect(updated?.DialInPhoneNumberID).toBeNull();
        expect(updated?.DialInCode).toBeNull();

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

    it('fails closed when AllowPhoneDialIn is true with no active phone number and rolls back meeting if host participant save fails (P1-2, P1-3)', async () => {
        const store = new Map<string, FakeMeetingRecord>();
        const fakeMd = createFakeMetadataProvider(store, [], { failHostParticipantSave: true });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [] } as RunViewResult)),
        } as unknown as RunView);

        const driver = new MJMeetProvider();
        const startsAt = new Date('2026-12-20T16:00:00.000Z');
        const endsAt = new Date('2026-12-20T16:45:00.000Z');

        // AllowPhoneDialIn=true with 0 active phone numbers -> NOT_CONFIGURED before saving meeting
        await expect(
            driver.CreateMeeting(
                providerEntity,
                {
                    Title: 'No Phone Line Meeting',
                    StartsAt: startsAt,
                    EndsAt: endsAt,
                    AllowPhoneDialIn: true,
                },
                hostUser,
                { MetadataProvider: fakeMd }
            )
        ).rejects.toMatchObject({
            name: 'MeetingProviderOperationError',
            Code: 'NOT_CONFIGURED',
        });
        expect(store.size).toBe(0);

        // Host participant save failure rolls back (deletes) the newly created meeting
        await expect(
            driver.CreateMeeting(
                providerEntity,
                {
                    Title: 'Rollback Test Meeting',
                    StartsAt: startsAt,
                    EndsAt: endsAt,
                },
                hostUser,
                { MetadataProvider: fakeMd }
            )
        ).rejects.toMatchObject({
            name: 'MeetingProviderOperationError',
            Code: 'PROVIDER_ERROR',
        });
        expect(store.size).toBe(0);
    });
});

describe('MJMeetTranscriptSource', () => {
    const hostUser = makeUser('11111111-1111-4111-8111-111111111111', 'host@mj.dev');
    const providerEntity = makeMJMeetProviderEntity();

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns NotReady and never caches partial Streaming/Processing/Failed transcripts (P1-4)', async () => {
        const meetingId = 'aaaaaaaa-1111-4111-8111-111111111111';
        const transcriptId = 'bbbbbbbb-2222-4222-8222-222222222222';
        const store = new Map<string, FakeMeetingRecord>();
        const fakeMd = createFakeMetadataProvider(store);

        for (const nonReadyStatus of ['Streaming', 'Processing', 'Pending', 'Failed'] as const) {
            vi.restoreAllMocks();
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Meetings') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: meetingId,
                                    Title: 'Live Call In Progress',
                                    Status: nonReadyStatus === 'Streaming' ? 'Live' : 'Ended',
                                    JoinCode: 'LIVE234567',
                                    TranscriptID: transcriptId,
                                    CaptionsFileID: 'FILE-CAPTIONS-1',
                                    ConversationID: null,
                                    StartedAt: new Date('2026-12-15T15:00:00.000Z'),
                                    EndedAt: null,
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
                                    Title: 'Partial Transcript',
                                    LanguageCode: 'en-US',
                                    DurationMs: 5000,
                                    Status: nonReadyStatus,
                                    ActiveTranscriptionRunID: nonReadyStatus === 'Pending' ? null : 'RUN-PARTIAL',
                                },
                            ],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                }),
            } as unknown as RunView);

            const persistSpy = vi.fn();
            const fakePersistence: ITranscriptPersistenceStore = {
                FindExistingByExternalKey: vi.fn().mockResolvedValue(null),
                PersistTranscript: persistSpy,
            };

            // Zero-arg constructor (ClassFactory path) must respect options.MetadataProvider
            const source = new MJMeetTranscriptSource();
            const result = await source.RetrieveAndPersist(
                { JoinUrl: 'https://app.mj.dev/meet/LIVE234567', MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET },
                providerEntity,
                hostUser,
                {
                    PersistenceStore: fakePersistence,
                    MetadataProvider: fakeMd,
                    Retry: { MaxAttempts: 1, InitialDelayMs: 0 },
                }
            );

            expect(result.Status).toBe('NotReady');
            expect(result.TranscriptID).toBeNull();
            expect(persistSpy).not.toHaveBeenCalled();
        }
    });

    it('returns finalized Ready native transcript directly with run-scoped key and filters fallback lookup by HostEntityID + OrderBy (P1-4)', async () => {
        const meetingId = 'aaaaaaaa-1111-4111-8111-111111111111';
        const transcriptId = 'bbbbbbbb-2222-4222-8222-222222222222';
        const meetingsEntityId = 'eeeeeeee-0000-4000-8000-000000000001';
        const store = new Map<string, FakeMeetingRecord>();
        const fakeMd = createFakeMetadataProvider(store, [], { meetingsEntityId });

        const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string }> = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; OrderBy?: string }) => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: Meetings') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: meetingId,
                                Title: 'Weekly Engineering Sync',
                                Status: 'Ended',
                                JoinCode: 'ABCD234567',
                                TranscriptID: null, // Exercises fallback HostEntityID + HostRecordID + OrderBy lookup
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
                                ActiveTranscriptionRunID: 'RUN-2',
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
        const persistSpy = vi.fn();
        const fakePersistence: ITranscriptPersistenceStore = {
            FindExistingByExternalKey: vi.fn().mockResolvedValue(null),
            PersistTranscript: persistSpy,
        };

        // Zero-arg constructor exercises options.MetadataProvider threading
        const source = new MJMeetTranscriptSource();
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
        expect(persistSpy).not.toHaveBeenCalled();
        expect(result.Status).toBe('Ready');
        expect(result.TranscriptID).toBe(transcriptId);
        expect(result.TranscriptionRunID).toBe('RUN-2');
        expect(result.ExternalTranscriptKey).toBe(
            `mj-meet:${meetingId}:transcript:${transcriptId}:run:RUN-2`
        );
        expect(result.SegmentCount).toBe(2);
        expect(result.Speakers).toEqual(['Alice', 'Bob']);
        expect(result.PlainText).toContain('Alice: Welcome to the weekly engineering sync.');
        expect(result.PlainText).toContain('Bob: All Slice 8 widgets are passing cleanly.');

        // Verify fallback MJ: Transcripts lookup filtered by HostEntityID, Status = 'Ready', ActiveTranscriptionRunID, and deterministic OrderBy
        const transcriptQuery = runViewCalls.find((c) => c.EntityName === 'MJ: Transcripts');
        expect(transcriptQuery?.ExtraFilter).toContain(`HostEntityID = '${meetingsEntityId}'`);
        expect(transcriptQuery?.ExtraFilter).toContain(`HostRecordID = '${meetingId}'`);
        expect(transcriptQuery?.ExtraFilter).toContain("Status = 'Ready'");
        expect(transcriptQuery?.ExtraFilter).toContain('ActiveTranscriptionRunID IS NOT NULL');
        expect(transcriptQuery?.OrderBy).toBe('__mj_CreatedAt DESC');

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
            hostUser,
            null,
            fakeMd
        );
        expect(catalog).toHaveLength(1);
        expect(catalog[0].DownloadUrl).toBe('https://storage.mj.dev/signed/captions.vtt');
        expect(catalog[0].MediaKind).toBe('transcript');

        const sampleFileCheck: Pick<MJFileEntity, 'ID'> = { ID: catalog[0].ProviderRecordingID };
        expect(sampleFileCheck.ID).toBe('FILE-CAPTIONS-1');
    });
});
