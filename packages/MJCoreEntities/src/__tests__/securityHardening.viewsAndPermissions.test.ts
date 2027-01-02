import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderType, UserInfo } from '@memberjunction/core';
import { ResourcePermissionEngine } from '../custom/ResourcePermissions/ResourcePermissionEngine';
import { UserViewEngine } from '../engines/UserViewEngine';
import type { MJResourcePermissionEntity } from '../generated/entity_subclasses';
import type { MJUserViewEntityExtended } from '../custom/MJUserViewEntityExtended';

describe('M10: UserViewEngine per-user authorization', () => {
    const alice = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alice', Email: 'alice@example.com', Type: 'User' });
    const bob = new UserInfo(null, { ID: '22222222-2222-2222-2222-222222222222', Name: 'Bob', Email: 'bob@example.com', Type: 'User' });

    function makeMockView(opts: { id: string; name: string; userId: string; isShared: boolean; grantedTo?: string[] }): MJUserViewEntityExtended {
        return {
            ID: opts.id,
            Name: opts.name,
            UserID: opts.userId,
            IsShared: opts.isShared,
            CanUserView: (u: UserInfo) =>
                u.ID === opts.userId || opts.isShared || (opts.grantedTo ?? []).includes(u.ID),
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

describe('F-48: ProviderType.Database constant sanity for ConversationEngine server bypass', () => {
    it('defines ProviderType.Database', () => {
        expect(ProviderType.Database).toBe('Database');
    });
});
