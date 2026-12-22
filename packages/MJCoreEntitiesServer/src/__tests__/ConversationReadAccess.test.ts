import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    IMetadataProvider,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { CONVERSATIONS_RESOURCE_TYPE_ID, ResourcePermissionEngine } from '@memberjunction/core-entities';
import {
    AnchoredConversationPostRunViewHook,
    ConversationReadFieldsPreRunViewHook
} from '../custom/AnchoredConversationReadSecurityHook';

/**
 * Which conversations, and which of their messages, a signed-in user's view runs return: the ones
 * the conversation list shows them, and no others.
 */

const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
const INHERIT = '{"inheritFolderAccess":true}';

/** One conversation per way a user may see it, plus ones they may not. */
const CONVERSATIONS = [
    { ID: 'c-own', UserID: 'U1', ProjectID: null, AdditionalData: null },
    { ID: 'c-shared', UserID: 'U2', ProjectID: null, AdditionalData: null },
    { ID: 'c-role-shared', UserID: 'U2', ProjectID: null, AdditionalData: null },
    { ID: 'c-public-folder', UserID: 'U2', ProjectID: 'p-public', AdditionalData: INHERIT },
    { ID: 'c-own-folder', UserID: 'U2', ProjectID: 'p-own', AdditionalData: INHERIT },
    { ID: 'c-shared-folder', UserID: 'U2', ProjectID: 'p-shared', AdditionalData: INHERIT },
    { ID: 'c-other', UserID: 'U2', ProjectID: null, AdditionalData: null },
    { ID: 'c-other-folder', UserID: 'U2', ProjectID: 'p-other', AdditionalData: INHERIT },
    { ID: 'c-public-folder-not-inheriting', UserID: 'U2', ProjectID: 'p-public', AdditionalData: null }
].map((c) => ({ ...c, LinkedEntityID: null, LinkedRecordID: null, AnchorType: null, AnchorKey: null, AnchorMetadata: null }));

const READABLE = ['c-own', 'c-shared', 'c-role-shared', 'c-public-folder', 'c-own-folder', 'c-shared-folder'];

const PROJECTS = [
    { ID: 'p-public', OwnerUserID: null },
    { ID: 'p-own', OwnerUserID: 'U1' },
    { ID: 'p-shared', OwnerUserID: 'U2' },
    { ID: 'p-other', OwnerUserID: 'U2' }
];

const GRANTS = [
    { Type: 'User', UserID: 'U1', ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID, ResourceRecordID: 'c-shared' },
    { Type: 'Role', RoleID: 'R-sales', ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID, ResourceRecordID: 'c-role-shared' },
    { Type: 'User', UserID: 'U1', ResourceTypeID: PROJECTS_RESOURCE_TYPE_ID, ResourceRecordID: 'p-shared' }
];

function makeUser(opts: { anonymous?: boolean } = {}): UserInfo {
    const provider = {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: (name: string) => ({ Name: name })
    } as unknown as IMetadataProvider;
    const user = new UserInfo();
    user.ID = 'U1';
    user.Name = 'Pat';
    Object.defineProperty(user, 'OwningProvider', { value: provider, configurable: true });
    Object.defineProperty(user, 'IsMagicLinkAnonymous', { value: Boolean(opts.anonymous), configurable: true });
    return user;
}

/** Rows of an `ID IN ('a','b')` filter. */
function byIdFilter<T extends { ID: string }>(rows: T[], filter: RunViewParams['ExtraFilter']): T[] {
    const ids = [...String(filter ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    return rows.filter((r) => ids.includes(r.ID));
}

function mockSecurityReads(opts: { system?: boolean; projectsFail?: boolean } = {}): void {
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(Boolean(opts.system));
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(undefined as unknown as UserInfo);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const engine = {
        Config: vi.fn().mockResolvedValue(undefined),
        GetUserAvailableResources: (user: UserInfo, typeId: string) =>
            GRANTS.filter(
                (g) =>
                    g.ResourceTypeID === typeId &&
                    ((g.Type === 'User' && g.UserID === user.ID) || (g.Type === 'Role' && user.UserRoles.some((r) => r.RoleID === g.RoleID)))
            )
    };
    vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engine as unknown as ResourcePermissionEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: byIdFilter(CONVERSATIONS, params.ExtraFilter) };
            }
            if (params.EntityName === 'MJ: Projects') {
                return opts.projectsFail
                    ? { Success: false, Results: [], ErrorMessage: 'timeout' }
                    : { Success: true, Results: byIdFilter(PROJECTS, params.ExtraFilter) };
            }
            return { Success: true, Results: [] };
        })
    } as unknown as RunView);
}

function result(rows: object[]): RunViewResult {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as unknown as RunViewResult;
}

function salesUser(opts: { anonymous?: boolean } = {}): UserInfo {
    const user = makeUser(opts);
    Object.defineProperty(user, 'UserRoles', { value: [{ RoleID: 'R-sales' }], configurable: true });
    return user;
}

const ids = (r: RunViewResult) => (r.Results as Array<{ ID: string }>).map((row) => row.ID);

describe('conversation read check — MJ: Conversations', () => {
    afterEach(() => vi.restoreAllMocks());

    it('returns the conversations the user owns, is shared on, or sees through their folder, and no others', async () => {
        mockSecurityReads();
        const out = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), salesUser());
        expect(ids(out)).toEqual(READABLE);
        expect(out.TotalRowCount).toBe(READABLE.length);
    });

    it('checks rows a narrow Fields list returned, by reading their security columns', async () => {
        mockSecurityReads();
        const narrow = CONVERSATIONS.map((c) => ({ ID: c.ID, Name: `Name of ${c.ID}` }));
        const out = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations', Fields: ['ID', 'Name'] }, result(narrow), salesUser());
        expect(ids(out)).toEqual(READABLE);
    });

    it('drops a narrow row whose stored conversation cannot be found', async () => {
        mockSecurityReads();
        const out = await AnchoredConversationPostRunViewHook(
            { EntityName: 'MJ: Conversations', Fields: ['ID', 'UserID', 'Name'] },
            result([{ ID: 'c-gone', UserID: 'U1', Name: 'gone' }]),
            salesUser()
        );
        expect(out.Results).toEqual([]);
    });

    it('returns no rows when a lookup it needs fails', async () => {
        mockSecurityReads({ projectsFail: true });
        const out = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), salesUser());
        expect(out.Results).toEqual([]);
    });

    it('returns every conversation to a Developer or Integration user', async () => {
        mockSecurityReads();
        for (const role of ['Developer', 'Integration']) {
            const user = makeUser();
            Object.defineProperty(user, 'UserRoles', { value: [{ RoleID: 'R-x', Role: role }], configurable: true });
            const out = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), user);
            expect(ids(out)).toHaveLength(CONVERSATIONS.length);
        }
    });

    it('leaves the system user and anonymous visitors as they were', async () => {
        mockSecurityReads();
        const anonymous = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), salesUser({ anonymous: true }));
        expect(ids(anonymous)).toHaveLength(CONVERSATIONS.length);

        vi.restoreAllMocks();
        mockSecurityReads({ system: true });
        const system = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), salesUser());
        expect(ids(system)).toHaveLength(CONVERSATIONS.length);
    });
});

describe('conversation read check — MJ: Conversation Details', () => {
    afterEach(() => vi.restoreAllMocks());

    const details = CONVERSATIONS.map((c) => ({ ID: `d-${c.ID}`, ConversationID: c.ID, Message: 'hi' }));

    it('returns the messages of conversations the user may read, and no others', async () => {
        mockSecurityReads();
        const out = await AnchoredConversationPostRunViewHook({ EntityName: 'MJ: Conversation Details' }, result(details), salesUser());
        expect(ids(out)).toEqual(READABLE.map((id) => `d-${id}`));
    });

    it('drops a message whose conversation cannot be found', async () => {
        mockSecurityReads();
        const out = await AnchoredConversationPostRunViewHook(
            { EntityName: 'MJ: Conversation Details' },
            result([{ ID: 'd-gone', ConversationID: 'c-gone' }]),
            salesUser()
        );
        expect(out.Results).toEqual([]);
    });
});

describe('conversation read check — narrow Fields lists', () => {
    afterEach(() => vi.restoreAllMocks());

    it('adds the column the check needs to place each row', async () => {
        mockSecurityReads();
        const conv = await ConversationReadFieldsPreRunViewHook({ EntityName: 'MJ: Conversations', Fields: ['ExternalID'] }, salesUser());
        const det = await ConversationReadFieldsPreRunViewHook({ EntityName: 'MJ: Conversation Details', Fields: ['Message'] }, salesUser());
        expect(conv.Fields).toEqual(['ExternalID', 'ID']);
        expect(det.Fields).toEqual(['Message', 'ConversationID']);
    });

    it('leaves full-row runs, other entities and the system user alone', async () => {
        mockSecurityReads();
        const full: RunViewParams = { EntityName: 'MJ: Conversations' };
        const other: RunViewParams = { EntityName: 'MJ: Users', Fields: ['Name'] };
        expect(await ConversationReadFieldsPreRunViewHook(full, salesUser())).toBe(full);
        expect(await ConversationReadFieldsPreRunViewHook(other, salesUser())).toBe(other);

        vi.restoreAllMocks();
        mockSecurityReads({ system: true });
        const narrow: RunViewParams = { EntityName: 'MJ: Conversations', Fields: ['Name'] };
        expect(await ConversationReadFieldsPreRunViewHook(narrow, salesUser())).toBe(narrow);
    });
});
