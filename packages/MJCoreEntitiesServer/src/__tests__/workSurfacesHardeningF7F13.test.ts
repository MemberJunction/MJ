import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import {
    ERR_USER_OPTED_OUT_STICKY,
    FindDirectMessageChannelIds,
    IsDirectMessageChannelId,
    type MJWorkActivityEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_ID,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    ValidateSelectedChannelsJson,
    WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    MJUserWorkSurfacePreferenceEntityServer,
    PurgeWorkSurfaceActivityAndSubscription,
    SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS,
    ValidateUserWorkSurfacePreferenceClientMutation,
} from '../custom/MJUserWorkSurfacePreferenceEntityServer.server';
import {
    AdminSetWorkSurfaceOptInForUser,
    DisconnectWorkSurfacePreferenceForUser,
} from '../custom/workSurfaceOperations';
import {
    SERVER_ONLY_WORK_ACTIVITY_FIELDS,
    ValidateWorkActivityClientMutation,
} from '../custom/MJWorkActivityEntityServer.server';
import {
    ComputeRemovedChannelIds,
    DoesStoredWorkActivityMatchExclusions,
    HasAddedExclusions,
    PurgeActivitiesForDeselectedChannels,
    PurgeActivitiesMatchingExclusions,
    PurgeDirectMessageActivities,
    PurgeWorkSurfaceHomeThreadNotes,
} from '../custom/workSurfaceCleanup';

const SYSTEM_USER_ID = '11111111-1111-4111-8111-111111111111';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const ADMIN_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, type: UserInfo['Type'] = 'User'): UserInfo {
    return {
        ID: id,
        Name: `User ${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.com`,
        Type: type,
        UserRoles: [],
    } as UserInfo;
}

describe('Work Surfaces Hardening Server & Migration Guards (F7, F8, F10, F12, F13)', () => {
    it('F7 & F8: ships forward migration V202612061100 (SS & PG) with inline owner-only permissions, RLS filters, TrackRecordChanges=0, and RecordChange cleanup', () => {
        const repoRoot = path.resolve(__dirname, '../../../..');
        const ssPath = path.join(
            repoRoot,
            'migrations/v6/V202612061100__v6.3.x__WorkSurfaces_Permissions_And_RecordChanges_Hardening.sql'
        );
        const pgPath = path.join(
            repoRoot,
            'migrations-pg/v6/V202612061100__v6.3.x__WorkSurfaces_Permissions_And_RecordChanges_Hardening.pg.sql'
        );

        expect(existsSync(ssPath)).toBe(true);
        expect(existsSync(pgPath)).toBe(true);

        const ssSql = readFileSync(ssPath, 'utf8');
        const pgSql = readFileSync(pgPath, 'utf8');

        // F7: Owner-only RLS filters seeded inline
        expect(ssSql).toContain('A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142');
        expect(ssSql).toContain('B3F604EA-5C89-4073-AD94-806E3C1B9253');
        expect(pgSql.toLowerCase()).toContain('a2e5f3d9-4b78-4f62-9c83-7f5d2b0a8142');
        expect(pgSql.toLowerCase()).toContain('b3f604ea-5c89-4073-ad94-806e3c1b9253');

        // F7: EntityPermission locked down inline for UI, Developer, Integration, System
        expect(ssSql).toContain('EntityPermission');
        expect(pgSql).toContain('EntityPermission');

        // F8: TrackRecordChanges = 0 and RecordChange cleanup in both dialects
        expect(ssSql).toMatch(/TrackRecordChanges\]\s*=\s*0/i);
        expect(pgSql).toMatch(/TrackRecordChanges"\s*=\s*FALSE/i);
        expect(ssSql).toMatch(/DELETE\s+FROM.*RecordChange/i);
        expect(pgSql).toMatch(/DELETE\s+FROM.*RecordChange/i);

        // F8: Declarative metadata also sets TrackRecordChanges = false
        const metaJson = JSON.parse(
            readFileSync(path.join(repoRoot, 'metadata/entities/.cos-work-surfaces-entities.json'), 'utf8')
        ) as Array<{ fields: { Name: string; TrackRecordChanges?: boolean } }>;
        const prefMeta = metaJson.find((e) => e.fields.Name === 'MJ: User Work Surface Preferences');
        const actMeta = metaJson.find((e) => e.fields.Name === 'MJ: Work Activities');
        expect(prefMeta?.fields.TrackRecordChanges).toBe(false);
        expect(actMeta?.fields.TrackRecordChanges).toBe(false);
    });

    it('F10 (R4): disconnect keeps Home Thread notes by default and deletes them only when DeleteHomeThreadNotes is true', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const deletedDetailIds: string[] = [];
        const makeActRow = (id: string, detailId: string | null): MJWorkActivityEntity =>
            ({
                ID: id,
                OwnerUserID: ALICE_ID,
                ConversationDetailID: detailId,
                Delete: vi.fn(async () => true),
            }) as unknown as MJWorkActivityEntity;

        const mockProvider = {
            ProviderType: 'Database',
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversation Details') {
                    return {
                        ID: 'cd-obs-1',
                        UserID: ALICE_ID,
                        SourceTypeID: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
                        Load: vi.fn(async (id: string) => id === 'cd-obs-1'),
                        Delete: vi.fn(async () => {
                            deletedDetailIds.push('cd-obs-1');
                            return true;
                        }),
                    };
                }
                return {
                    Load: vi.fn(async () => true),
                    Delete: vi.fn(async () => true),
                };
            }),
        } as unknown as IMetadataProvider;

        // Default (R4): keeps Home Thread notes
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi
                .fn()
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [makeActRow('act-1', 'cd-obs-1')],
                })
                .mockResolvedValueOnce({ Success: true, TotalRowCount: 0 }),
        } as unknown as RunView);

        const defaultRes = await PurgeWorkSurfaceActivityAndSubscription(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
        });
        expect(defaultRes.DeletedActivities).toBe(1);
        expect(deletedDetailIds).toEqual([]);

        // Explicit opt-in: DeleteHomeThreadNotes = true deletes referenced observed note
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi
                .fn()
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [makeActRow('act-2', 'cd-obs-1')],
                })
                .mockResolvedValueOnce({ Success: true, TotalRowCount: 0 }),
        } as unknown as RunView);

        const withNotesRes = await PurgeWorkSurfaceActivityAndSubscription(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
            DeleteHomeThreadNotes: true,
        } as Parameters<typeof PurgeWorkSurfaceActivityAndSubscription>[1] & {
            DeleteHomeThreadNotes?: boolean;
        });
        expect(withNotesRes.DeletedActivities).toBe(1);
        expect(deletedDetailIds).toEqual(['cd-obs-1']);
        vi.restoreAllMocks();
    });

    it('F12 (R1/R3) & F13: allows admin opt-in for enterprise rollouts (R1), blocks admin DM enable (R3), blocks non-admin cross-user edits, enforces org daily cap ceiling, and refuses DM IDs in SelectedChannelsJSON', () => {
        const cleanManaged = SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
            Name,
            Dirty: false,
        }));

        // Non-admin Bob still cannot create/edit Alice's preference
        const bobRefusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: BOB_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            maxDailyCostCapUSD: 1.0,
            includeDirectMessages: false,
            selectedChannelsJSON: null,
            serverManagedFieldStates: cleanManaged,
        } as Parameters<typeof ValidateUserWorkSurfacePreferenceClientMutation>[0]);
        expect(bobRefusal).not.toBeNull();

        // R1: Admin (Owner) CAN opt Alice into a work surface (with DMs off)
        const adminOptIn = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: true,
            contextUserId: ADMIN_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            maxDailyCostCapUSD: 1.0,
            includeDirectMessages: false,
            selectedChannelsJSON: null,
            serverManagedFieldStates: cleanManaged,
        } as Parameters<typeof ValidateUserWorkSurfacePreferenceClientMutation>[0]);
        expect(adminOptIn).toBeNull();

        // F13: Non-admin user cannot raise DailyCostCapUSD above org-admin ceiling
        const overCapRefusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: true,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 50.0,
            maxDailyCostCapUSD: 1.0,
            includeDirectMessages: false,
            selectedChannelsJSON: null,
            serverManagedFieldStates: cleanManaged,
        } as Parameters<typeof ValidateUserWorkSurfacePreferenceClientMutation>[0]);
        expect(overCapRefusal).toMatch(/ceiling|cap/i);

        // F13: Direct-message IDs inside SelectedChannelsJSON are refused fail-closed
        const dmChannelRefusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: true,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            maxDailyCostCapUSD: 1.0,
            includeDirectMessages: false,
            selectedChannelsJSON: JSON.stringify([{ id: 'D01234567', name: 'dm' }]),
            serverManagedFieldStates: cleanManaged,
        } as Parameters<typeof ValidateUserWorkSurfacePreferenceClientMutation>[0]);
        expect(dmChannelRefusal).toMatch(/direct-message|IncludeDirectMessages/i);

        // Teams team UUID starting with 'd' + valid channel suffix is allowed, while DM suffixes are refused
        expect(IsDirectMessageChannelId('d51bb773-621f-4c0b-a945-0b284f9d2055::19:abc@thread.tacv2')).toBe(false);
        expect(IsDirectMessageChannelId('C_ENG')).toBe(false);
        expect(IsDirectMessageChannelId('team-1/chan-2')).toBe(false);
        expect(IsDirectMessageChannelId('D01234567')).toBe(true);
        expect(IsDirectMessageChannelId('19:alice_bob@unq.gbl.spaces')).toBe(true);
        expect(IsDirectMessageChannelId('team-1::19:alice_bob@unq.gbl.spaces')).toBe(true);
        expect(IsDirectMessageChannelId('team-1::19:group@thread.v2')).toBe(true);
        expect(
            FindDirectMessageChannelIds(
                JSON.stringify([
                    { id: 'C_ENG' },
                    { id: '19:alice_bob@unq.gbl.spaces' },
                ])
            )
        ).toEqual(['19:alice_bob@unq.gbl.spaces']);

        // F12: Admin (Owner) STILL has zero mutation access to another user's WorkActivity rows
        const adminActivityRefusal = ValidateWorkActivityClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: ADMIN_ID,
            preSaveOwnerUserId: ALICE_ID,
            currentOwnerUserId: ALICE_ID,
            isObservedContent: true,
            attentionStatus: 'Dismissed',
            attentionStatusDirty: true,
            serverOnlyFieldStates: SERVER_ONLY_WORK_ACTIVITY_FIELDS.map((Name) => ({
                Name,
                Dirty: false,
            })),
        });
        expect(adminActivityRefusal).toContain('own work activity');
    });

    it('F10: purges covered WorkActivity rows when toggling DMs off, deselecting channels, or adding exclusions, and protects non-observed Home Thread notes', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const deletedIds: string[] = [];
        const makeRow = (
            id: string,
            fields: Partial<MJWorkActivityEntity>
        ): MJWorkActivityEntity =>
            ({
                ID: id,
                OwnerUserID: ALICE_ID,
                ...fields,
                Delete: vi.fn(async () => {
                    deletedIds.push(id);
                    return true;
                }),
            }) as unknown as MJWorkActivityEntity;

        const mockProvider = { ProviderType: 'Database' } as unknown as IMetadataProvider;

        // 1. Toggling DMs off purges Direct Message rows
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi
                .fn()
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [makeRow('dm-1', { ActivityKind: 'Direct Message' })],
                })
                .mockResolvedValueOnce({ Success: true, TotalRowCount: 0 }),
        } as unknown as RunView);
        const dmPurged = await PurgeDirectMessageActivities(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000005',
            SystemUser: sysUser,
        });
        expect(dmPurged).toBe(1);
        expect(deletedIds).toEqual(['dm-1']);

        // 2. Deselecting a channel purges only removed channel rows (supporting team::chan and team/chan)
        const removed = ComputeRemovedChannelIds(
            JSON.stringify([
                { id: 'team-1::chan-keep' },
                { id: 'team-1/chan-drop' },
            ]),
            JSON.stringify([{ id: 'team-1::chan-keep' }])
        );
        expect(removed).toEqual(['team-1/chan-drop']);

        deletedIds.length = 0;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValueOnce({
                Success: true,
                Results: [
                    makeRow('ch-keep', { ChannelOrFolderKey: 'team-1::chan-keep' }),
                    makeRow('ch-drop', { ChannelOrFolderKey: 'team-1::chan-drop' }),
                ],
            }),
        } as unknown as RunView);
        const chanPurged = await PurgeActivitiesForDeselectedChannels(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000006',
            RemovedChannelIds: removed,
            SystemUser: sysUser,
        });
        expect(chanPurged).toBe(1);
        expect(deletedIds).toEqual(['ch-drop']);

        // 3. Adding exclusions retroactively purges matching rows while preserving unrelated rows
        expect(
            HasAddedExclusions(
                JSON.stringify({ senders: ['a@x.com'] }),
                JSON.stringify({ senders: ['a@x.com', 'hr@corp.com'], domains: ['secret.example'] })
            )
        ).toBe(true);
        expect(
            DoesStoredWorkActivityMatchExclusions(
                {
                    ChannelOrFolderKey: 'Inbox',
                    SensitivityLabel: 'Normal',
                    ParticipantsJSON: JSON.stringify([{ address: 'ceo@secret.example', role: 'from' }]),
                },
                { domains: ['secret.example'] }
            )
        ).toBe(true);

        deletedIds.length = 0;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValueOnce({
                Success: true,
                Results: [
                    makeRow('act-excluded-domain', {
                        ChannelOrFolderKey: 'Inbox',
                        SensitivityLabel: 'normal',
                        ParticipantsJSON: JSON.stringify([{ address: 'ceo@secret.example', role: 'from' }]),
                    }),
                    makeRow('act-keep', {
                        ChannelOrFolderKey: 'Inbox',
                        SensitivityLabel: 'normal',
                        ParticipantsJSON: JSON.stringify([{ address: 'peer@company.com', role: 'from' }]),
                    }),
                ],
            }),
        } as unknown as RunView);
        const exclPurged = await PurgeActivitiesMatchingExclusions(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
            ExclusionsJSON: JSON.stringify({ domains: ['secret.example'] }),
            SystemUser: sysUser,
        });
        expect(exclPurged).toBe(1);
        expect(deletedIds).toEqual(['act-excluded-domain']);

        // 4. PurgeWorkSurfaceHomeThreadNotes refuses non-observed or other-user ConversationDetail rows
        const deletedNoteIds: string[] = [];
        const noteRows: Record<string, { UserID: string; SourceTypeID: string | null }> = {
            'cd-user-turn': { UserID: ALICE_ID, SourceTypeID: null },
            'cd-bob-note': { UserID: BOB_ID, SourceTypeID: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID },
            'cd-alice-obs': { UserID: ALICE_ID, SourceTypeID: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID },
        };
        const noteProvider = {
            GetEntityObject: vi.fn(async () => {
                let currentId = '';
                return {
                    get UserID(): string {
                        return noteRows[currentId]?.UserID ?? '';
                    },
                    get SourceTypeID(): string | null {
                        return noteRows[currentId]?.SourceTypeID ?? null;
                    },
                    Load: vi.fn(async (id: string) => {
                        currentId = id;
                        return Boolean(noteRows[id]);
                    }),
                    Delete: vi.fn(async () => {
                        deletedNoteIds.push(currentId);
                        return true;
                    }),
                };
            }),
        } as unknown as IMetadataProvider;

        const notesDeleted = await PurgeWorkSurfaceHomeThreadNotes(noteProvider, {
            UserID: ALICE_ID,
            ConversationDetailIDs: ['cd-user-turn', 'cd-bob-note', 'cd-alice-obs'],
            SystemUser: sysUser,
        });
        expect(notesDeleted).toBe(1);
        expect(deletedNoteIds).toEqual(['cd-alice-obs']);
        vi.restoreAllMocks();
    });

    it('I3/I4: SelectedChannelsJSON fails closed on malformed JSON, non-arrays, bare strings, non-string IDs, whitespace/lowercase DM IDs, and composite DM IDs', () => {
        expect(ValidateSelectedChannelsJson(null).Valid).toBe(true);
        expect(ValidateSelectedChannelsJson('[]').Valid).toBe(true);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: 'C01234567' }])).Valid).toBe(true);
        expect(
            ValidateSelectedChannelsJson(
                JSON.stringify([{ id: 'd51bb773-621f-4c0b-a945-0b284f9d2055::19:abc@thread.tacv2' }])
            ).Valid
        ).toBe(true);

        expect(ValidateSelectedChannelsJson('{not-json').Valid).toBe(false);
        expect(ValidateSelectedChannelsJson('{}').Valid).toBe(false);
        expect(ValidateSelectedChannelsJson('["D01234567"]').Valid).toBe(false);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: 123 }])).Valid).toBe(false);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: '   ' }])).Valid).toBe(false);

        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: ' D01234567 ' }])).Valid).toBe(false);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: 'd01234567' }])).Valid).toBe(false);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: 'T123::D0456' }])).Valid).toBe(false);
        expect(ValidateSelectedChannelsJson(JSON.stringify([{ id: 'x/D0456' }])).Valid).toBe(false);
    });

    it('I5 & I6: transition-aware R3/cost-cap checks never lock out legitimate saves, while admins cannot strip owner exclusions or widen channels', () => {
        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: true,
                contextUserId: ADMIN_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 1.0,
                maxDailyCostCapUSD: 1.0,
                includeDirectMessages: true,
                previousIncludeDirectMessages: true,
                serverManagedFieldStates: [],
            })
        ).toBeNull();

        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 5.0,
                dailyCostCapDirty: false,
                previousDailyCostCapUSD: 5.0,
                maxDailyCostCapUSD: 2.0,
                includeDirectMessages: false,
                serverManagedFieldStates: [],
            })
        ).toBeNull();

        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 6.0,
                dailyCostCapDirty: true,
                previousDailyCostCapUSD: 5.0,
                maxDailyCostCapUSD: 2.0,
                includeDirectMessages: false,
                serverManagedFieldStates: [],
            })
        ).toContain('exceeds the organization daily ceiling');

        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: true,
                contextUserId: ADMIN_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 1.0,
                maxDailyCostCapUSD: 1.0,
                exclusionsJSON: JSON.stringify({ excludePrivateEvents: false }),
                previousExclusionsJSON: JSON.stringify({ excludePrivateEvents: true }),
                serverManagedFieldStates: [],
            })
        ).toContain('excludePrivateEvents');

        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: true,
                contextUserId: ADMIN_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 1.0,
                maxDailyCostCapUSD: 1.0,
                exclusionsJSON: JSON.stringify({ senders: [] }),
                previousExclusionsJSON: JSON.stringify({ senders: ['hr@company.com'] }),
                serverManagedFieldStates: [],
            })
        ).toContain('remove existing');

        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: true,
                contextUserId: ADMIN_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                dailyCostCapUSD: 1.0,
                maxDailyCostCapUSD: 1.0,
                selectedChannelsJSON: JSON.stringify([{ id: 'C_ENG' }, { id: 'C_EXTRA' }]),
                previousSelectedChannelsJSON: JSON.stringify([{ id: 'C_ENG' }]),
                serverManagedFieldStates: [],
            })
        ).toContain('add new channels');
    });

    it('I7 & I2: AdminSetWorkSurfaceOptInForUser enforces Owner-only + System RLS upsert + R3, and DisconnectWorkSurfacePreferenceForUser honors R4', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const adminUser = makeUser(ADMIN_ID, 'Owner          ' as UserInfo['Type']); // NCHAR(15)-padded DB value
        const aliceUser = makeUser(ALICE_ID, 'User');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const surfaceTypeId = 'C4100001-8A2B-4E91-9D31-000000000001';
        const savedPrefs: Array<Record<string, unknown>> = [];
        const savedAuditLogs: Array<Record<string, unknown>> = [];

        const storedPref: Record<string, unknown> = {
            ID: 'pref-admin-created',
            UserID: '',
            WorkSurfaceTypeID: '',
            IsEnabled: false,
            IncludeDirectMessages: false,
            UserConnectedAccountID: null,
            DailyCostCapUSD: 1.0,
            ExclusionsJSON: null,
            SelectedChannelsJSON: null,
            SubscriptionID: null,
            SyncCursor: null,
            AdminOptedInByUserID: null,
            AdminOptedInAt: null,
            UserOptedOutAt: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                savedPrefs.push({ ...storedPref });
                return true;
            }),
        };

        const mockProvider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return {
                        ID: surfaceTypeId,
                        Name: 'Microsoft 365 Mail',
                        IsActive: true,
                        IsEnabledForOrg: true,
                        ConnectedAccountProvider: null,
                        DefaultDailyCostCapUSD: 1.0,
                        Load: vi.fn(async () => true),
                    };
                }
                if (entityName === 'MJ: Audit Logs') {
                    const auditObj: Record<string, unknown> = {
                        ID: 'audit-opt-in-1',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedAuditLogs.push({ ...auditObj });
                            return true;
                        }),
                    };
                    return auditObj;
                }
                return storedPref;
            }),
        } as unknown as IMetadataProvider;

        let existingPrefRow: Record<string, unknown> | null = null;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return { Success: true, Results: existingPrefRow ? [existingPrefRow] : [] };
                }
                if (params.ResultType === 'count_only') {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const nonAdminRes = await AdminSetWorkSurfaceOptInForUser(mockProvider, aliceUser, {
            TargetUserID: BOB_ID,
            WorkSurfaceTypeID: surfaceTypeId,
            IsEnabled: true,
        });
        expect(nonAdminRes.Success).toBe(false);

        // (a) Initial admin opt-in succeeds, stamps AdminOptedInByUserID + AdminOptedInAt, and writes durable AuditLog
        const adminRes = await AdminSetWorkSurfaceOptInForUser(mockProvider, adminUser, {
            TargetUserID: ALICE_ID,
            WorkSurfaceTypeID: surfaceTypeId,
            IsEnabled: true,
        });
        expect(adminRes.Success).toBe(true);
        expect(adminRes.Created).toBe(true);
        expect(adminRes.AuditLogID).toBe('audit-opt-in-1');
        expect(savedPrefs[0]?.IsEnabled).toBe(true);
        expect(savedPrefs[0]?.IncludeDirectMessages).toBe(false);
        expect(savedPrefs[0]?.AdminOptedInByUserID).toBe(ADMIN_ID);
        expect(savedPrefs[0]?.AdminOptedInAt).toBeInstanceOf(Date);
        expect(savedAuditLogs).toHaveLength(1);
        expect(savedAuditLogs[0]?.AuditLogTypeID).toBe(WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID);
        expect(savedAuditLogs[0]?.UserID).toBe(ADMIN_ID);
        expect(savedAuditLogs[0]?.EntityID).toBe(USER_WORK_SURFACE_PREFERENCE_ENTITY_ID);
        expect(savedAuditLogs[0]?.RecordID).toBe('pref-admin-created');
        expect(String(savedAuditLogs[0]?.Details)).toContain(ALICE_ID);

        // (b) User explicitly opts out (stamps UserOptedOutAt), then (c) admin re-enable is refused with ERR_USER_OPTED_OUT_STICKY
        storedPref.IsEnabled = false;
        storedPref.AdminOptedInByUserID = null;
        storedPref.AdminOptedInAt = null;
        storedPref.UserOptedOutAt = new Date('2026-12-06T12:00:00Z');
        existingPrefRow = storedPref;

        const adminReEnableRes = await AdminSetWorkSurfaceOptInForUser(mockProvider, adminUser, {
            TargetUserID: ALICE_ID,
            WorkSurfaceTypeID: surfaceTypeId,
            IsEnabled: true,
        });
        expect(adminReEnableRes.Success).toBe(false);
        expect(adminReEnableRes.ErrorCode).toBe(ERR_USER_OPTED_OUT_STICKY);
        expect(adminReEnableRes.ErrorMessage).toContain(ERR_USER_OPTED_OUT_STICKY);

        // Admin cannot directly clear server-managed UserOptedOutAt / AdminOptedInByUserID / AdminOptedInAt
        expect(SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS).toContain('UserOptedOutAt');
        expect(SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS).toContain('AdminOptedInByUserID');
        expect(SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS).toContain('AdminOptedInAt');
        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: true,
                contextUserId: ADMIN_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                isEnabled: true,
                previousIsEnabled: false,
                userOptedOutAt: storedPref.UserOptedOutAt as Date,
                dailyCostCapUSD: 1.0,
                serverManagedFieldStates: SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
                    Name,
                    Dirty: Name === 'UserOptedOutAt',
                })),
            })
        ).toContain(ERR_USER_OPTED_OUT_STICKY);

        // (d) Owning user switching themselves back on is allowed even after sticky opt-out
        expect(
            ValidateUserWorkSurfacePreferenceClientMutation({
                isSaved: true,
                isSystemUser: false,
                isAdminUser: false,
                contextUserId: ALICE_ID,
                preSaveUserId: ALICE_ID,
                currentUserId: ALICE_ID,
                workSurfaceTypeDirty: false,
                isEnabled: true,
                previousIsEnabled: false,
                userOptedOutAt: storedPref.UserOptedOutAt as Date,
                dailyCostCapUSD: 1.0,
                maxDailyCostCapUSD: 1.0,
                serverManagedFieldStates: SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
                    Name,
                    Dirty: false,
                })),
            })
        ).toBeNull();

        const discPref = {
            ID: 'pref-disc-1',
            UserID: ALICE_ID,
            WorkSurfaceTypeID: surfaceTypeId,
            IsEnabled: true,
            IncludeDirectMessages: true,
            SubscriptionID: null,
            SyncCursor: 'cursor-1',
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const discProvider = {
            GetEntityObject: vi.fn(async () => discPref),
        } as unknown as IMetadataProvider;

        const bobDisc = await DisconnectWorkSurfacePreferenceForUser(discProvider, makeUser(BOB_ID, 'User'), {
            PreferenceID: 'pref-disc-1',
        });
        expect(bobDisc.Success).toBe(false);

        const aliceDisc = await DisconnectWorkSurfacePreferenceForUser(discProvider, aliceUser, {
            PreferenceID: 'pref-disc-1',
            DeleteHomeThreadNotes: false,
        });
        expect(aliceDisc.Success).toBe(true);
        expect(discPref.IsEnabled).toBe(false);
        expect(discPref.IncludeDirectMessages).toBe(false);
        expect(aliceDisc.DeletedHomeThreadNotes).toBe(0);

        // Non-self admin cannot invoke owner-only DisconnectWorkSurfacePreferenceForUser (nor delete Home Thread notes)
        const adminDeleteNotesRefused = await DisconnectWorkSurfacePreferenceForUser(discProvider, adminUser, {
            PreferenceID: 'pref-disc-1',
            DeleteHomeThreadNotes: true,
        });
        expect(adminDeleteNotesRefused.Success).toBe(false);
        expect(adminDeleteNotesRefused.ErrorMessage).toBe('Work surface preference not found or access denied.');

        vi.restoreAllMocks();
    });

    it('F13: validates ExclusionsJSON shape fail-closed and classifies leading-separator DM IDs', () => {
        expect(IsDirectMessageChannelId('::D0456')).toBe(true);
        expect(IsDirectMessageChannelId('/D0456')).toBe(true);

        const badExclusions = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            maxDailyCostCapUSD: 1.0,
            exclusionsJSON: JSON.stringify({ senders: [1] }),
            serverManagedFieldStates: [],
        });
        expect(badExclusions).toContain('ExclusionsJSON.senders');
    });

    it('R1: MJUserWorkSurfacePreferenceEntityServer.Save stamps UserOptedOutAt on owner switch-off and clears it on owner self-re-enable', async () => {
        const aliceUser = makeUser(ALICE_ID, 'User');
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const surfaceTypeId = 'C4100001-8A2B-4E91-9D31-000000000001';
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { ResultType?: string }) =>
                params.ResultType === 'count_only'
                    ? { Success: true, TotalRowCount: 0, Results: [] }
                    : { Success: true, Results: [] }
            ),
        } as unknown as RunView);

        const surfaceTypeObj = {
            ID: surfaceTypeId,
            Name: 'Microsoft 365 Mail',
            IsActive: true,
            IsEnabledForOrg: true,
            ConnectedAccountProvider: null,
            DefaultDailyCostCapUSD: 1.0,
            Load: vi.fn(async () => true),
        };
        const dbProvider = {
            ProviderType: 'Database',
            GetEntityObject: vi.fn(async () => surfaceTypeObj),
        } as unknown as IMetadataProvider;

        const entity = Object.create(MJUserWorkSurfacePreferenceEntityServer.prototype) as MJUserWorkSurfacePreferenceEntityServer &
            Record<string, unknown>;
        const fieldState: Record<string, { Dirty: boolean; OldValue: unknown }> = {
            UserID: { Dirty: false, OldValue: ALICE_ID },
            WorkSurfaceTypeID: { Dirty: false, OldValue: surfaceTypeId },
            IsEnabled: { Dirty: true, OldValue: true },
            IncludeDirectMessages: { Dirty: false, OldValue: false },
            SelectedChannelsJSON: { Dirty: false, OldValue: null },
            ExclusionsJSON: { Dirty: false, OldValue: null },
            DailyCostCapUSD: { Dirty: false, OldValue: 1.0 },
        };
        const ownProps: Record<string, unknown> = {
            ID: 'pref-save-r1',
            IsSaved: true,
            UserID: ALICE_ID,
            WorkSurfaceTypeID: surfaceTypeId,
            UserConnectedAccountID: null,
            IsEnabled: false,
            IncludeDirectMessages: false,
            SelectedChannelsJSON: null,
            ExclusionsJSON: null,
            DailyCostCapUSD: 1.0,
            SubscriptionID: null,
            SyncCursor: 'c1',
            AdminOptedInByUserID: ADMIN_ID,
            AdminOptedInAt: new Date('2026-12-06T10:00:00Z'),
            UserOptedOutAt: null,
            ContextCurrentUser: aliceUser,
            ProviderToUse: dbProvider,
            GetFieldByName: (name: string) => fieldState[name] ?? { Dirty: false, OldValue: null },
            RegisterResultHistoryEntry: vi.fn(),
        };
        for (const [k, v] of Object.entries(ownProps)) {
            Object.defineProperty(entity, k, { value: v, writable: true, configurable: true, enumerable: true });
        }

        const baseSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJUserWorkSurfacePreferenceEntityServer.prototype), 'Save')
            .mockResolvedValue(true);

        // 1. Owner turns surface OFF -> stamps UserOptedOutAt and clears AdminOptedIn*
        const offOk = await entity.Save();
        expect(offOk).toBe(true);
        expect(entity.UserOptedOutAt).toBeInstanceOf(Date);
        expect(entity.AdminOptedInByUserID).toBeNull();
        expect(entity.AdminOptedInAt).toBeNull();

        // 2. Owner turns surface BACK ON -> clears UserOptedOutAt
        entity.IsEnabled = true;
        fieldState.IsEnabled = { Dirty: true, OldValue: false };
        const onOk = await entity.Save();
        expect(onOk).toBe(true);
        expect(entity.UserOptedOutAt).toBeNull();
        expect(baseSaveSpy).toHaveBeenCalledTimes(2);

        vi.restoreAllMocks();
    });
});
