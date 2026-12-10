import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    ClearPostRunViewProtectedEntities,
    EntityInfo,
    IMetadataProvider,
    IsPostRunViewProtectedEntity,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { ViewInfo, type MJUserViewEntityExtended } from '@memberjunction/core-entities';
import {
    AnchoredConversationPostRunViewHook,
    EnsureAnchoredConversationReadHookRegistered
} from '../custom/AnchoredConversationReadSecurityHook';

/**
 * The anchored-conversation read hook filters a run by the entity it targets, whatever the caller
 * called it: a differently cased EntityName, or only a stored view's ID or name.
 */

const HIDDEN_CONVERSATION_ID = 'C3333333-0000-0000-0000-000000000003';

const LINKED_ENTITY = {
    ID: 'entity-emp',
    Name: 'Employees',
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
    Fields: [{ Name: 'ID' }],
    FieldLevelSecurityApplies: false,
    GetUserPermisions: () => ({ CanRead: true }),
    GetDeniedReadFields: () => new Set<string>()
} as unknown as EntityInfo;

const CANONICAL_NAMES = ['MJ: Conversations', 'MJ: Conversation Details', 'MJ: User Views', 'Employees'];

function makeUser(): UserInfo {
    const provider = {
        ProviderType: 'Database',
        Entities: [LINKED_ENTITY],
        EntityByID: (id: string) => (id === LINKED_ENTITY.ID ? LINKED_ENTITY : undefined),
        EntityByName: (name: string) => {
            const canonical = CANONICAL_NAMES.find((n) => n.toLowerCase() === name.trim().toLowerCase());
            return canonical ? ({ ...LINKED_ENTITY, Name: canonical } as unknown as EntityInfo) : undefined;
        }
    } as unknown as IMetadataProvider;
    const user = new UserInfo();
    user.ID = 'U1';
    user.Name = 'Contractor';
    Object.defineProperty(user, 'OwningProvider', { value: provider, configurable: true });
    return user;
}

/** The hidden thread is anchored to an Employees row the user cannot read. */
function mockSecurityReads(): void {
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(undefined as unknown as UserInfo);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Conversations') {
                return {
                    Success: true,
                    Results: [{
                        ID: HIDDEN_CONVERSATION_ID,
                        LinkedEntityID: LINKED_ENTITY.ID,
                        LinkedRecordID: 'emp-hidden',
                        AnchorType: 'Record',
                        AnchorKey: null,
                        AnchorMetadata: null
                    }]
                };
            }
            return { Success: true, Results: [] };
        })
    } as unknown as RunView);
}

function detailRows(): RunViewResult {
    return {
        Success: true,
        Results: [{ ID: 'D1', ConversationID: HIDDEN_CONVERSATION_ID, Message: 'note on a hidden record' }],
        RowCount: 1,
        TotalRowCount: 1
    } as unknown as RunViewResult;
}

function detailsView(): MJUserViewEntityExtended {
    return { Get: (field: string) => (field === 'Entity' ? 'MJ: Conversation Details' : undefined) } as unknown as MJUserViewEntityExtended;
}

describe('AnchoredConversationPostRunViewHook — target entity resolution', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('filters a run whose EntityName differs from the metadata name only in case', async () => {
        mockSecurityReads();
        const result = await AnchoredConversationPostRunViewHook({ EntityName: 'mj: conversation details' }, detailRows(), makeUser());
        expect(result.Results).toEqual([]);
    });

    it('filters a run that names only a stored view, by ID or by name', async () => {
        mockSecurityReads();
        vi.spyOn(ViewInfo, 'GetViewEntity').mockResolvedValue(detailsView());
        vi.spyOn(ViewInfo, 'GetViewEntityByName').mockResolvedValue(detailsView());

        const byId = await AnchoredConversationPostRunViewHook({ ViewID: 'view-1' }, detailRows(), makeUser());
        const byName = await AnchoredConversationPostRunViewHook({ ViewName: 'All Notes' }, detailRows(), makeUser());

        expect(byId.Results).toEqual([]);
        expect(byName.Results).toEqual([]);
    });

    it('returns no rows when the named view cannot be resolved', async () => {
        mockSecurityReads();
        vi.spyOn(ViewInfo, 'GetViewEntity').mockRejectedValue(new Error('Unable to find view with ID: view-x'));
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const result = await AnchoredConversationPostRunViewHook({ ViewID: 'view-x' }, detailRows(), makeUser());

        expect(result.Results).toEqual([]);
        expect(result.TotalRowCount).toBe(0);
    });

    it('leaves rows of other entities alone', async () => {
        mockSecurityReads();
        const rows = { Success: true, Results: [{ ID: 'E1' }], RowCount: 1, TotalRowCount: 1 } as unknown as RunViewResult;
        const result = await AnchoredConversationPostRunViewHook({ EntityName: 'employees' }, rows, makeUser());
        expect(result.Results).toEqual([{ ID: 'E1' }]);
    });

    it('registers the entities it filters as PostRunView-protected', () => {
        ClearPostRunViewProtectedEntities();
        EnsureAnchoredConversationReadHookRegistered();
        expect(IsPostRunViewProtectedEntity('MJ: Conversations')).toBe(true);
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(true);
    });
});
