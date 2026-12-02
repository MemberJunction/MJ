import { describe, it, expect } from 'vitest';
import {
    AttachServerSecurityPredicate,
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    GetServerSecurityPredicates,
    RunViewParams,
    SaveSQLResult,
    UserInfo,
} from '@memberjunction/core';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';

class ServerSecurityPredicateTestProvider extends GenericDatabaseProviderTestBase {
    public readonly ExecutedSQL: string[] = [];
    private entities: EntityInfo[] = [];

    constructor(private readonly platform: DatabasePlatform = 'postgresql') {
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
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `LIMIT ${maxRows} OFFSET ${startRow}`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    public SeedEntities(entities: EntityInfo[]): void { this.entities = entities; }
    public override get Entities(): EntityInfo[] { return this.entities; }
    override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        return [{ TotalRowCount: 0 }] as unknown as Array<T>;
    }
}

describe('RunView server-authored security predicate channel (Finding 427)', () => {
    const ROLE_UI = 'R0000000-0000-0000-0000-000000000427';
    const user = new UserInfo(undefined, {
        ID: 'U0000000-0000-0000-0000-000000000427',
        Name: 'Grantee',
        Email: 'grantee@example.com',
        Type: 'User',
        UserRoles: [{ UserID: 'U0000000-0000-0000-0000-000000000427', RoleID: ROLE_UI, Role: 'UI' }],
    });

    function makeProvider(): ServerSecurityPredicateTestProvider {
        const provider = new ServerSecurityPredicateTestProvider('postgresql');
        provider.SeedEntities([
            new EntityInfo({
                ID: 'E0000000-0000-0000-0000-000000000427',
                Name: 'MJ: Artifact Versions',
                SchemaName: '__mj',
                BaseTable: 'ArtifactVersion',
                BaseView: 'vwArtifactVersions',
                Permissions: [{ EntityID: 'E0000000-0000-0000-0000-000000000427', RoleID: ROLE_UI, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
                Fields: [
                    { ID: 'f-1', EntityID: 'E0000000-0000-0000-0000-000000000427', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                    { ID: 'f-2', EntityID: 'E0000000-0000-0000-0000-000000000427', Sequence: 2, Name: 'ArtifactID', Type: 'uniqueidentifier', IsPrimaryKey: false },
                    { ID: 'f-3', EntityID: 'E0000000-0000-0000-0000-000000000427', Sequence: 3, Name: 'Content', Type: 'text', IsPrimaryKey: false },
                ],
            }),
        ]);
        return provider;
    }

    it('ANDs a PostgreSQL WITH RECURSIVE server security predicate in InternalRunView count_only without weakening ExtraFilter validation', async () => {
        const provider = makeProvider();
        const recursivePredicate =
            `EXISTS (WITH RECURSIVE "_sa_walk"("ID", "_depth") AS (` +
            `SELECT "_a0"."ID", 0 FROM __mj."vwArtifacts" "_a0" WHERE "_a0"."ID" = "vwArtifactVersions"."ArtifactID" ` +
            `UNION ALL ` +
            `SELECT "_ap"."ID", "_w"."_depth" + 1 FROM "_sa_walk" "_w" INNER JOIN __mj."vwArtifacts" "_ap" ON "_ap"."ID" = "_w"."ID" WHERE "_w"."_depth" < 8` +
            `) SELECT 1 FROM "_sa_walk")`;

        const baseParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: "Content LIKE '%DSLC14_PROBE%'",
            ResultType: 'count_only',
        };
        const secured = AttachServerSecurityPredicate(baseParams, recursivePredicate);
        // Shallow clone preserves Symbol predicates while JSON round-trip cannot forge them
        expect(GetServerSecurityPredicates({ ...secured })).toEqual([recursivePredicate]);
        expect(GetServerSecurityPredicates(JSON.parse(JSON.stringify(secured)) as RunViewParams)).toEqual([]);

        const res = await provider.InternalRunView(secured, user);
        expect(res.Success).toBe(true);
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0]).toContain('WITH RECURSIVE');
        expect(provider.ExecutedSQL[0]).toContain("LIKE '%DSLC14_PROBE%'");
        expect(provider.ExecutedSQL[0]).toContain('"__mj"."vwArtifactVersions"');
    });

    it('still refuses caller-supplied WITH RECURSIVE / UNION ALL in params.ExtraFilter', async () => {
        const provider = makeProvider();
        const res = await provider.InternalRunView(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: 'EXISTS (WITH RECURSIVE x AS (SELECT 1 UNION ALL SELECT 2) SELECT 1 FROM x)',
                ResultType: 'count_only',
            },
            user,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('forbidden keywords');
        expect(provider.ExecutedSQL).toHaveLength(0);
    });
});
