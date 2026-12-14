import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseProviderBase, UserInfo } from '@memberjunction/core';
import { UserCache } from '../UserCache.js';

/**
 * MJ-133: `UserCache.FindUser` reads an uncached user by e-mail through `UQ_User_Email` first
 * (`Email IN ('<trimmed>', '<trimmed lower-case>')`), falling back to `LOWER(Email) = ...` only
 * when that read finds no row.
 */
const A = '11111111-1111-4111-8111-111111111111';
const D = '44444444-4444-4444-8444-444444444444';

interface UserRow {
    ID: string;
    Email: string;
    Name: string;
    Type: string;
    IsActive: boolean;
    __mj_UpdatedAt: Date;
}

interface RoleRow {
    ID: string;
    UserID: string;
    RoleID: string;
    Role: string;
    __mj_UpdatedAt: Date;
}

type Row = Record<string, unknown>;

/** The literal of `<column> = '<literal>'` at the end of a statement, unescaped. */
function literalOf(sql: string): string {
    const m = /= '((?:[^']|'')*)'$/.exec(sql);
    if (!m) {
        throw new Error(`no literal in: ${sql}`);
    }
    return m[1].replace(/''/g, "'");
}

/** All SQL single-quoted string literals inside `... IN ('a', 'b')`, unescaped. */
function inLiteralsOf(where: string): string[] {
    const m = /\bIN\s*\((.+)\)$/.exec(where);
    if (!m) {
        throw new Error(`no IN list in: ${where}`);
    }
    const values: string[] = [];
    const literalPattern = /'((?:[^']|'')*)'/g;
    let match: RegExpExecArray | null;
    while ((match = literalPattern.exec(m[1])) !== null) {
        values.push(match[1].replace(/''/g, "'"));
    }
    if (values.length === 0) {
        throw new Error(`empty IN list in: ${where}`);
    }
    return values;
}

/** `vwUsers` and `vwUserRoles`. `CaseSensitive` controls whether direct `Email` predicates ignore case. */
class FakeDatabase {
    public Users = new Map<string, UserRow>();
    public Roles: RoleRow[] = [];
    public Statements: string[] = [];
    public CaseSensitive = false;
    private clock = Date.UTC(2026, 11, 1);

    private tick(): Date {
        this.clock += 1000;
        return new Date(this.clock);
    }

    public PutUser(id: string, email: string): void {
        this.Users.set(id, { ID: id, Email: email, Name: email, Type: 'User', IsActive: true, __mj_UpdatedAt: this.tick() });
    }

    public Grant(userID: string, role: string): void {
        const n = String(this.Roles.length + 1).padStart(12, '0');
        this.Roles.push({
            ID: `00000000-0000-4000-8000-${n}`,
            UserID: userID,
            RoleID: `00000000-0000-4000-9000-${n}`,
            Role: role,
            __mj_UpdatedAt: this.tick(),
        });
    }

    public Execute(sql: string): Row[] {
        this.Statements.push(sql);
        if (sql.includes('UNION ALL')) {
            const newest = (rows: ReadonlyArray<{ __mj_UpdatedAt: Date }>): Date | null =>
                rows.reduce<Date | null>((m, r) => (m === null || r.__mj_UpdatedAt > m ? r.__mj_UpdatedAt : m), null);
            return [
                { Scope: 'users', RowCount: this.Users.size, MaxUpdatedAt: newest([...this.Users.values()]) },
                { Scope: 'roles', RowCount: this.Roles.length, MaxUpdatedAt: newest(this.Roles) },
            ];
        }
        const [from, where] = sql.split(' WHERE ');
        if (from.endsWith('[vwUserRoles]') || from.endsWith('"vwUserRoles"')) {
            if (where === undefined) {
                return this.Roles.map((r) => ({ ...r }));
            }
            const ids = [...where.matchAll(/'([^']*)'/g)].map((m) => m[1].toLowerCase());
            return this.Roles.filter((r) => ids.includes(r.UserID.toLowerCase())).map((r) => ({ ...r }));
        }
        const users = [...this.Users.values()];
        if (where === undefined) {
            return users.map((u) => ({ ...u }));
        }
        let hit: (u: UserRow) => boolean;
        if (where.startsWith('LOWER([Email]) = ') || where.startsWith('LOWER("Email") = ')) {
            const value = literalOf(sql);
            hit = (u) => u.Email.toLowerCase() === value;
        } else if (where.startsWith('[Email] IN (') || where.startsWith('"Email" IN (')) {
            const candidates = inLiteralsOf(where);
            hit = (u) => candidates.some((c) => (this.CaseSensitive ? u.Email === c : u.Email.toLowerCase() === c.toLowerCase()));
        } else if (where.startsWith('[Email] = ') || where.startsWith('"Email" = ')) {
            const value = literalOf(sql);
            hit = (u) => (this.CaseSensitive ? u.Email === value : u.Email.toLowerCase() === value.toLowerCase());
        } else if (where.startsWith('[ID] = ') || where.startsWith('"ID" = ')) {
            const value = literalOf(sql);
            hit = (u) => u.ID.toLowerCase() === value.toLowerCase();
        } else {
            throw new Error(`unexpected predicate: ${where}`);
        }
        return users.filter(hit).map((u) => ({ ...u }));
    }
}

let db: FakeDatabase;
const cache = UserCache.Instance;

function fakeProvider(dialect: 'mssql' | 'pg' = 'mssql'): DatabaseProviderBase {
    const store = {
        SharedAcrossProcesses: false,
        IsPubSubEnabled: false,
        SetItem: async (): Promise<void> => undefined,
    };
    const provider = {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        LocalStorageProvider: store,
        EntityByName: (): undefined => undefined,
        QuoteIdentifier: (name: string): string => (dialect === 'pg' ? `"${name}"` : `[${name}]`),
        QuoteSchemaAndView: (schema: string, view: string): string =>
            dialect === 'pg' ? `"${schema}"."${view}"` : `[${schema}].[${view}]`,
        ExecuteSQL: async (sql: string): Promise<Row[]> => db.Execute(sql),
    };
    return provider as unknown as DatabaseProviderBase; // test double: only the DatabaseProviderBase members UserCache reads
}

const BY_INDEX = (addresses: string[], dialect: 'mssql' | 'pg' = 'mssql'): string => {
    const view = dialect === 'pg' ? '"__mj"."vwUsers"' : '[__mj].[vwUsers]';
    const col = dialect === 'pg' ? '"Email"' : '[Email]';
    const list = addresses.map((a) => `'${a}'`).join(', ');
    return `SELECT * FROM ${view} WHERE ${col} IN (${list})`;
};
const BY_LOWER = (address: string, dialect: 'mssql' | 'pg' = 'mssql'): string => {
    const view = dialect === 'pg' ? '"__mj"."vwUsers"' : '[__mj].[vwUsers]';
    const col = dialect === 'pg' ? '"Email"' : '[Email]';
    return `SELECT * FROM ${view} WHERE LOWER(${col}) = '${address}'`;
};
const ROLES_OF = (id: string, dialect: 'mssql' | 'pg' = 'mssql'): string => {
    const view = dialect === 'pg' ? '"__mj"."vwUserRoles"' : '[__mj].[vwUserRoles]';
    const col = dialect === 'pg' ? '"UserID"' : '[UserID]';
    return `SELECT * FROM ${view} WHERE ${col} IN ('${id}')`;
};

let originalUsers: UserInfo[] = [];

beforeEach(async () => {
    originalUsers = cache.Users;
    db = new FakeDatabase();
    db.PutUser(A, 'ada@example.org');
    db.Grant(A, 'Member');
    await cache.Refresh(fakeProvider());
    db.Statements = [];
});

afterEach(() => {
    cache.Dispose();
    cache.SetUsers(originalUsers);
});

describe('MJ-133 UserCache.FindUser reads an uncached user through UQ_User_Email', () => {
    it('a user this process has not loaded: one indexed read, then its roles; no LOWER() read', async () => {
        db.PutUser(D, 'late@example.org');
        db.Grant(D, 'Member');

        const user = await cache.FindUser({ Email: 'late@example.org' });

        expect(user?.ID).toBe(D);
        expect(user?.UserRoles.map((r) => r.Role)).toEqual(['Member']);
        expect(db.Statements).toEqual([BY_INDEX(['late@example.org']), ROLES_OF(D)]);
        expect(cache.Users.map((u) => u.ID)).toEqual([A, D]);

        db.Statements = [];
        expect((await cache.FindUser({ Email: 'late@example.org' }))?.ID).toBe(D);
        expect(db.Statements).toEqual([]);
    });

    it('asks for the address trimmed, as given and lower-cased, with quotes doubled', async () => {
        db.PutUser(D, "O'Brien@Example.org");

        const user = await cache.FindUser({ Email: "  O'Brien@Example.org " });

        expect(user?.ID).toBe(D);
        expect(db.Statements[0]).toBe(BY_INDEX(["O''Brien@Example.org", "o''brien@example.org"]));
        expect(db.Statements.some((s) => s.includes('LOWER('))).toBe(false);
    });

    it('an address no user has: the indexed read, then the LOWER() read; no role read; the miss is remembered', async () => {
        expect(await cache.FindUser({ Email: 'nobody@example.org' })).toBeUndefined();
        expect(db.Statements).toEqual([BY_INDEX(['nobody@example.org']), BY_LOWER('nobody@example.org')]);

        db.Statements = [];
        expect(await cache.FindUser({ Email: 'nobody@example.org' })).toBeUndefined();
        expect(db.Statements).toEqual([]);
    });

    it('a column that compares with regard to case (PostgreSQL): the indexed read misses, the LOWER() read finds the user', async () => {
        db.Users.clear();
        db.Roles = [];
        await cache.Refresh(fakeProvider('pg'));
        db.Statements = [];
        db.CaseSensitive = true;
        db.PutUser(D, 'Ada@Example.org');
        db.Grant(D, 'Member');

        const user = await cache.FindUser({ Email: 'ADA@example.org' });

        expect(user?.ID).toBe(D);
        expect(user?.UserRoles.map((r) => r.Role)).toEqual(['Member']);
        expect(db.Statements).toEqual([
            BY_INDEX(['ADA@example.org', 'ada@example.org'], 'pg'),
            BY_LOWER('ada@example.org', 'pg'),
            ROLES_OF(D, 'pg'),
        ]);
    });

    it('a lookup by ID is one read by ID', async () => {
        db.PutUser(D, 'late@example.org');

        const user = await cache.FindUser({ ID: D, Email: 'late@example.org' });

        expect(user?.ID).toBe(D);
        expect(db.Statements).toEqual([`SELECT * FROM [__mj].[vwUsers] WHERE [ID] = '${D}'`, ROLES_OF(D)]);
    });

    it('a cached user is answered from the cache, case ignored: no statement', async () => {
        expect((await cache.FindUser({ Email: 'ADA@example.org' }))?.ID).toBe(A);
        expect(db.Statements).toEqual([]);
    });

    it('a lookup without an e-mail or an ID asks nothing', async () => {
        expect(await cache.FindUser({ Email: '   ' })).toBeUndefined();
        expect(await cache.FindUser({})).toBeUndefined();
        expect(db.Statements).toEqual([]);
    });

    it('FindUser\'s doc comment no longer claims "one indexed row read"', () => {
        const sourcePath = resolve(dirname(fileURLToPath(import.meta.url)), '../UserCache.ts');
        const source = readFileSync(sourcePath, 'utf8');
        const match = /\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*public async FindUser/.exec(source);
        expect(match).not.toBeNull();
        expect(match![0]).not.toContain('one indexed row read');
    });
});
