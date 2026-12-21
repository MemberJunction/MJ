import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntityResult, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { CONVERSATIONS_RESOURCE_TYPE_ID, MJResourcePermissionEntityExtended } from '@memberjunction/core-entities';
import {
    MJResourcePermissionEntityServer,
    NOTETAKER_SESSIONS_RESOURCE_TYPE_ID,
    ResolveOwnerGuardedResourceTarget,
    TRANSCRIPTS_RESOURCE_TYPE_ID,
} from '../custom/MJResourcePermissionEntityServer.server';

const NON_GUARDED_RESOURCE_TYPE_ID = '10000000-0000-4000-8000-000000000001';
const REGULAR_USER_ID = '20000000-0000-4000-8000-000000000001';
const OWNER_USER_ID = '20000000-0000-4000-8000-000000000002';
const SYSTEM_USER_ID = '20000000-0000-4000-8000-000000000003';

function makeUser(id: string, type: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Type = type;
    return user;
}

function makeServerPermissionStub(options: {
    user: UserInfo | null;
    resourceTypeId: string;
    isSaved?: boolean;
    variables?: Array<{ EntityObject?: object; Type: string; FieldName: string }>;
}): { entity: MJResourcePermissionEntityServer; history: BaseEntityResult[] } {
    const entity = Object.create(MJResourcePermissionEntityServer.prototype) as MJResourcePermissionEntityServer;
    const history: BaseEntityResult[] = [];
    const provider = {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: () => undefined,
    };
    const transactionGroup = options.variables
        ? {
            Variables: options.variables.map((v) => ({
                EntityObject: v.EntityObject ?? entity,
                Type: v.Type,
                FieldName: v.FieldName,
            })),
        }
        : null;

    Object.defineProperties(entity, {
        ID: { value: '30000000-0000-4000-8000-000000000001', configurable: true },
        ResourceTypeID: { value: options.resourceTypeId, configurable: true },
        ResourceRecordID: { value: '40000000-0000-4000-8000-000000000001', configurable: true },
        IsSaved: { value: options.isSaved ?? true, configurable: true },
        ContextCurrentUser: { value: options.user, configurable: true },
        ActiveUser: { value: options.user, configurable: true },
        ProviderToUse: { value: provider, configurable: true },
        TransactionGroup: { value: transactionGroup, configurable: true },
        LatestResult: { get: () => history[history.length - 1], configurable: true },
    });
    entity.GetFieldByName = (() => undefined) as MJResourcePermissionEntityServer['GetFieldByName'];
    entity.RegisterResultHistoryEntry = ((entry: BaseEntityResult) => {
        history.push(entry);
    }) as MJResourcePermissionEntityServer['RegisterResultHistoryEntry'];

    return { entity, history };
}

describe('MJResourcePermissionEntityServer owner-only sharing guard (B2)', () => {
    it('resolves strict owner-only guard strictly for Conversations, Transcripts, and Notetaker Sessions', () => {
        expect(ResolveOwnerGuardedResourceTarget(CONVERSATIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Conversations',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'UserID',
            Label: 'conversation',
            IsConversation: true,
        });
        expect(ResolveOwnerGuardedResourceTarget(TRANSCRIPTS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Transcripts',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'transcript',
            IsConversation: false,
        });
        expect(ResolveOwnerGuardedResourceTarget(NOTETAKER_SESSIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Notetaker Sessions',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'notetaker session',
            IsConversation: false,
        });
    });

    it('returns null for other resource types so existing sharing rules (Dashboards, Views, Lists, Projects, etc.) stay unchanged', () => {
        expect(ResolveOwnerGuardedResourceTarget('10000000-0000-4000-8000-000000000001')).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget(null)).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget(undefined)).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget('')).toBeNull();
    });
});

describe('MJResourcePermissionEntityServer transaction-variable guard', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([
        'ID',
        'Status',
        'PermissionLevel',
        'UserID',
        'RoleID',
        'Type',
        'SharedByUserID',
        'ResourceTypeID',
        'ResourceRecordID',
        'StartSharingAt',
        'EndSharingAt',
    ])('refuses a non-owner save on a non-guarded resource type when a Use transaction variable targets %s', async (fieldName) => {
        const superSave = vi.spyOn(MJResourcePermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
        const { entity, history } = makeServerPermissionStub({
            user: makeUser(REGULAR_USER_ID, 'User'),
            resourceTypeId: NON_GUARDED_RESOURCE_TYPE_ID,
            variables: [{ Type: 'Use', FieldName: fieldName }],
        });

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
        expect(history).toHaveLength(1);
        expect(history[0].Success).toBe(false);
    });

    it('refuses a non-owner save on a guarded resource type when a Use transaction variable targets a grant field', async () => {
        const superSave = vi.spyOn(MJResourcePermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
        const { entity, history } = makeServerPermissionStub({
            user: makeUser(REGULAR_USER_ID, 'User'),
            resourceTypeId: CONVERSATIONS_RESOURCE_TYPE_ID,
            variables: [{ Type: 'Use', FieldName: 'Status' }],
        });

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
        expect(history).toHaveLength(1);
        expect(history[0].Message).toMatch(/transaction variable/i);
    });

    it('allows an Owner-type caller to save with a Use transaction variable targeting a grant field', async () => {
        const superSave = vi.spyOn(MJResourcePermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
        const { entity } = makeServerPermissionStub({
            user: makeUser(OWNER_USER_ID, 'Owner'),
            resourceTypeId: NON_GUARDED_RESOURCE_TYPE_ID,
            variables: [{ Type: 'Use', FieldName: 'PermissionLevel' }],
        });

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });

    it('allows the System user to save with a Use transaction variable targeting a grant field', async () => {
        const superSave = vi.spyOn(MJResourcePermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(true);
        const { entity } = makeServerPermissionStub({
            user: makeUser(SYSTEM_USER_ID, 'User'),
            resourceTypeId: NON_GUARDED_RESOURCE_TYPE_ID,
            variables: [{ Type: 'Use', FieldName: 'ID' }],
        });

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });

    it('allows a non-owner save when no Use transaction variable targets a grant field or ID', async () => {
        const superSave = vi.spyOn(MJResourcePermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
        const otherEntity = {};
        const { entity } = makeServerPermissionStub({
            user: makeUser(REGULAR_USER_ID, 'User'),
            resourceTypeId: NON_GUARDED_RESOURCE_TYPE_ID,
            variables: [
                { Type: 'Define', FieldName: 'ID' },
                { EntityObject: otherEntity, Type: 'Use', FieldName: 'Status' },
                { Type: 'Use', FieldName: 'Notes' },
            ],
        });

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });
});
