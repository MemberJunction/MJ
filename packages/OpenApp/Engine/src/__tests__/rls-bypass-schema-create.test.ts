import { describe, it, expect, vi } from 'vitest';
import type { DatabaseProviderBase, DatabasePlatform } from '@memberjunction/core';
import { GetDialect } from '@memberjunction/sql-dialect';
import {
    AcquirePostgreSQLRlsBypassSchemaCreate,
    ReleasePostgreSQLRlsBypassSchemaCreate,
    WithPostgreSQLAppSchemaRlsBypassCreate,
    type PostgreSQLSchemaQueryExecutor,
} from '../install/schema-manager.js';

function makeExecutor(
    responses: Array<Array<Record<string, unknown>> | Error>
): { executor: PostgreSQLSchemaQueryExecutor; calls: string[] } {
    const queue = [...responses];
    const calls: string[] = [];
    return {
        calls,
        executor: {
            ExecuteSQL: vi.fn(async (sql: string) => {
                calls.push(sql);
                const next = queue.shift();
                if (next instanceof Error) {
                    throw next;
                }
                return next ?? [];
            }),
        },
    };
}

function makeProvider(
    responses: Array<Array<Record<string, unknown>> | Error>,
    platform: DatabasePlatform
): { provider: DatabaseProviderBase; calls: string[] } {
    const queue = [...responses];
    const calls: string[] = [];
    const executeSql = vi.fn(async (sql: string) => {
        calls.push(sql);
        const next = queue.shift();
        if (next instanceof Error) {
            throw next;
        }
        return next ?? [];
    });
    return {
        calls,
        provider: {
            ExecuteSQL: executeSql,
            Dialect: GetDialect(platform),
        } as unknown as DatabaseProviderBase,
    };
}

describe('PostgreSQL temporary mj_rls_bypass CREATE grant lifecycle', () => {
    it('grants temporary CREATE and revokes it in finally when mj_rls_bypass lacks CREATE', async () => {
        const { provider, calls } = makeProvider([[{ HasCreate: false }], [], []], 'postgresql');
        const order: string[] = [];

        const result = await WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            async () => {
                order.push('migrate');
                expect(calls.length).toBe(2);
                expect(calls[1]).toContain('GRANT CREATE ON SCHEMA');
                expect(calls[1]).toContain('__mj_bizappscommon');
                return 'ok';
            }
        );

        expect(result).toBe('ok');
        expect(order).toEqual(['migrate']);
        expect(calls.length).toBe(3);
        expect(calls[0]).toContain("n.nspname = '__mj_bizappscommon'");
        expect(calls[0]).toContain("r.rolname = 'mj_rls_bypass'");
        expect(calls[0]).toContain("pg_catalog.pg_has_role(current_user, r.oid, 'MEMBER')");
        expect(calls[2]).toContain('REVOKE CREATE ON SCHEMA');
        expect(calls[2]).toContain('__mj_bizappscommon');
    });

    it('revokes temporary CREATE even when the migration callback throws and rethrows original error', async () => {
        const { provider, calls } = makeProvider([[{ HasCreate: false }], [], []], 'postgresql');

        await expect(
            WithPostgreSQLAppSchemaRlsBypassCreate('__mj_BizAppsTasks', provider, async () => {
                throw new Error('migration boom');
            })
        ).rejects.toThrow('migration boom');

        expect(calls.length).toBe(3);
        expect(calls[1]).toContain('GRANT CREATE ON SCHEMA');
        expect(calls[2]).toContain('REVOKE CREATE ON SCHEMA');
        expect(calls[2]).toContain('__mj_bizappstasks');
    });

    it('does not grant or revoke when mj_rls_bypass already holds CREATE on the schema', async () => {
        const { provider, calls } = makeProvider([[{ HasCreate: true }]], 'postgresql');

        const result = await WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            async () => 'done'
        );

        expect(result).toBe('done');
        expect(calls.length).toBe(1);
    });

    it('does not grant or revoke when mj_rls_bypass does not exist or caller is not a member', async () => {
        const { provider, calls } = makeProvider([[]], 'postgresql');

        const result = await WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            async () => 'done'
        );

        expect(result).toBe('done');
        expect(calls.length).toBe(1);
    });

    it('is a zero-SQL no-op on SQL Server', async () => {
        const { provider, calls } = makeProvider([], 'sqlserver');

        const result = await WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            async () => 'sqlserver-ok'
        );

        expect(result).toBe('sqlserver-ok');
        expect(calls.length).toBe(0);
    });

    it('creates schema and missing mj_rls_bypass role before probing when CreateSchemaIfMissing is true', async () => {
        const { executor, calls } = makeExecutor([[], [{ HasCreate: false }], []]);

        const acquired = await AcquirePostgreSQLRlsBypassSchemaCreate('__mj', executor, {
            CreateSchemaIfMissing: true,
        });

        expect(acquired.Granted).toBe(true);
        expect(acquired.CanonicalSchema).toBe('__mj');
        expect(calls.length).toBe(3);
        expect(calls[0]).toContain('CREATE SCHEMA IF NOT EXISTS');
        expect(calls[0]).toContain('CREATE ROLE mj_rls_bypass NOLOGIN');
        expect(calls[0]).toContain("pg_catalog.pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')");
        expect(calls[0]).toContain('GRANT %I TO %I');
        expect(calls[0]).toContain('insufficient_privilege');
        expect(calls[0]).toContain('feature_not_supported');
        expect(calls[1]).toContain("n.nspname = '__mj'");
        expect(calls[2]).toContain('GRANT CREATE ON SCHEMA');
    });

    it('still succeeds cleanly when CreateSchemaIfMissing is true and mj_rls_bypass cannot be created', async () => {
        const { executor, calls } = makeExecutor([[], []]);

        const acquired = await AcquirePostgreSQLRlsBypassSchemaCreate('__mj', executor, {
            CreateSchemaIfMissing: true,
        });

        expect(acquired.Granted).toBe(false);
        expect(acquired.Warning).toBeUndefined();
        expect(calls.length).toBe(2);
        expect(calls[0]).toContain('CREATE ROLE mj_rls_bypass NOLOGIN');
        expect(calls[1]).toContain("r.rolname = 'mj_rls_bypass'");
    });

    it('revokes temporary CREATE and reraises signal when interrupted by SIGINT during WithPostgreSQLAppSchemaRlsBypassCreate', async () => {
        const { provider, calls } = makeProvider([[{ HasCreate: false }], [], []], 'postgresql');
        const listeners = new Map<'SIGINT' | 'SIGTERM', () => void>();
        const reraised: Array<'SIGINT' | 'SIGTERM'> = [];
        const signalHooks = {
            On: (sig: 'SIGINT' | 'SIGTERM', fn: () => void) => {
                listeners.set(sig, fn);
            },
            Off: (sig: 'SIGINT' | 'SIGTERM', fn: () => void) => {
                if (listeners.get(sig) === fn) listeners.delete(sig);
            },
            Reraise: (sig: 'SIGINT' | 'SIGTERM') => {
                reraised.push(sig);
            },
        };

        let resolveRun!: () => void;
        const runPromise = WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            () =>
                new Promise<string>((resolve) => {
                    resolveRun = () => resolve('done');
                }),
            undefined,
            { SignalHooks: signalHooks }
        );

        await vi.waitFor(() => expect(listeners.has('SIGINT')).toBe(true));
        listeners.get('SIGINT')!();
        await vi.waitFor(() => expect(reraised).toEqual(['SIGINT']));

        expect(listeners.size).toBe(0);
        expect(calls.filter((sql) => sql.includes('REVOKE CREATE ON SCHEMA'))).toHaveLength(1);

        // Even if run resolves afterward, REVOKE is not issued a second time
        resolveRun();
        await runPromise;
        expect(calls.filter((sql) => sql.includes('REVOKE CREATE ON SCHEMA'))).toHaveLength(1);
    });

    it('warns and continues without throwing if GRANT CREATE fails with insufficient_privilege', async () => {
        const { provider, calls } = makeProvider(
            [[{ HasCreate: false }], new Error('permission denied for schema __mj_bizappscommon')],
            'postgresql'
        );
        const warnings: string[] = [];

        const result = await WithPostgreSQLAppSchemaRlsBypassCreate(
            '__mj_BizAppsCommon',
            provider,
            async () => 'still-ran',
            (w) => warnings.push(w)
        );

        expect(result).toBe('still-ran');
        expect(warnings.length).toBe(1);
        expect(warnings[0]).toContain('mj_rls_bypass');
        expect(calls.length).toBe(2); // no REVOKE because GRANT did not succeed
    });

    it('warns without masking the original error if REVOKE CREATE fails', async () => {
        const { provider } = makeProvider(
            [[{ HasCreate: false }], [], new Error('connection closed during revoke')],
            'postgresql'
        );
        const warnings: string[] = [];

        await expect(
            WithPostgreSQLAppSchemaRlsBypassCreate(
                '__mj_BizAppsCommon',
                provider,
                async () => {
                    throw new Error('original migration error');
                },
                (w) => warnings.push(w)
            )
        ).rejects.toThrow('original migration error');

        expect(warnings.length).toBe(1);
        expect(warnings[0]).toContain('REVOKE CREATE');
    });

    it('escapes single quotes and avoids dollar-quote tag collisions in schema names', async () => {
        const { executor, calls } = makeExecutor([[{ HasCreate: false }], []]);
        const trickySchema = "app$mj_rls_bypass_create$'s";

        const acquired = await AcquirePostgreSQLRlsBypassSchemaCreate(trickySchema, executor);
        expect(acquired.Granted).toBe(true);
        expect(calls[0]).toContain("app$mj_rls_bypass_create$''s");
        expect(calls[1]).toContain('$mj_rls_bypass_create_$');

        const released = await ReleasePostgreSQLRlsBypassSchemaCreate(acquired.CanonicalSchema, executor);
        expect(released.Warning).toBeUndefined();
        expect(calls[2]).toContain('$mj_rls_bypass_create_$');
    });
});
