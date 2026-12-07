import { describe, it, expect, vi } from 'vitest';
import type sql from 'mssql';
import {
    ApplySQLServerUserAuditStamp,
    BuildSQLServerUserAuditStampPrefix,
    MAX_SQLSERVER_SESSION_CONTEXT_CHARS,
    SQLSERVER_RLS_PARAM_NAMES,
} from '../rlsSessionStamping';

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

describe('SQL Server lightweight user-audit session stamping', () => {
    it('builds single-key mj.user_id prefix and NULL reset suffix', () => {
        const userId = '11111111-2222-3333-4444-555555555555';
        const batch = BuildSQLServerUserAuditStampPrefix(userId);
        expect(batch.PrefixSQL).toBe(
            `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @${SQLSERVER_RLS_PARAM_NAMES.UserID}, @read_only = 0;\n`
        );
        expect(batch.SuffixSQL).toBe(
            `\nEXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL, @read_only = 0;`
        );
        expect(batch.Parameters).toEqual([
            { Name: SQLSERVER_RLS_PARAM_NAMES.UserID, Key: 'mj.user_id', Value: userId },
        ]);
    });

    it('rejects values exceeding MAX_SQLSERVER_SESSION_CONTEXT_CHARS', () => {
        const oversized = 'x'.repeat(MAX_SQLSERVER_SESSION_CONTEXT_CHARS + 1);
        expect(() => BuildSQLServerUserAuditStampPrefix(oversized)).toThrow(/sql_variant limit/);
    });

    it('binds @__mj_rls_user_id and appends NULL reset when clearAfter is true and userId is non-null', () => {
        const { req, bound } = makeMockRequest();
        const userId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const wrapped = ApplySQLServerUserAuditStamp(req, 'EXEC [__mj].[spCreateFoo] @Name = @p0', userId, true);
        expect(bound).toEqual([{ name: SQLSERVER_RLS_PARAM_NAMES.UserID, value: userId }]);
        expect(wrapped).toContain(`@value = @${SQLSERVER_RLS_PARAM_NAMES.UserID}`);
        expect(wrapped).toContain('EXEC [__mj].[spCreateFoo] @Name = @p0');
        expect(wrapped).toContain(`@value = NULL, @read_only = 0;`);
    });

    it('binds NULL without trailing suffix when userId is null', () => {
        const { req, bound } = makeMockRequest();
        const wrapped = ApplySQLServerUserAuditStamp(req, 'EXEC [__mj].[spCreateFoo]', null, true);
        expect(bound).toEqual([{ name: SQLSERVER_RLS_PARAM_NAMES.UserID, value: null }]);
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
});
