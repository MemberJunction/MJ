import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import {
    type MJWorkActivityEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    PurgeWorkSurfaceActivityAndSubscription,
    RegisterUserWorkSurfacePreferenceReadSecurityHook,
    SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS,
    ValidateUserWorkSurfacePreferenceClientMutation,
} from '../custom/MJUserWorkSurfacePreferenceEntityServer.server';
import {
    RegisterWorkActivityReadSecurityHook,
    SERVER_ONLY_WORK_ACTIVITY_FIELDS,
    ValidateWorkActivityClientMutation,
} from '../custom/MJWorkActivityEntityServer.server';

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

describe('Wave 9 Work Surfaces & Work Activity Server Security (§8A)', () => {
    it('forbids non-admin users from creating or enabling following for another user while allowing enterprise admin opt-in (R1) with DMs still restricted (R3)', () => {
        const cleanManaged = SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
            Name,
            Dirty: false,
        }));
        const nonAdminRefusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: BOB_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            serverManagedFieldStates: cleanManaged,
        });
        expect(nonAdminRefusal).toContain('own work surface preferences');

        const adminOptInOk = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: true,
            contextUserId: ADMIN_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            includeDirectMessages: false,
            serverManagedFieldStates: cleanManaged,
        });
        expect(adminOptInOk).toBeNull();

        const adminDmRefusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: true,
            contextUserId: ADMIN_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            includeDirectMessages: true,
            serverManagedFieldStates: cleanManaged,
        });
        expect(adminDmRefusal).toContain('direct messages');

        const selfOk = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: null,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 2.5,
            serverManagedFieldStates: cleanManaged,
        });
        expect(selfOk).toBeNull();
    });

    it('forbids mutating server-managed spend/cursor/subscription fields or immutable UserID/WorkSurfaceTypeID', () => {
        const forgedSpend = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            dailyCostCapUSD: 1.0,
            serverManagedFieldStates: SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
                Name,
                Dirty: Name === 'DailySpendUSD',
            })),
        });
        expect(forgedSpend).toContain('DailySpendUSD');

        const immutableSurface = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: ALICE_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: true,
            dailyCostCapUSD: 1.0,
            serverManagedFieldStates: SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map((Name) => ({
                Name,
                Dirty: false,
            })),
        });
        expect(immutableSurface).toContain('immutable');
    });

    it('enforces WorkActivity IsObservedContent = true always and restricts owners to Dismissed only', () => {
        // Even System cannot save IsObservedContent = false
        const nonObserved = ValidateWorkActivityClientMutation({
            isSaved: false,
            isSystemUser: true,
            contextUserId: SYSTEM_USER_ID,
            preSaveOwnerUserId: null,
            currentOwnerUserId: ALICE_ID,
            isObservedContent: false,
            attentionStatus: 'Pending',
            attentionStatusDirty: true,
            serverOnlyFieldStates: [],
        });
        expect(nonObserved).toContain('IsObservedContent must always be true');

        // Client cannot forge WorkActivity creation
        const clientCreate = ValidateWorkActivityClientMutation({
            isSaved: false,
            isSystemUser: false,
            contextUserId: ALICE_ID,
            preSaveOwnerUserId: null,
            currentOwnerUserId: ALICE_ID,
            isObservedContent: true,
            attentionStatus: 'Pending',
            attentionStatusDirty: true,
            serverOnlyFieldStates: [],
        });
        expect(clientCreate).toContain('exclusively by server-side');

        // Another user (or admin) cannot mutate Alice's activity
        const otherUserDismiss = ValidateWorkActivityClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: BOB_ID,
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
        expect(otherUserDismiss).toContain('own work activity');

        // Owner CAN dismiss their own activity when no server-only fields are dirty
        const ownerDismiss = ValidateWorkActivityClientMutation({
            isSaved: true,
            isSystemUser: false,
            contextUserId: ALICE_ID,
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
        expect(ownerDismiss).toBeNull();
    });

    it('registers fail-closed PreRunView hooks for both sensitive entities', () => {
        expect(() => RegisterUserWorkSurfacePreferenceReadSecurityHook()).not.toThrow();
        expect(() => RegisterWorkActivityReadSecurityHook()).not.toThrow();
        expect(USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME).toBe('MJ: User Work Surface Preferences');
        expect(WORK_ACTIVITY_ENTITY_NAME).toBe('MJ: Work Activities');
    });

    it('purges WorkActivity rows and deletes linked CommunicationSubscription on switch-off/disconnect', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const deletedIds: string[] = [];
        const mockRow = (id: string): MJWorkActivityEntity =>
            ({
                ID: id,
                Delete: vi.fn(async () => {
                    deletedIds.push(id);
                    return true;
                }),
            }) as MJWorkActivityEntity;

        const subDeleteMock = vi.fn(async () => true);
        const mockProvider = {
            ProviderType: 'Database',
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => true),
                Delete: subDeleteMock,
            })),
        } as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi
                .fn()
                .mockResolvedValueOnce({ Success: true, Results: [mockRow('act-1'), mockRow('act-2')] })
                .mockResolvedValueOnce({ Success: true, TotalRowCount: 0 }),
        } as RunView);

        const res = await PurgeWorkSurfaceActivityAndSubscription(mockProvider, {
            UserID: ALICE_ID,
            WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
            SubscriptionID: 'sub-999',
        });

        expect(res.DeletedActivities).toBe(2);
        expect(res.SubscriptionRemoved).toBe(true);
        expect(deletedIds).toEqual(['act-1', 'act-2']);
        expect(subDeleteMock).toHaveBeenCalledTimes(1);
        vi.restoreAllMocks();
    });

    it('ships matching SQL Server & PostgreSQL D5 revokes, IsObservedContent CHECK, and zero raw Body column on WorkActivity', () => {
        const repoRoot = path.resolve(__dirname, '../../../..');
        const ssSql = readFileSync(
            path.join(repoRoot, 'migrations/v6/V202612050900__v6.3.x__WorkSurfaces_And_WorkActivity.sql'),
            'utf8'
        );
        const pgSql = readFileSync(
            path.join(repoRoot, 'migrations-pg/v6/V202612050900__v6.3.x__WorkSurfaces_And_WorkActivity.pg.sql'),
            'utf8'
        );

        // Zero raw message body column in WorkActivity DDL
        expect(ssSql).not.toMatch(/\[RawBody\]|\[MessageBody\]|\[BodyText\]|\[BodyHTML\]/i);
        expect(pgSql).not.toMatch(/"RawBody"|"MessageBody"|"BodyText"|"BodyHTML"/i);

        // IsObservedContent CHECK = 1 enforced in DB
        expect(ssSql).toContain('CHECK ([IsObservedContent] = 1)');
        expect(pgSql).toContain('"IsObservedContent" = TRUE');

        // D5 revokes present on both dialects
        expect(ssSql).toContain(
            'REVOKE SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] FROM [cdp_Developer], [cdp_Integration];'
        );
        expect(ssSql).toContain(
            'REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer], [cdp_Integration];'
        );
        expect(pgSql).toContain(
            'REVOKE SELECT ON __mj."vwWorkActivities" FROM "cdp_Developer", "cdp_Integration";'
        );
        expect(pgSql).toContain(
            'REVOKE SELECT ON __mj."vwUserWorkSurfacePreferences" FROM "cdp_Developer", "cdp_Integration";'
        );
    });
});
