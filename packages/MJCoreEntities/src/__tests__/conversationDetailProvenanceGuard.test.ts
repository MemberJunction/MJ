import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity, EntityInfo, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    MJConversationDetailEntityExtended,
} from '../custom/MJConversationDetailEntityExtended';
import * as WriteAccess from '../custom/ConversationWriteAccess';

function createMockDetail(options: {
    user: UserInfo;
    isSaved: boolean;
    sourceTypeId?: string | null;
    sourceEntityId?: string | null;
    sourceRecordId?: string | null;
    dirtyFields?: string[];
}): MJConversationDetailEntityExtended {
    const entityInfo = new EntityInfo({
        ID: 'e0000000-0000-0000-0000-000000000001',
        Name: 'MJ: Conversation Details',
        BaseTable: 'ConversationDetail',
        BaseView: 'vwConversationDetails',
        SchemaName: '__mj',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
            { Name: 'ConversationID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
            { Name: 'UserID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
            { Name: 'Role', Type: 'nvarchar', AllowUpdateAPI: true },
            { Name: 'Message', Type: 'nvarchar', AllowUpdateAPI: true },
            { Name: 'SourceTypeID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true },
            { Name: 'SourceEntityID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true },
            { Name: 'SourceRecordID', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true },
        ],
    });
    const fakeProvider = {
        ProviderType: 'Database',
        Entities: [entityInfo],
        Roles: [],
    };
    const detail = new MJConversationDetailEntityExtended(entityInfo);
    Object.defineProperty(detail, 'ProviderToUse', { get: () => fakeProvider, configurable: true });
    detail.ContextCurrentUser = options.user;
    detail.ConversationID = 'c0000000-0000-0000-0000-000000000001';
    detail.UserID = options.user.ID;
    detail.Role = 'User';
    detail.Message = 'Hello';
    detail.SourceTypeID = options.sourceTypeId ?? null;
    detail.SourceEntityID = options.sourceEntityId ?? null;
    detail.SourceRecordID = options.sourceRecordId ?? null;

    if (options.isSaved) {
        for (const f of detail.Fields) {
            f.ResetOldValue();
        }
        Object.defineProperty(detail, 'IsSaved', { get: () => true, configurable: true });
        for (const dirtyName of options.dirtyFields ?? []) {
            const field = detail.Fields.find((f) => f.Name === dirtyName);
            if (field) {
                const currentVal = field.Value;
                field.Value = null;
                field.ResetOldValue();
                field.Value = currentVal;
            }
        }
    }
    return detail;
}

describe('MJConversationDetailEntityExtended server-set provenance guard', () => {
    const clientUser = new UserInfo(undefined, {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'Client User',
        Email: 'client@example.test',
        Type: 'User',
        IsActive: true,
    });
    const systemUser = new UserInfo(undefined, {
        ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
        Name: 'System',
        Email: 'system@example.test',
        Type: 'Owner',
        IsActive: true,
    });

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WriteAccess, 'UserMayWriteConversation').mockResolvedValue({
            Allowed: true,
            IsOwner: true,
            Loaded: true,
            Reason: null,
        });
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => u?.ID === systemUser.ID
        );
    });

    it('rejects a non-system client forging SourceTypeID on create', async () => {
        const detail = createMockDetail({
            user: clientUser,
            isSaved: false,
            sourceTypeId: CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE,
        });
        const ok = await detail.Save();
        expect(ok).toBe(false);
        expect(detail.LatestResult?.Message).toContain('server-set only');
    });

    it('rejects a non-system client forging SourceEntityID/SourceRecordID on create', async () => {
        const detail = createMockDetail({
            user: clientUser,
            isSaved: false,
            sourceEntityId: '22222222-2222-4222-8222-222222222222',
            sourceRecordId: '33333333-3333-4333-8333-333333333333',
        });
        const ok = await detail.Save();
        expect(ok).toBe(false);
        expect(detail.LatestResult?.Message).toContain('server-set only');
    });

    it('rejects a non-system client mutating SourceTypeID on update', async () => {
        const detail = createMockDetail({
            user: clientUser,
            isSaved: true,
            sourceTypeId: CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL,
            dirtyFields: ['SourceTypeID'],
        });
        const ok = await detail.Save();
        expect(ok).toBe(false);
        expect(detail.LatestResult?.Message).toContain('server-set only');
    });

    it('allows a non-system client ordinary chat turn with NULL provenance', async () => {
        const detail = createMockDetail({
            user: clientUser,
            isSaved: false,
            sourceTypeId: null,
        });
        const ok = await detail.Save();
        expect(ok).toBe(true);
    });

    it('allows server-marked provenance via MarkServerProvenance() and System user', async () => {
        const marked = createMockDetail({
            user: clientUser,
            isSaved: false,
            sourceTypeId: CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
            sourceEntityId: '22222222-2222-4222-8222-222222222222',
            sourceRecordId: '33333333-3333-4333-8333-333333333333',
        });
        marked.MarkServerProvenance();
        expect(await marked.Save()).toBe(true);

        const sys = createMockDetail({
            user: systemUser,
            isSaved: false,
            sourceTypeId: CONVERSATION_DETAIL_SOURCE_TYPE_IDS.ROUTINE,
        });
        expect(await sys.Save()).toBe(true);
    });
});
