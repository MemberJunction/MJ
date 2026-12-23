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
 * The three conversation queries the chat UI loads a conversation through, run from their shipped
 * metadata SQL in both dialects. A conversation shared with the caller (MJ: Resource Permissions
 * grant to the user or one of their roles, or an inherited folder grant) must be readable, with the
 * same narrowing the server's conversation read rule applies.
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

const UI_ROLE = 'R0000000-0000-0000-0000-0000000000E1';

/** Every base view the three queries read, each readable by the UI role. */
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

const viewer = new UserInfo(undefined, {
    ID: 'A0000000-0000-0000-0000-0000000000E2', Name: 'viewer', Email: 'viewer@example.com', IsActive: true,
    UserRoles: [{ UserID: 'A0000000-0000-0000-0000-0000000000E2', RoleID: UI_ROLE, Role: 'UI' }],
});

const SQL_DIR = join(__dirname, '..', '..', '..', '..', 'metadata', 'queries', 'SQL');

/** A real MJQueryEntityExtended for a shipped query file, Approved, with no role list. */
function shippedQuery(file: string, platform: DatabasePlatform): MJQueryEntityExtended {
    const sql = readFileSync(join(SQL_DIR, platform === 'postgresql' ? `${file}.pg.sql` : `${file}.sql`), 'utf-8');
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    const own: Record<string, unknown> = {
        ID: file, Name: file, SQL: sql, Status: 'Approved', SecurityMode: 'Invoker', Reusable: false, UsesTemplate: true, CacheEnabled: false,
        AuditQueryRuns: false, ExternalDataSourceID: null, CategoryID: null, CategoryPath: '', IsApproved: true,
        CacheValidationSQL: null, QueryPermissions: [], QueryEntities: [], QueryDependencies: [], QueryParameters: [], QueryFields: [],
    };
    for (const [key, value] of Object.entries(own)) {
        Object.defineProperty(q, key, { value, configurable: true });
    }
    Object.defineProperty(q, 'GetPlatformSQL', { value: () => sql, configurable: true });
    return q;
}

const CONVERSATIONS_RESOURCE_TYPE = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const PROJECTS_RESOURCE_TYPE = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
const AGENT_CHANNEL_TYPE = '09E7A069-DB29-4329-BB29-4DF8CB998D94';
const FILES = ['get-conversation-complete', 'get-conversation-artifacts-map', 'get-conversation-artifacts-for-agent'];

/** The rendered SQL with whitespace collapsed and identifier quoting removed, so one assertion fits both dialects. */
function flatten(sql: string): string {
    return sql.replace(/[[\]"]/g, '').replace(/\s+/g, ' ');
}

describe.each<DatabasePlatform>(['sqlserver', 'postgresql'])('shared conversations in the conversation queries on %s', (platform) => {
    let provider: ShippedQueryProvider;
    const now = platform === 'postgresql' ? 'NOW()' : 'GETUTCDATE()';

    beforeEach(() => {
        provider = new ShippedQueryProvider(platform);
        provider.SeedEntities(entities());
        provider.SeedQueries(FILES.map(file => shippedQuery(file, platform)));
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({ Queries: [], QueryDependencies: [] } as unknown as typeof Metadata.Provider);
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({ Queries: [], QuerySQLs: [], Dependencies: [] } as unknown as QueryEngine);
    });
    afterEach(() => vi.restoreAllMocks());

    async function renderFor(file: string): Promise<string> {
        const res = await provider.Run({ QueryID: file, Parameters: { ConversationID: 'C0000000-0000-0000-0000-0000000000E1' } }, viewer);
        expect(res.ErrorMessage ?? '').toBe('');
        expect(res.Success).toBe(true);
        expect(provider.Executed).toHaveLength(1);
        return flatten(provider.Executed[0]);
    }

    for (const file of FILES) {
        it(`${file}: reads a conversation shared with the caller or one of their roles, inside the sharing window`, async () => {
            const sql = await renderFor(file);
            const uid = viewer.ID;
            expect(sql).toContain(`rp_conv.ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE}'`);
            expect(sql).toContain(`rp_conv.Status = 'Approved'`);
            expect(sql).toContain(`(rp_conv.StartSharingAt IS NULL OR rp_conv.StartSharingAt <= ${now})`);
            expect(sql).toContain(`(rp_conv.EndSharingAt IS NULL OR rp_conv.EndSharingAt > ${now})`);
            expect(sql).toContain(`(rp_conv.Type = 'User' AND rp_conv.UserID = '${uid}')`);
            expect(sql).toContain(`ur_conv.UserID = '${uid}' AND ur_conv.RoleID = rp_conv.RoleID`);
        });

        it(`${file}: reads a top-level conversation that inherits access from a public, owned or shared folder`, async () => {
            const sql = await renderFor(file);
            const uid = viewer.ID;
            expect(sql).toContain(`conv.ParentID IS NULL AND conv.ProjectID IS NOT NULL`);
            expect(sql).toContain(`LOWER(conv.AdditionalData) LIKE '%inheritfolderaccess:true%'`);
            expect(sql).toContain(`LOWER(conv.AdditionalData) LIKE '%inheritfolderaccess: true%'`);
            expect(sql).toContain(`p_conv.OwnerUserID IS NULL OR p_conv.OwnerUserID = '${uid}'`);
            expect(sql).toContain(`rp_folder.ResourceTypeID = '${PROJECTS_RESOURCE_TYPE}'`);
            expect(sql).toContain(`(rp_folder.EndSharingAt IS NULL OR rp_folder.EndSharingAt > ${now})`);
            expect(sql).toContain(`ur_folder.UserID = '${uid}' AND ur_folder.RoleID = rp_folder.RoleID`);
        });

        it(`${file}: limits sharing to non-anchored conversations that are not agent channels`, async () => {
            const sql = await renderFor(file);
            expect(sql).toContain(
                `OR ( (conv.AnchorType IS NULL OR conv.LinkedEntityID IS NULL OR conv.LinkedRecordID IS NULL) ` +
                `AND (conv.TypeID IS NULL OR conv.TypeID <> '${AGENT_CHANNEL_TYPE}') AND ( EXISTS (`,
            );
        });
    }
});
