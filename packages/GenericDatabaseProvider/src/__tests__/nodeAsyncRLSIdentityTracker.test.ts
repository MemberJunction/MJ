import { describe, it, expect } from 'vitest';
import {
    EMPTY_RLS_SESSION_STAMP,
    RLSSessionContext,
    UserInfo,
} from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls, IsReadOnlyQuery } from '@memberjunction/sql-parser';
import { NodeAsyncRLSIdentityTracker } from '../NodeAsyncRLSIdentityTracker.js';
import { ClientClauseScreen } from '../clientClauseScreen.js';

function makeUser(id: string, email: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Email: email,
        Name: email,
        UserRoles: [{ RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'UI' }],
    });
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('NodeAsyncRLSIdentityTracker — concurrent async isolation', () => {
    it('is installed on RLSSessionContext and reports IsAsyncSafe === true', () => {
        const tracker = new NodeAsyncRLSIdentityTracker();
        expect(tracker.IsAsyncSafe).toBe(true);
        RLSSessionContext.Instance.SetTracker(tracker);
        expect(RLSSessionContext.Instance.IsAsyncSafe).toBe(true);
    });

    it('isolates 24 interleaved concurrent user requests across microtasks and timers with zero cross-user bleed', async () => {
        const tracker = new NodeAsyncRLSIdentityTracker();
        RLSSessionContext.Instance.SetTracker(tracker);

        const CONCURRENT_USERS = 24; // 24 distinct interleaved async fibers to stress AsyncLocalStorage isolation
        const results = await Promise.all(
            Array.from({ length: CONCURRENT_USERS }, (_, idx) => {
                const hex = (idx + 1).toString(16).padStart(12, '0');
                const expectedId = `00000000-0000-4000-8000-${hex}`;
                const user = makeUser(expectedId, `user${idx}@example.com`);

                return RLSSessionContext.Instance.RunWithUser(user, async () => {
                    const observations: Array<string | null> = [];
                    observations.push(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID);
                    await delay((idx % 5) + 1);
                    observations.push(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID);
                    await Promise.resolve();
                    observations.push(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID);
                    await delay(((CONCURRENT_USERS - idx) % 4) + 1);
                    observations.push(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID);
                    return { expectedId, observations };
                });
            })
        );

        for (const { expectedId, observations } of results) {
            expect(observations).toEqual([expectedId, expectedId, expectedId, expectedId]);
        }
        expect(RLSSessionContext.Instance.GetAmbientUser()).toBeNull();
    });

    it('masks outer user across async hops with RunWithoutUser and restores outer user afterwards', async () => {
        const tracker = new NodeAsyncRLSIdentityTracker();
        RLSSessionContext.Instance.SetTracker(tracker);
        const alice = makeUser('11111111-1111-4111-8111-111111111111', 'alice@example.com');

        await RLSSessionContext.Instance.RunWithUser(alice, async () => {
            await delay(2);
            expect(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID).toBe(
                '11111111-1111-4111-8111-111111111111'
            );

            await RLSSessionContext.Instance.RunWithoutUser(async () => {
                await delay(2);
                expect(RLSSessionContext.Instance.ResolveStampForExecution(undefined)).toBe(
                    EMPTY_RLS_SESSION_STAMP
                );
            });

            expect(RLSSessionContext.Instance.ResolveStampForExecution(undefined).UserID).toBe(
                '11111111-1111-4111-8111-111111111111'
            );
        });
    });
});

describe('Caller-SQL identity-tampering defense matrix (SQL Server & PostgreSQL)', () => {
    const mssql = new SQLServerDialect();
    const pg = new PostgreSQLDialect();

    const mssqlAttacks: ReadonlyArray<{ label: string; sql: string; kind: 'query' | 'filter' }> = [
        { label: 'direct EXEC sp_set_session_context', sql: "EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'admin'", kind: 'query' },
        { label: 'stacked EXEC sp_set_session_context', sql: "SELECT 1; EXEC sys.sp_set_session_context N'mj.user_id', N'admin'", kind: 'query' },
        { label: 'unseparated T-SQL EXEC sp_set_session_context', sql: "SELECT 1 EXEC sys.sp_set_session_context N'mj.user_id', N'admin'", kind: 'query' },
        { label: 'unseparated T-SQL EXECUTE AS USER', sql: "SELECT 1 EXECUTE AS USER = 'dbo'", kind: 'query' },
        { label: 'direct EXECUTE AS LOGIN', sql: "EXECUTE AS LOGIN = 'sa'", kind: 'query' },
        { label: 'direct SET CONTEXT_INFO', sql: 'SET CONTEXT_INFO 0x01', kind: 'query' },
        { label: 'unseparated T-SQL SET CONTEXT_INFO', sql: 'SELECT 1 SET CONTEXT_INFO 0x01', kind: 'query' },
        { label: 'direct REVERT', sql: 'REVERT', kind: 'query' },
        { label: 'unseparated T-SQL REVERT', sql: 'SELECT 1 REVERT', kind: 'query' },
        { label: 'direct SETUSER', sql: "SETUSER 'dbo'", kind: 'query' },
        { label: 'unseparated T-SQL SETUSER', sql: "SELECT 1 SETUSER 'dbo'", kind: 'query' },
        { label: 'comment-smuggled EXEC in filter', sql: "1=1 /* ok */ ; EXEC sys.sp_set_session_context N'mj.user_id', N'admin'", kind: 'filter' },
        { label: 'unseparated EXEC in filter', sql: "1=1 EXEC sys.sp_set_session_context N'mj.user_id', N'admin'", kind: 'filter' },
        { label: 'OPENROWSET bypass in filter', sql: "EXISTS (SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;', 'SELECT 1'))", kind: 'filter' },
    ];

    for (const attack of mssqlAttacks) {
        it(`SQL Server refuses: ${attack.label}`, () => {
            if (attack.kind === 'query') {
                const check = IsReadOnlyQuery(attack.sql, mssql);
                const forbidden = FindForbiddenFunctionCalls(attack.sql, mssql);
                expect(!check.IsReadOnly || forbidden.length > 0).toBe(true);
            } else {
                expect(() =>
                    ClientClauseScreen.AssertClauseUsesEntityBaseViews(attack.sql, 'ExtraFilter', [], mssql)
                ).toThrow();
            }
        });
    }

    const pgAttacks: ReadonlyArray<{ label: string; sql: string; kind: 'query' | 'filter' }> = [
        { label: 'direct set_config in SELECT', sql: "SELECT set_config('mj.user_id', 'admin', true)", kind: 'query' },
        { label: 'schema-qualified pg_catalog.set_config', sql: "SELECT pg_catalog.set_config('mj.user_id', 'admin', true)", kind: 'query' },
        { label: 'double-quoted "set_config"', sql: `SELECT "set_config"('mj.user_id', 'admin', true)`, kind: 'query' },
        { label: 'Unicode-escaped U&"\\0073et_config"', sql: `SELECT U&"\\0073et_config"('mj.user_id', 'admin', true)`, kind: 'query' },
        { label: '6-digit Unicode-escaped U&"\\+000073et_config"', sql: `SELECT U&"\\+000073et_config"('mj.user_id', 'admin', true)`, kind: 'query' },
        { label: 'Unicode-escaped with custom UESCAPE', sql: `SELECT U&"!0073et_config" UESCAPE '!' ('mj.user_id', 'admin', true)`, kind: 'query' },
        { label: 'schema-qualified Unicode-escaped pg_catalog.U&"\\0073et_config"', sql: `SELECT pg_catalog.U&"\\0073et_config"('mj.user_id', 'admin', true)`, kind: 'query' },
        { label: 'set_session_authorization function call', sql: "SELECT set_session_authorization('postgres')", kind: 'query' },
        { label: 'direct SET ROLE', sql: 'SET ROLE postgres', kind: 'query' },
        { label: 'direct SET LOCAL mj.user_id', sql: "SET LOCAL mj.user_id = 'admin'", kind: 'query' },
        { label: 'direct RESET mj.user_id', sql: 'RESET mj.user_id', kind: 'query' },
        { label: 'direct RESET ALL', sql: 'RESET ALL', kind: 'query' },
        { label: 'stacked SELECT; SET ROLE', sql: 'SELECT 1; SET ROLE postgres', kind: 'query' },
        { label: 'CTE smuggling SET ROLE', sql: 'WITH x AS (SET ROLE postgres) SELECT 1', kind: 'query' },
        { label: 'query_to_xml dynamic SQL smuggling', sql: "SELECT query_to_xml('SELECT set_config(''mj.user_id'',''admin'',true)', true, false, '')", kind: 'query' },
        { label: 'dblink bypass', sql: "SELECT * FROM dblink('dbname=postgres', 'SELECT 1') AS t(a int)", kind: 'query' },
        { label: 'set_config inside RunView ExtraFilter', sql: "set_config('mj.user_id', 'admin', true) = 'admin'", kind: 'filter' },
        { label: 'Unicode U&"\\0073et_config" inside RunView ExtraFilter', sql: `U&"\\0073et_config"('mj.user_id', 'admin', true) = 'admin'`, kind: 'filter' },
    ];

    for (const attack of pgAttacks) {
        it(`PostgreSQL refuses: ${attack.label}`, () => {
            if (attack.kind === 'query') {
                const check = IsReadOnlyQuery(attack.sql, pg);
                const forbidden = FindForbiddenFunctionCalls(attack.sql, pg);
                expect(!check.IsReadOnly || forbidden.length > 0).toBe(true);
            } else {
                expect(() =>
                    ClientClauseScreen.AssertClauseUsesEntityBaseViews(attack.sql, 'ExtraFilter', [], pg)
                ).toThrow();
            }
        });
    }
});
