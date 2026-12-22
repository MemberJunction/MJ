import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// Reuse the module mocks the main provider test file establishes are needed
import { vi } from 'vitest';
vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: { Instance: { Config: async () => {}, EncryptValue: async (v: unknown) => v, DecryptValue: async (v: unknown) => v } },
}));

import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import {
    RegisterDataHook,
    ClearAllDataHooks,
    RunViewParams,
    RunViewResult,
    UserInfo,
    EntityInfo,
    PreRunViewHook,
    PostRunViewHook,
    RegisterEntityScopedPostRunViewHook,
    RunViewWithCacheCheckResult,
    FieldSecurityError,
    IsFieldSecurityRefusal,
} from '@memberjunction/core';
import type { SaveSQLResult, DeleteSQLResult } from '../GenericDatabaseProvider';

/**
 * Minimal concrete provider that captures what InternalRunView receives —
 * the point of these tests is to prove the RunViewsWithCacheCheck pipeline
 * applies the registered PreRunView data hooks (the enforcement seam tenant
 * middleware uses) before any execution leg, matching the standard
 * PreRunView/PreRunViews pipeline.
 */
class HookCaptureProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return HookCaptureProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return HookCaptureProvider._defaultPattern; }

    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `LIMIT ${maxRows} OFFSET ${startRow}`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    /** Params captured from every InternalRunView invocation. */
    public capturedRunViewParams: RunViewParams[] = [];
    /** Rows InternalRunView returns — set by the PostRunView tests to have something to mask. */
    public rowsToReturn: unknown[] = [];

    protected override async InternalRunView<T = unknown>(params: RunViewParams): Promise<RunViewResult<T>> {
        this.capturedRunViewParams.push(params);
        const rows = this.rowsToReturn as T[];
        return { Success: true, Results: rows, UserViewRunID: '', RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' } as RunViewResult<T>;
    }

    // Widening/caching lookups are irrelevant to these tests — no entity metadata loaded.
    public override EntityByName(_name: string): EntityInfo | undefined {
        return undefined;
    }
}

const mockUser: UserInfo = {
    ID: 'test-user-id',
    Name: 'Test User',
    Email: 'test@test.com',
} as UserInfo;

describe('RunViewsWithCacheCheck — PreRunView data hooks', () => {
    let provider: HookCaptureProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        provider = new HookCaptureProvider();
    });

    afterEach(() => {
        ClearAllDataHooks();
    });

    it('applies registered PreRunView hooks to every item before execution', async () => {
        const hook: PreRunViewHook = (params) => ({
            ...params,
            ExtraFilter: params.ExtraFilter
                ? `(${params.ExtraFilter as string}) AND InjectedByHook = 1`
                : 'InjectedByHook = 1',
        });
        RegisterDataHook('PreRunView', hook);

        const result = await provider.RunViewsWithCacheCheck(
            [
                { params: { EntityName: 'Test Entity A', ExtraFilter: `Status = 'Active'` } },
                { params: { EntityName: 'Test Entity B' } },
            ],
            mockUser,
        );

        expect(result.success).toBe(true);
        expect(provider.capturedRunViewParams).toHaveLength(2);
        expect(provider.capturedRunViewParams[0].ExtraFilter).toBe(`(Status = 'Active') AND InjectedByHook = 1`);
        expect(provider.capturedRunViewParams[1].ExtraFilter).toBe('InjectedByHook = 1');
    });

    it('passes the resolved context user to the hooks', async () => {
        const seenUsers: Array<UserInfo | undefined> = [];
        const hook: PreRunViewHook = (params, contextUser) => {
            seenUsers.push(contextUser);
            return params;
        };
        RegisterDataHook('PreRunView', hook);

        await provider.RunViewsWithCacheCheck([{ params: { EntityName: 'Test Entity A' } }], mockUser);

        expect(seenUsers).toHaveLength(1);
        expect(seenUsers[0]?.ID).toBe('test-user-id');
    });

    it('never mutates the caller-supplied params objects', async () => {
        const hook: PreRunViewHook = (params) => ({ ...params, ExtraFilter: 'InjectedByHook = 1' });
        RegisterDataHook('PreRunView', hook);

        const callerParams = { params: { EntityName: 'Test Entity A', ExtraFilter: 'A = 1' } };
        await provider.RunViewsWithCacheCheck([callerParams], mockUser);

        expect(callerParams.params.ExtraFilter).toBe('A = 1');
    });

    it('runs cleanly with no hooks registered (baseline unchanged)', async () => {
        const result = await provider.RunViewsWithCacheCheck(
            [{ params: { EntityName: 'Test Entity A', ExtraFilter: 'A = 1' } }],
            mockUser,
        );

        expect(result.success).toBe(true);
        expect(provider.capturedRunViewParams[0].ExtraFilter).toBe('A = 1');
    });
});

/** Refuses, at the field-security gate, a view whose filter is GATE_REFUSED; any other gate error for BAD_GATE. */
class GateProvider extends HookCaptureProvider {
    protected override AssertPredicatesRespectFieldSecurity(params: RunViewParams): void {
        if (params.ExtraFilter === 'GATE_REFUSED') throw new FieldSecurityError('Secret', 'Test Entity A');
        if (params.ExtraFilter === 'BAD_GATE') throw new Error('gate failed');
    }
}

describe('RunViewsWithCacheCheck — field-security gate refusals', () => {
    it('marks a field-security refusal and not another gate error', async () => {
        const result = await new GateProvider().RunViewsWithCacheCheck([
            { params: { EntityName: 'Test Entity A', ExtraFilter: 'GATE_REFUSED' } },
            { params: { EntityName: 'Test Entity A', ExtraFilter: 'BAD_GATE' } },
        ], mockUser);

        expect(result.results.map(r => r.status)).toEqual(['error', 'error']);
        expect(result.results.map(r => IsFieldSecurityRefusal(r))).toEqual([true, false]);
    });
});

describe('RunViewsWithCacheCheck — PostRunView data hooks', () => {
    let provider: HookCaptureProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        provider = new HookCaptureProvider();
    });

    afterEach(() => {
        ClearAllDataHooks();
    });

    /** Reads the row set off a returned cache-check item (stale/differential legs carry `results`). */
    const rowsOf = (item: unknown): Array<Record<string, unknown>> | undefined =>
        (item as { results?: Array<Record<string, unknown>> }).results;

    it('applies registered PostRunView hooks to the returned rows (data masking)', async () => {
        provider.rowsToReturn = [
            { ID: '1', Name: 'a', Secret: 'top' },
            { ID: '2', Name: 'b', Secret: 'sauce' },
        ];
        const hook: PostRunViewHook = (_params, result) => ({
            ...result,
            Results: (result.Results as Array<Record<string, unknown>>).map((r) => ({ ...r, Secret: '***' })),
        });
        RegisterDataHook('PostRunView', hook);

        const result = await provider.RunViewsWithCacheCheck([{ params: { EntityName: 'Test Entity A' } }], mockUser);

        expect(result.success).toBe(true);
        const rows = rowsOf(result.results[0]);
        expect(rows).toBeDefined();
        expect(rows!.every((r) => r.Secret === '***')).toBe(true);
        // Non-masked fields survive untouched.
        expect(rows!.map((r) => r.Name)).toEqual(['a', 'b']);
    });

    it('passes the resolved context user to the PostRunView hooks', async () => {
        provider.rowsToReturn = [{ ID: '1' }];
        const seenUsers: Array<UserInfo | undefined> = [];
        const hook: PostRunViewHook = (_params, result, contextUser) => {
            seenUsers.push(contextUser);
            return result;
        };
        RegisterDataHook('PostRunView', hook);

        await provider.RunViewsWithCacheCheck([{ params: { EntityName: 'Test Entity A' } }], mockUser);

        expect(seenUsers.map((u) => u?.ID)).toContain('test-user-id');
    });

    it('leaves rows unchanged when no PostRunView hooks are registered (baseline)', async () => {
        provider.rowsToReturn = [{ ID: '1', Secret: 'top' }];

        const result = await provider.RunViewsWithCacheCheck([{ params: { EntityName: 'Test Entity A' } }], mockUser);

        expect(result.success).toBe(true);
        expect(rowsOf(result.results[0])?.[0]?.Secret).toBe('top');
    });
});

/**
 * Drives the differential leg: the client sends cache status for an entity with change tracking,
 * the database says the cache is behind, and the server answers with only the changed rows.
 */
class DifferentialProvider extends HookCaptureProvider {
    /** The changed rows the differential leg returns. */
    public changedRows: Array<Record<string, unknown>> = [];

    public override EntityByName(name: string): EntityInfo | undefined {
        return { ID: 'tracked-entity', Name: name, TrackRecordChanges: true, ExternalDataSourceID: null } as unknown as EntityInfo;
    }
    protected override CheckUserReadPermissions(): void {}
    protected override AssertPredicatesRespectFieldSecurity(): void {}
    protected override runViewCacheEligible(): boolean {
        return false;
    }
    protected override ApplyFieldSecurityProjection<R>(rows: R[]): R[] {
        return rows;
    }
    protected override ApplyRecordChangeFieldSecurityProjection<R>(rows: R[]): R[] {
        return rows;
    }
    protected override async buildWhereClauseForCacheCheck(): Promise<string> {
        return '';
    }
    protected override async getBatchedServerCacheStatus(items: Array<{ index: number }>) {
        return new Map(items.map(({ index }) => [index, { success: true, maxUpdatedAt: '2026-02-01T00:00:00.000Z', rowCount: 2 }]));
    }
    protected override isCacheCurrent(): boolean {
        return false;
    }
    protected override async runDifferentialQueryAndReturn<R = unknown>(
        _params: RunViewParams,
        _entityInfo: EntityInfo,
        _clientMaxUpdatedAt: string,
        _clientRowCount: number,
        _serverStatus: { maxUpdatedAt?: string; rowCount?: number },
        _whereSQL: string,
        viewIndex: number,
    ): Promise<RunViewWithCacheCheckResult<R>> {
        return {
            viewIndex,
            status: 'differential',
            differentialData: { updatedRows: this.changedRows as R[], deletedRecordIDs: [] },
            maxUpdatedAt: '2026-02-01T00:00:00.000Z',
            rowCount: 2,
        };
    }
}

/** Drops guarded rows (ID ending in "-2") into a new result object, the way a real read check does. */
const dropGuardedRows: PostRunViewHook = (_params, res) => ({
    ...res,
    Results: (res.Results as Array<Record<string, unknown>>).filter((r) => !String(r.ID).endsWith('-2')),
});

describe.each([
    ['a hook registered for named entities', () => RegisterEntityScopedPostRunViewHook(dropGuardedRows, ['Tracked Entity'])],
    ['a hook registered the existing way', () => RegisterDataHook('PostRunView', dropGuardedRows)],
])('RunViewsWithCacheCheck — read hooks on full results: %s', (_label, register) => {
    let provider: DifferentialProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        provider = new DifferentialProvider();
        provider.changedRows = [{ ID: 'r-1' }, { ID: 'r-2' }];
    });

    afterEach(() => {
        ClearAllDataHooks();
    });

    it('removes guarded rows from a full result as well', async () => {
        provider.rowsToReturn = [{ ID: 'f-1' }, { ID: 'f-2' }];
        register();

        const result = await provider.RunViewsWithCacheCheck([{ params: { EntityName: 'Tracked Entity' } }], mockUser);

        expect((result.results[0] as { results?: Array<Record<string, unknown>> }).results?.map((r) => r.ID)).toEqual(['f-1']);
    });
});

describe('RunViewsWithCacheCheck — read hooks registered the existing way, on changed rows', () => {
    let provider: DifferentialProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        provider = new DifferentialProvider();
        provider.changedRows = [{ ID: 'r-1' }, { ID: 'r-2' }];
    });

    afterEach(() => {
        ClearAllDataHooks();
    });

    it('removes guarded rows from the changed rows sent to a client with a cached copy', async () => {
        RegisterDataHook('PostRunView', dropGuardedRows);

        const result = await provider.RunViewsWithCacheCheck(
            [{ params: { EntityName: 'Tracked Entity' }, cacheStatus: { maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 2 } }],
            mockUser,
        );

        expect(result.success).toBe(true);
        const item = result.results[0] as { status: string; differentialData?: { updatedRows: Array<Record<string, unknown>> } };
        expect(item.status).toBe('differential');
        expect(item.differentialData?.updatedRows.map((r) => r.ID)).toEqual(['r-1']);
    });
});

describe('RunViewsWithCacheCheck — entities a scoped read hook guards', () => {
    let provider: DifferentialProvider;

    beforeEach(() => {
        ClearAllDataHooks();
        provider = new DifferentialProvider();
    });

    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
    });

    it('answers a client with a cached copy with a full, checked result for an entity a scoped hook guards', async () => {
        RegisterEntityScopedPostRunViewHook(dropGuardedRows, ['Tracked Entity']);
        provider.rowsToReturn = [{ ID: 'f-1' }, { ID: 'f-2' }];
        vi.spyOn(provider as unknown as { isCacheCurrent(): boolean }, 'isCacheCurrent').mockReturnValue(true);

        const result = await provider.RunViewsWithCacheCheck(
            [{ params: { EntityName: 'Tracked Entity' }, cacheStatus: { maxUpdatedAt: '2026-01-01T00:00:00.000Z', rowCount: 2 } }],
            mockUser,
        );

        const item = result.results[0] as { status: string; results?: Array<Record<string, unknown>> };
        expect(item.status).toBe('stale');
        expect(item.results?.map((r) => r.ID)).toEqual(['f-1']);
    });
});
