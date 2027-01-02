import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderType, RunQuery, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ResourcePermissionEngine } from '../custom/ResourcePermissions/ResourcePermissionEngine';
import { UserViewEngine } from '../engines/UserViewEngine';
import { ConversationEngine } from '../engines/conversations';
import type { MJResourcePermissionEntity } from '../generated/entity_subclasses';
import type { MJUserViewEntityExtended } from '../custom/MJUserViewEntityExtended';

describe('M10: UserViewEngine per-user authorization', () => {
    const alice = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alice', Email: 'alice@example.com', Type: 'User' });
    const bob = new UserInfo(null, { ID: '22222222-2222-2222-2222-222222222222', Name: 'Bob', Email: 'bob@example.com', Type: 'User' });
    const entityId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    function makeMockView(opts: {
        id: string;
        name: string;
        userId: string;
        isShared: boolean;
        grantedTo?: string[];
        statefulUserCanView?: boolean;
    }): MJUserViewEntityExtended {
        return {
            ID: opts.id,
            EntityID: entityId,
            Name: opts.name,
            UserID: opts.userId,
            IsShared: opts.isShared,
            UserCanView: opts.statefulUserCanView ?? true,
            CanUserView: vi.fn((u: UserInfo) =>
                u.ID === opts.userId || opts.isShared || (opts.grantedTo ?? []).includes(u.ID)
            ),
        } as unknown as MJUserViewEntityExtended;
    }

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('denies GetViewByIdForUser for another user private view and allows owner or shared view', () => {
        const engine = UserViewEngine.Instance;
        const alicePrivate = makeMockView({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'Secret', userId: alice.ID, isShared: false });
        const sharedView = makeMockView({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', name: 'Team', userId: alice.ID, isShared: true });
        vi.spyOn(engine, 'AllViews', 'get').mockReturnValue([alicePrivate, sharedView]);

        expect(engine.GetViewByIdForUser(alicePrivate.ID, bob)).toBeUndefined();
        expect(engine.GetViewByIdForUser(alicePrivate.ID, alice)).toBe(alicePrivate);
        expect(engine.GetViewByIdForUser(sharedView.ID, bob)).toBe(sharedView);
    });

    it('fails closed when user is undefined on CanUserAccessView, GetViewByIdForUser, and GetViewByNameForUser', () => {
        const engine = UserViewEngine.Instance;
        const alicePrivate = makeMockView({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'Secret', userId: alice.ID, isShared: false });
        const sharedView = makeMockView({ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', name: 'Shared', userId: alice.ID, isShared: true });
        vi.spyOn(engine, 'AllViews', 'get').mockReturnValue([alicePrivate, sharedView]);

        expect(engine.CanUserAccessView(alicePrivate, undefined)).toBe(false);
        expect(engine.CanUserAccessView(sharedView, undefined)).toBe(false);
        expect(engine.GetViewByIdForUser(alicePrivate.ID, undefined)).toBeUndefined();
        expect(engine.GetViewByNameForUser('Secret', undefined)).toBeUndefined();
        expect(engine.GetViewByNameForUser('Shared', undefined)).toBeUndefined();
    });

    it('prefers caller own view in GetViewByNameForUser and never returns another user private view', () => {
        const engine = UserViewEngine.Instance;
        const alicePrivate = makeMockView({ id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', name: 'Pipeline', userId: alice.ID, isShared: false });
        const bobOwn = makeMockView({ id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', name: 'Pipeline', userId: bob.ID, isShared: false });
        vi.spyOn(engine, 'AllViews', 'get').mockReturnValue([alicePrivate, bobOwn]);

        expect(engine.GetViewByNameForUser('Pipeline', bob)).toBe(bobOwn);
        expect(engine.GetViewByNameForUser('Pipeline', alice)).toBe(alicePrivate);

        vi.spyOn(engine, 'AllViews', 'get').mockReturnValue([alicePrivate]);
        expect(engine.GetViewByNameForUser('Pipeline', bob)).toBeUndefined();
    });

    it('uses stateless CanUserView(user) instead of stateful UserCanView in GetAccessibleViewsForEntity and fails closed without user', () => {
        const engine = UserViewEngine.Instance;
        // Simulate stale stateful UserCanView=true cached from Alice on Alice's private view,
        // and stale UserCanView=false cached from Bob on a view granted to Bob.
        const alicePrivate = makeMockView({
            id: '10000000-0000-4000-8000-000000000001',
            name: 'Alice Secret',
            userId: alice.ID,
            isShared: false,
            statefulUserCanView: true,
        });
        const grantedToBob = makeMockView({
            id: '10000000-0000-4000-8000-000000000002',
            name: 'Granted To Bob',
            userId: alice.ID,
            isShared: false,
            grantedTo: [bob.ID],
            statefulUserCanView: false,
        });
        vi.spyOn(engine, 'AllViews', 'get').mockReturnValue([alicePrivate, grantedToBob]);

        const bobViews = engine.GetAccessibleViewsForEntity(entityId, bob);
        expect(bobViews.map((v) => v.ID)).toEqual([grantedToBob.ID]);
        expect(alicePrivate.CanUserView).toHaveBeenCalledWith(bob);
        expect(grantedToBob.CanUserView).toHaveBeenCalledWith(bob);

        // No user context -> fails closed
        (engine as unknown as { _contextUser: UserInfo | null; _contextUserId: string | null })._contextUser = null;
        (engine as unknown as { _contextUser: UserInfo | null; _contextUserId: string | null })._contextUserId = null;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue({ CurrentUser: null } as unknown as IMetadataProvider);
        expect(engine.GetAccessibleViewsForEntity(entityId)).toEqual([]);
    });
});

describe('F-44: ResourcePermissionEngine enforces StartSharingAt / EndSharingAt temporal bounds', () => {
    const user = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alice', Email: 'alice@example.com', Type: 'User' });
    const rtId = '88d0df27-af8f-43ac-9ec4-2ac314f49355';
    const recId = '99999999-9999-9999-9999-999999999999';

    function makePerm(overrides: Partial<MJResourcePermissionEntity>): MJResourcePermissionEntity {
        return {
            ResourceTypeID: rtId,
            ResourceRecordID: recId,
            Type: 'User',
            UserID: user.ID,
            RoleID: null,
            Status: 'Approved',
            PermissionLevel: 'Edit',
            StartSharingAt: null,
            EndSharingAt: null,
            ...overrides,
        } as unknown as MJResourcePermissionEntity;
    }

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('ignores expired and future-dated Approved permissions in GetUserResourcePermissionLevel and GetUserAvailableResources', () => {
        const engine = ResourcePermissionEngine.Instance;
        const past = new Date(Date.now() - 60_000);
        const future = new Date(Date.now() + 60_000);

        const expired = makePerm({ EndSharingAt: past });
        const notYetActive = makePerm({ StartSharingAt: future });
        vi.spyOn(engine, 'Permissions', 'get').mockReturnValue([expired, notYetActive]);

        expect(engine.GetUserResourcePermissionLevel(rtId, recId, user)).toBeNull();
        expect(engine.GetUserAvailableResources(user, rtId)).toEqual([]);

        const active = makePerm({ StartSharingAt: past, EndSharingAt: future, PermissionLevel: 'View' });
        vi.spyOn(engine, 'Permissions', 'get').mockReturnValue([expired, notYetActive, active]);

        expect(engine.GetUserResourcePermissionLevel(rtId, recId, user)).toBe('View');
        expect(engine.GetUserAvailableResources(user, rtId)).toHaveLength(1);
    });
});

describe('F-48: ConversationEngine.LoadConversationDetails bypasses shared _detailCache on server Database providers', () => {
    const alice = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice', Email: 'alice@example.com', Type: 'User' });
    const bob = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Bob', Email: 'bob@example.com', Type: 'User' });
    const convId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    beforeEach(() => {
        vi.restoreAllMocks();
        ConversationEngine.Instance.ClearCache();
    });

    it('does not read or populate _detailCache when ProviderType is Database, preventing cross-user detail leakage', async () => {
        const engine = ConversationEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue({
            ProviderType: ProviderType.Database,
            GetEntityObject: vi.fn(async () => ({
                LoadFromData: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider);

        const runQuerySpy = vi.spyOn(RunQuery.prototype, 'RunQuery').mockImplementation(async (_params, user) => {
            if (user?.ID === alice.ID) {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'detail-alice-1',
                            ConversationID: convId,
                            Message: 'Alice confidential message',
                            Role: 'User',
                            __mj_CreatedAt: new Date(),
                        },
                    ],
                } as never;
            }
            // Bob has no access (RLS filters to 0 rows)
            return { Success: true, Results: [] } as never;
        });

        const aliceResult = await engine.LoadConversationDetails(convId, alice);
        expect(aliceResult.RawData).toHaveLength(1);
        // Server Database provider MUST NOT populate shared _detailCache
        expect(engine.GetCachedDetails(convId)).toBeUndefined();

        // Bob's call MUST execute RunQuery as Bob rather than reading Alice's cached details
        const bobResult = await engine.LoadConversationDetails(convId, bob);
        expect(bobResult.RawData).toHaveLength(0);
        expect(runQuerySpy).toHaveBeenCalledTimes(2);
        expect(runQuerySpy.mock.calls[0]?.[1]).toBe(alice);
        expect(runQuerySpy.mock.calls[1]?.[1]).toBe(bob);
    });

    it('still caches _detailCache for single-user Network (browser) providers', async () => {
        const engine = ConversationEngine.Instance;
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue({
            ProviderType: ProviderType.Network,
            GetEntityObject: vi.fn(async () => ({
                LoadFromData: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider);

        const runQuerySpy = vi.spyOn(RunQuery.prototype, 'RunQuery').mockResolvedValue({
            Success: true,
            Results: [
                {
                    ID: 'detail-net-1',
                    ConversationID: convId,
                    Message: 'Client cached message',
                    Role: 'User',
                    __mj_CreatedAt: new Date(),
                },
            ],
        } as never);

        const first = await engine.LoadConversationDetails(convId, alice);
        expect(first.RawData).toHaveLength(1);
        expect(engine.GetCachedDetails(convId)).toBeDefined();

        // Second call hits browser cache without re-querying
        const second = await engine.LoadConversationDetails(convId, alice);
        expect(second.RawData).toHaveLength(1);
        expect(runQuerySpy).toHaveBeenCalledTimes(1);
    });
});
