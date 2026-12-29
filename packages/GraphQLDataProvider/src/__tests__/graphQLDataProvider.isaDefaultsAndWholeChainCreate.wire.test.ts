/**
 * Regression tests for IS-A whole-chain create over GraphQL:
 * 1. Inherited NOT NULL `uniqueidentifier` fields whose `DefaultValue` lives on an ancestor
 *    (e.g. `MJ: Conversations.EnvironmentID` -> `MJ: Comments` / `MJ: Field Suggestions`) must
 *    resolve the ancestor's literal UUID default instead of fabricating `''` (which crashes
 *    SQL Server with `Validation failed for parameter 'p$7'. Invalid GUID.`).
 * 2. NOT NULL `uniqueidentifier` fields with a SQL function default (e.g. `newsequentialid()`)
 *    or no default must be omitted from the GraphQL input rather than serialized as `''` or the
 *    raw function expression.
 * 3. A whole-chain IS-A create executed through `BaseEntity.Save()` (where `IsParentEntitySave`
 *    runs and flips `parent.IsSaved` to `true` in memory before `GraphQLDataProvider.Save(leaf)`
 *    executes) must NOT be misclassified as an IS-A promotion — it must keep the client-minted
 *    PK off the wire so the server mints the root key without a spurious parent `Load()` error.
 * 4. A genuine IS-A promotion executed through `BaseEntity.Save()` (existing saved parent + new
 *    child) must STILL send the parent's primary key on the wire.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { BaseEntity, EntityInfo, IMetadataProvider, Metadata, UserInfo } from '@memberjunction/core';
import { GraphQLWire } from './support/graphQLWire';
import {
    BuildTestConfig,
    BuildTestUser,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

class IsaWireProvider extends WireTestGraphQLProvider {
    public override async FindISAChildEntity(): Promise<{ ChildEntityName: string } | null> {
        return null;
    }
    public override async FindISAChildEntities(): Promise<{ ChildEntityName: string }[]> {
        return [];
    }
}

const CONVERSATION_ENTITY_ID = 'A1A2A3A4-0000-4000-8000-000000000001';
const COMMENT_ENTITY_ID = 'A1A2A3A4-0000-4000-8000-000000000002';
const FIELD_SUGGESTION_ENTITY_ID = 'A1A2A3A4-0000-4000-8000-000000000003';

const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';
const COMMENT_CONVERSATION_TYPE_ID = '17E6A105-AE51-43A2-9D56-290BC8D1D6BB';
const DEFAULT_COMMENT_TYPE_ID = '22222222-2222-4222-8222-222222222222';
const EXISTING_CONVERSATION_ID = 'C1C2C3C4-0000-4000-8000-00000000BBBB';
const USER_ID = 'D1D2D3D4-0000-4000-8000-000000000001';

interface FieldSpec {
    EntityID: string;
    Name: string;
    Type: string;
    Sequence: number;
    IsPrimaryKey?: boolean;
    AllowsNull?: boolean;
    AllowUpdateAPI?: boolean;
    IsVirtual?: boolean;
    DefaultValue?: string | null;
}

function field(spec: FieldSpec): Record<string, unknown> {
    return {
        ID: `EF-${spec.EntityID}-${spec.Sequence}`,
        EntityID: spec.EntityID,
        Name: spec.Name,
        Type: spec.Type,
        Length: null,
        IsPrimaryKey: spec.IsPrimaryKey ?? false,
        AllowsNull: spec.AllowsNull ?? true,
        AllowUpdateAPI: spec.AllowUpdateAPI ?? false,
        DefaultValue: spec.DefaultValue ?? null,
        AutoIncrement: false,
        IsVirtual: spec.IsVirtual ?? false,
        Sequence: spec.Sequence,
        Status: 'Active',
    };
}

function buildConversationEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: CONVERSATION_ENTITY_ID,
        Name: 'MJ: Conversations',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
        SchemaName: '__mj',
        Status: 'Active',
        ParentID: null,
        AllowMultipleSubtypes: false,
        EntityFields: [
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, Sequence: 2 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'EnvironmentID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: DEFAULT_ENVIRONMENT_ID, Sequence: 3 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'TypeID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: '7F81FF57-C5A8-464D-B3B4-35A4FCF10717', Sequence: 4 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 5 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'Status', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: 'Available', Sequence: 6 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: 'newsequentialid()', Sequence: 7 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 8 }),
            field({ EntityID: CONVERSATION_ENTITY_ID, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 9 }),
        ],
    });
}

function buildCommentEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: COMMENT_ENTITY_ID,
        Name: 'MJ: Comments',
        BaseTable: 'Comment',
        BaseView: 'vwComments',
        SchemaName: '__mj',
        Status: 'Active',
        ParentID: CONVERSATION_ENTITY_ID,
        AllowMultipleSubtypes: false,
        EntityFields: [
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'CommentTypeID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, DefaultValue: null, Sequence: 2 }),
            // Inherited virtual fields mirror __mj.EntityField metadata: DefaultValue is null on the child!
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 3 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'EnvironmentID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 4 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'TypeID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 5 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 6 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'Status', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 7 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 8 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 9 }),
            field({ EntityID: COMMENT_ENTITY_ID, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 10 }),
        ],
    });
}

function buildFieldSuggestionEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: FIELD_SUGGESTION_ENTITY_ID,
        Name: 'MJ: Field Suggestions',
        BaseTable: 'FieldSuggestion',
        BaseView: 'vwFieldSuggestions',
        SchemaName: '__mj',
        Status: 'Active',
        ParentID: COMMENT_ENTITY_ID,
        EntityFields: [
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'SuggestedValue', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'CommentTypeID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 3 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 4 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'EnvironmentID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 5 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'TypeID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 6 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 7 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'Status', Type: 'nvarchar', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 8 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: false, AllowUpdateAPI: true, IsVirtual: true, DefaultValue: null, Sequence: 9 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 10 }),
            field({ EntityID: FIELD_SUGGESTION_ENTITY_ID, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 11 }),
        ],
    });
}

class TestIsaEntity extends BaseEntity {
    public WireParent(parent: BaseEntity): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames =
            this.EntityInfo.ParentEntityFieldNames;
        (parent as unknown as { _childEntity: BaseEntity | null })._childEntity = this;
    }

    public override CheckPermissions(): boolean {
        return true;
    }
}

function lastInputRecord(): Record<string, unknown> {
    const input = GraphQLWire.LastInput;
    expect(input).toBeTypeOf('object');
    return input as Record<string, unknown>;
}

describe('GraphQLDataProvider Save — IS-A inherited UUID defaults & whole-chain create PK handling', () => {
    let provider: IsaWireProvider;
    let user: UserInfo;
    let conversationInfo: EntityInfo;
    let commentInfo: EntityInfo;
    let fieldSuggestionInfo: EntityInfo;
    let previousGlobalProvider: IMetadataProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        ResetGraphQLProviderSingleton();
        provider = new IsaWireProvider();
        provider.InitForWire(BuildTestConfig(), 'test-session-isa-defaults');
        conversationInfo = buildConversationEntityInfo();
        commentInfo = buildCommentEntityInfo();
        fieldSuggestionInfo = buildFieldSuggestionEntityInfo();
        provider.RegisterTestEntity(conversationInfo);
        provider.RegisterTestEntity(commentInfo);
        provider.RegisterTestEntity(fieldSuggestionInfo);
        previousGlobalProvider = Metadata.Provider;
        Metadata.Provider = {
            Entities: [conversationInfo, commentInfo, fieldSuggestionInfo],
        } as unknown as IMetadataProvider;
        user = BuildTestUser(provider);
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        Metadata.Provider = previousGlobalProvider;
        ResetGraphQLProviderSingleton();
    });

    it('2-level IS-A whole-chain create (Conversation -> Comment): inherits parent literal UUID default and never sends empty string or client-minted ID', async () => {
        const conversation = new TestIsaEntity(conversationInfo, provider);
        const comment = new TestIsaEntity(commentInfo, provider);
        comment.WireParent(conversation);
        comment.NewRecord();

        // Simulate posting an anchored field comment without setting EnvironmentID explicitly
        comment.Set('UserID', USER_ID);
        comment.Set('TypeID', COMMENT_CONVERSATION_TYPE_ID);
        comment.Set('CommentTypeID', DEFAULT_COMMENT_TYPE_ID);
        comment.Set('Name', 'Status Comment');

        const clientMintedId = conversation.Get('ID') as string;
        expect(clientMintedId).toBeTruthy();
        expect(clientMintedId).not.toBe('SERVER-MINTED-COMMENT-ID');

        GraphQLWire.EnqueueResponse({
            CreateMJComment: {
                ID: 'SERVER-MINTED-COMMENT-ID',
                UserID: USER_ID,
                EnvironmentID: DEFAULT_ENVIRONMENT_ID,
                TypeID: COMMENT_CONVERSATION_TYPE_ID,
                CommentTypeID: DEFAULT_COMMENT_TYPE_ID,
                Name: 'Status Comment',
                Status: 'Available',
                CorrelationID: 'SERVER-MINTED-CORRELATION-ID',
            },
        });

        const saved = await comment.Save();
        expect(saved).toBe(true);
        expect(GraphQLWire.Requests).toHaveLength(1);

        const input = lastInputRecord();
        // Must inherit parent MJ: Conversations.EnvironmentID default, NEVER ''
        expect(input['EnvironmentID']).toBe(DEFAULT_ENVIRONMENT_ID);
        expect(input['EnvironmentID']).not.toBe('');
        // Must NOT send SQL function default 'newsequentialid()' or '' for CorrelationID
        expect(input).not.toHaveProperty('CorrelationID');
        // Must inherit parent Status default ('Available') rather than falling back to ''
        expect(input['Status']).toBe('Available');
        // Whole-chain create (new parent + new child): must NOT send client-minted ID on the wire
        expect(input).not.toHaveProperty('ID');

        // Server-minted ID and server-populated fields must sync back to BOTH child AND parent
        expect(comment.Get('ID')).toBe('SERVER-MINTED-COMMENT-ID');
        expect(conversation.Get('ID')).toBe('SERVER-MINTED-COMMENT-ID');
        expect(comment.PrimaryKey.Values()).toBe('SERVER-MINTED-COMMENT-ID');
        expect(conversation.PrimaryKey.Values()).toBe('SERVER-MINTED-COMMENT-ID');
        expect(conversation.Get('CorrelationID')).toBe('SERVER-MINTED-CORRELATION-ID');
        expect(conversation.Dirty).toBe(false);
        expect(comment.Dirty).toBe(false);
        expect(conversation.IsSaved).toBe(true);
        expect(comment.IsSaved).toBe(true);
    });

    it('parent.Save() delegating to IS-A child (ConversationEngine.CreateAnchoredConversation flow) syncs server-minted ID onto parent', async () => {
        const conversation = new TestIsaEntity(conversationInfo, provider);
        conversation.NewRecord();
        const clientMintedId = conversation.Get('ID') as string;
        expect(clientMintedId).toBeTruthy();

        conversation.Set('UserID', USER_ID);
        conversation.Set('EnvironmentID', DEFAULT_ENVIRONMENT_ID);
        conversation.Set('TypeID', COMMENT_CONVERSATION_TYPE_ID);
        conversation.Set('Name', 'Sequence Comment');

        // Simulate EnsureISAChild('MJ: Comments') attaching an unsaved child before leaf delegation
        const comment = new TestIsaEntity(commentInfo, provider);
        comment.WireParent(conversation);
        comment.Set('CommentTypeID', DEFAULT_COMMENT_TYPE_ID);
        comment.Set('ID', clientMintedId);

        const SERVER_MINTED_ID = '9492EEA7-D85D-4B04-BEE8-08B10BA6B7F8';
        GraphQLWire.EnqueueResponse({
            CreateMJComment: {
                ID: SERVER_MINTED_ID,
                UserID: USER_ID,
                EnvironmentID: DEFAULT_ENVIRONMENT_ID,
                TypeID: COMMENT_CONVERSATION_TYPE_ID,
                CommentTypeID: DEFAULT_COMMENT_TYPE_ID,
                Name: 'Sequence Comment',
                Status: 'Available',
                CorrelationID: '11111111-2222-4333-8444-555555555555',
            },
        });

        const saved = await conversation.Save();
        expect(saved).toBe(true);
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(lastInputRecord()).not.toHaveProperty('ID');

        // Exact assertion that broke CreateAnchoredConversation -> initialDetail.ConversationID = conversation.ID
        expect(conversation.Get('ID')).toBe(SERVER_MINTED_ID);
        expect(conversation.PrimaryKey.Values()).toBe(SERVER_MINTED_ID);
        expect(conversation.Dirty).toBe(false);
        expect(conversation.IsSaved).toBe(true);
        expect(comment.Get('ID')).toBe(SERVER_MINTED_ID);
        expect(comment.PrimaryKey.Values()).toBe(SERVER_MINTED_ID);
        expect(comment.Dirty).toBe(false);
        expect(comment.IsSaved).toBe(true);
    });

    it('3-level IS-A whole-chain create (Conversation -> Comment -> FieldSuggestion): resolves root ancestor literal UUID default and omits client-minted ID', async () => {
        const conversation = new TestIsaEntity(conversationInfo, provider);
        const comment = new TestIsaEntity(commentInfo, provider);
        const suggestion = new TestIsaEntity(fieldSuggestionInfo, provider);
        comment.WireParent(conversation);
        suggestion.WireParent(comment);
        suggestion.NewRecord();

        suggestion.Set('UserID', USER_ID);
        suggestion.Set('TypeID', COMMENT_CONVERSATION_TYPE_ID);
        suggestion.Set('CommentTypeID', DEFAULT_COMMENT_TYPE_ID);
        suggestion.Set('Name', 'Priority Suggestion');
        suggestion.Set('SuggestedValue', 'High');

        GraphQLWire.EnqueueResponse({
            CreateMJFieldSuggestion: {
                ID: 'SERVER-MINTED-SUGGESTION-ID',
                UserID: USER_ID,
                EnvironmentID: DEFAULT_ENVIRONMENT_ID,
                TypeID: COMMENT_CONVERSATION_TYPE_ID,
                CommentTypeID: DEFAULT_COMMENT_TYPE_ID,
                Name: 'Priority Suggestion',
                SuggestedValue: 'High',
                Status: 'Available',
            },
        });

        const saved = await suggestion.Save();
        expect(saved).toBe(true);
        expect(GraphQLWire.Requests).toHaveLength(1);

        const input = lastInputRecord();
        expect(input['EnvironmentID']).toBe(DEFAULT_ENVIRONMENT_ID);
        expect(input).not.toHaveProperty('CorrelationID');
        expect(input).not.toHaveProperty('ID');

        // Server-minted ID must propagate through ALL 3 levels (FieldSuggestion -> Comment -> Conversation)
        expect(suggestion.Get('ID')).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(comment.Get('ID')).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(conversation.Get('ID')).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(suggestion.PrimaryKey.Values()).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(comment.PrimaryKey.Values()).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(conversation.PrimaryKey.Values()).toBe('SERVER-MINTED-SUGGESTION-ID');
        expect(suggestion.Dirty).toBe(false);
        expect(comment.Dirty).toBe(false);
        expect(conversation.Dirty).toBe(false);
    });

    it('omits a NOT NULL uniqueidentifier field with no default instead of fabricating empty string', async () => {
        const conversation = new TestIsaEntity(conversationInfo, provider);
        const comment = new TestIsaEntity(commentInfo, provider);
        comment.WireParent(conversation);
        comment.NewRecord();
        // Deliberately leave UserID and CommentTypeID unset and invoke provider.Save directly
        // (bypassing BaseEntity.Validate) to verify wire serialization never fabricates ''.
        GraphQLWire.EnqueueResponse({
            CreateMJComment: {
                ID: 'SERVER-MINTED-ID',
                EnvironmentID: DEFAULT_ENVIRONMENT_ID,
            },
        });

        await provider.Save(comment, user, { IgnoreDirtyState: true } as never);

        const input = lastInputRecord();
        expect(input['EnvironmentID']).toBe(DEFAULT_ENVIRONMENT_ID);
        expect(input).not.toHaveProperty('UserID');
        expect(input).not.toHaveProperty('CommentTypeID');
        expect(input).not.toHaveProperty('CorrelationID');
    });

    it('real IS-A promotion through BaseEntity.Save() (existing saved parent + new child) still sends the parent primary key', async () => {
        const conversation = new TestIsaEntity(conversationInfo, provider);
        conversation.LoadFromData({
            ID: EXISTING_CONVERSATION_ID,
            UserID: USER_ID,
            EnvironmentID: DEFAULT_ENVIRONMENT_ID,
            TypeID: COMMENT_CONVERSATION_TYPE_ID,
            Name: 'Existing Thread',
            Status: 'Available',
            CorrelationID: 'E1E2E3E4-0000-4000-8000-000000000001',
            __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
        });
        expect(conversation.IsSaved).toBe(true);

        const comment = new TestIsaEntity(commentInfo, provider);
        comment.WireParent(conversation);
        comment.Set('ID', EXISTING_CONVERSATION_ID);
        comment.Set('CommentTypeID', DEFAULT_COMMENT_TYPE_ID);
        expect(comment.IsSaved).toBe(false);

        GraphQLWire.EnqueueResponse({
            CreateMJComment: {
                ID: EXISTING_CONVERSATION_ID,
                CommentTypeID: DEFAULT_COMMENT_TYPE_ID,
                EnvironmentID: DEFAULT_ENVIRONMENT_ID,
            },
        });

        const saved = await comment.Save();
        expect(saved).toBe(true);
        expect(GraphQLWire.Requests).toHaveLength(1);

        const input = lastInputRecord();
        expect(input['ID']).toBe(EXISTING_CONVERSATION_ID);
        expect(input['EnvironmentID']).toBe(DEFAULT_ENVIRONMENT_ID);
    });
});
