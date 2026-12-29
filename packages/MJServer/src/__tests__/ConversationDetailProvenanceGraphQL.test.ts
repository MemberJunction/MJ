import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    DatabaseProviderBase,
    EntityInfo,
    ProviderType,
    UserInfo,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    MJConversationDetailEntityExtended,
} from '@memberjunction/core-entities';
import { MJConversationDetailEntityServer } from '@memberjunction/core-entities-server';
import type { PubSubEngine } from 'type-graphql';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CONV_ID = '22222222-2222-4222-8222-222222222222';
const DETAIL_ID = '33333333-3333-4333-8333-333333333333';
const ENTITY_ID = '44444444-4444-4444-8444-444444444444';

class ProvenanceGraphQLResolverProbe extends ResolverBase {
    public async InvokeCreateRecord(
        entityName: string,
        input: Record<string, string | number | boolean | null>,
        provider: DatabaseProviderBase,
        userPayload: UserPayload
    ): Promise<object | null> {
        const stubPubSub = {
            publish: () => Promise.resolve(),
            subscribe: () => Promise.resolve(1),
            unsubscribe: () => {},
        } as object as PubSubEngine;
        return (await this.CreateRecord(entityName, input, provider, userPayload, stubPubSub)) as object | null;
    }

    public async InvokeUpdateRecord(
        entityName: string,
        input: Record<string, string | number | boolean | null>,
        provider: DatabaseProviderBase,
        userPayload: UserPayload
    ): Promise<object | null> {
        const stubPubSub = {
            publish: () => Promise.resolve(),
            subscribe: () => Promise.resolve(1),
            unsubscribe: () => {},
        } as object as PubSubEngine;
        return (await this.UpdateRecord(entityName, input, provider, userPayload, stubPubSub)) as object | null;
    }
}

function buildConversationDetailEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Conversation Details',
        BaseTable: 'ConversationDetail',
        BaseView: 'vwConversationDetails',
        SchemaName: '__mj',
        TrackRecordChanges: false,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityFields: [
            { ID: 'f-id', EntityID: ENTITY_ID, Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 },
            { ID: 'f-conv', EntityID: ENTITY_ID, Name: 'ConversationID', CodeName: 'ConversationID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, Sequence: 2 },
            { ID: 'f-role', EntityID: ENTITY_ID, Name: 'Role', CodeName: 'Role', Type: 'nvarchar', Length: 20, AllowsNull: false, AllowUpdateAPI: true, Sequence: 3 },
            { ID: 'f-msg', EntityID: ENTITY_ID, Name: 'Message', CodeName: 'Message', Type: 'nvarchar', Length: -1, AllowsNull: false, AllowUpdateAPI: true, Sequence: 4 },
            { ID: 'f-uid', EntityID: ENTITY_ID, Name: 'UserID', CodeName: 'UserID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 5 },
            { ID: 'f-st', EntityID: ENTITY_ID, Name: 'SourceTypeID', CodeName: 'SourceTypeID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 6 },
            { ID: 'f-se', EntityID: ENTITY_ID, Name: 'SourceEntityID', CodeName: 'SourceEntityID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 7 },
            { ID: 'f-sr', EntityID: ENTITY_ID, Name: 'SourceRecordID', CodeName: 'SourceRecordID', Type: 'nvarchar', Length: 450, AllowsNull: true, AllowUpdateAPI: true, Sequence: 8 },
            { ID: 'f-branch', EntityID: ENTITY_ID, Name: 'BranchID', CodeName: 'BranchID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 9 },
            { ID: 'f-agent', EntityID: ENTITY_ID, Name: 'AgentID', CodeName: 'AgentID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 10 },
            { ID: 'f-status', EntityID: ENTITY_ID, Name: 'Status', CodeName: 'Status', Type: 'nvarchar', Length: 20, AllowsNull: true, AllowUpdateAPI: true, Sequence: 11 },
            { ID: 'f-orig', EntityID: ENTITY_ID, Name: 'OriginalMessageChanged', CodeName: 'OriginalMessageChanged', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true, Sequence: 12 },
            { ID: 'f-rating', EntityID: ENTITY_ID, Name: 'UserRating', CodeName: 'UserRating', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 13 },
            { ID: 'f-fb', EntityID: ENTITY_ID, Name: 'UserFeedback', CodeName: 'UserFeedback', Type: 'nvarchar', Length: -1, AllowsNull: true, AllowUpdateAPI: true, Sequence: 14 },
        ],
    });
}

function makeRegularUser(): UserInfo {
    const u = new UserInfo(undefined, {
        ID: USER_ID,
        Name: 'Alice',
        Email: 'alice@example.com',
        Type: 'User',
        IsActive: true,
        UserRoles: [],
    });
    return u;
}

describe('GraphQL ResolverBase refuses client-supplied Conversation Detail source provenance', () => {
    it('refuses client CreateRecord supplying SourceTypeID, SourceEntityID, or SourceRecordID, while allowing clean chat create', async () => {
        const entityInfo = buildConversationDetailEntityInfo();
        const user = makeRegularUser();
        const userPayload: UserPayload = {
            userRecord: user,
            email: user.Email,
            sessionId: 'sess-1',
        };

        const mockConversation = {
            ID: CONV_ID,
            UserID: USER_ID,
            AnchorType: null,
            LinkedEntityID: null,
            LinkedRecordID: null,
            Load: vi.fn(async () => true),
        };

        const saveSpy = vi
            .spyOn(BaseEntity.prototype, 'Save')
            .mockResolvedValue(true);

        try {
            const createProvider = (): DatabaseProviderBase => {
                const provider = {
                    ProviderType: ProviderType.Database,
                    CurrentUser: user,
                    Entities: [entityInfo],
                    EntityByName: (name: string) =>
                        name.toLowerCase() === 'mj: conversation details' ? entityInfo : undefined,
                    GetEntityObject: vi.fn(async (name: string, contextUser?: UserInfo) => {
                        if (name === 'MJ: Conversations') {
                            return mockConversation;
                        }
                        const detail = new MJConversationDetailEntityServer(entityInfo);
                        Object.defineProperty(detail, 'ProviderToUse', {
                            configurable: true,
                            get: () => provider,
                        });
                        if (contextUser) {
                            detail.ContextCurrentUser = contextUser;
                        }
                        detail.CheckPermissions = () => true;
                        detail.InnerLoad = vi.fn(async () => {
                            detail.SetMany(
                                {
                                    ID: DETAIL_ID,
                                    ConversationID: CONV_ID,
                                    Role: 'User',
                                    Message: 'Original chat message',
                                    UserID: USER_ID,
                                    SourceTypeID: null,
                                    SourceEntityID: null,
                                    SourceRecordID: null,
                                },
                                true,
                                true
                            );
                            return true;
                        });
                        return detail;
                    }),
                    RunView: vi.fn(async () => ({ Success: true, Results: [] })),
                } as unknown as DatabaseProviderBase;
                return provider;
            };

            const resolver = new ProvenanceGraphQLResolverProbe();
            vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue();
            vi.spyOn(resolver as unknown as { MapFieldNamesToCodeNames: (_e: string, data: Record<string, unknown>) => Promise<Record<string, unknown>> }, 'MapFieldNamesToCodeNames').mockImplementation(
                async (_e: string, data: Record<string, unknown>) => data
            );

            // 1. Forged SourceTypeID on GraphQL CreateRecord -> REFUSED
            await expect(
                resolver.InvokeCreateRecord(
                    'MJ: Conversation Details',
                    {
                        ConversationID: CONV_ID,
                        Role: 'User',
                        Message: 'Hello',
                        SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
                    },
                    createProvider(),
                    userPayload
                )
            ).rejects.toThrow(/Conversation detail source provenance is server-set only/);

            // 2. Forged SourceEntityID + SourceRecordID on GraphQL CreateRecord -> REFUSED
            await expect(
                resolver.InvokeCreateRecord(
                    'MJ: Conversation Details',
                    {
                        ConversationID: CONV_ID,
                        Role: 'User',
                        Message: 'Hello',
                        SourceEntityID: ENTITY_ID,
                        SourceRecordID: 'log-123',
                    },
                    createProvider(),
                    userPayload
                )
            ).rejects.toThrow(/Conversation detail source provenance is server-set only/);

            // 3. Forged SourceTypeID on GraphQL UpdateRecord -> REFUSED
            await expect(
                resolver.InvokeUpdateRecord(
                    'MJ: Conversation Details',
                    {
                        ID: DETAIL_ID,
                        ConversationID: CONV_ID,
                        Role: 'User',
                        Message: 'Updated text',
                        SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL,
                    },
                    createProvider(),
                    userPayload
                )
            ).rejects.toThrow(/Conversation detail source provenance is server-set only/);

            // 4. Positive control: normal interactive chat CreateRecord (no source fields) -> SUCCEEDS
            const ok = await resolver.InvokeCreateRecord(
                'MJ: Conversation Details',
                {
                    ConversationID: CONV_ID,
                    Role: 'User',
                    Message: 'Normal chat turn',
                },
                createProvider(),
                userPayload
            );
            expect(ok).toBeTruthy();

            // 5. Positive control: server-marked MarkServerProvenance() save succeeds
            const provider = createProvider();
            const serverDetail = (await provider.GetEntityObject(
                'MJ: Conversation Details',
                user
            )) as MJConversationDetailEntityExtended;
            serverDetail.NewRecord();
            serverDetail.MarkServerProvenance();
            serverDetail.ConversationID = CONV_ID;
            serverDetail.Role = 'User';
            serverDetail.Message = 'Inbound SMS message';
            serverDetail.SourceTypeID = BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS;
            expect(await serverDetail.Save()).toBe(true);
        } finally {
            saveSpy.mockRestore();
        }
    });
});
