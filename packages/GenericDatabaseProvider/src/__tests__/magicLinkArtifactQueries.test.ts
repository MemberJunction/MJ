import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import { DeleteSQLResult, RunQueryParams, SaveSQLResult, UserInfo } from '@memberjunction/core';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';

/**
 * Magic-link principals (anonymous guests and resource-scoped sessions) must not run the built-in
 * artifact/conversation queries, matched by ID or by name. Ordinary and system users still can.
 */
class MagicLinkQueryProvider extends GenericDatabaseProviderTestBase {
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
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

    override async ExecuteSQL<T>(): Promise<Array<T>> {
        return [];
    }

    public queries: MJQueryEntityExtended[] = [];
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find((q) => q.ID === params.QueryID || q.Name === params.QueryName);
    }

    public validate(query: MJQueryEntityExtended, user: UserInfo): void {
        this.ValidateQueryForExecution(query, user);
    }

    public cacheAuthorized(params: RunQueryParams, user: UserInfo): boolean {
        return this.ResolveQueryCacheAuthorization(params, user).authorized;
    }
}

function makeQuery(id: string, name: string): MJQueryEntityExtended {
    return {
        ID: id,
        Name: name,
        SQL: 'SELECT 1',
        GetPlatformSQL: () => 'SELECT 1',
        Status: 'Approved',
        CategoryPath: '',
        CacheValidationSQL: null,
        QueryParameters: [],
        UserCanRun: vi.fn().mockReturnValue({ canRun: true, deniedEntities: [] }),
    } as unknown as MJQueryEntityExtended;
}

function makeUser(email: string, type = 'User'): UserInfo {
    const u = new UserInfo();
    u.ID = 'D1F1A0C4-0000-4000-8000-000000000001';
    u.Email = email;
    u.Type = type;
    return u;
}

function anonymousGuest(): UserInfo {
    const u = makeUser('guest@example.com');
    u.IsMagicLinkAnonymous = true;
    return u;
}

function scopedSession(): UserInfo {
    const u = makeUser('scoped@example.com');
    u.MagicLinkScope = { ResourceID: 'A0000000-0000-4000-8000-000000000009' };
    return u;
}

// IDs as they appear in metadata (upper case) to prove the match is case-insensitive.
const RESTRICTED_BY_ID: Array<[string, string]> = [
    ['34D2D4D2-C727-4366-996F-3AAF87FC103E', 'GetArtifactVersionsByID'],
    ['8F84DFB4-C38E-4B8D-80E7-9CCF30039E77', 'GetConversationComplete'],
    ['EE272535-9D1D-4E4B-8613-1332CB564501', 'GetConversationArtifactsMap'],
    ['A1B2C3D4-E5F6-4789-ABCD-123456789ABC', 'GetConversationArtifactsForAgent'],
];

const OTHER_ID = 'B0000000-0000-4000-8000-000000000001';

describe('magic-link principals and the built-in artifact queries', () => {
    let provider: MagicLinkQueryProvider;

    beforeEach(() => {
        provider = new MagicLinkQueryProvider();
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [] } as unknown as QueryEngine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    for (const [id, name] of RESTRICTED_BY_ID) {
        it(`refuses ${name} by ID to an anonymous guest and a scoped session`, () => {
            const query = makeQuery(id, 'Renamed Copy');
            expect(() => provider.validate(query, anonymousGuest())).toThrow();
            expect(() => provider.validate(query, scopedSession())).toThrow();
        });

        it(`refuses ${name} by name (any case, padded) to an anonymous guest and a scoped session`, () => {
            const query = makeQuery(OTHER_ID, `  ${name.toUpperCase()} `);
            expect(() => provider.validate(query, anonymousGuest())).toThrow();
            expect(() => provider.validate(query, scopedSession())).toThrow();
        });

        it(`still lets an ordinary user and a system user run ${name}`, () => {
            const query = makeQuery(id, name);
            expect(() => provider.validate(query, makeUser('user@example.com'))).not.toThrow();
            expect(() => provider.validate(query, makeUser('not.set@nowhere.com', 'Owner'))).not.toThrow();
        });
    }

    it('lets a magic-link principal run an unrelated query', () => {
        const query = makeQuery(OTHER_ID, 'Some Dashboard Query');
        expect(() => provider.validate(query, anonymousGuest())).not.toThrow();
        expect(() => provider.validate(query, scopedSession())).not.toThrow();
    });

    it('denies cache serving of a restricted query to a magic-link principal only', () => {
        const [id, name] = RESTRICTED_BY_ID[1];
        provider.queries = [makeQuery(id, name)];
        expect(provider.cacheAuthorized({ QueryID: id }, anonymousGuest())).toBe(false);
        expect(provider.cacheAuthorized({ QueryName: name }, scopedSession())).toBe(false);
        expect(provider.cacheAuthorized({ QueryID: id }, makeUser('user@example.com'))).toBe(true);
    });

    it('refuses a restricted query in the cache-checked batch to a magic-link principal', async () => {
        const [id, name] = RESTRICTED_BY_ID[0];
        provider.queries = [makeQuery(id, name)];
        const response = await provider.RunQueriesWithCacheCheck([{ params: { QueryID: id } }], anonymousGuest());
        expect(response.results).toHaveLength(1);
        expect(response.results[0].status).toBe('error');
        expect(response.results[0].errorMessage).toMatch(/permission/i);
    });
});
