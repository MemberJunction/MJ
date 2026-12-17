import { describe, it, expect, vi } from 'vitest';
import {
    BuildRLSSessionStamp,
    EMPTY_RLS_SESSION_STAMP,
    RLS_SESSION_KEYS,
    UserInfo,
} from '@memberjunction/core';
import {
    ApplyPostgreSQLSessionStamp,
    BeginAndApplyPostgreSQLSessionStamp,
    BuildFoldedPostgreSQLBeginAndStampSQL,
    BuildPostgreSQLSessionStampQuery,
    IsPostgreSQLNonTransactionalDDL,
    type PGRLSStampableClient,
} from '../rlsSessionStamping.js';

function makeUser(overrides: Partial<{
    ID: string;
    Email: string;
    UserRoles: Array<{ RoleID: string; Role: string }>;
    MagicLinkScope: { ResourceID: string; ResourceType: string };
    APIKeyActingContext: {
        ActingOrganizationID?: string | null;
        ActingPersonID?: string | null;
        ActingScopeID?: string | null;
    };
}> = {}): UserInfo {
    const user = new UserInfo(undefined, {
        ID: overrides.ID ?? '11111111-2222-3333-4444-555555555555',
        Email: overrides.Email ?? 'Alice@Example.com',
        Name: 'Alice',
        UserRoles: overrides.UserRoles ?? [
            { RoleID: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', Role: 'UI' },
        ],
    });
    if (overrides.MagicLinkScope) {
        user.MagicLinkScope = overrides.MagicLinkScope as UserInfo['MagicLinkScope'];
    }
    if (overrides.APIKeyActingContext) {
        user.APIKeyActingContext = overrides.APIKeyActingContext as UserInfo['APIKeyActingContext'];
    }
    return user;
}

describe('IsPostgreSQLNonTransactionalDDL', () => {
    it('detects PostgreSQL statements forbidden inside a transaction block', () => {
        const nonTx = [
            'VACUUM ANALYZE __mj."User"',
            '-- comment\n/* nested /* block */ */ CREATE INDEX CONCURRENTLY idx_foo ON __mj."User" ("Email")',
            'CREATE UNIQUE INDEX CONCURRENTLY idx_bar ON __mj."User" ("ID")',
            'DROP INDEX CONCURRENTLY idx_bar',
            'REINDEX TABLE CONCURRENTLY __mj."User"',
            'CREATE DATABASE test_db',
            'DROP DATABASE test_db',
            'ALTER SYSTEM SET work_mem = \'64MB\'',
            'DISCARD ALL',
        ];
        for (const stmt of nonTx) {
            expect(IsPostgreSQLNonTransactionalDDL(stmt), stmt).toBe(true);
        }
    });

    it('returns false for ordinary transactional SQL and DDL', () => {
        const txSafe = [
            'SELECT * FROM __mj."vwUsers"',
            'CREATE INDEX idx_normal ON __mj."User" ("Email")',
            'INSERT INTO __mj."User" ("ID") VALUES ($1)',
            'CREATE TABLE __mj."Tmp" ("ID" UUID)',
        ];
        for (const stmt of txSafe) {
            expect(IsPostgreSQLNonTransactionalDDL(stmt), stmt).toBe(false);
        }
    });
});

describe('BuildPostgreSQLSessionStampQuery', () => {
    it('builds a single-statement 11-key set_config query defaulting isLocal to true', () => {
        const stamp = BuildRLSSessionStamp(
            makeUser({
                MagicLinkScope: { ResourceID: 'conv-7', ResourceType: 'Conversation' },
                APIKeyActingContext: {
                    ActingOrganizationID: 'org-1',
                    ActingPersonID: 'person-2',
                    ActingScopeID: 'scope-3',
                },
            })
        );

        const built = BuildPostgreSQLSessionStampQuery(stamp);
        for (const key of Object.values(RLS_SESSION_KEYS)) {
            expect(built.SQL).toContain(`set_config('${key}'`);
        }
        expect(built.Params).toEqual([
            '11111111-2222-3333-4444-555555555555',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'alice@example.com',
            'conv-7',
            'Conversation',
            'org-1',
            'person-2',
            'scope-3',
            '',
            '',
            '0',
            true,
        ]);

        const anonUser = makeUser({ MagicLinkScope: { ResourceID: 'conv-7', ResourceType: 'Conversation' } });
        anonUser.IsMagicLinkAnonymous = true;
        expect(BuildPostgreSQLSessionStampQuery(BuildRLSSessionStamp(anonUser)).Params[10]).toBe('1');
    });

    it('maps absent fields and EMPTY_RLS_SESSION_STAMP to empty strings so PG resets prior GUC values cleanly', () => {
        const built = BuildPostgreSQLSessionStampQuery(EMPTY_RLS_SESSION_STAMP);
        expect(built.Params).toEqual(['', '', '', '', '', '', '', '', '', '', '', true]);
    });

    it('honors explicit isLocal = false when requested', () => {
        const built = BuildPostgreSQLSessionStampQuery(EMPTY_RLS_SESSION_STAMP, false);
        expect(built.Params[11]).toBe(false);
    });
});

describe('ApplyPostgreSQLSessionStamp & BeginAndApplyPostgreSQLSessionStamp', () => {
    it('executes exactly one parameterized query on ApplyPostgreSQLSessionStamp', async () => {
        const queryMock = vi.fn().mockResolvedValue({ rows: [{}] });
        const client: PGRLSStampableClient = { query: queryMock };
        const stamp = BuildRLSSessionStamp(makeUser());

        await ApplyPostgreSQLSessionStamp(client, stamp, true);

        expect(queryMock).toHaveBeenCalledTimes(1);
        const [sqlText, params] = queryMock.mock.calls[0];
        expect(sqlText).toContain("set_config('mj.user_id', $1, $12)");
        expect(params).toEqual([
            '11111111-2222-3333-4444-555555555555',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'alice@example.com',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '0',
            true,
        ]);
    });

    it('folds BEGIN + optional timeout + all 11 set_config calls into ONE round-trip when escapeLiteral is available', async () => {
        const queryMock = vi.fn().mockResolvedValue({ rows: [{}] });
        const escapeLiteral = (s: string) => `'${s.replace(/'/g, "''")}'`;
        const client: PGRLSStampableClient = { query: queryMock, escapeLiteral };
        const stamp = BuildRLSSessionStamp(makeUser({ Email: "o'brien@example.com" }));

        const folded = BuildFoldedPostgreSQLBeginAndStampSQL(stamp, escapeLiteral, { ReadOnly: true, TimeoutMs: 5000 });
        expect(folded).toContain('BEGIN READ ONLY;');
        expect(folded).toContain('SET LOCAL statement_timeout = 5000;');
        expect(folded).toContain("set_config('mj.user_email', 'o''brien@example.com', true)");

        await BeginAndApplyPostgreSQLSessionStamp(client, stamp, { ReadOnly: false, TimeoutMs: 2500 });
        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(queryMock.mock.calls[0][0]).toContain('BEGIN; SET LOCAL statement_timeout = 2500; SELECT set_config(');
    });

    it('falls back to separate BEGIN + parameterized set_config when client lacks escapeLiteral and guards non-finite TimeoutMs', async () => {
        const queryMock = vi.fn().mockResolvedValue({ rows: [{}] });
        const client: PGRLSStampableClient = { query: queryMock };

        await BeginAndApplyPostgreSQLSessionStamp(client, EMPTY_RLS_SESSION_STAMP, { ReadOnly: true, TimeoutMs: 1000 });
        expect(queryMock).toHaveBeenCalledTimes(3);
        expect(queryMock.mock.calls[0][0]).toBe('BEGIN READ ONLY');
        expect(queryMock.mock.calls[1][0]).toBe('SET LOCAL statement_timeout = 1000');
        expect(queryMock.mock.calls[2][0]).toContain("set_config('mj.user_id', $1, $12)");

        queryMock.mockClear();
        await BeginAndApplyPostgreSQLSessionStamp(client, EMPTY_RLS_SESSION_STAMP, { ReadOnly: false, TimeoutMs: Number.NaN });
        expect(queryMock).toHaveBeenCalledTimes(2);
        expect(queryMock.mock.calls[0][0]).toBe('BEGIN');
        expect(queryMock.mock.calls[1][0]).toContain("set_config('mj.user_id', $1, $12)");
    });

    it('rejects NUL bytes in folded BEGIN + set_config values', () => {
        const escapeLiteral = (s: string) => `'${s.replace(/'/g, "''")}'`;
        const stamp = BuildRLSSessionStamp(makeUser({ Email: 'bad\0user@example.com' }));
        expect(() => BuildFoldedPostgreSQLBeginAndStampSQL(stamp, escapeLiteral)).toThrow(/NUL bytes/i);
    });
});
