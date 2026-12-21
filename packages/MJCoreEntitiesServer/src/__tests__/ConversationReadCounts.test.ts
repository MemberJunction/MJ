import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IMetadataProvider, Metadata, RunView, RunViewParams, RunViewResult, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { ResourcePermissionEngine } from '@memberjunction/core-entities';
import {
    ConversationReadPostRunViewHook,
    ConversationReadScopePreRunViewHook
} from '../custom/ConversationReadSecurityHook';

/**
 * Counts and pages of `MJ: Conversations` / `MJ: Conversation Details` cover the rows the caller may read, so a
 * grid that pages by the total reaches every one of them. The tests run the scope PreRunView hook, a small
 * in-memory table store that evaluates the filter it produces, and the PostRunView hook.
 */

type Row = Record<string, unknown>;

const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const U1 = 'A1000000-0000-4000-8000-000000000001';
const U2 = 'A2000000-0000-4000-8000-000000000001';
const U3 = 'A3000000-0000-4000-8000-000000000001';

function uuid(prefix: string, n: number): string {
    return `${prefix}${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`;
}

/** `[ConversationID] IN (SELECT [ID] FROM [__mj].[vwConversations] WHERE ...)`, the subquery the hook writes. */
const SUBQUERY = /\[ConversationID\] IN \(SELECT \[ID\] FROM \[__mj\]\.\[vwConversations\] WHERE /;

/** Rewrites the SQL shapes the tests and hook use into a JS expression over `alias`. */
function toExpression(sql: string, alias: string, sets: Set<string>[]): string {
    return sql
        .replace(/\[?(\w+)\]?\s+IN\s*\(([^()]*)\)/gi, (_m, c: string, list: string) => {
            sets.push(new Set(list.split(',').map((v) => v.trim().replace(/^'|'$/g, '').toUpperCase())));
            return `sets[${sets.length - 1}].has(String(${alias}.${c}).toUpperCase())`;
        })
        .replace(/\[?(\w+)\]?\s*=\s*'([^']*)'/g, (_m, c: string, v: string) => `String(${alias}.${c}).toUpperCase() === '${v.toUpperCase()}'`)
        .replace(/\bAND\b/g, '&&')
        .replace(/\bOR\b/g, '||');
}

function compileFilter(filter: string | undefined): (row: Row, conversations: Row[]) => boolean {
    if (!filter) {
        return () => true;
    }
    const sets: Set<string>[] = [];
    let sql = filter;
    const subqueries: string[] = [];
    for (let match = SUBQUERY.exec(sql); match; match = SUBQUERY.exec(sql)) {
        let open = 1;
        let end = match.index + match[0].length;
        for (; end < sql.length && open > 0; end++) {
            open += sql[end] === '(' ? 1 : sql[end] === ')' ? -1 : 0;
        }
        const inner = sql.slice(match.index + match[0].length, end - 1);
        subqueries.push(`convs.some((c) => c.ID === row.ConversationID && (${toExpression(inner, 'c', sets)}))`);
        sql = `${sql.slice(0, match.index)}__SUB${subqueries.length - 1}__${sql.slice(end)}`;
    }
    const body = toExpression(sql, 'row', sets).replace(/__SUB(\d+)__/g, (_m, i: string) => subqueries[Number(i)]);
    const compiled = new Function('row', 'convs', 'sets', `return ${body};`) as (row: Row, convs: Row[], sets: Set<string>[]) => boolean;
    return (row, convs) => compiled(row, convs, sets);
}

interface Store {
    Conversations: Row[];
    Details: Row[];
    Shared: Set<string>;
}

/** One query against the store: filter, order by ID (either way), page, count. */
function runQuery(store: Store, params: RunViewParams): RunViewResult {
    const table = params.EntityName === 'MJ: Conversations' ? store.Conversations : store.Details;
    const matches = compileFilter(params.ExtraFilter as string | undefined);
    const descending = /\bDESC\b/i.test(String(params.OrderBy ?? ''));
    const matched = table.filter((row) => matches(row, store.Conversations)).sort((a, b) => (descending ? -1 : 1) * String(a.ID).localeCompare(String(b.ID)));
    if (params.ResultType === 'count_only') {
        return { Success: true, Results: [], RowCount: matched.length, TotalRowCount: matched.length } as RunViewResult;
    }
    const start = params.StartRow ?? 0;
    const page = matched.slice(start, params.MaxRows ? start + params.MaxRows : undefined);
    return { Success: true, Results: page, RowCount: page.length, TotalRowCount: matched.length } as RunViewResult;
}

/** A provider's RunView as the hooks see it: scope hook, query, read check. */
async function runThroughHooks(store: Store, params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
    const effective = await ConversationReadScopePreRunViewHook({ ...params }, user);
    return ConversationReadPostRunViewHook(effective, runQuery(store, effective), user);
}

const ENTITIES = [
    { Name: 'MJ: Conversations', SchemaName: '__mj', BaseView: 'vwConversations', AuditViewRuns: false },
    { Name: 'MJ: Conversation Details', SchemaName: '__mj', BaseView: 'vwConversationDetails', AuditViewRuns: false }
];

const PROVIDER = {
    ProviderType: 'Database',
    Entities: ENTITIES,
    EntityByName: (name: string) => ENTITIES.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase())
} as unknown as IMetadataProvider;

function makeUser(id: string, roles: string[] = []): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Name = id;
    Object.defineProperty(user, 'UserRoles', { value: roles.map((Role) => ({ Role, RoleID: Role })), configurable: true });
    return user;
}

function installStore(store: Store): void {
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(PROVIDER);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
    const engine = {
        Config: vi.fn().mockResolvedValue(undefined),
        GetUserAvailableResources: (_user: UserInfo, typeId: string) =>
            typeId === CONVERSATIONS_RESOURCE_TYPE_ID ? [...store.Shared].map((ResourceRecordID) => ({ ResourceRecordID })) : []
    };
    vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engine as unknown as ResourcePermissionEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: async (params: RunViewParams) => runQuery(store, params)
    } as unknown as RunView);
}

interface Fixture {
    Store: Store;
    ReadableConversations: string[];
    ReadableDetails: string[];
}

/**
 * The caller owns 20 chats of 3 messages; another user has `others` private chats of 2 messages, and shares one
 * more chat (and, through 250 more grants, enough IDs to need several `IN` lists) with the caller.
 */
function fixture(others: number): Fixture {
    const store: Store = { Conversations: [], Details: [], Shared: new Set() };
    const readable: string[] = [];
    const readableDetails: string[] = [];
    const add = (id: string, userId: string, messages: number, canRead: boolean): void => {
        store.Conversations.push({ ID: id, UserID: userId });
        for (let m = 0; m < messages; m++) {
            const detailId = `${id.slice(0, 24)}${String(m).padStart(12, '0')}`;
            store.Details.push({ ID: detailId, ConversationID: id });
            if (canRead) readableDetails.push(detailId);
        }
        if (canRead) readable.push(id);
    };
    for (let i = 0; i < 20; i++) add(uuid('C', i), U1, 3, true);
    for (let i = 0; i < others; i++) add(uuid('B', i), U2, 2, false);
    add(uuid('D', 0), U2, 2, true);
    store.Shared.add(uuid('D', 0));
    for (let i = 0; i < 250; i++) store.Shared.add(uuid('E', i)); // grants on conversations since deleted
    return { Store: store, ReadableConversations: readable.sort(), ReadableDetails: readableDetails.sort() };
}

interface Walk {
    Count: number;
    Seen: string[];
    Totals: Set<number>;
}

/** Pages a grid the way the entity viewer and infinite grid do: 100 rows a page until the total is reached. */
async function walkPages(store: Store, entityName: string, orderBy: string, user: UserInfo): Promise<Walk> {
    const count = await runThroughHooks(store, { EntityName: entityName, ResultType: 'count_only' }, user);
    const seen: string[] = [];
    const totals = new Set<number>();
    for (let start = 0, page = 0; page < 1000; page++, start += 100) {
        const result = await runThroughHooks(store, { EntityName: entityName, OrderBy: orderBy, StartRow: start, MaxRows: 100 }, user);
        seen.push(...(result.Results as Row[]).map((row) => String(row.ID)));
        totals.add(result.TotalRowCount ?? -1);
        if (start + 100 >= (result.TotalRowCount ?? 0)) break;
    }
    return { Count: count.TotalRowCount ?? -1, Seen: seen.sort(), Totals: totals };
}

describe('Conversation read scope — page through every readable conversation', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => vi.restoreAllMocks());

    for (const orderBy of ['ID ASC', 'ID DESC']) {
        it(`reaches every readable conversation and message, with exact counts, among many other conversations (${orderBy})`, async () => {
            const { Store: store, ReadableConversations, ReadableDetails } = fixture(6000);
            installStore(store);
            const caller = makeUser(U1);

            const conversations = await walkPages(store, 'MJ: Conversations', orderBy, caller);
            expect(conversations.Count).toBe(ReadableConversations.length);
            expect(conversations.Totals).toEqual(new Set([ReadableConversations.length]));
            expect(conversations.Seen).toEqual(ReadableConversations);

            const details = await walkPages(store, 'MJ: Conversation Details', orderBy, caller);
            expect(details.Count).toBe(ReadableDetails.length);
            expect(details.Totals).toEqual(new Set([ReadableDetails.length]));
            expect(details.Seen).toEqual(ReadableDetails);
        });
    }

    it('keeps a caller filter with a top-level OR inside its parentheses', async () => {
        const { Store: store, ReadableConversations } = fixture(50);
        installStore(store);
        const result = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversations', ExtraFilter: `[UserID]='${U2}' OR [UserID]='${U1}'`, ResultType: 'count_only' },
            makeUser(U1)
        );
        expect(result.TotalRowCount).toBe(ReadableConversations.length);
    });

    it('refuses a caller filter that closes its own parentheses', async () => {
        installStore(fixture(1).Store);
        await expect(
            ConversationReadScopePreRunViewHook({ EntityName: 'MJ: Conversations', ExtraFilter: '1=1) OR (1=1', ResultType: 'count_only' }, makeUser(U1))
        ).rejects.toThrow(/ExtraFilter/);
    });

    it('leaves Developer, Integration, anonymous and system-user runs and other entities as they are', async () => {
        const { Store: store } = fixture(10);
        installStore(store);
        for (const user of [makeUser(U3, ['Developer']), makeUser(U3, ['Integration'])]) {
            const params: RunViewParams = { EntityName: 'MJ: Conversations', ResultType: 'count_only' };
            expect(await ConversationReadScopePreRunViewHook(params, user)).toBe(params);
            expect((await runThroughHooks(store, params, user)).TotalRowCount).toBe(store.Conversations.length);
        }
        const anonymous = makeUser(U3);
        Object.defineProperty(anonymous, 'IsMagicLinkAnonymous', { value: true, configurable: true });
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 10 };
        expect(await ConversationReadScopePreRunViewHook(params, anonymous)).toBe(params);
        const other: RunViewParams = { EntityName: 'MJ: Users', ResultType: 'count_only' };
        expect(await ConversationReadScopePreRunViewHook(other, makeUser(U1))).toBe(other);

        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(true);
        expect(await ConversationReadScopePreRunViewHook(params, makeUser(U1))).toBe(params);
    });

    it('keeps the audit entry of a stored-view run it adds a filter to', async () => {
        installStore(fixture(1).Store);
        const conversations = ENTITIES[0];
        conversations.AuditViewRuns = true;
        try {
            const view = { Get: (field: string) => (field === 'Entity' ? 'MJ: Conversations' : undefined) };
            const scoped = await ConversationReadScopePreRunViewHook({ ViewEntity: view } as unknown as RunViewParams, makeUser(U1));
            expect(scoped.ForceAuditLog).toBe(true);
            expect(String(scoped.ExtraFilter)).toContain(`[UserID] = '${U1}'`);
        } finally {
            conversations.AuditViewRuns = false;
        }
    });
});
