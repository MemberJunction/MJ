import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    ClearPostRunViewProtectedEntities,
    CompositeKey,
    EntityInfo,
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
    AnchoredConversationPreRunViewHook
} from '../custom/AnchoredConversationReadSecurityHook';
import {
    CONVERSATION_SCAN_MAX_PAGES,
    CONVERSATION_SCAN_PAGE_SIZE,
    MAX_INLINE_READABLE_CONVERSATION_IDS
} from '../custom/AnchoredConversationReadScope';

/**
 * Counts and paged totals of `MJ: Conversations` / `MJ: Conversation Details` cover only the rows
 * the caller may read. The tests run the PreRunView and PostRunView hooks around a small in-memory
 * table store that evaluates the filters the hooks produce.
 */

type Row = Record<string, unknown>;

const EMPLOYEES_ID = 'E0000000-0000-4000-8000-000000000001';
const READABLE_RECORD = 'emp-readable';
const HIDDEN_RECORD = 'emp-hidden';

const N1 = '10000000-0000-4000-8000-000000000001';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '30000000-0000-4000-8000-000000000001';
const N2 = '40000000-0000-4000-8000-000000000001';
const N3 = '41000000-0000-4000-8000-000000000001';

const U1 = 'A1000000-0000-4000-8000-000000000001';
const U2 = 'A2000000-0000-4000-8000-000000000001';
const SYSTEM_ID = 'A0000000-0000-4000-8000-000000000001';

function entity(id: string, name: string): EntityInfo {
    return {
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseView: name === 'MJ: Conversations' ? 'vwConversations' : `vw${name.replace(/\W/g, '')}`,
        AuditViewRuns: false,
        PrimaryKeys: [{ Name: 'ID' }],
        FirstPrimaryKey: { Name: 'ID' },
        Fields: [{ Name: 'ID' }],
        FieldLevelSecurityApplies: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetDeniedReadFields: () => new Set<string>()
    } as unknown as EntityInfo;
}

const ENTITIES = [
    entity(EMPLOYEES_ID, 'Employees'),
    entity('E0000000-0000-4000-8000-000000000002', 'MJ: Conversations'),
    entity('E0000000-0000-4000-8000-000000000003', 'MJ: Conversation Details')
];

function makeUser(id: string, roles: string[] = []): UserInfo {
    const provider = {
        ProviderType: 'Database',
        Entities: ENTITIES,
        EntityByID: (eid: string) => ENTITIES.find((e) => e.ID === eid),
        EntityByName: (name: string) => ENTITIES.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase())
    } as unknown as IMetadataProvider;
    const user = new UserInfo();
    user.ID = id;
    user.Name = id;
    Object.defineProperty(user, 'OwningProvider', { value: provider, configurable: true });
    Object.defineProperty(user, 'UserRoles', { value: roles.map((Role) => ({ Role, RoleID: Role })), configurable: true });
    return user;
}

const SYSTEM_USER = makeUser(SYSTEM_ID);
const CALLER = makeUser(U1);

function conversation(id: string, userId: string, linkedRecordId: string | null): Row {
    return {
        ID: id,
        UserID: userId,
        AnchorType: linkedRecordId ? 'Record' : null,
        LinkedEntityID: linkedRecordId ? EMPLOYEES_ID : null,
        LinkedRecordID: linkedRecordId,
        AnchorKey: null,
        AnchorMetadata: null
    };
}

/** Rewrites the SQL shapes the tests and hooks use into a JS expression over `alias`. */
function toExpression(sql: string, alias: string): string {
    return sql
        .replace(/\[?(\w+)\]?\s+IS\s+NOT\s+NULL/gi, (_m, c: string) => `${alias}.${c} != null`)
        .replace(/\[?(\w+)\]?\s+IS\s+NULL/gi, (_m, c: string) => `${alias}.${c} == null`)
        .replace(/\[?(\w+)\]?\s+IN\s*\(([^()]*)\)/gi, (_m, c: string, list: string) => `[${list}].includes(${alias}.${c})`)
        .replace(/\[?(\w+)\]?\s*<>\s*'([^']*)'/g, (_m, c: string, v: string) => `${alias}.${c} !== '${v}'`)
        .replace(/\[?(\w+)\]?\s*=\s*'([^']*)'/g, (_m, c: string, v: string) => `${alias}.${c} === '${v}'`)
        .replace(/\bAND\b/g, '&&')
        .replace(/\bOR\b/g, '||');
}

const SUBQUERY = '[ConversationID] IN (SELECT [ID] FROM [__mj].[vwConversations] WHERE ';

function compileFilter(filter: string | undefined): (row: Row, conversations: Row[]) => boolean {
    if (!filter) {
        return () => true;
    }
    const subqueries: string[] = [];
    let sql = filter;
    for (let start = sql.indexOf(SUBQUERY); start >= 0; start = sql.indexOf(SUBQUERY)) {
        let depth = 1;
        let end = start + SUBQUERY.length;
        for (; end < sql.length && depth > 0; end++) {
            depth += sql[end] === '(' ? 1 : sql[end] === ')' ? -1 : 0;
        }
        const inner = sql.slice(start + SUBQUERY.length, end - 1);
        subqueries.push(`convs.some((c) => c.ID === row.ConversationID && (${toExpression(inner, 'c')}))`);
        sql = `${sql.slice(0, start)}__SUB${subqueries.length - 1}__${sql.slice(end)}`;
    }
    const body = toExpression(sql, 'row').replace(/__SUB(\d+)__/g, (_m, i: string) => subqueries[Number(i)]);
    return new Function('row', 'convs', `return ${body};`) as (row: Row, conversations: Row[]) => boolean;
}

interface Store {
    Conversations: Row[];
    Details: Row[];
    ReadableRecords: Set<string>;
    /** Conversations shared with the caller. */
    SharedWithCaller?: Set<string>;
    /** Every query the store ran, in order. */
    Queries: RunViewParams[];
}

/** Runs one query against the store: filter, keyset, order by ID, page, count. */
function runQuery(store: Store, params: RunViewParams): RunViewResult {
    store.Queries.push(params);
    if (params.EntityName === 'Employees') {
        const id = /'([^']+)'/.exec(String(params.ExtraFilter))?.[1] ?? '';
        const rows = store.ReadableRecords.has(id) ? [{ ID: id }] : [];
        return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult;
    }
    const table = params.EntityName === 'MJ: Conversations' ? store.Conversations : store.Details;
    const matches = compileFilter(params.ExtraFilter as string | undefined);
    const afterKey = (params.AfterKey as CompositeKey | undefined)?.KeyValuePairs?.[0]?.Value as string | undefined;
    const matched = table
        .filter((row) => matches(row, store.Conversations))
        .sort((a, b) => String(a.ID).localeCompare(String(b.ID)));
    if (params.ResultType === 'count_only') {
        return { Success: true, Results: [], RowCount: matched.length, TotalRowCount: matched.length } as RunViewResult;
    }
    const sought = afterKey ? matched.filter((row) => String(row.ID) > afterKey) : matched;
    const start = params.StartRow ?? 0;
    const page = sought.slice(start, params.MaxRows ? start + params.MaxRows : undefined);
    return {
        Success: true,
        Results: page,
        RowCount: page.length,
        TotalRowCount: params.SkipTotalRowCount ? undefined : matched.length
    } as RunViewResult;
}

/** A provider's RunView as far as the hooks see it: Pre hook, query, Post hook. */
async function runThroughHooks(store: Store, params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
    const effective = await AnchoredConversationPreRunViewHook({ ...params }, user);
    const raw = runQuery(store, effective);
    return AnchoredConversationPostRunViewHook(effective, raw, user);
}

function installStore(store: Store): void {
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === SYSTEM_USER);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    const engine = {
        Config: vi.fn().mockResolvedValue(undefined),
        GetUserAvailableResources: (_user: UserInfo, typeId: string) =>
            typeId === CONVERSATIONS_RESOURCE_TYPE_ID ? [...(store.SharedWithCaller ?? [])].map((ResourceRecordID) => ({ ResourceRecordID })) : []
    };
    vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engine as unknown as ResourcePermissionEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: (params: RunViewParams, user: UserInfo) => runThroughHooks(store, params, user)
    } as unknown as RunView);
}

/** Two readable and one hidden conversation for U1, one conversation for U2. */
function smallStore(): Store {
    return {
        Conversations: [
            conversation(N1, U1, null),
            conversation(A1, U1, READABLE_RECORD),
            conversation(A2, U1, HIDDEN_RECORD),
            conversation(N2, U2, null)
        ],
        Details: [
            { ID: 'D1000000-0000-4000-8000-000000000001', ConversationID: N1 },
            { ID: 'D2000000-0000-4000-8000-000000000001', ConversationID: A1 },
            { ID: 'D3000000-0000-4000-8000-000000000001', ConversationID: A2 },
            { ID: 'D4000000-0000-4000-8000-000000000001', ConversationID: A2 }
        ],
        ReadableRecords: new Set([READABLE_RECORD]),
        Queries: []
    };
}

function uuid(prefix: string, n: number): string {
    return `${prefix}${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`;
}

describe('Anchored conversation read hooks — counts and paged totals', () => {
    let store: Store;

    beforeEach(() => {
        store = smallStore();
        installStore(store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('count_only on MJ: Conversations counts only conversations the caller can read', async () => {
        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ExtraFilter: `UserID='${U1}'`, ResultType: 'count_only' }, CALLER);
        expect(result.Success).toBe(true);
        expect(result.TotalRowCount).toBe(2);
        expect(result.RowCount).toBe(2);
    });

    it('a paged MJ: Conversations read reports the readable total', async () => {
        const result = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversations', ExtraFilter: `UserID='${U1}'`, OrderBy: 'ID', StartRow: 0, MaxRows: 1 },
            CALLER
        );
        expect(result.Results).toEqual([expect.objectContaining({ ID: N1 })]);
        expect(result.TotalRowCount).toBe(2);
    });

    it('count_only on MJ: Conversation Details counts only details of readable conversations', async () => {
        const all = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        const pinnedHidden = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A2}'`, ResultType: 'count_only' },
            CALLER
        );
        const pinnedReadable = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A1}'`, ResultType: 'count_only' },
            CALLER
        );
        const eitherConversation = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A1}' OR [ConversationID]='${A2}'`, ResultType: 'count_only' },
            CALLER
        );
        expect(all.TotalRowCount).toBe(2);
        expect(pinnedHidden.TotalRowCount).toBe(0);
        expect(pinnedReadable.TotalRowCount).toBe(1);
        expect(eitherConversation.TotalRowCount).toBe(1);
    });

    it('a paged MJ: Conversation Details read reports the readable total', async () => {
        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 1 }, CALLER);
        expect(result.Results).toHaveLength(1);
        expect(result.TotalRowCount).toBe(2);
    });

    it('leaves exempt callers unchanged: the system user counts every row and keeps its params', async () => {
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' };
        expect(await AnchoredConversationPreRunViewHook(params, SYSTEM_USER)).toBe(params);
        const result = await runThroughHooks(store, params, SYSTEM_USER);
        expect(result.TotalRowCount).toBe(4);
        expect(store.Queries).toHaveLength(1);
    });

    it('passes its own internal queries through when they run as the caller', async () => {
        await runThroughHooks(store, { EntityName: 'MJ: Conversations', ExtraFilter: `UserID='${U1}'`, ResultType: 'count_only' }, CALLER);
        const internal = store.Queries.filter((q) => q.EntityName === 'MJ: Conversations' && q.OrderBy === 'ID ASC');
        expect(internal.length).toBeGreaterThan(0);
        for (const query of internal) {
            expect(String(query.ExtraFilter)).not.toContain(`'${A1}'`);
        }
    });

    it('refuses a caller filter that closes its own parentheses', async () => {
        await expect(
            AnchoredConversationPreRunViewHook({ EntityName: 'MJ: Conversations', ExtraFilter: '1=1) OR (1=1', ResultType: 'count_only' }, CALLER)
        ).rejects.toThrow(/ExtraFilter/);
    });

    it('adds no view-run or audit logging to the queries it runs for counting', async () => {
        const result = await runThroughHooks(
            store,
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `UserID='${U1}'`,
                ResultType: 'count_only',
                SaveViewResults: true,
                ForceAuditLog: true,
                AuditLogDescription: 'caller audit'
            },
            CALLER
        );
        expect(result.TotalRowCount).toBe(2);
        const own = store.Queries.slice(0, -1);
        expect(own.length).toBeGreaterThan(0);
        for (const query of own) {
            expect(query.SaveViewResults).toBeUndefined();
            expect(query.ForceAuditLog).toBeUndefined();
            expect(query.AuditLogDescription).toBeUndefined();
        }
    });
});

/**
 * The small store plus a second user's conversations: N2 is not shared with the caller, N3 is.
 * Each has one message.
 */
function sharingStore(): Store {
    const store = smallStore();
    store.Conversations.push(conversation(N3, U2, null));
    store.Details.push(
        { ID: 'D5000000-0000-4000-8000-000000000001', ConversationID: N2 },
        { ID: 'D6000000-0000-4000-8000-000000000001', ConversationID: N3 }
    );
    store.SharedWithCaller = new Set([N3]);
    return store;
}

describe("Conversation read hooks — other users' conversations", () => {
    let store: Store;

    beforeEach(() => {
        store = sharingStore();
        installStore(store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('count_only on MJ: Conversations counts a shared conversation and not an unshared one', async () => {
        const all = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);
        const theirs = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ExtraFilter: `UserID='${U2}'`, ResultType: 'count_only' }, CALLER);
        expect(all.TotalRowCount).toBe(3);
        expect(theirs.TotalRowCount).toBe(1);
    });

    it('a paged MJ: Conversations read totals a shared conversation and not an unshared one', async () => {
        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ExtraFilter: `UserID='${U2}'`, StartRow: 0, MaxRows: 1 }, CALLER);
        expect(result.Results).toEqual([expect.objectContaining({ ID: N3 })]);
        expect(result.TotalRowCount).toBe(1);
    });

    it('count_only and paged totals on MJ: Conversation Details follow the same rule', async () => {
        const shared = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${N3}'`, ResultType: 'count_only' }, CALLER);
        const unshared = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${N2}'`, ResultType: 'count_only' }, CALLER);
        const all = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        const paged = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 1 }, CALLER);
        expect(shared.TotalRowCount).toBe(1);
        expect(unshared.TotalRowCount).toBe(0);
        expect(all.TotalRowCount).toBe(3);
        expect(paged.TotalRowCount).toBe(3);
    });

    it('a Developer caller still counts every unanchored conversation', async () => {
        const developer = makeUser(U1, ['Developer']);
        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, developer);
        expect(result.TotalRowCount).toBe(4);
    });
});

describe('Anchored conversation read hooks — work done per run', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('leaves runs without a SQL count unscoped', async () => {
        const store = smallStore();
        installStore(store);
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A1}'` };
        expect(await AnchoredConversationPreRunViewHook(params, CALLER)).toBe(params);
        const skipped: RunViewParams = { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 5, SkipTotalRowCount: true };
        expect(await AnchoredConversationPreRunViewHook(skipped, CALLER)).toBe(skipped);
        expect(store.Queries).toHaveLength(0);
    });

    it("reads only the caller's own anchored matches: a count with none runs two queries", async () => {
        const store = smallStore();
        for (let i = 0; i < 300; i++) {
            const id = uuid('8', i);
            store.Conversations.push(conversation(id, U1, `${READABLE_RECORD}-${i}`));
            store.Details.push({ ID: uuid('9', i), ConversationID: id, BranchID: null });
        }
        installStore(store);
        const result = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversation Details', ExtraFilter: "[BranchID]='B0000000-0000-4000-8000-000000000001'", ResultType: 'count_only' },
            CALLER
        );
        expect(result.TotalRowCount).toBe(0);
        expect(store.Queries).toHaveLength(2);
    });
});

describe('Anchored conversation read hooks — readable sets above the inline cap', () => {
    const readableCount = MAX_INLINE_READABLE_CONVERSATION_IDS + 1;
    let store: Store;

    beforeEach(() => {
        const conversations: Row[] = [conversation(N1, U1, null), conversation(A2, U1, HIDDEN_RECORD)];
        const details: Row[] = [
            { ID: 'D1000000-0000-4000-8000-000000000001', ConversationID: N1 },
            { ID: 'D3000000-0000-4000-8000-000000000001', ConversationID: A2 }
        ];
        for (let i = 0; i < readableCount; i++) {
            const id = uuid('5', i);
            conversations.push(conversation(id, U1, READABLE_RECORD));
            details.push({ ID: uuid('6', i), ConversationID: id });
        }
        store = { Conversations: conversations, Details: details, ReadableRecords: new Set([READABLE_RECORD]), Queries: [] };
        installStore(store);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('count_only stays exact on both entities', async () => {
        const conversations = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);
        const details = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        expect(conversations.TotalRowCount).toBe(readableCount + 1);
        expect(details.TotalRowCount).toBe(readableCount + 1);
    });

    it('paged reads report the readable total and return only readable rows', async () => {
        const first = await runThroughHooks(store, { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 1 }, CALLER);
        const wider = await runThroughHooks(store, { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 50 }, CALLER);
        expect(first.Results).toEqual([expect.objectContaining({ ID: N1 })]);
        expect(first.TotalRowCount).toBe(readableCount + 1);
        expect(wider.TotalRowCount).toBe(readableCount + 1);
        expect((wider.Results as Row[]).some((row) => row.ID === A2)).toBe(false);
    });

    it('adds no view-run or audit logging to its extra count queries', async () => {
        const result = await runThroughHooks(
            store,
            { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 10, SaveViewResults: true, ForceAuditLog: true, AuditLogDescription: 'caller audit' },
            CALLER
        );
        expect(result.TotalRowCount).toBe(readableCount + 1);
        const counts = store.Queries.filter((q) => q.ResultType === 'count_only');
        expect(counts.length).toBeGreaterThan(0);
        for (const query of counts) {
            expect(query.SaveViewResults).toBeUndefined();
            expect(query.ForceAuditLog).toBeUndefined();
            expect(query.AuditLogDescription).toBeUndefined();
        }
    });
});

describe('Anchored conversation read hooks — scan cap', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('reads at most the capped number of pages and never counts above the readable rows', async () => {
        const total = CONVERSATION_SCAN_PAGE_SIZE * CONVERSATION_SCAN_MAX_PAGES + 10;
        const conversations: Row[] = [];
        for (let i = 0; i < total; i++) {
            conversations.push(conversation(uuid('7', i), U1, READABLE_RECORD));
        }
        const store: Store = { Conversations: conversations, Details: [], ReadableRecords: new Set([READABLE_RECORD]), Queries: [] };
        installStore(store);

        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);

        const pages = store.Queries.filter((q) => q.EntityName === 'MJ: Conversations' && q.MaxRows === CONVERSATION_SCAN_PAGE_SIZE);
        expect(pages).toHaveLength(CONVERSATION_SCAN_MAX_PAGES);
        expect(result.TotalRowCount).toBeLessThanOrEqual(total);
        expect(result.TotalRowCount).toBe(CONVERSATION_SCAN_PAGE_SIZE * CONVERSATION_SCAN_MAX_PAGES);
    });
});
