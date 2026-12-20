import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    IMetadataProvider,
    Metadata,
    ReadHooksApplyTo,
    RunView,
    RunViewParams,
    RunViewResult,
    SetSystemUserLookup,
    UserInfo
} from '@memberjunction/core';
import { ResourcePermissionEngine } from '@memberjunction/core-entities';
import { ConversationReadFieldsPreRunViewHook, ConversationReadPostRunViewHook } from '../custom/ConversationReadSecurityHook';

/**
 * Which conversations, and which of their messages, a signed-in user's view runs return: the ones the conversation
 * list shows them, and no others.
 */

const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

const CONVERSATIONS = [
    { ID: 'c-own', UserID: 'U1' },
    { ID: 'c-shared', UserID: 'U2' },
    { ID: 'c-role-shared', UserID: 'U2' },
    { ID: 'c-other', UserID: 'U2' },
    { ID: 'c-no-owner', UserID: null }
];

const READABLE = ['c-own', 'c-shared', 'c-role-shared'];

const GRANTS = [
    { Type: 'User', UserID: 'U1', ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID, ResourceRecordID: 'c-shared' },
    { Type: 'Role', RoleID: 'R-sales', ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID, ResourceRecordID: 'c-role-shared' }
];

const PROVIDER = {
    ProviderType: 'Database',
    Entities: [],
    EntityByName: (name: string) => ({ Name: name })
} as unknown as IMetadataProvider;

function makeUser(opts: { anonymous?: boolean; roles?: Array<{ RoleID: string; Role?: string }> } = {}): UserInfo {
    const user = new UserInfo();
    user.ID = 'U1';
    user.Name = 'Pat';
    Object.defineProperty(user, 'IsMagicLinkAnonymous', { value: Boolean(opts.anonymous), configurable: true });
    Object.defineProperty(user, 'UserRoles', { value: opts.roles ?? [{ RoleID: 'R-sales', Role: 'Sales' }], configurable: true });
    return user;
}

/** Rows of an `ID IN ('a','b')` filter. */
function byIdFilter<T extends { ID: string }>(rows: T[], filter: RunViewParams['ExtraFilter']): T[] {
    const ids = [...String(filter ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    return rows.filter((r) => ids.includes(r.ID));
}

function mockSecurityReads(opts: { system?: boolean; readFails?: boolean; details?: Array<{ ID: string; ConversationID: string }> } = {}): void {
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(PROVIDER);
    // The test user (U1) is the system user when `opts.system` is set.
    const system = new UserInfo();
    system.ID = opts.system ? 'U1' : 'SYS';
    SetSystemUserLookup(() => system);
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
            if (opts.readFails) {
                return { Success: false, Results: [], ErrorMessage: 'timeout' };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: byIdFilter(CONVERSATIONS, params.ExtraFilter) };
            }
            return { Success: true, Results: byIdFilter(opts.details ?? [], params.ExtraFilter) };
        })
    } as unknown as RunView);
}

function result(rows: object[]): RunViewResult {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as unknown as RunViewResult;
}

const ids = (r: RunViewResult) => (r.Results as Array<{ ID: string }>).map((row) => row.ID);

describe('conversation read check — MJ: Conversations', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        SetSystemUserLookup(null);
    });

    it('returns the conversations the user owns or that are shared with them, and no others', async () => {
        mockSecurityReads();
        const out = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), makeUser());
        expect(ids(out)).toEqual(READABLE);
        expect(out.TotalRowCount).toBe(READABLE.length);
    });

    it('checks rows a narrow Fields list returned against the stored conversation, and drops ones it cannot find', async () => {
        mockSecurityReads();
        const narrow = [...CONVERSATIONS.map((c) => ({ ID: c.ID, Name: `Name of ${c.ID}` })), { ID: 'c-gone', Name: 'gone' }];
        const out = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversations', Fields: ['ID', 'Name'] }, result(narrow), makeUser());
        expect(ids(out)).toEqual(READABLE);
    });

    it('returns no rows when a lookup it needs fails', async () => {
        mockSecurityReads({ readFails: true });
        const narrow = CONVERSATIONS.map((c) => ({ ID: c.ID }));
        const out = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversations', Fields: ['ID'] }, result(narrow), makeUser());
        expect(out.Results).toEqual([]);
    });

    it('returns every conversation to a Developer or Integration user', async () => {
        mockSecurityReads();
        for (const role of ['Developer', 'Integration']) {
            const out = await ConversationReadPostRunViewHook(
                { EntityName: 'MJ: Conversations' },
                result(CONVERSATIONS),
                makeUser({ roles: [{ RoleID: 'R-x', Role: role }] })
            );
            expect(ids(out)).toHaveLength(CONVERSATIONS.length);
        }
    });

    it('leaves the system user, anonymous visitors and other entities as they were', async () => {
        mockSecurityReads();
        const anonymous = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), makeUser({ anonymous: true }));
        expect(ids(anonymous)).toHaveLength(CONVERSATIONS.length);
        const other = result([{ ID: 'x' }]);
        expect(await ConversationReadPostRunViewHook({ EntityName: 'MJ: Users' }, other, makeUser())).toBe(other);

        vi.restoreAllMocks();
        mockSecurityReads({ system: true });
        const system = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversations' }, result(CONVERSATIONS), makeUser());
        expect(ids(system)).toHaveLength(CONVERSATIONS.length);
    });

    it('applies to single-record reads of conversations and their messages only', () => {
        expect(ReadHooksApplyTo('MJ: Conversations')).toBe(true);
        expect(ReadHooksApplyTo('MJ: Conversation Details')).toBe(true);
        expect(ReadHooksApplyTo('MJ: Users')).toBe(false);
    });
});

describe('conversation read check — MJ: Conversation Details', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        SetSystemUserLookup(null);
    });

    const details = CONVERSATIONS.map((c) => ({ ID: `d-${c.ID}`, ConversationID: c.ID, Message: 'hi' }));

    it('returns the messages of conversations the user may read, and no others', async () => {
        mockSecurityReads();
        const out = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversation Details' }, result(details), makeUser());
        expect(ids(out)).toEqual(READABLE.map((id) => `d-${id}`));
    });

    it('places messages a narrow Fields list returned through their stored conversation', async () => {
        mockSecurityReads({ details });
        const narrow = details.map((d) => ({ ID: d.ID, Message: d.Message }));
        const out = await ConversationReadPostRunViewHook({ EntityName: 'MJ: Conversation Details', Fields: ['ID', 'Message'] }, result(narrow), makeUser());
        expect(ids(out)).toEqual(READABLE.map((id) => `d-${id}`));
    });

    it('drops a message whose conversation cannot be found', async () => {
        mockSecurityReads();
        const out = await ConversationReadPostRunViewHook(
            { EntityName: 'MJ: Conversation Details' },
            result([{ ID: 'd-gone', ConversationID: 'c-gone' }]),
            makeUser()
        );
        expect(out.Results).toEqual([]);
    });
});

describe('conversation read check — narrow Fields lists', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        SetSystemUserLookup(null);
    });

    it('adds the column the check needs to place each row', async () => {
        mockSecurityReads();
        const conv = await ConversationReadFieldsPreRunViewHook({ EntityName: 'MJ: Conversations', Fields: ['ExternalID'] }, makeUser());
        const det = await ConversationReadFieldsPreRunViewHook({ EntityName: 'MJ: Conversation Details', Fields: ['Message'] }, makeUser());
        expect(conv.Fields).toEqual(['ExternalID', 'ID']);
        expect(det.Fields).toEqual(['Message', 'ConversationID']);
    });

    it('leaves full-row runs, other entities and the system user alone', async () => {
        mockSecurityReads();
        const full: RunViewParams = { EntityName: 'MJ: Conversations' };
        const other: RunViewParams = { EntityName: 'MJ: Users', Fields: ['Name'] };
        expect(await ConversationReadFieldsPreRunViewHook(full, makeUser())).toBe(full);
        expect(await ConversationReadFieldsPreRunViewHook(other, makeUser())).toBe(other);

        vi.restoreAllMocks();
        mockSecurityReads({ system: true });
        const narrow: RunViewParams = { EntityName: 'MJ: Conversations', Fields: ['Name'] };
        expect(await ConversationReadFieldsPreRunViewHook(narrow, makeUser())).toBe(narrow);
    });
});
