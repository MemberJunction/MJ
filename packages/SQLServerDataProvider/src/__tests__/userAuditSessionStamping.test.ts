import { describe, it, expect, vi } from 'vitest';
import sql from 'mssql';
import {
    ApplySQLServerUserAuditStamp,
    BuildSQLServerUserAuditStampPrefix,
    MAX_SQLSERVER_SESSION_CONTEXT_CHARS,
    SQLSERVER_RLS_PARAM_NAMES,
} from '../rlsSessionStamping';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

function makeMockRequest(existingParams: Record<string, unknown> = {}) {
    const bound: Array<{ name: string; value: unknown }> = [];
    const req = {
        parameters: { ...existingParams },
        input: vi.fn((name: string, _type: unknown, value: unknown) => {
            bound.push({ name, value });
            return req;
        }),
    } as unknown as sql.Request;
    return { req, bound };
}

interface TransactionClearHarness {
    provider: SQLServerDataProvider;
    fakeTx: sql.Transaction;
    events: string[];
    clearQueries: Array<{ sql: string; bound: Array<{ name: string; value: unknown }> }>;
    restore: () => void;
}

function createTransactionClearHarness(opts: {
    enableRls: boolean;
    hasUserAuditEntities: boolean;
}): TransactionClearHarness {
    const events: string[] = [];
    const clearQueries: Array<{ sql: string; bound: Array<{ name: string; value: unknown }> }> = [];
    const fakeTx = {
        commit: vi.fn(async () => {
            events.push('commit');
        }),
        rollback: vi.fn(async () => {
            events.push('rollback');
        }),
    } as unknown as sql.Transaction;

    const provider = new SQLServerDataProvider();
    // Configure RLS off/on and user-audit entity presence without requiring a live DB connection
    provider.EnableRLSSessionStamping = opts.enableRls;
    Object.defineProperty(provider, 'HasAnyUserAuditEntities', {
        get: () => opts.hasUserAuditEntities,
        configurable: true,
    });
    // Wire the active physical transaction handle directly for unit-testing teardown methods
    Reflect.set(provider, '_transaction', fakeTx);

    const requestSpy = vi.spyOn(sql, 'Request').mockImplementation((() => {
        const bound: Array<{ name: string; value: unknown }> = [];
        const mockReq = {
            parameters: {},
            input: vi.fn((name: string, _type: unknown, value: unknown) => {
                bound.push({ name, value });
                return mockReq;
            }),
            query: vi.fn(async (sqlText: string) => {
                events.push('clear_session_context');
                clearQueries.push({ sql: sqlText, bound });
                return { recordset: [], recordsets: [], rowsAffected: [0], output: {} };
            }),
        };
        return mockReq as unknown as sql.Request;
    }) as unknown as typeof sql.Request);

    return {
        provider,
        fakeTx,
        events,
        clearQueries,
        restore: () => requestSpy.mockRestore(),
    };
}

describe('SQL Server lightweight user-audit session stamping', () => {
    it('wraps standalone non-null user-audit batches in BEGIN TRY ... BEGIN CATCH with NULL reset on both paths', () => {
        const userId = '11111111-2222-3333-4444-555555555555';
        const batch = BuildSQLServerUserAuditStampPrefix(userId, true);
        expect(batch.PrefixSQL).toBe(
            `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @${SQLSERVER_RLS_PARAM_NAMES.UserID}, @read_only = 0;\nBEGIN TRY\n`
        );
        expect(batch.SuffixSQL).toBe(
            `\nEND TRY\nBEGIN CATCH\nEXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL, @read_only = 0;\nTHROW;\nEND CATCH;\nEXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL, @read_only = 0;`
        );
        expect(batch.Parameters).toEqual([
            { Name: SQLSERVER_RLS_PARAM_NAMES.UserID, Key: 'mj.user_id', Value: userId },
        ]);
    });

    it('omits TRY/CATCH wrapper when wrapWithTryCatchCleanup is false (in-transaction statements)', () => {
        const userId = '11111111-2222-3333-4444-555555555555';
        const batch = BuildSQLServerUserAuditStampPrefix(userId, false);
        expect(batch.PrefixSQL).toBe(
            `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @${SQLSERVER_RLS_PARAM_NAMES.UserID}, @read_only = 0;\n`
        );
        expect(batch.SuffixSQL).toBeUndefined();
    });

    it('rejects values exceeding MAX_SQLSERVER_SESSION_CONTEXT_CHARS', () => {
        const oversized = 'x'.repeat(MAX_SQLSERVER_SESSION_CONTEXT_CHARS + 1);
        expect(() => BuildSQLServerUserAuditStampPrefix(oversized)).toThrow(/sql_variant limit/);
    });

    it('binds @__mj_rls_user_id and wraps in TRY/CATCH NULL reset when clearAfter is true and userId is non-null', () => {
        const { req, bound } = makeMockRequest();
        const userId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const wrapped = ApplySQLServerUserAuditStamp(req, 'EXEC [__mj].[spCreateFoo] @Name = @p0', userId, true);
        expect(bound).toEqual([{ name: SQLSERVER_RLS_PARAM_NAMES.UserID, value: userId }]);
        expect(wrapped).toContain(`@value = @${SQLSERVER_RLS_PARAM_NAMES.UserID}`);
        expect(wrapped).toContain('BEGIN TRY\nEXEC [__mj].[spCreateFoo] @Name = @p0\nEND TRY');
        expect(wrapped).toContain(
            `BEGIN CATCH\nEXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL, @read_only = 0;\nTHROW;\nEND CATCH;`
        );
        expect(wrapped.endsWith(`EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL, @read_only = 0;`)).toBe(true);
    });

    it('binds NULL without TRY/CATCH or trailing suffix when userId is null', () => {
        const { req, bound } = makeMockRequest();
        const wrapped = ApplySQLServerUserAuditStamp(req, 'EXEC [__mj].[spCreateFoo]', null, true);
        expect(bound).toEqual([{ name: SQLSERVER_RLS_PARAM_NAMES.UserID, value: null }]);
        expect(wrapped).not.toContain('BEGIN TRY');
        expect(wrapped.endsWith('EXEC [__mj].[spCreateFoo]')).toBe(true);
    });

    it('skips batch-first DDL and transaction control statements safely', () => {
        const { req, bound } = makeMockRequest();
        expect(ApplySQLServerUserAuditStamp(req, 'CREATE VIEW [dbo].[v1] AS SELECT 1', '11111111-1111-1111-1111-111111111111', true))
            .toBe('CREATE VIEW [dbo].[v1] AS SELECT 1');
        expect(ApplySQLServerUserAuditStamp(req, 'SAVE TRANSACTION sp_1', '11111111-1111-1111-1111-111111111111', true))
            .toBe('SAVE TRANSACTION sp_1');
        expect(bound).toHaveLength(0);
    });

    it('clears mj.user_id to NULL before commit, rollback, and abandon when RLS is off and user-audit entities exist', async () => {
        for (const action of ['CommitPhysicalTransaction', 'RollbackPhysicalTransaction', 'AbandonPhysicalTransaction'] as const) {
            const harness = createTransactionClearHarness({ enableRls: false, hasUserAuditEntities: true });
            try {
                const method = Reflect.get(harness.provider, action) as () => Promise<void>;
                await method.call(harness.provider);
                const expectedTerminal = action === 'CommitPhysicalTransaction' ? 'commit' : 'rollback';
                expect(harness.events).toEqual(['clear_session_context', expectedTerminal]);
                expect(harness.clearQueries).toHaveLength(1);
                expect(harness.clearQueries[0].sql).toContain("N'mj.user_id'");
                expect(harness.clearQueries[0].bound).toEqual([
                    { name: SQLSERVER_RLS_PARAM_NAMES.UserID, value: null },
                ]);
            } finally {
                harness.restore();
            }
        }
    });

    it('does not run session clear on transaction teardown when both RLS and user-audit tracking are off', async () => {
        const harness = createTransactionClearHarness({ enableRls: false, hasUserAuditEntities: false });
        try {
            const commit = Reflect.get(harness.provider, 'CommitPhysicalTransaction') as () => Promise<void>;
            await commit.call(harness.provider);
            expect(harness.events).toEqual(['commit']);
            expect(harness.clearQueries).toHaveLength(0);
        } finally {
            harness.restore();
        }
    });
});
