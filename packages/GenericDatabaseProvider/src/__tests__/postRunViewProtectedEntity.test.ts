import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    ClearAllDataHooks,
    ClearPostRunViewProtectedEntities,
    EntityInfo,
    EntityPermissionType,
        Metadata,
    PostRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen.js';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase.js';
import { SystemUserID } from '../systemUser.js';

class StubEntityInfo extends EntityInfo {
    private readonly _canRead: boolean;

    constructor(name: string, baseView: string, schemaName = '__mj', canRead = true) {
        super({
            Name: name,
            BaseView: baseView,
            BaseTable: name.replace(/^MJ:\s*/, '').replace(/\s+/g, ''),
            SchemaName: schemaName,
        });
        this._canRead = canRead;
    }

    public override GetUserPermisions(_user: UserInfo) {
        return {
            CanRead: this._canRead,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        };
    }

    public override GetEffectiveRowFilterWhereClause(
        _user: UserInfo,
        _type: EntityPermissionType,
        _tableAlias?: string
    ): string {
        // Explicitly zero SQL RLS so only the PostRunView protection gate can stop direct SQL reads.
        return '';
    }

    public override GetDeniedReadFields(_user: UserInfo): Set<string> {
        // Explicitly zero FLS restrictions so only the PostRunView protection gate can stop direct SQL reads.
        return new Set<string>();
    }
}

function createTestUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'u-test-1',
        Name: 'Test User',
        Email: 'test@example.com',
        IsActive: true,
    });
}

describe('ClientClauseScreen — PostRunView protected entities', () => {
    const MSSQL = new SQLServerDialect();
    const PG = new PostgreSQLDialect();
    const USER = createTestUser();

    const DETAILS = new StubEntityInfo('MJ: Conversation Details', 'vwConversationDetails');
    const CONVERSATIONS = new StubEntityInfo('MJ: Conversations', 'vwConversations');
    const ACCOUNTS = new StubEntityInfo('Accounts', 'vwAccounts');
    const ENTITIES: EntityInfo[] = [DETAILS, CONVERSATIONS, ACCOUNTS];
    const ALLOWED = ClientClauseScreen.BuildEntityBaseViewAllowList(ENTITIES);

    beforeEach(() => {
        ClearPostRunViewProtectedEntities();
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
    });

    afterEach(() => {
        ClearPostRunViewProtectedEntities();
    });

    it('rejects AssertUnscopedRead for a PostRunView-protected entity even with CanRead=true and zero SQL RLS/FLS', () => {
        expect(() => ClientClauseScreen.AssertUnscopedRead(DETAILS, USER, 'ExtraFilter')).toThrow(
            /Invalid ExtraFilter: entity 'MJ: Conversation Details' enforces row-level access in server RunView hooks — SQL that reads its base view directly cannot apply them; read that entity with RunView/
        );
    });

    it('resolves via AssertTableRefReadable and rejects via AssertUnscopedRead for a registered PostRunView-protected entity', () => {
        const entity = ClientClauseScreen.AssertTableRefReadable(
            ALLOWED,
            '__mj',
            'vwConversationDetails',
            'ExtraFilter',
            USER
        );
        expect(entity.Name).toBe('MJ: Conversation Details');
        expect(() => ClientClauseScreen.AssertUnscopedRead(entity, USER, 'ExtraFilter')).toThrow(
            /enforces row-level access in server RunView hooks/
        );
    });

    it('rejects ExtraFilter subqueries reading a PostRunView-protected base view in MSSQL and PostgreSQL', () => {
        const clause = 'EXISTS (SELECT 1 FROM __mj.vwConversationDetails v WHERE v.ConversationID = ID)';

        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', ENTITIES, MSSQL, USER)
        ).toThrow(/entity 'MJ: Conversation Details' enforces row-level access in server RunView hooks/);

        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, 'ExtraFilter', ENTITIES, PG, USER)
        ).toThrow(/entity 'MJ: Conversation Details' enforces row-level access in server RunView hooks/);
    });

    it('rejects ExecuteAdhocQuery statements reading a PostRunView-protected base view in MSSQL and PostgreSQL', () => {
        const adhocSql = 'SELECT * FROM __mj.vwConversationDetails';

        expect(() =>
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(adhocSql, ENTITIES, MSSQL, USER, 'ExecuteAdhocQuery')
        ).toThrow(/Invalid ExecuteAdhocQuery: entity 'MJ: Conversation Details' enforces row-level access in server RunView hooks/);

        expect(() =>
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(adhocSql, ENTITIES, PG, USER, 'ExecuteAdhocQuery')
        ).toThrow(/Invalid ExecuteAdhocQuery: entity 'MJ: Conversation Details' enforces row-level access in server RunView hooks/);
    });

    it('rejects AssertFullStatementUsesReadableEntityViews for PostRunView-protected views', () => {
        expect(() =>
            ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(
                'SELECT ID FROM __mj.vwConversations',
                ENTITIES,
                MSSQL,
                USER,
                'SQL'
            )
        ).toThrow(/entity 'MJ: Conversations' enforces row-level access in server RunView hooks/);
    });

    it('allows unprotected entities when CanRead=true and zero SQL RLS/FLS exist', () => {
        expect(() => ClientClauseScreen.AssertUnscopedRead(ACCOUNTS, USER, 'ExtraFilter')).not.toThrow();

        expect(() =>
            ClientClauseScreen.AssertTableRefReadable(
                ALLOWED,
                '__mj',
                'vwAccounts',
                'ExtraFilter',
                USER
            )
        ).not.toThrow();

        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                'EXISTS (SELECT 1 FROM __mj.vwAccounts a WHERE a.ID = AccountID)',
                'ExtraFilter',
                ENTITIES,
                MSSQL,
                USER
            )
        ).not.toThrow();

        expect(() =>
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                'SELECT ID, Name FROM __mj.vwAccounts',
                ENTITIES,
                MSSQL,
                USER,
                'ExecuteAdhocQuery'
            )
        ).not.toThrow();
    });

    it('allows reading the entity view once cleared from PostRunView protection', () => {
        ClearPostRunViewProtectedEntities();

        expect(() => ClientClauseScreen.AssertUnscopedRead(DETAILS, USER, 'ExtraFilter')).not.toThrow();
        expect(() =>
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                'SELECT * FROM __mj.vwConversationDetails',
                ENTITIES,
                MSSQL,
                USER,
                'ExecuteAdhocQuery'
            )
        ).not.toThrow();
    });
});

class ProtectedProviderHarness extends GenericDatabaseProviderTestBase {
    private readonly _entities: EntityInfo[];
    public SqlCalls: string[] = [];
    public FullRows: Array<Record<string, string | number | boolean | null>> = [];

    constructor(entities: EntityInfo[]) {
        super();
        this._entities = entities;
    }

    public override get Entities(): EntityInfo[] {
        return this._entities;
    }

    public override EntityByName(entityName: string): EntityInfo | undefined {
        return this._entities.find((e) => e.Name === entityName);
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        return this._entities.find((e) => e.ID === entityID);
    }

    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return 'sqlserver';
    }

    public override QuoteIdentifier(identifier: string): string {
        return `[${identifier}]`;
    }

    public override QuoteSchemaAndView(schema: string, viewName: string): string {
        return `[${schema}].[${viewName}]`;
    }

    public override async ExecuteSQL<T = Record<string, string | number | boolean | null>>(
        sql: string,
    ): Promise<T[]> {
        this.SqlCalls.push(sql);
        return this.FullRows as unknown as T[];
    }

    protected override async ExecuteSQLBatch<T = Record<string, string | number | boolean | null>>(
        queries: Array<{ sql: string; key: string }>,
    ): Promise<Record<string, T[]>> {
        const out: Record<string, T[]> = {};
        for (const q of queries) {
            this.SqlCalls.push(q.sql);
            out[q.key] = (
                q.key === 'count' ? [{ TotalRowCount: this.FullRows.length }] : this.FullRows
            ) as unknown as T[];
        }
        return out;
    }

    protected override async getBatchedServerCacheStatus(): Promise<
        Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number }>
    > {
        const out = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number }>();
        out.set(0, { success: true, maxUpdatedAt: '2026-11-15T12:00:00.000Z', rowCount: 4 });
        return out;
    }
}

describe('GenericDatabaseProvider PostRunView-protected Aggregates & Differential Guards', () => {
    beforeEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    afterEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    it('rejects Aggregates on PostRunView-protected entities for non-system users in InternalRunView and RunViewsWithCacheCheck', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        const regularUser = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'User', Email: 'u@example.com' });
        const ent = new EntityInfo({
            ID: 'ent-cd-1',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            AllowAllRowsAPI: true,
            TrackRecordChanges: true,
            Fields: [
                { ID: 'f1', EntityID: 'ent-cd-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f2', EntityID: 'ent-cd-1', Name: 'Content', Type: 'nvarchar', Sequence: 2 },
                { ID: 'f3', EntityID: 'ent-cd-1', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', Sequence: 3 },
            ],
        });
        Object.defineProperty(ent, 'GetUserPermisions', {
            value: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        });
        const provider = new ProtectedProviderHarness([ent]);
        const prevProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            const aggRes = await provider.InternalRunView(
                {
                    EntityName: 'MJ: Conversation Details',
                    Aggregates: [{ expression: 'MAX([Content])' }],
                    ResultType: 'simple',
                },
                regularUser,
            );
            expect(aggRes.Success).toBe(false);
            expect(aggRes.ErrorMessage).toMatch(/aggregates are not available/i);
            expect(provider.SqlCalls).toHaveLength(0);

            const batchRes = await provider.RunViewsWithCacheCheck(
                [
                    {
                        params: {
                            EntityName: 'MJ: Conversation Details',
                            Aggregates: [{ expression: 'MAX([Content])' }],
                            ResultType: 'simple',
                        },
                    },
                ],
                regularUser,
            );
            expect(batchRes.success).toBe(true);
            expect(batchRes.results[0]?.status).toBe('error');
            expect(batchRes.results[0]?.errorMessage).toMatch(/aggregates are not available/i);
            expect(provider.SqlCalls).toHaveLength(0);
        } finally {
            Metadata.Provider = prevProvider;
        }
    });

    it('refuses Aggregates in RunViewsWithCacheCheck before any read leg when only the stored view is given', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        const regularUser = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'User', Email: 'u@example.com' });
        const ent = new EntityInfo({
            ID: 'ent-cd-1',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            AllowAllRowsAPI: true,
            Fields: [
                { ID: 'f1', EntityID: 'ent-cd-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f2', EntityID: 'ent-cd-1', Name: 'Content', Type: 'nvarchar', Sequence: 2 },
            ],
        });
        Object.defineProperty(ent, 'GetUserPermisions', {
            value: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        });
        const provider = new ProtectedProviderHarness([ent]);
        const internalRun = vi.spyOn(provider, 'InternalRunView');
        const viewEntity = { ID: 'view-1', EntityID: 'ent-cd-1', Get: (f: string) => (f === 'EntityID' ? 'ent-cd-1' : undefined) };
        const prevProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            const res = await provider.RunViewsWithCacheCheck(
                [{ params: { ViewEntity: viewEntity, Aggregates: [{ expression: 'MAX([Content])' }], ResultType: 'simple' } as unknown as RunViewParams }],
                regularUser,
            );
            expect(res.results[0]?.status).toBe('error');
            expect(res.results[0]?.errorMessage).toMatch(/aggregates are not available/i);
            expect(internalRun).not.toHaveBeenCalled();
            expect(provider.SqlCalls).toHaveLength(0);
        } finally {
            Metadata.Provider = prevProvider;
        }
    });

    it('forces full query + PostRunView filtering instead of differential SQL in RunViewsWithCacheCheck for PostRunView-protected entities', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        const regularUser = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'User', Email: 'u@example.com' });
        const ent = new EntityInfo({
            ID: 'ent-cd-1',
            Name: 'MJ: Conversation Details',
            SchemaName: '__mj',
            BaseTable: 'ConversationDetail',
            BaseView: 'vwConversationDetails',
            AllowAllRowsAPI: true,
            TrackRecordChanges: true,
            Fields: [
                { ID: 'f1', EntityID: 'ent-cd-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f2', EntityID: 'ent-cd-1', Name: 'Content', Type: 'nvarchar', Sequence: 2 },
                { ID: 'f3', EntityID: 'ent-cd-1', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', Sequence: 3 },
            ],
        });
        Object.defineProperty(ent, 'GetUserPermisions', {
            value: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        });

        const allowedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const deniedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const provider = new ProtectedProviderHarness([ent]);
        provider.FullRows = [
            { ID: allowedId, Content: 'visible' },
            { ID: deniedId, Content: 'hidden' },
        ];

        const hook: PostRunViewHook = async (_params: RunViewParams, results: RunViewResult): Promise<RunViewResult> => {
            const kept = (results.Results as Array<{ ID?: string }>).filter((r) => r.ID === allowedId);
            return { ...results, Results: kept, RowCount: kept.length, TotalRowCount: kept.length };
        };
        RegisterDataHook('PostRunView', hook);

        const prevProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            const res = await provider.RunViewsWithCacheCheck<{ ID: string; Content: string }>(
                [
                    {
                        params: { EntityName: 'MJ: Conversation Details', ResultType: 'simple' },
                        cacheStatus: { maxUpdatedAt: '2026-11-14T00:00:00.000Z', rowCount: 1 },
                    },
                ],
                regularUser,
            );
            expect(res.success).toBe(true);
            expect(res.results[0]?.status).toBe('stale');
            expect(res.results[0]?.differentialData).toBeUndefined();
            expect(res.results[0]?.results).toEqual([{ ID: allowedId, Content: 'visible' }]);
            expect(res.results[0]?.rowCount).toBe(1);
            expect(provider.SqlCalls.some((s) => s.includes('RecordChanges'))).toBe(false);

            // SystemUser is not blocked from aggregates by the non-system guard
            const sysUser = new UserInfo(null, { ID: SystemUserID, Name: 'System', Email: 'sys@example.com' });
            const sysAgg = await provider.InternalRunView(
                {
                    EntityName: 'MJ: Conversation Details',
                    Aggregates: [{ expression: 'COUNT(*)' }],
                    ResultType: 'simple',
                },
                sysUser,
            );
            expect(sysAgg.ErrorMessage ?? '').not.toMatch(/PostRunView-protected/i);
        } finally {
            Metadata.Provider = prevProvider;
        }
    });

    it('never returns smart-cache status=current and still enforces PostRunView after ACL revocation even when COUNT/MAX(__mj_UpdatedAt) match', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        const regularUser = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', Name: 'User', Email: 'u@example.com' });
        const ent = new EntityInfo({
            ID: 'ent-conv-1',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            AllowAllRowsAPI: true,
            AllowCaching: true,
            TrackRecordChanges: false,
            Fields: [
                { ID: 'f1', EntityID: 'ent-conv-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'f2', EntityID: 'ent-conv-1', Name: 'Name', Type: 'nvarchar', Sequence: 2 },
                { ID: 'f3', EntityID: 'ent-conv-1', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', Sequence: 3 },
            ],
        });
        Object.defineProperty(ent, 'GetUserPermisions', {
            value: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        });

        const conversationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const matchingMaxUpdatedAt = '2026-11-15T12:00:00.000Z';
        const provider = new ProtectedProviderHarness([ent]);
        provider.FullRows = [{ ID: conversationId, Name: 'Secret Conversation', __mj_UpdatedAt: matchingMaxUpdatedAt }];

        // Simulate ACL revocation: DB row itself is unchanged (same COUNT and MAX(__mj_UpdatedAt)),
        // but PostRunView hook now rejects the user after access to the linked record was removed.
        let userStillHasAccess = false;
        const hook: PostRunViewHook = async (_params: RunViewParams, results: RunViewResult): Promise<RunViewResult> => {
            const kept = userStillHasAccess ? results.Results : [];
            return { ...results, Results: kept, RowCount: kept.length, TotalRowCount: kept.length };
        };
        RegisterDataHook('PostRunView', hook);

        const prevProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            const res = await provider.RunViewsWithCacheCheck<{ ID: string; Name: string }>(
                [
                    {
                        params: { EntityName: 'MJ: Conversations', CacheLocal: true, ResultType: 'simple' },
                        cacheStatus: { maxUpdatedAt: matchingMaxUpdatedAt, rowCount: 1 },
                    },
                ],
                regularUser,
            );
            expect(res.success).toBe(true);
            expect(res.results[0]?.status).toBe('stale');
            expect(res.results[0]?.results).toEqual([]);
            expect(res.results[0]?.rowCount).toBe(0);
        } finally {
            Metadata.Provider = prevProvider;
        }
    });
});

describe('Record Changes — reads other than RunView rows', () => {
    const MSSQL = new SQLServerDialect();
    const USER = createTestUser();
    const SYSTEM_USER = new UserInfo(null, { ID: SystemUserID, Name: 'System', Email: 'sys@example.com' });
    const RECORD_CHANGES = new StubEntityInfo('MJ: Record Changes', 'vwRecordChanges');
    const ENTITIES: EntityInfo[] = [RECORD_CHANGES, new StubEntityInfo('Accounts', 'vwAccounts')];
    const SUBQUERY = 'ID IN (SELECT RecordID FROM __mj.vwRecordChanges)';

    beforeEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    afterEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    it('refuses a subquery over the Record Changes view in another entity filter for non-system users', () => {
        expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(SUBQUERY, 'ExtraFilter', ENTITIES, MSSQL, USER)).toThrow(
            /entity 'MJ: Record Changes' must be read with RunView/,
        );
        expect(() => ClientClauseScreen.AssertClauseUsesEntityBaseViews(SUBQUERY, 'ExtraFilter', ENTITIES, MSSQL, SYSTEM_USER)).not.toThrow();
    });

    it('refuses ad-hoc SQL over the Record Changes view for non-system users', () => {
        expect(() =>
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews('SELECT * FROM __mj.vwRecordChanges', ENTITIES, MSSQL, USER, 'ExecuteAdhocQuery'),
        ).toThrow(/entity 'MJ: Record Changes' must be read with RunView/);
    });

    function recordChangesProvider(): ProtectedProviderHarness {
        const ent = new EntityInfo({
            ID: 'ent-rc-1',
            Name: 'MJ: Record Changes',
            SchemaName: '__mj',
            BaseTable: 'RecordChange',
            BaseView: 'vwRecordChanges',
            AllowAllRowsAPI: true,
            Fields: [
                { ID: 'r1', EntityID: 'ent-rc-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'r2', EntityID: 'ent-rc-1', Name: 'EntityID', Type: 'uniqueidentifier', Sequence: 2 },
                { ID: 'r3', EntityID: 'ent-rc-1', Name: 'FullRecordJSON', Type: 'nvarchar', Sequence: 3 },
                { ID: 'r4', EntityID: 'ent-rc-1', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', Sequence: 4 },
            ],
        });
        Object.defineProperty(ent, 'GetUserPermisions', {
            value: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        });
        return new ProtectedProviderHarness([ent]);
    }

    async function withProvider(provider: ProtectedProviderHarness, run: () => Promise<void>): Promise<void> {
        const prevProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            await run();
        } finally {
            Metadata.Provider = prevProvider;
        }
    }

    const AGGREGATES = [{ expression: 'MAX([FullRecordJSON])' }];

    it('refuses aggregates on Record Changes for non-system users in InternalRunView and RunViewsWithCacheCheck', async () => {
        const provider = recordChangesProvider();
        await withProvider(provider, async () => {
            const aggRes = await provider.InternalRunView({ EntityName: 'MJ: Record Changes', Aggregates: AGGREGATES, ResultType: 'simple' }, USER);
            expect(aggRes.Success).toBe(false);
            expect(aggRes.ErrorMessage).toMatch(/aggregates are not available on entity 'MJ: Record Changes'/);

            const batchRes = await provider.RunViewsWithCacheCheck(
                [
                    { params: { EntityName: 'MJ: Record Changes', Aggregates: AGGREGATES, ResultType: 'simple', BypassCache: true } },
                    {
                        params: { EntityName: 'MJ: Record Changes', Aggregates: AGGREGATES, ResultType: 'simple' },
                        cacheStatus: { maxUpdatedAt: '2020-01-01T00:00:00.000Z', rowCount: 0 },
                    },
                ],
                USER,
            );
            expect(batchRes.results.map((r) => r.status)).toEqual(['error', 'error']);
            expect(provider.SqlCalls).toHaveLength(0);
        });
    });

    it('allows aggregates on Record Changes for the system user', async () => {
        const provider = recordChangesProvider();
        await withProvider(provider, async () => {
            const res = await provider.InternalRunView({ EntityName: 'MJ: Record Changes', Aggregates: AGGREGATES, ResultType: 'simple' }, SYSTEM_USER);
            expect(res.Success).toBe(true);
            expect(res.ErrorMessage).toBe('');
            expect(provider.SqlCalls.length).toBeGreaterThan(0);
        });
    });

    it('still runs a plain RunView of Record Changes for non-system users', async () => {
        const provider = recordChangesProvider();
        await withProvider(provider, async () => {
            const res = await provider.InternalRunView({ EntityName: 'MJ: Record Changes', ResultType: 'simple' }, USER);
            expect(res.Success).toBe(true);
            expect(provider.SqlCalls.some((sql) => sql.includes('vwRecordChanges'))).toBe(true);
        });
    });
});
