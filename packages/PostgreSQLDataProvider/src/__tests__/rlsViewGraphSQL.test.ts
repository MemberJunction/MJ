import { describe, it, expect, vi } from 'vitest';
import {
    BuildPostgreSQLRLSCatalogStampSQL,
    BuildPostgreSQLRLSViewGraphSQL,
} from '../rlsViewGraphSQL';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider';

describe('PostgreSQL RLS view graph & catalog stamp SQL', () => {
    it('builds a lock-free catalog stamp using catalog xmin/reloptions/relrowsecurity/relforcerowsecurity/comments without pg_get_viewdef or pg_get_functiondef', () => {
        const stampSQL = BuildPostgreSQLRLSCatalogStampSQL().toLowerCase();
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();

        // Lock-free stamp must NEVER call pg_get_viewdef or pg_get_functiondef (they acquire AccessShareLock on every view/table and deadlock with RLS DDL).
        expect(stampSQL).not.toContain('pg_get_viewdef');
        expect(stampSQL).not.toContain('pg_get_functiondef');

        for (const sql of [stampSQL, graphSQL]) {
            expect(sql).toContain('c.xmin');
            expect(sql).toContain('r.xmin');
            expect(sql).toContain('p.xmin');
            expect(sql).toContain('fn.xmin');
            expect(sql).toContain('reloptions');
            expect(sql).toContain('relrowsecurity');
            expect(sql).toContain('relforcerowsecurity');
            expect(sql).toContain("obj_description(p.oid, 'pg_policy')");
            expect(sql).toContain("fn\\_rls\\_%\\_check");
        }
    });

    it('detects whitespace before parentheses, additional volatile functions, and treats NULL view_def as unresolvable', () => {
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();
        expect(graphSQL).toContain('regexp_replace');
        expect(graphSQL).toContain('view_def is null');
        expect(graphSQL).toContain('sysdatetimeoffset(');
        expect(graphSQL).toContain('sysdatetime(');
        expect(graphSQL).toContain('current_date');
        expect(graphSQL).toContain('context_info(');
        expect(graphSQL).toContain("pol\\_rls\\_%");
    });

    it('LoadRLSViewGraph sets a sub-second transaction-local lock_timeout (<= 250ms) and releases the client on success and error', async () => {
        const executed: string[] = [];
        const release = vi.fn();
        const mockClient = {
            query: vi.fn(async (sql: string) => {
                executed.push(sql);
                if (sql.includes('CatalogStamp')) {
                    return {
                        rows: [{ CatalogStamp: 'v:1|p:0', EdgesJson: '[]', PoliciesJson: '[]', AnnotationsJson: '[]' }],
                    };
                }
                return { rows: [] };
            }),
            release,
        };

        const provider = new PostgreSQLDataProvider();
        (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<typeof mockClient> } })._connectionManager = {
            AcquireClient: async () => mockClient,
        };

        const raw = await (provider as unknown as { LoadRLSViewGraph: () => Promise<{ CatalogStamp: string } | null> }).LoadRLSViewGraph();
        expect(raw?.CatalogStamp).toBe('v:1|p:0');
        expect(executed[0]).toBe('BEGIN READ ONLY');
        const timeoutMatch = executed[1]?.match(/^SET LOCAL lock_timeout = '(\d+)ms'$/i);
        expect(timeoutMatch).not.toBeNull();
        expect(Number(timeoutMatch![1])).toBeLessThanOrEqual(250);
        expect(executed[executed.length - 1]).toBe('COMMIT');
        expect(release).toHaveBeenCalledTimes(1);

        // On error (e.g. lock timeout), must ROLLBACK and still release the client
        const errExecuted: string[] = [];
        const errRelease = vi.fn();
        const errClient = {
            query: vi.fn(async (sql: string) => {
                errExecuted.push(sql);
                if (sql.includes('CatalogStamp')) {
                    throw new Error('canceling statement due to lock timeout');
                }
                return { rows: [] };
            }),
            release: errRelease,
        };
        (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<typeof errClient> } })._connectionManager = {
            AcquireClient: async () => errClient,
        };

        await expect(
            (provider as unknown as { LoadRLSViewGraph: () => Promise<unknown> }).LoadRLSViewGraph()
        ).rejects.toThrow('lock timeout');
        expect(errExecuted).toContain('ROLLBACK');
        expect(errRelease).toHaveBeenCalledTimes(1);
    });

    it('emits CustomFunctionsJson (including composite-arg functions for dot-notation calls) and tracks custom functions in CatalogStamp', () => {
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();
        const stampSQL = BuildPostgreSQLRLSCatalogStampSQL().toLowerCase();
        expect(graphSQL).toContain('customfunctionsjson');
        expect(graphSQL).toContain("t.typtype = 'c'");
        expect(stampSQL).toContain('|cf:');
    });
});
