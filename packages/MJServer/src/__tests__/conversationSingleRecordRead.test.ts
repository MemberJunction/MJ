import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { ResourcePermissionEngine } from '@memberjunction/core-entities';
import { EnsureConversationSingleRecordReadCheckersRegistered } from '@memberjunction/core-entities-server';
import { ResolverBase } from '../generic/ResolverBase';
import { EntityRecordNameResolver } from '../resolvers/EntityRecordNameResolver';
import type { DatabaseProviderBase } from '@memberjunction/core';
import type { UserPayload } from '../types';

function makeUser(id: string, email: string, provider?: IMetadataProvider): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: email,
        Email: email,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const CONV_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DETAIL_A_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

class TestResolver extends ResolverBase {
    public MapSingle(
        entityName: string,
        dataObject: Record<string, unknown>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Record<string, unknown> | null> {
        return this.MapFieldNamesToCodeNames(entityName, dataObject, contextUser, provider) as Promise<Record<string, unknown> | null>;
    }
}

describe('Single-record GraphQL and EntityRecordName read authorization for conversations', () => {
    const userB = makeUser(USER_B_ID, 'b@example.com');

    beforeEach(() => {
        EnsureConversationSingleRecordReadCheckersRegistered();
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(true),
            Permissions: [],
        } as unknown as ResourcePermissionEngine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('ResolverBase.MapFieldNamesToCodeNames returns null when a non-owner reads another user MJ: Conversations record by ID', async () => {
        const convEntity = new EntityInfo({
            ID: 'e-conv',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { ID: 'f1', EntityID: 'e-conv', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f2', EntityID: 'e-conv', Sequence: 2, Name: 'UserID', Type: 'uniqueidentifier' },
                { ID: 'f3', EntityID: 'e-conv', Sequence: 3, Name: 'Name', Type: 'nvarchar' },
            ],
        });
        const provider = {
            ProviderType: 'Database',
            Entities: [convEntity],
            EntityByName: (name: string) => (name === 'MJ: Conversations' ? convEntity : undefined),
        } as unknown as IMetadataProvider;
        const testUserB = makeUser(USER_B_ID, 'b@example.com', provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const resolver = new TestResolver();
        const mapped = await resolver.MapSingle(
            'MJ: Conversations',
            { ID: CONV_A_ID, UserID: USER_A_ID, Name: 'Private Conversation' },
            testUserB,
            provider,
        );
        expect(mapped).toBeNull();
    });

    it('ResolverBase.MapFieldNamesToCodeNames returns null when a non-owner reads another user MJ: Conversation Details record by ID', async () => {
        const detailEntity = new EntityInfo({
            ID: 'e-detail',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            Fields: [
                { ID: 'f1', EntityID: 'e-detail', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f2', EntityID: 'e-detail', Sequence: 2, Name: 'ConversationID', Type: 'uniqueidentifier' },
                { ID: 'f3', EntityID: 'e-detail', Sequence: 3, Name: 'Message', Type: 'nvarchar' },
            ],
        });
        const provider = {
            ProviderType: 'Database',
            Entities: [detailEntity],
            EntityByName: (name: string) => (name === 'MJ: Conversation Details' ? detailEntity : undefined),
        } as unknown as IMetadataProvider;
        const testUserB = makeUser(USER_B_ID, 'b@example.com', provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [{ ID: CONV_A_ID, UserID: USER_A_ID, AnchorType: null, ParentID: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const resolver = new TestResolver();
        const mapped = await resolver.MapSingle(
            'MJ: Conversation Details',
            { ID: DETAIL_A_ID, ConversationID: CONV_A_ID, Message: 'Private text' },
            testUserB,
            provider,
        );
        expect(mapped).toBeNull();
    });

    it('EntityRecordNameResolver denies conversation record name lookup for unauthorized non-impersonating users', async () => {
        const convEntity = new EntityInfo({
            ID: 'e-conv',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { ID: 'f1', EntityID: 'e-conv', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f2', EntityID: 'e-conv', Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true },
            ],
        });

        const md = {
            ProviderType: 'Database',
            Entities: [convEntity],
            EntityByName: (name: string) => (name === 'MJ: Conversations' ? convEntity : undefined),
            // Like the real lookup, it reads only rows the acting user may read: userB reads none.
            GetEntityRecordNames: vi.fn().mockImplementation(
                async (inputs: Array<{ EntityName: string; CompositeKey: CompositeKey }>, user: UserInfo) =>
                    inputs.map((i) => user === userB
                        ? { Success: false, Status: 'NotFound', EntityName: i.EntityName, CompositeKey: i.CompositeKey }
                        : { Success: true, Status: 'OK', EntityName: i.EntityName, CompositeKey: i.CompositeKey, RecordName: 'Secret Title' })
            ),
        } as unknown as DatabaseProviderBase;

        // RunView as userB returns 0 rows because userB cannot read CONV_A_ID
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const resolver = new EntityRecordNameResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(userB);

        const res = await resolver.InnerGetEntityRecordName(
            md,
            'MJ: Conversations',
            { KeyValuePairs: [{ FieldName: 'ID', Value: CONV_A_ID }] },
            { userRecord: userB, email: userB.Email, sessionId: 'sess-1' } as unknown as UserPayload,
        );

        expect(res.Success).toBe(false);
        expect(res.RecordName).toBeUndefined();
    });
});
