import { describe, it, expect } from 'vitest';
import {
    ApplyPostgreSQLUserAuditStamp,
    BuildFoldedPostgreSQLBeginAndUserAuditStampSQL,
    BuildPostgreSQLUserAuditStampQuery,
} from '../rlsSessionStamping.js';

describe('PostgreSQL lightweight user-audit session stamping', () => {
    it('builds single-key transaction-local set_config query for present and absent user IDs', () => {
        const userId = '11111111-2222-3333-4444-555555555555';
        expect(BuildPostgreSQLUserAuditStampQuery(userId, true)).toEqual({
            SQL: `SELECT set_config('mj.user_id', $1, $2)`,
            Params: [userId, true],
        });
        expect(BuildPostgreSQLUserAuditStampQuery(null, true)).toEqual({
            SQL: `SELECT set_config('mj.user_id', $1, $2)`,
            Params: ['', true],
        });
    });

    it('builds folded BEGIN + optional statement_timeout + set_config SQL', () => {
        const esc = (s: string) => `'${s.replace(/'/g, "''")}'`;
        const userId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

        expect(BuildFoldedPostgreSQLBeginAndUserAuditStampSQL(userId, esc)).toBe(
            `BEGIN; SELECT set_config('mj.user_id', '${userId}', true);`
        );
        expect(BuildFoldedPostgreSQLBeginAndUserAuditStampSQL(null, esc, { TimeoutMs: 5000 })).toBe(
            `BEGIN; SET LOCAL statement_timeout = 5000; SELECT set_config('mj.user_id', '', true);`
        );
        expect(() => BuildFoldedPostgreSQLBeginAndUserAuditStampSQL('bad\0id', esc)).toThrow(/NUL bytes/);
    });

    it('applies user-audit stamp onto a client via parameterized query', async () => {
        const calls: Array<{ sql: string; params?: Array<string | boolean> }> = [];
        const client = {
            query: async (sql: string, params?: Array<string | boolean>) => {
                calls.push({ sql, params });
            },
        };
        await ApplyPostgreSQLUserAuditStamp(client, '22222222-3333-4444-5555-666666666666', true);
        await ApplyPostgreSQLUserAuditStamp(client, null, true);

        expect(calls).toEqual([
            { sql: `SELECT set_config('mj.user_id', $1, $2)`, params: ['22222222-3333-4444-5555-666666666666', true] },
            { sql: `SELECT set_config('mj.user_id', $1, $2)`, params: ['', true] },
        ]);
    });
});
