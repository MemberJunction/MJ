/**
 * Med #7 regression tests: `excludeSchemas` `%`-wildcard patterns (e.g. `app_%`) must be
 * honored consistently across:
 *   1. `runCodeGen.ts` entity filtering for GraphQL, TypeScript subclasses, and Angular forms
 *   2. `runCodeGen.ts` remote-operation filtering
 *   3. `angular-codegen.ts` related-entity and organic-key tab filtering (preserving core `__mj`)
 *   4. `angular-codegen.ts` `outOfScopeEntities()` orphan-directory protection (consistent with #1)
 *   5. SQL Server metadata-heal stored procedure calls (`STRING_SPLIT` exact match) via wildcard
 *      expansion against discovered database schemas, while PostgreSQL passes wildcards natively.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({
    config: {
        mjCoreSchema: '__mj',
        dbPlatform: 'sqlserver' as 'sqlserver' | 'postgresql',
        excludeSchemas: [] as string[],
        includeSchemas: [] as string[],
        baseViewExcludedFields: [] as string[],
        entityPackageName: 'mj_generatedentities',
        schemaOutput: [] as unknown[],
        fileEmit: { dirtySchemaOnly: false, perSchema: true, writeIfChanged: true, parallel: true },
        verboseOutput: false,
        logging: { log: false, console: false },
    },
    outputDirs: new Map<string, string>(),
    remoteOps: [] as Array<{ ID: string; OperationKey: string; SchemaName?: string }>,
    metadataEntities: [] as unknown[],
    loggedSQL: [] as string[],
}));

vi.mock('@memberjunction/server-bootstrap-lite/mj-class-registrations', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));
vi.mock('mssql', () => ({}));
vi.mock('../Config/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Config/config')>();
    return {
        ...actual,
        configInfo: state.config,
        mjCoreSchema: '__mj',
        MjCoreSchema: () => state.config.mjCoreSchema,
        DbPlatform: () => state.config.dbPlatform,
        OutputDir: (type: string) => state.outputDirs.get(type) ?? null,
        GetExternalEntitySchemas: () => [],
        GetSettingValue: <T>(_name: string, defaultValue?: T) => defaultValue,
    };
});
vi.mock('../Misc/codegen-reporter', () => {
    const reporter = {
        startRun: () => undefined,
        mark: () => undefined,
        note: () => undefined,
        counter: () => undefined,
        phase: async <T>(_name: string, fn: () => Promise<T>) => fn(),
        endRun: async () => ({ filePath: null, report: null }),
    };
    return { CodeGenReporter: { Instance: reporter } };
});
vi.mock('../Misc/sql_logging', () => ({
    SQLLogging: class {
        static initSQLLogging(): void {}
        static InitSQLLogging(): void {}
        static finishSQLLogging(): void {}
        static FinishSQLLogging(): void {}
        static async LogSQLAndExecute(_pool: unknown, sql: string): Promise<Record<string, unknown>[]> {
            state.loggedSQL.push(sql);
            return [];
        }
        static async logSQLAndExecute(_pool: unknown, sql: string): Promise<Record<string, unknown>[]> {
            state.loggedSQL.push(sql);
            return [];
        }
    },
}));

import { EntityInfo, IMetadataProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { MJGlobal } from '@memberjunction/global';
import { RunCodeGenBase } from '../runCodeGen';
import { AngularClientGeneratorBase, AngularFormSectionInfo, IsSchemaExcludedFromGeneratedForms } from '../Angular/angular-codegen';
import { RelatedEntityDisplayComponentGeneratorBase } from '../Angular/related-entity-components';
import { GraphQLServerGeneratorBase } from '../Misc/graphql_server_codegen';
import { EntitySubClassGeneratorBase } from '../Misc/entity_subclasses_codegen';
import { RemoteOperationGeneratorBase } from '../Misc/remote_operations_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import type { EntityFieldSnapshotRow } from '../Database/entity-field-change-tracking';
import { ResetAuthoredExcludeSnapshot, SnapshotAuthoredExcludeSchemas } from '../Database/heal-schema-params';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';

function makeEntity(
    id: string,
    name: string,
    schema: string,
    extra: Record<string, unknown> = {},
): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        ClassName: name.replace(/[^A-Za-z0-9_]/g, ''),
        SchemaName: schema,
        BaseTable: name.replace(/[^A-Za-z0-9_]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9_]/g, '')}`,
        IncludeInAPI: true,
        VirtualEntity: false,
        EntityFields: [
            { ID: `${id}-pk`, Name: 'ID', Type: 'uniqueidentifier', Sequence: 1, IsPrimaryKey: true, IsVirtual: false, AllowsNull: false },
        ],
        ...extra,
    });
}

class TestableRunCodeGen extends RunCodeGenBase {
    public RunFileGen(conn: CodeGenConnection, user: UserInfo, md: Metadata): Promise<boolean> {
        return this.runFileGenerationPhase(conn, user, md, true);
    }
}

class TestableAngularGen extends AngularClientGeneratorBase {
    public RunRelatedTabs(entity: EntityInfo, user: UserInfo): Promise<AngularFormSectionInfo[]> {
        return this.generateRelatedEntityTabs(entity, 0, user);
    }

    public RunOrganicTabs(entity: EntityInfo): AngularFormSectionInfo[] {
        return this.generateOrganicKeyTabs(entity, 0);
    }

    public RunCleanup(entityPath: string, entities: EntityInfo[]): void {
        this.cleanupOrphanedEntityDirectories(entityPath, entities);
    }
}

class TestableHealMetadata extends ManageMetadataBase {
    public QueriedSQL: string[] = [];
    private readonly testProvider: CodeGenDatabaseProvider;

    constructor(provider: CodeGenDatabaseProvider) {
        super();
        this.testProvider = provider;
    }

    protected override get dbProvider(): CodeGenDatabaseProvider {
        return this.testProvider;
    }

    protected override async runQuery(pool: CodeGenConnection, sql: string): Promise<CodeGenQueryResult> {
        this.QueriedSQL.push(sql);
        return pool.query(sql);
    }

    protected override async snapshotEntityFields(): Promise<Map<string, EntityFieldSnapshotRow>> {
        return new Map<string, EntityFieldSnapshotRow>();
    }

    public CallUpdateExistingEntities(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
        return this.updateExistingEntitiesFromSchema(pool, excludeSchemas);
    }

    public CallUpdateExistingEntityFields(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
        return this.updateExistingEntityFieldsFromSchema(pool, excludeSchemas);
    }

    public CallSetDefaultColumnWidth(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
        return this.setDefaultColumnWidthWhereNeeded(pool, excludeSchemas);
    }

    public CallUpdateSchemaInfo(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
        return this.updateSchemaInfoFromDatabase(pool, excludeSchemas);
    }

    public CallDeleteUnneededEntityFields(pool: CodeGenConnection, excludeSchemas: string[]): Promise<{ success: boolean; prunedEntityNames: string[] }> {
        return this.deleteUnneededEntityFields(pool, excludeSchemas);
    }
}

const tempDirs: string[] = [];
function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-exclude-wildcard-'));
    tempDirs.push(dir);
    return dir;
}

describe('Med #7: excludeSchemas wildcard parity across file generation, Angular, and SQL Server heal SPs', () => {
    let previousGlobalProvider: IMetadataProvider;

    beforeEach(() => {
        state.config.dbPlatform = 'sqlserver';
        state.config.excludeSchemas = [];
        state.config.includeSchemas = [];
        state.outputDirs.clear();
        state.remoteOps = [];
        state.metadataEntities = [];
        state.loggedSQL = [];
        ResetAuthoredExcludeSnapshot();
        previousGlobalProvider = Metadata.Provider; // global-provider-ok: unit test swaps process-global provider
    });

    afterEach(() => {
        vi.restoreAllMocks();
        Metadata.Provider = previousGlobalProvider; // global-provider-ok: restores provider
        ResetAuthoredExcludeSnapshot();
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('runCodeGen.ts (:872 and :1127) honors % wildcards for GraphQL, TypeScript subclasses, Angular, and Remote Operations', async () => {
        state.config.excludeSchemas = ['app_%'];
        state.outputDirs.set('GraphQLServer', '/tmp/graphql');
        state.outputDirs.set('EntitySubClasses', '/tmp/entities');
        state.outputDirs.set('Angular', '/tmp/angular');
        state.outputDirs.set('RemoteOperations', '/tmp/remote-ops');

        const legacyEntity = makeEntity('e-legacy', 'LegacyOrders', 'app_legacy');
        const nonWildcardUnderscore = makeEntity('e-appx', 'AppXOrders', 'appXlegacy');
        const salesEntity = makeEntity('e-sales', 'SalesOrders', 'sales');
        const entities = [legacyEntity, nonWildcardUnderscore, salesEntity];
        Metadata.Provider = {
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID === id),
            EntityByName: (name: string) => entities.find((e) => e.Name === name),
        } as unknown as IMetadataProvider; // global-provider-ok: unit test provider

        const fakeMd = { Entities: entities } as unknown as Metadata;
        const fakeConn = { query: vi.fn(async () => ({ recordset: [] })) } as unknown as CodeGenConnection;
        const fakeUser = { ID: 'u-1', Email: 'test@mj.local' } as unknown as UserInfo;

        const graphqlSeen: string[] = [];
        const tsSeen: string[] = [];
        const angularSeen: string[] = [];
        const remoteOpsSeen: string[] = [];

        const origCreateInstance = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(<T>(baseClass: unknown, key?: string | null, ...params: unknown[]): T | null => {
            if (baseClass === GraphQLServerGeneratorBase) {
                return {
                    generateGraphQLServerCode: (group: EntityInfo[]) => {
                        graphqlSeen.push(...group.map((e) => e.Name));
                        return true;
                    },
                } as unknown as T;
            }
            if (baseClass === EntitySubClassGeneratorBase) {
                return {
                    generateAllEntitySubClasses: async (_conn: CodeGenConnection, group: EntityInfo[]) => {
                        tsSeen.push(...group.map((e) => e.Name));
                        return true;
                    },
                } as unknown as T;
            }
            if (baseClass === AngularClientGeneratorBase) {
                return {
                    generateAngularCode: async (group: EntityInfo[]) => {
                        angularSeen.push(...group.map((e) => e.Name));
                        return true;
                    },
                } as unknown as T;
            }
            if (baseClass === RemoteOperationGeneratorBase) {
                return {
                    generateRemoteOperations: async (ops: Array<{ OperationKey: string }>) => {
                        remoteOpsSeen.push(...ops.map((o) => o.OperationKey));
                        return true;
                    },
                } as unknown as T;
            }
            return origCreateInstance<T>(baseClass as never, key, ...params);
        });

        vi.spyOn(ActionEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                { ID: 'op-1', OperationKey: 'LegacyOrders.Archive', SchemaName: 'app_legacy' },
                { ID: 'op-2', OperationKey: 'AppXOrders.Archive', SchemaName: 'appXlegacy' },
                { ID: 'op-3', OperationKey: 'SalesOrders.Sync', SchemaName: 'sales' },
            ],
        } as never);

        const ok = await new TestableRunCodeGen().RunFileGen(fakeConn, fakeUser, fakeMd);

        expect(ok).toBe(true);
        // app_legacy matches app_% so it must be excluded from all four file generators;
        // appXlegacy must NOT match app_% because `_` is literal, not a single-char wildcard.
        expect(graphqlSeen.sort()).toEqual(['AppXOrders', 'SalesOrders']);
        expect(tsSeen.sort()).toEqual(['AppXOrders', 'SalesOrders']);
        expect(angularSeen.sort()).toEqual(['AppXOrders', 'SalesOrders']);
        expect(remoteOpsSeen.sort()).toEqual(['AppXOrders.Archive', 'SalesOrders.Sync']);
    });

    it('angular-codegen.ts (:42) excludes wildcard-matched schemas from related-entity and organic-key tabs while preserving core __mj tabs', async () => {
        state.config.excludeSchemas = ['__mj', 'app_%'];

        const coreTarget = makeEntity('e-core', 'MJ: Users', '__mj');
        const legacyTarget = makeEntity('e-legacy', 'Legacy Items', 'app_legacy');
        const salesTarget = makeEntity('e-sales', 'Sales Items', 'sales');
        const appXTarget = makeEntity('e-appx', 'AppX Items', 'appXlegacy');

        const hostEntity = makeEntity('e-host', 'Sales Orders', 'sales', {
            EntityRelationships: [
                { ID: 'r-1', RelatedEntityID: coreTarget.ID, RelatedEntity: coreTarget.Name, RelatedEntityJoinField: 'OrderID', DisplayInForm: true, DisplayLocation: 'After Field Tabs' },
                { ID: 'r-2', RelatedEntityID: legacyTarget.ID, RelatedEntity: legacyTarget.Name, RelatedEntityJoinField: 'OrderID', DisplayInForm: true, DisplayLocation: 'After Field Tabs' },
                { ID: 'r-3', RelatedEntityID: salesTarget.ID, RelatedEntity: salesTarget.Name, RelatedEntityJoinField: 'OrderID', DisplayInForm: true, DisplayLocation: 'After Field Tabs' },
                { ID: 'r-4', RelatedEntityID: appXTarget.ID, RelatedEntity: appXTarget.Name, RelatedEntityJoinField: 'OrderID', DisplayInForm: true, DisplayLocation: 'After Field Tabs' },
            ],
            EntityOrganicKeys: [
                {
                    ID: 'ok-1',
                    Name: 'EmailMatch',
                    EntityOrganicKeyRelatedEntities: [
                        { ID: 'okr-1', RelatedEntityID: coreTarget.ID, RelatedEntity: coreTarget.Name, DisplayName: 'Core Users' },
                        { ID: 'okr-2', RelatedEntityID: legacyTarget.ID, RelatedEntity: legacyTarget.Name, DisplayName: 'Legacy Items' },
                        { ID: 'okr-3', RelatedEntityID: salesTarget.ID, RelatedEntity: salesTarget.Name, DisplayName: 'Sales Items' },
                    ],
                },
            ],
        });

        const allEntities = [hostEntity, coreTarget, legacyTarget, salesTarget, appXTarget];
        Metadata.Provider = {
            Entities: allEntities,
            EntityByID: (id: string) => allEntities.find((e) => e.ID === id),
        } as unknown as IMetadataProvider; // global-provider-ok: unit test provider

        vi.spyOn(RelatedEntityDisplayComponentGeneratorBase, 'GetComponent').mockResolvedValue({
            Generate: async () => ({ TemplateOutput: '<grid />', ComponentImports: [], ModuleImports: [] }),
        } as never);

        const gen = new TestableAngularGen();
        const user = { ID: 'u-1', Email: 'test@mj.local' } as unknown as UserInfo;

        const relatedTabs = await gen.RunRelatedTabs(hostEntity, user);
        expect(relatedTabs.map((t) => t.Name).sort()).toEqual(['AppX Items', 'MJ: Users', 'Sales Items']);

        const organicTabs = gen.RunOrganicTabs(hostEntity);
        expect(organicTabs.map((t) => t.Name).sort()).toEqual(['Core Users', 'Sales Items']);

        // Core schema stays allowed even if a wildcard like __mj% is configured, while non-core __mj_* is excluded
        expect(IsSchemaExcludedFromGeneratedForms('__mj', ['__mj%'], '__mj')).toBe(false);
        expect(IsSchemaExcludedFromGeneratedForms('__mj_BizAppsOrders', ['__mj%'], '__mj')).toBe(true);
        expect(IsSchemaExcludedFromGeneratedForms('app_legacy', ['app_%'], '__mj')).toBe(true);
        expect(IsSchemaExcludedFromGeneratedForms('appXlegacy', ['app_%'], '__mj')).toBe(false);
    });

    it('angular-codegen.ts (:217) outOfScopeEntities() honors % wildcards so orphan cleanup preserves wildcard-excluded form directories', () => {
        state.config.excludeSchemas = ['app_%'];
        const legacyEntity = makeEntity('e-legacy', 'LegacyOrders', 'app_legacy');
        const salesEntity = makeEntity('e-sales', 'SalesOrders', 'sales');
        const appXEntity = makeEntity('e-appx', 'AppXOrders', 'appXlegacy');

        const allEntities = [legacyEntity, salesEntity, appXEntity];
        Metadata.Provider = {
            Entities: allEntities,
        } as unknown as IMetadataProvider; // global-provider-ok: unit test provider

        const root = makeTempDir();
        for (const dir of ['SalesOrders', 'LegacyOrders', 'AppXOrders', 'DeletedEntity']) {
            fs.mkdirSync(path.join(root, dir), { recursive: true });
        }

        // Only SalesOrders is passed as in-scope; LegacyOrders is excluded by app_% (must be kept),
        // while AppXOrders (in scope, `_` is literal) and DeletedEntity are orphans (removed).
        new TestableAngularGen().RunCleanup(root, [salesEntity]);
        expect(fs.readdirSync(root).sort()).toEqual(['LegacyOrders', 'SalesOrders']);
    });

    it('SQL Server metadata-heal SP calls expand % wildcards against discovered schemas, while PostgreSQL keeps wildcards native', async () => {
        const exclude = ['sys', 'app_%'];
        SnapshotAuthoredExcludeSchemas(exclude);

        // SQL Server: sys.schemas returns app_legacy, app_temp, appXlegacy, sales, __mj, sys
        const ssPool = {
            query: vi.fn(async (sql: string): Promise<CodeGenQueryResult> => {
                if (sql.includes('sys.schemas')) {
                    return {
                        recordset: [
                            { SchemaName: '__mj' },
                            { SchemaName: 'sys' },
                            { SchemaName: 'app_legacy' },
                            { SchemaName: 'app_temp' },
                            { SchemaName: 'appXlegacy' },
                            { SchemaName: 'sales' },
                        ],
                    };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        state.loggedSQL = [];
        const ssMeta = new TestableHealMetadata(new SQLServerCodeGenProvider());
        await ssMeta.CallUpdateExistingEntities(ssPool, exclude);
        await ssMeta.CallUpdateExistingEntityFields(ssPool, exclude);
        await ssMeta.CallSetDefaultColumnWidth(ssPool, exclude);
        await ssMeta.CallUpdateSchemaInfo(ssPool, exclude);
        await ssMeta.CallDeleteUnneededEntityFields(ssPool, exclude);

        expect(state.loggedSQL).toHaveLength(5);
        for (const sql of state.loggedSQL) {
            expect(sql).toContain("@ExcludedSchemaNames='sys,app_legacy,app_temp'");
            expect(sql).not.toContain('appXlegacy');
            expect(sql).not.toContain('sales');
        }
        // sys.schemas queried at most once (cached per ManageMetadataBase instance)
        expect(ssMeta.QueriedSQL.filter((q) => q.includes('sys.schemas'))).toHaveLength(1);

        // PostgreSQL: native ILIKE wildcard matching in support routines — keep authored pattern without querying sys.schemas
        state.loggedSQL = [];
        const pgPool = {
            query: vi.fn(async () => ({ recordset: [] })),
        } as unknown as CodeGenConnection;
        const pgMeta = new TestableHealMetadata(new PostgreSQLCodeGenProvider());
        await pgMeta.CallUpdateExistingEntities(pgPool, exclude);
        await pgMeta.CallDeleteUnneededEntityFields(pgPool, exclude);

        expect(pgMeta.QueriedSQL).toHaveLength(0);
        expect(state.loggedSQL).toHaveLength(2);
        for (const sql of state.loggedSQL) {
            expect(sql).toContain("p_ExcludedSchemaNames => 'sys,app_%'");
        }
    });
});
