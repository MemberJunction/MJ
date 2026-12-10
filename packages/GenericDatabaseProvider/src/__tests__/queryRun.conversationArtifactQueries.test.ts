import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    RunQueryResult,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';

/**
 * The built-in conversation and artifact queries, run from their shipped metadata SQL in both
 * dialects: each renders for the calling user, so two users never run the same statement, and
 * an ordinary user who can read the entities involved can run it.
 */
class ShippedQueryProvider extends GenericDatabaseProviderTestBase {
    constructor(private readonly platform: DatabasePlatform) {
        super();
    }
    override get PlatformKey(): DatabasePlatform { return this.platform; }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`; }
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

    private entities: EntityInfo[] = [];
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }

    private queries: MJQueryEntityExtended[] = [];
    public SeedQueries(queries: MJQueryEntityExtended[]): void { this.queries = queries; }
    protected override resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        return this.queries.find(q => q.ID === params.QueryID);
    }

    public readonly Executed: string[] = [];
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.Executed.push(sql);
        return [] as Array<T>;
    }

    public Run(params: RunQueryParams, user: UserInfo): Promise<RunQueryResult> {
        return this.InternalRunQuery(params, user);
    }
}

const UI_ROLE = 'R0000000-0000-0000-0000-0000000000D1';

/** Every base view the shipped queries read, each readable by the UI role. */
const VIEWS: Array<[string, string]> = [
    ['MJ: AI Agent Runs', 'vwAIAgentRuns'],
    ['MJ: Artifact Permissions', 'vwArtifactPermissions'],
    ['MJ: Artifacts', 'vwArtifacts'],
    ['MJ: Artifact Types', 'vwArtifactTypes'],
    ['MJ: Artifact Versions', 'vwArtifactVersions'],
    ['MJ: Collection Artifacts', 'vwCollectionArtifacts'],
    ['MJ: Collection Permissions', 'vwCollectionPermissions'],
    ['MJ: Collections', 'vwCollections'],
    ['MJ: Conversation Detail Artifacts', 'vwConversationDetailArtifacts'],
    ['MJ: Conversation Detail Ratings', 'vwConversationDetailRatings'],
    ['MJ: Conversation Details', 'vwConversationDetails'],
    ['MJ: Conversations', 'vwConversations'],
    ['MJ: Entities', 'vwEntities'],
    ['MJ: Projects', 'vwProjects'],
    ['MJ: Resource Permissions', 'vwResourcePermissions'],
    ['MJ: User Roles', 'vwUserRoles'],
    ['MJ: Users', 'vwUsers'],
];

function entities(): EntityInfo[] {
    return VIEWS.map(([name, view], i) => {
        const id = `E0000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`;
        return new EntityInfo({
            ID: id, Name: name, SchemaName: '__mj', BaseTable: view.slice(2), BaseView: view,
            Permissions: [{ EntityID: id, RoleID: UI_ROLE, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            Fields: [{ ID: `${id}-f`, EntityID: id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        });
    });
}

function user(id: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id, Name: id, Email: `${id}@example.com`, IsActive: true,
        UserRoles: [{ UserID: id, RoleID: UI_ROLE, Role: 'UI' }],
    });
}

const alice = user('A0000000-0000-0000-0000-0000000000D1');
const bob = user('A0000000-0000-0000-0000-0000000000D2');

const SQL_DIR = join(__dirname, '..', '..', '..', '..', 'metadata', 'queries', 'SQL');

/** A real MJQueryEntityExtended for a shipped query file, Approved, with no role list. */
function shippedQuery(file: string, platform: DatabasePlatform): MJQueryEntityExtended {
    const sql = readFileSync(join(SQL_DIR, platform === 'postgresql' ? `${file}.pg.sql` : `${file}.sql`), 'utf-8');
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const own: Record<string, unknown> = {
        ID: file, Name: file, SQL: sql, Status: 'Approved', Reusable: false, UsesTemplate: true, CacheEnabled: false,
        AuditQueryRuns: false, ExternalDataSourceID: null, CategoryID: null, CategoryPath: '', IsApproved: true,
        CacheValidationSQL: null, QueryPermissions: [], QueryEntities: [], QueryDependencies: [], QueryParameters: [], QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(q, key, { value, configurable: true });
    }
    Object.defineProperty(q, 'GetPlatformSQL', { value: () => sql, configurable: true });
    return q;
}

const CONVERSATION = 'C0000000-0000-0000-0000-0000000000D1';
const VERSION = 'B0000000-0000-0000-0000-0000000000D1';

const SHIPPED: Array<[string, Record<string, unknown>]> = [
    ['get-artifact-versions-by-id', { versionIds: [VERSION] }],
    ['get-conversation-artifacts-for-agent', { ConversationID: CONVERSATION }],
    ['get-conversation-artifacts-map', { ConversationID: CONVERSATION }],
    ['get-conversation-complete', { ConversationID: CONVERSATION }],
];

describe.each<DatabasePlatform>(['sqlserver', 'postgresql'])('shipped conversation and artifact queries on %s', (platform) => {
    let provider: ShippedQueryProvider;

    beforeEach(() => {
        provider = new ShippedQueryProvider(platform);
        provider.SeedEntities(entities());
        provider.SeedQueries(SHIPPED.map(([file]) => shippedQuery(file, platform)));
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    for (const [file, parameters] of SHIPPED) {
        it(`${file}: renders for the calling user, so two users run different statements`, async () => {
            const forAlice = await provider.Run({ QueryID: file, Parameters: parameters as Record<string, string> }, alice);
            expect(forAlice.ErrorMessage ?? '').toBe('');
            expect(forAlice.Success).toBe(true);
            const forBob = await provider.Run({ QueryID: file, Parameters: parameters as Record<string, string> }, bob);
            expect(forBob.Success).toBe(true);

            expect(provider.Executed).toHaveLength(2);
            const [aliceSQL, bobSQL] = provider.Executed;
            expect(aliceSQL.toLowerCase()).toContain(alice.ID.toLowerCase());
            expect(aliceSQL.toLowerCase()).not.toContain(bob.ID.toLowerCase());
            expect(bobSQL.toLowerCase()).toContain(bob.ID.toLowerCase());
            expect(aliceSQL).not.toBe(bobSQL);
        });
    }

    it('reads no artifact columns the line does not have', () => {
        for (const [file] of SHIPPED) {
            expect(shippedQuery(file, platform).SQL).not.toMatch(/Delegate(Entity|Record)ID/);
        }
    });
});
