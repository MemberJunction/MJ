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
import { CONVERSATIONS_RESOURCE_TYPE_ID, PROJECTS_RESOURCE_TYPE_ID, ResourcePermissionEngine } from '@memberjunction/core-entities';
import {
    AnchoredConversationPostRunViewHook,
    AnchoredConversationPreRunViewHook
} from '../custom/AnchoredConversationReadSecurityHook';
import { BuildCheckedPredicate, BuildConversationReadScope, BuildReadablePredicate, ConversationScanLimits } from '../custom/AnchoredConversationReadScope';

/** Runs `body` with lower scan limits, so a small table reaches them; restores the limits after. */
async function withLimits(limits: Partial<typeof ConversationScanLimits>, body: () => Promise<void>): Promise<void> {
    const saved = { ...ConversationScanLimits };
    Object.assign(ConversationScanLimits, limits);
    try {
        await body();
    } finally {
        Object.assign(ConversationScanLimits, saved);
    }
}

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

function makeUser(id: string, roles: string[] = [], entities: EntityInfo[] = ENTITIES): UserInfo {
    const provider = {
        ProviderType: 'Database',
        Entities: entities,
        EntityByID: (eid: string) => entities.find((e) => e.ID === eid),
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase())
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

type Tables = Record<string, Row[]>;

/**
 * Rewrites the SQL shapes the tests and hooks use (no subqueries) into a JS expression over `alias`.
 * IN lists and LIKE patterns go into `consts`, so each test is one lookup per row.
 */
function toExpression(sql: string, alias: string, consts: unknown[]): string {
    return sql
        .replace(/\b\w+\.\[/g, '[') // a subquery alias: its columns are the row's own
        .replace(/\b1 = 0\b/g, 'false')
        .replace(/\b1 = 1\b/g, 'true')
        .replace(/\[?(\w+)\]?\s+LIKE\s+'%([^']*)%'/gi, (_m, c: string, text: string) => {
            consts.push(text);
            return `String(${alias}.${c} ?? '').includes(consts[${consts.length - 1}])`;
        })
        .replace(/\[?(\w+)\]?\s+IS\s+NOT\s+NULL/gi, (_m, c: string) => `${alias}.${c} != null`)
        .replace(/\[?(\w+)\]?\s+IS\s+NULL/gi, (_m, c: string) => `${alias}.${c} == null`)
        .replace(/\[?(\w+)\]?\s+IN\s*\(([^()]*)\)/gi, (_m, c: string, list: string) => {
            // Case-insensitive, like UUID comparison in the database.
            consts.push(new Set(list.split(',').map((v) => v.trim().replace(/^'|'$/g, '').toUpperCase())));
            return `consts[${consts.length - 1}].has(String(${alias}.${c}).toUpperCase())`;
        })
        .replace(/\[?(\w+)\]?\s*<>\s*'([^']*)'/g, (_m, c: string, v: string) => `${alias}.${c} !== '${v}'`)
        .replace(/\[?(\w+)\]?\s*=\s*'([^']*)'/g, (_m, c: string, v: string) => `${alias}.${c} === '${v}'`)
        .replace(/\bNOT\b/g, '!')
        .replace(/\bAND\b/g, '&&')
        .replace(/\bOR\b/g, '||');
}

/** `[Column] IN (SELECT a.[ID] FROM [__mj].[vwView] a WHERE ...)`, the only subquery shape the hooks write. */
const SUBQUERY = /(?:\w+\.)?\[(\w+)\] IN \(SELECT (\w+)\.\[ID\] FROM \[__mj\]\.\[(\w+)\] \2 WHERE /;

/** SQL Server's `LEFT HASH JOIN OPENJSON(N'[...]') WITH (...) a ON a.[ID] = c.[ID]`: IDs joined in from one JSON array. */
const JSON_JOIN = / LEFT HASH JOIN OPENJSON\(N'(\[[^']*\])'\) WITH \(\[ID\] UNIQUEIDENTIFIER '\$'\) (\w+) ON \2\.\[ID\] = \w+\.\[ID\]/g;

/** Reads SQL Server's joined-in ID arrays as `IN` lists: `a.[ID] IS NOT NULL` becomes `[ID] IN (...)`, and `TOP` goes. */
function unjoin(sql: string): string {
    const joined = new Map<string, string[]>();
    let rest = sql.replace(JSON_JOIN, (_m, json: string, alias: string) => {
        joined.set(alias, JSON.parse(json) as string[]);
        return '';
    });
    for (const [alias, ids] of joined) {
        rest = rest.split(`${alias}.[ID] IS NOT NULL`).join(`[ID] IN (${ids.map((id) => `'${id}'`).join(',')})`);
    }
    expect(rest).not.toMatch(/\bJOIN\b|_mj_[ns]\./);
    return rest.replace(/SELECT TOP \(\d+\) /g, 'SELECT ');
}

/** A filter term the store reads as false, then true, in turn, one statement at a time. */
const ALTERNATE = 'ALTERNATE()';
let alternateRuns = 0;

/**
 * Compiles `sql` over `alias` against `tables`. Each subquery is run once, over its table, into a
 * set of IDs, so a filter costs one pass over each table it names.
 */
function compileExpression(sql: string, tables: Tables): (row: Row) => boolean {
    const consts: unknown[] = [];
    let rest = unjoin(sql);
    for (let i = 0, match = SUBQUERY.exec(rest); match; i++, match = SUBQUERY.exec(rest)) {
        expect(i).toBeLessThan(10);
        let open = 1;
        let end = match.index + match[0].length;
        for (; end < rest.length && open > 0; end++) {
            open += rest[end] === '(' ? 1 : rest[end] === ')' ? -1 : 0;
        }
        const inner = compileExpression(rest.slice(match.index + match[0].length, end - 1), tables);
        consts.push(new Set((tables[match[3]] ?? []).filter(inner).map((r) => String(r.ID).toUpperCase())));
        rest = `${rest.slice(0, match.index)}__SUB${consts.length - 1}_${match[1]}__${rest.slice(end)}`;
    }
    if (rest.includes(ALTERNATE)) {
        rest = rest.split(ALTERNATE).join(alternateRuns++ % 2 === 0 ? '1 = 0' : '1 = 1');
    }
    const body = toExpression(rest, 'row', consts).replace(
        /__SUB(\d+)_(\w+)__/g,
        (_m, i: string, c: string) => `consts[${i}].has(String(row.${c}).toUpperCase())`
    );
    const compiled = new Function('row', 'consts', `return ${body};`) as (row: Row, consts: unknown[]) => boolean;
    return (row) => compiled(row, consts);
}

function compileFilter(filter: string | undefined, tables: Tables): (row: Row) => boolean {
    return filter ? compileExpression(filter, tables) : () => true;
}

interface Store {
    Conversations: Row[];
    Details: Row[];
    Projects?: Row[];
    ReadableRecords: Set<string>;
    /** Conversations shared with the caller. */
    SharedWithCaller?: Set<string>;
    /** Folders shared with the caller. */
    FoldersSharedWithCaller?: Set<string>;
    /** Queries the store fails. */
    Fails?: (params: RunViewParams) => boolean;
    /** Every query the store ran, in order. */
    Queries: RunViewParams[];
}

/** Runs one query against the store: filter, keyset, order by ID (either way), page, count. */
function runQuery(store: Store, params: RunViewParams): RunViewResult {
    store.Queries.push(params);
    if (store.Fails?.(params)) {
        return { Success: false, ErrorMessage: 'query failed', Results: [], RowCount: 0, TotalRowCount: 0 } as RunViewResult;
    }
    if (params.EntityName === 'Employees') {
        const ids = [...String(params.ExtraFilter).matchAll(/'([^']+)'/g)].map((m) => m[1]);
        const rows = ids.filter((id) => store.ReadableRecords.has(id)).map((ID) => ({ ID }));
        return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult;
    }
    const tables: Tables = { vwConversations: store.Conversations, vwProjects: store.Projects ?? [] };
    const table = params.EntityName === 'MJ: Conversations' ? store.Conversations : params.EntityName === 'MJ: Projects' ? tables.vwProjects : store.Details;
    const matches = compileFilter(params.ExtraFilter as string | undefined, tables);
    const afterKey = (params.AfterKey as CompositeKey | undefined)?.KeyValuePairs?.[0]?.Value as string | undefined;
    const descending = /\bDESC\b/i.test(String(params.OrderBy ?? ''));
    const matched = table
        .filter(matches)
        .sort((a, b) => (descending ? -1 : 1) * String(a.ID).localeCompare(String(b.ID)));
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
        GetUserAvailableResources: (_user: UserInfo, typeId: string) => {
            const ids = typeId === CONVERSATIONS_RESOURCE_TYPE_ID ? store.SharedWithCaller : typeId === PROJECTS_RESOURCE_TYPE_ID ? store.FoldersSharedWithCaller : undefined;
            return [...(ids ?? [])].map((ResourceRecordID) => ({ ResourceRecordID }));
        }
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
        const internal = store.Queries.filter((q) => q.EntityName === 'MJ: Conversations' && (q.OrderBy === 'ID ASC' || q.Fields === undefined) && q !== store.Queries[store.Queries.length - 1]);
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
        const own = store.Queries.filter((q) => q.SaveViewResults !== true);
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

    it('limits runs without a SQL count to the candidate rows, with no extra queries', async () => {
        const store = smallStore();
        installStore(store);
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A1}'` };
        const scoped = await AnchoredConversationPreRunViewHook(params, CALLER);
        expect(scoped.ExtraFilter).toContain(`([ConversationID]='${A1}') AND (`);
        const skipped: RunViewParams = { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 5, SkipTotalRowCount: true };
        expect((await AnchoredConversationPreRunViewHook(skipped, CALLER)).ExtraFilter).toContain(`[UserID] = '${U1}'`);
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

describe('Anchored conversation read hooks — readable sets above the named cap', () => {
    const namedLimit = 50;
    const readableCount = namedLimit + 1;
    let store: Store;
    let savedLimit = ConversationScanLimits.MaxReadableIds;

    beforeEach(() => {
        savedLimit = ConversationScanLimits.MaxReadableIds;
        ConversationScanLimits.MaxReadableIds = namedLimit;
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
        ConversationScanLimits.MaxReadableIds = savedLimit;
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('count_only names the first readable conversations on both entities, with a warning', async () => {
        const logged: string[] = [];
        for (const method of ['log', 'warn', 'error'] as const) {
            vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
        }
        const conversations = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);
        const details = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        // The caller's own chat plus the first `namedLimit` readable threads.
        expect(conversations.TotalRowCount).toBe(namedLimit + 1);
        expect(details.TotalRowCount).toBe(namedLimit + 1);
        expect(logged.some((line) => line.includes('leaves readable rows out'))).toBe(true);
    });

    it('paged reads report the same total as count_only and return only readable rows', async () => {
        const first = await runThroughHooks(store, { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 1 }, CALLER);
        const wider = await runThroughHooks(store, { EntityName: 'MJ: Conversations', StartRow: 0, MaxRows: 100 }, CALLER);
        expect(first.Results).toEqual([expect.objectContaining({ ID: N1 })]);
        expect(first.TotalRowCount).toBe(namedLimit + 1);
        expect(wider.TotalRowCount).toBe(namedLimit + 1);
        expect(wider.Results).toHaveLength(namedLimit + 1);
        expect((wider.Results as Row[]).some((row) => row.ID === A2)).toBe(false);
    });

    it('names only readable conversations and adds no view-run or audit logging to its own queries', async () => {
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 10, SaveViewResults: true, ForceAuditLog: true, AuditLogDescription: 'caller audit' };
        const result = await runThroughHooks(store, params, CALLER);
        expect(result.TotalRowCount).toBe(namedLimit + 1);
        const main = store.Queries.filter((q) => q.EntityName === 'MJ: Conversation Details' && q.StartRow === 0).pop();
        expect(String(main?.ExtraFilter)).toContain("LEFT HASH JOIN OPENJSON(N'[");
        expect(String(main?.ExtraFilter).toUpperCase()).not.toContain(A2.toUpperCase());
        const own = store.Queries.filter((q) => q !== main);
        expect(own.length).toBeGreaterThan(0);
        for (const query of own) {
            expect(query.SaveViewResults).toBeUndefined();
            expect(query.ForceAuditLog).toBeUndefined();
            expect(query.AuditLogDescription).toBeUndefined();
        }
    });
});

const U3 = 'A3000000-0000-4000-8000-000000000001';
const PUBLIC_FOLDER = 'F1000000-0000-4000-8000-000000000001';
const PRIVATE_FOLDER = 'F2000000-0000-4000-8000-000000000001';
const SHARED_FOLDER = 'F3000000-0000-4000-8000-000000000001';
const INHERIT = '{"inheritFolderAccess":true}';

interface WalkFixture {
    Store: Store;
    /** Conversations the caller may read. */
    ReadableConversations: Set<string>;
    /** Messages the caller may read. */
    ReadableDetails: Set<string>;
}

function addConversation(store: Store, row: Row, messages: number): string[] {
    store.Conversations.push(row);
    const ids: string[] = [];
    for (let m = 0; m < messages; m++) {
        const id = `${String(row.ID).slice(0, 24)}${String(m).padStart(12, '0')}`;
        store.Details.push({ ID: id, ConversationID: row.ID });
        ids.push(id);
    }
    return ids;
}

/**
 * The caller owns 20 chats of 3 messages and one thread on a record they cannot read. Another user
 * has `others` private chats, a chat shared with the caller, threads on a readable and a hidden
 * record, and folder conversations: inheriting in a Public folder and in a folder shared with the
 * caller (readable), not inheriting in the Public folder, and inheriting in their own private
 * folder (not readable).
 */
function walkFixture(others: number): WalkFixture {
    const store: Store = {
        Conversations: [],
        Details: [],
        Projects: [
            { ID: PUBLIC_FOLDER, OwnerUserID: null },
            { ID: PRIVATE_FOLDER, OwnerUserID: U2 },
            { ID: SHARED_FOLDER, OwnerUserID: U2 }
        ],
        ReadableRecords: new Set([READABLE_RECORD]),
        SharedWithCaller: new Set(),
        FoldersSharedWithCaller: new Set([SHARED_FOLDER]),
        Queries: []
    };
    const readable = new Set<string>();
    const readableDetails = new Set<string>();
    const add = (row: Row, messages: number, canRead: boolean): void => {
        const details = addConversation(store, row, messages);
        if (canRead) {
            readable.add(String(row.ID));
            details.forEach((id) => readableDetails.add(id));
        }
    };
    for (let i = 0; i < 20; i++) {
        add(conversation(uuid('C', i), U1, null), 3, true);
    }
    add(conversation(uuid('C', 20), U1, HIDDEN_RECORD), 1, false);
    for (let i = 0; i < others; i++) {
        add(conversation(uuid('B', i), U2, null), 2, false);
    }
    const shared = uuid('D', 0);
    store.SharedWithCaller!.add(shared);
    add(conversation(shared, U2, null), 2, true);
    add(conversation(uuid('D', 1), U2, READABLE_RECORD), 2, true);
    add(conversation(uuid('D', 2), U2, HIDDEN_RECORD), 2, false);
    add({ ...conversation(uuid('D', 3), U2, null), ProjectID: PUBLIC_FOLDER, AdditionalData: INHERIT }, 1, true);
    add({ ...conversation(uuid('D', 4), U2, null), ProjectID: SHARED_FOLDER, AdditionalData: INHERIT }, 1, true);
    add({ ...conversation(uuid('D', 5), U2, null), ProjectID: PUBLIC_FOLDER, AdditionalData: '{}' }, 1, false);
    add({ ...conversation(uuid('D', 6), U2, null), ProjectID: PRIVATE_FOLDER, AdditionalData: INHERIT }, 1, false);
    return { Store: store, ReadableConversations: readable, ReadableDetails: readableDetails };
}

interface Walk {
    Count: number;
    Seen: string[];
    Totals: number[];
}

/** Pages a grid the way the entity viewer and infinite grid do: 100 rows a page until the total is reached. */
async function walkPages(store: Store, entityName: string, orderBy: string, user: UserInfo, extraFilter?: string, pageSize = 100): Promise<Walk> {
    const count = await runThroughHooks(store, { EntityName: entityName, ExtraFilter: extraFilter, ResultType: 'count_only' }, user);
    const seen: string[] = [];
    const totals: number[] = [];
    for (let start = 0, page = 0; page < 1000; page++, start += pageSize) {
        const result = await runThroughHooks(store, { EntityName: entityName, ExtraFilter: extraFilter, OrderBy: orderBy, StartRow: start, MaxRows: pageSize }, user);
        seen.push(...(result.Results as Row[]).map((row) => String(row.ID)));
        totals.push(result.TotalRowCount ?? -1);
        if (start + pageSize >= (result.TotalRowCount ?? 0)) {
            break;
        }
    }
    return { Count: count.TotalRowCount ?? -1, Seen: seen, Totals: totals };
}

describe('Conversation read hooks — page through every readable conversation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    for (const orderBy of ['ID ASC', 'ID DESC']) {
        it(`reaches every readable conversation and message, with exact counts, among many other conversations (${orderBy})`, async () => {
            // 11,000 messages in other users' private chats.
            const fixture = walkFixture(5500);
            installStore(fixture.Store);

            const conversations = await walkPages(fixture.Store, 'MJ: Conversations', orderBy, CALLER);
            expect(conversations.Count).toBe(fixture.ReadableConversations.size);
            expect(new Set(conversations.Totals)).toEqual(new Set([fixture.ReadableConversations.size]));
            expect(conversations.Seen.sort()).toEqual([...fixture.ReadableConversations].sort());

            const details = await walkPages(fixture.Store, 'MJ: Conversation Details', orderBy, CALLER);
            expect(details.Count).toBe(fixture.ReadableDetails.size);
            expect(new Set(details.Totals)).toEqual(new Set([fixture.ReadableDetails.size]));
            expect(details.Seen.sort()).toEqual([...fixture.ReadableDetails].sort());
        });
    }

    it('scans only threads and conversations in readable folders while counting', async () => {
        const fixture = walkFixture(3000);
        installStore(fixture.Store);
        await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        const scanned = fixture.Store.Queries.filter((q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount);
        expect(scanned).toHaveLength(1);
        const [page] = scanned.map((q) => runQuery({ ...fixture.Store, Queries: [] }, { ...q }));
        // The messages of the three threads (1 + 2 + 2) and of the two inheriting conversations in readable folders.
        expect((page.Results as Row[]).length).toBe(1 + 2 + 2 + 1 + 1);
    });

    it('reports a counted run as failed, with no rows and a zero count, when its scan fails', async () => {
        const fixture = walkFixture(50);
        fixture.Store.Fails = (q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount === true;
        installStore(fixture.Store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        for (const entityName of ['MJ: Conversations', 'MJ: Conversation Details']) {
            const count = await runThroughHooks(fixture.Store, { EntityName: entityName, ResultType: 'count_only' }, CALLER);
            const page = await runThroughHooks(fixture.Store, { EntityName: entityName, StartRow: 0, MaxRows: 100 }, CALLER);
            for (const result of [count, page]) {
                expect(result.Success).toBe(false);
                expect(result.Results).toEqual([]);
                expect(result.RowCount).toBe(0);
                expect(result.TotalRowCount).toBe(0);
            }
        }
    });

    it('reports a counted run as failed when its first count fails', async () => {
        const fixture = walkFixture(5);
        // The scan's count is the first count the store runs; the caller's own count comes after it.
        let counts = 0;
        fixture.Store.Fails = (q) => q.ResultType === 'count_only' && ++counts === 1;
        installStore(fixture.Store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const result = await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);
        expect(result.Success).toBe(false);
        expect(result.TotalRowCount).toBe(0);
    });

    it('leaves conversations that do not inherit their folder out of the rows it checks', async () => {
        const fixture = walkFixture(5);
        installStore(fixture.Store);
        await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, CALLER);
        const scan = fixture.Store.Queries.find((q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount);
        const page = runQuery({ ...fixture.Store, Queries: [] }, { ...scan! });
        const ids = (page.Results as Row[]).map((r) => String(r.ID));
        expect(ids).not.toContain(uuid('D', 5));
        expect(ids).toContain(uuid('D', 3));
    });

    it('refuses an ExtraFilter that is not text', async () => {
        await expect(
            AnchoredConversationPreRunViewHook({ EntityName: 'MJ: Conversations', ExtraFilter: 42 as unknown as string }, CALLER)
        ).rejects.toThrow(/ExtraFilter/);
    });

    it('keeps a caller filter with a top-level OR inside its parentheses', async () => {
        const fixture = walkFixture(50);
        installStore(fixture.Store);
        const result = await runThroughHooks(
            fixture.Store,
            { EntityName: 'MJ: Conversations', ExtraFilter: `[UserID]='${U2}' OR [UserID]='${U1}'`, ResultType: 'count_only' },
            CALLER
        );
        expect(result.TotalRowCount).toBe(fixture.ReadableConversations.size);
    });

    it('lets a Developer page through every unanchored conversation and every readable thread', async () => {
        const fixture = walkFixture(300);
        installStore(fixture.Store);
        const developer = makeUser(U3, ['Developer']);
        const readable = fixture.Store.Conversations.filter((c) => c.AnchorType == null || c.LinkedRecordID === READABLE_RECORD).map((c) => String(c.ID));
        const walk = await walkPages(fixture.Store, 'MJ: Conversations', 'ID DESC', developer);
        expect(walk.Count).toBe(readable.length);
        expect(walk.Seen.sort()).toEqual(readable.sort());
    });

    it("leaves a Developer's uncounted reads as they are", async () => {
        const store = smallStore();
        installStore(store);
        const developer = makeUser(U3, ['Developer']);
        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ExtraFilter: `[ConversationID]='${A1}'` };
        expect(await AnchoredConversationPreRunViewHook(params, developer)).toBe(params);
        expect(store.Queries).toHaveLength(0);
    });

    it('checks the linked records of many threads in a few reads per entity', async () => {
        const store: Store = { Conversations: [], Details: [], ReadableRecords: new Set(), Queries: [] };
        for (let i = 0; i < 250; i++) {
            store.ReadableRecords.add(`rec-${i}`);
            store.Conversations.push(conversation(uuid('E', i), U2, `rec-${i}`));
        }
        installStore(store);
        const developer = makeUser(U3, ['Developer']);
        const result = await runThroughHooks(store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, developer);
        expect(result.TotalRowCount).toBe(250);
        expect(store.Queries.filter((q) => q.EntityName === 'Employees')).toHaveLength(3);
    });

    it('scans only threads on entities the caller may read', async () => {
        const secretsId = 'E0000000-0000-4000-8000-000000000009';
        const secrets = Object.assign(entity(secretsId, 'Secrets'), { GetUserPermisions: () => ({ CanRead: false }) });
        const caller = makeUser(U1, [], [...ENTITIES, secrets]);
        const fixture = walkFixture(10);
        fixture.Store.Conversations.push({ ...conversation(uuid('S', 0), U1, 'secret-1'), LinkedEntityID: secretsId });
        installStore(fixture.Store);
        const result = await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversations', ResultType: 'count_only' }, caller);
        expect(result.TotalRowCount).toBe(fixture.ReadableConversations.size);
        const scan = fixture.Store.Queries.find((q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount);
        expect(String(scan?.ExtraFilter)).toContain(`NOT [LinkedEntityID] IN ('${secretsId}')`);
    });
});

describe('Conversation read hooks — totals and side effects', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    it('returns no rows and a zero total when the row check cannot finish', async () => {
        const fixture = walkFixture(5);
        fixture.Store.Fails = (q) => q.EntityName === 'MJ: Conversations' && Array.isArray(q.Fields) && q.Fields.includes('AnchorMetadata');
        installStore(fixture.Store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const result = await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversation Details', StartRow: 0, MaxRows: 50 }, CALLER);
        expect(result.Results).toEqual([]);
        expect(result.TotalRowCount).toBe(0);
    });

    it('keeps the total of a run it did not count within the readable rows it returned', async () => {
        const store = sharingStore();
        installStore(store);
        const rows = store.Conversations.slice(0, 3);
        const result = await AnchoredConversationPostRunViewHook(
            { EntityName: 'MJ: Conversations' },
            { Success: true, Results: rows, RowCount: 3, TotalRowCount: 10 } as RunViewResult,
            CALLER
        );
        expect((result.Results as Row[]).map((r) => r.ID)).toEqual([N1, A1]);
        expect(result.TotalRowCount).toBe(2);
    });

    it('keeps the audit entry of a stored-view run it adds a filter to', async () => {
        const store = smallStore();
        installStore(store);
        const conversations = ENTITIES[1] as unknown as Record<string, unknown>;
        conversations.AuditViewRuns = true;
        try {
            const view = { Get: (field: string) => (field === 'Entity' ? 'MJ: Conversations' : undefined) };
            const scoped = await AnchoredConversationPreRunViewHook({ ViewEntity: view } as unknown as RunViewParams, CALLER);
            expect(scoped.ForceAuditLog).toBe(true);
            expect(String(scoped.ExtraFilter)).toContain(`[UserID] = '${U1}'`);
        } finally {
            conversations.AuditViewRuns = false;
        }
    });
});

/**
 * The caller owns one chat; another user has `threads` threads, alternately on a readable and a
 * hidden record, each with two messages.
 */
function pastCapFixture(threads: number): WalkFixture {
    const store: Store = { Conversations: [], Details: [], ReadableRecords: new Set([READABLE_RECORD]), Queries: [] };
    const readable = new Set<string>();
    const readableDetails = new Set<string>();
    const add = (row: Row, canRead: boolean): void => {
        const details = addConversation(store, row, 2);
        if (canRead) {
            readable.add(String(row.ID));
            details.forEach((id) => readableDetails.add(id));
        }
    };
    add(conversation(uuid('C', 0), U1, null), true);
    for (let i = 0; i < threads; i++) {
        add(conversation(uuid('7', i), U2, i % 2 === 0 ? READABLE_RECORD : HIDDEN_RECORD), i % 2 === 0);
    }
    return { Store: store, ReadableConversations: readable, ReadableDetails: readableDetails };
}

describe('Conversation read hooks — past the scan and inline limits', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ClearPostRunViewProtectedEntities();
    });

    for (const [label, limits] of [
        ['a scan that stops at its page cap', { PageSize: 10, MaxPages: 3 }],
        ['more readable conversations than it names', { MaxReadableIds: 5 }]
    ] as const) {
        for (const orderBy of ['ID ASC', 'ID DESC']) {
            it(`pages and count_only describe the same readable rows, threads included, past ${label} (${orderBy})`, async () => {
                await withLimits(limits, async () => {
                    const fixture = pastCapFixture(60);
                    installStore(fixture.Store);
                    const logged: string[] = [];
                    for (const method of ['log', 'warn', 'error'] as const) {
                        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
                    }
                    for (const [entityName, readable] of [
                        ['MJ: Conversations', fixture.ReadableConversations],
                        ['MJ: Conversation Details', fixture.ReadableDetails]
                    ] as const) {
                        const walk = await walkPages(fixture.Store, entityName, orderBy, CALLER, undefined, 7);
                        expect(new Set(walk.Totals)).toEqual(new Set([walk.Count]));
                        expect(walk.Seen).toHaveLength(walk.Count);
                        expect(walk.Seen.every((id) => readable.has(id))).toBe(true);
                        // More than the caller's own chat: readable threads are on the pages.
                        expect(walk.Count).toBeGreaterThan(entityName === 'MJ: Conversations' ? 1 : 2);
                    }
                    expect(logged.some((line) => line.includes('leaves readable rows out'))).toBe(true);
                });
            });
        }
    }

    it('reaches every readable thread when the readable set fits inline, however many rows are scanned', async () => {
        await withLimits({ PageSize: 10, MaxPages: 100, MaxInlineIds: 40 }, async () => {
            const fixture = pastCapFixture(60);
            installStore(fixture.Store);
            const walk = await walkPages(fixture.Store, 'MJ: Conversation Details', 'ID DESC', CALLER, undefined, 7);
            expect(walk.Count).toBe(fixture.ReadableDetails.size);
            expect(walk.Seen.sort()).toEqual([...fixture.ReadableDetails].sort());
        });
    });

    it('checks each conversation once while scanning messages spread over many pages', async () => {
        await withLimits({ PageSize: 10 }, async () => {
            const store: Store = { Conversations: [], Details: [], ReadableRecords: new Set([READABLE_RECORD]), Queries: [] };
            for (let c = 0; c < 5; c++) {
                store.Conversations.push(conversation(uuid('7', c), U2, READABLE_RECORD));
            }
            // Message IDs interleave the conversations, so every scan page holds all five.
            for (let m = 0; m < 20; m++) {
                for (let c = 0; c < 5; c++) {
                    store.Details.push({ ID: uuid('E', m * 10 + c), ConversationID: uuid('7', c) });
                }
            }
            installStore(store);
            const count = await runThroughHooks(store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
            expect(count.TotalRowCount).toBe(100);
            expect(store.Queries.filter((q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount)).toHaveLength(11);
            const lookups = store.Queries.filter((q) => q.EntityName === 'MJ: Conversations' && Array.isArray(q.Fields) && q.Fields.includes('AnchorMetadata'));
            expect(lookups).toHaveLength(1);
        });
    });

    it('keeps the scan SQL the same size however many conversations are shared with the caller', async () => {
        const metadata = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const scopeWith = (shares: number) =>
            BuildConversationReadScope(metadata, 'details', {
                OwnerUserID: U1,
                SharedConversationIds: Array.from({ length: shares }, (_v, i) => uuid('5', i)),
                SharedFolderIds: [SHARED_FOLDER],
                ReadableEntityIds: [EMPLOYEES_ID],
                UnreadableEntityIds: []
            });
        expect(BuildCheckedPredicate(metadata, scopeWith(2000))).toBe(BuildCheckedPredicate(metadata, scopeWith(0)));

        // Through the hooks: the scan pages carry no shared IDs.
        const fixture = walkFixture(5);
        for (let i = 0; i < 300; i++) {
            fixture.Store.SharedWithCaller!.add(uuid('5', i));
        }
        installStore(fixture.Store);
        await runThroughHooks(fixture.Store, { EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, CALLER);
        const scan = fixture.Store.Queries.filter((q) => q.OrderBy === 'ID ASC' && q.SkipTotalRowCount);
        expect(scan.length).toBeGreaterThan(0);
        for (const query of scan) {
            expect(String(query.ExtraFilter)).not.toContain(uuid('5', 0));
        }
    });

    it('counts a shared conversation in a readable folder once, on its page and in its total', async () => {
        const fixture = walkFixture(5);
        // Shared with the caller and also inheriting a Public folder: both direct and checked.
        const both = uuid('D', 7);
        fixture.Store.SharedWithCaller!.add(both);
        const details = addConversation(fixture.Store, { ...conversation(both, U2, null), ProjectID: PUBLIC_FOLDER, AdditionalData: INHERIT }, 2);
        fixture.ReadableConversations.add(both);
        details.forEach((id) => fixture.ReadableDetails.add(id));
        installStore(fixture.Store);
        for (const [entityName, readable] of [
            ['MJ: Conversations', fixture.ReadableConversations],
            ['MJ: Conversation Details', fixture.ReadableDetails]
        ] as const) {
            const walk = await walkPages(fixture.Store, entityName, 'ID DESC', CALLER, undefined, 7);
            expect(walk.Count).toBe(readable.size);
            expect(walk.Seen.sort()).toEqual([...readable].sort());
        }
    });

    it('never names the unreadable set, whether or not the scan is complete', () => {
        const metadata = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const scope = BuildConversationReadScope(metadata, 'conversations', {
            OwnerUserID: U1,
            SharedConversationIds: [],
            SharedFolderIds: [],
            ReadableEntityIds: [EMPLOYEES_ID],
            UnreadableEntityIds: []
        });
        const readable = [uuid('7', 0), uuid('7', 2)];
        for (const complete of [false, true]) {
            const predicate = BuildReadablePredicate(metadata, scope, { Readable: readable, Unreadable: [uuid('7', 1)], Complete: complete });
            expect(predicate.replace(/IS NOT NULL/g, '')).not.toContain('NOT ');
            expect(predicate.toUpperCase()).not.toContain(uuid('7', 1).toUpperCase());
            expect(predicate).toContain(`"${readable[1].toLowerCase()}"`);
        }
    });

    it('counts name only readable conversations', async () => {
        alternateRuns = 0;
        const filters: Record<string, string> = {
            'MJ: Conversations': `[ID] = '${A1}' OR ([ID] = '${A2}' AND ${ALTERNATE})`,
            'MJ: Conversation Details': `[ConversationID] = '${A1}' OR ([ConversationID] = '${A2}' AND ${ALTERNATE})`
        };
        for (const [entityName, filter] of Object.entries(filters)) {
            const store = smallStore();
            installStore(store);
            for (let run = 0; run < 6; run++) {
                const count = await runThroughHooks(store, { EntityName: entityName, ExtraFilter: filter, ResultType: 'count_only' }, CALLER);
                const page = await runThroughHooks(store, { EntityName: entityName, ExtraFilter: filter, StartRow: 0, MaxRows: 5 }, CALLER);
                expect(count.TotalRowCount).toBe(1);
                expect(page.TotalRowCount).toBe(1);
                expect(page.Results).toHaveLength(1);
            }
            vi.restoreAllMocks();
        }
    });
});

describe('readable predicate shape per platform', () => {
    // A schema other than __mj: the view name comes from the entity's metadata.
    const view = { SchemaName: 'crm', BaseView: 'vwConversations' };
    const on = (PlatformKey: string) => ({ PlatformKey, EntityByName: () => view }) as unknown as IMetadataProvider;
    const SHARED = 'C5000000-0000-4000-8000-000000000001';
    const R = 'c7000000-0000-4000-8000-000000000001';
    const scan = { Readable: [R.toUpperCase()], Unreadable: [], Complete: true };
    const scopeOn = (metadata: IMetadataProvider, kind: 'conversations' | 'details', owner: string | null, shared: string[]) =>
        BuildConversationReadScope(metadata, kind, {
            OwnerUserID: owner,
            SharedConversationIds: shared,
            SharedFolderIds: [],
            ReadableEntityIds: [EMPLOYEES_ID],
            UnreadableEntityIds: []
        });
    const named = `LEFT HASH JOIN OPENJSON(N'["${R}"]') WITH ([ID] UNIQUEIDENTIFIER '$') _mj_n ON _mj_n.[ID] = _mj_c.[ID]`;
    const sharedJoin = `LEFT HASH JOIN OPENJSON(N'["${SHARED}"]') WITH ([ID] UNIQUEIDENTIFIER '$') _mj_s ON _mj_s.[ID] = _mj_c.[ID]`;
    const from = 'SELECT TOP (2147483647) _mj_c.[ID] FROM [crm].[vwConversations] _mj_c';

    it('SQL Server: hash-joins the readable and shared IDs under TOP', () => {
        const sqlServer = on('sqlserver');
        expect(BuildReadablePredicate(sqlServer, scopeOn(sqlServer, 'conversations', U1, [SHARED, 'not-a-uuid']), scan)).toBe(
            `[ID] IN (${from} ${named} ${sharedJoin} ` +
                `WHERE (_mj_c.[AnchorType] IS NULL AND (_mj_c.[UserID] = '${U1}' OR _mj_s.[ID] IS NOT NULL)) OR _mj_n.[ID] IS NOT NULL)`
        );
        expect(BuildReadablePredicate(sqlServer, scopeOn(sqlServer, 'details', U1, []), scan)).toBe(
            `[ConversationID] IN (${from} ${named} WHERE (_mj_c.[AnchorType] IS NULL AND _mj_c.[UserID] = '${U1}') OR _mj_n.[ID] IS NOT NULL)`
        );
    });

    it('SQL Server: a caller the owner rule does not apply to gets no shares join', () => {
        const sqlServer = on('sqlserver');
        expect(BuildReadablePredicate(sqlServer, scopeOn(sqlServer, 'details', null, [SHARED]), scan)).toBe(
            `[ConversationID] IN (${from} ${named} WHERE _mj_c.[AnchorType] IS NULL OR _mj_n.[ID] IS NOT NULL)`
        );
    });

    it('SQL Server: shares past the inline limit are left to the check, as in the scan', () => {
        const sqlServer = on('sqlserver');
        const saved = ConversationScanLimits.MaxInlineIds;
        ConversationScanLimits.MaxInlineIds = 1;
        try {
            const predicate = BuildReadablePredicate(sqlServer, scopeOn(sqlServer, 'conversations', U1, [SHARED, uuid('5', 1)]), scan);
            expect(predicate).not.toContain('_mj_s');
            expect(predicate).toContain(`WHERE (_mj_c.[AnchorType] IS NULL AND _mj_c.[UserID] = '${U1}') OR _mj_n.[ID] IS NOT NULL`);
        } finally {
            ConversationScanLimits.MaxInlineIds = saved;
        }
    });

    it('PostgreSQL: keeps one subquery with the readable IDs from jsonb', () => {
        const pg = on('postgresql');
        expect(BuildReadablePredicate(pg, scopeOn(pg, 'details', U1, [SHARED]), scan)).toBe(
            `"ConversationID" IN (SELECT _mj_c."ID" FROM "crm"."vwConversations" _mj_c ` +
                `WHERE (_mj_c."AnchorType" IS NULL AND (_mj_c."UserID" = '${U1}' OR _mj_c."ID" IN ('${SHARED}'))) ` +
                `OR _mj_c."ID" IN (SELECT CAST(_mj_r."value" AS UUID) FROM jsonb_array_elements_text(CAST('["${R}"]' AS JSONB)) _mj_r))`
        );
    });
});
