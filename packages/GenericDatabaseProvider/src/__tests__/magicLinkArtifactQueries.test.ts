import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    Metadata,
    RunQueryParams,
    SaveSQLResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJQueryEntityExtended, MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';

/**
 * Magic-link principals (anonymous guests and resource-scoped sessions) must not run the built-in
 * artifact/conversation queries, matched by ID or by name, even when a role list would grant them.
 * Ordinary and system users still can.
 */
class MagicLinkQueryProvider extends GenericDatabaseProviderTestBase {
    override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    public override get Entities(): EntityInfo[] { return []; }

    public queries: MJQueryEntityExtended[] = [];
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find((q) => q.ID === params.QueryID || q.Name === params.QueryName);
    }

    public readonly Executed: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [{ ID: 'row-1' }] as unknown as Array<T>;
    }

    public validate(query: MJQueryEntityExtended, user: UserInfo): void {
        this.ValidateQueryForExecution(query, user);
    }

    public cacheAuthorized(params: RunQueryParams, user: UserInfo): boolean {
        return this.ResolveQueryCacheAuthorization(params, user).authorized;
    }
}

const STAFF_ROLE = 'R0000000-0000-0000-0000-0000000000D1';
const SYSTEM_USER_ID = 'A0000000-0000-0000-0000-0000000000D9';

/** An Approved query whose role list grants STAFF_ROLE, so only the magic-link block can refuse it. */
function makeQuery(id: string, name: string): MJQueryEntityExtended {
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const own: Record<string, unknown> = {
        ID: id, Name: name, SQL: 'SELECT 1 AS ID', Status: 'Approved', Reusable: false, UsesTemplate: false, CacheEnabled: false,
        AuditQueryRuns: false, ExternalDataSourceID: null, CategoryID: null, CategoryPath: '', IsApproved: true, CacheValidationSQL: null,
        QueryPermissions: [{ QueryID: id, Role: `Role-${STAFF_ROLE}` } as unknown as MJQueryPermissionEntity],
        QueryEntities: [], QueryDependencies: [], QueryParameters: [], QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(q, key, { value, configurable: true });
    }
    Object.defineProperty(q, 'GetPlatformSQL', { value: () => 'SELECT 1 AS ID', configurable: true });
    return q;
}

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id, Name: id, Email: `${id}@example.com`, IsActive: true,
        UserRoles: [{ UserID: id, RoleID: STAFF_ROLE, Role: `Role-${STAFF_ROLE}` }],
    });
}

const ordinaryUser = (): UserInfo => makeUser('A0000000-0000-0000-0000-0000000000D1');
const systemUser = (): UserInfo => makeUser(SYSTEM_USER_ID);

function anonymousGuest(): UserInfo {
    const u = makeUser('A0000000-0000-0000-0000-0000000000D2');
    u.IsMagicLinkAnonymous = true;
    return u;
}

function scopedSession(): UserInfo {
    const u = makeUser('A0000000-0000-0000-0000-0000000000D3');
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
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [], GetDefinitionSignature: () => undefined } as unknown as QueryEngine);
        vi.spyOn(WellKnownUserSource.prototype, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER_ID);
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
            expect(() => provider.validate(query, ordinaryUser())).not.toThrow();
            expect(() => provider.validate(query, systemUser())).not.toThrow();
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
        expect(provider.cacheAuthorized({ QueryID: id }, ordinaryUser())).toBe(true);
    });

    it('refuses a restricted query in the cache-checked batch to a magic-link principal without running it', async () => {
        const [id, name] = RESTRICTED_BY_ID[0];
        provider.queries = [makeQuery(id, name)];
        const response = await provider.RunQueriesWithCacheCheck([{ params: { QueryID: id } }], anonymousGuest());
        expect(response.results).toHaveLength(1);
        expect(response.results[0].status).toBe('error');
        expect(provider.Executed).toHaveLength(0);
    });

    it('refuses a restricted query with validation SQL in the cache-checked batch before any SQL runs', async () => {
        const [id, name] = RESTRICTED_BY_ID[1];
        const query = makeQuery(id, name);
        Object.defineProperty(query, 'CacheValidationSQL', { value: 'SELECT MAX(x) AS MaxUpdatedAt, COUNT(*) AS RowCount FROM t', configurable: true });
        provider.queries = [query];
        for (const user of [anonymousGuest(), scopedSession()]) {
            const response = await provider.RunQueriesWithCacheCheck([{ params: { QueryID: id } }], user);
            expect(response.results[0].status).toBe('error');
        }
        expect(provider.Executed).toHaveLength(0);
    });
});
