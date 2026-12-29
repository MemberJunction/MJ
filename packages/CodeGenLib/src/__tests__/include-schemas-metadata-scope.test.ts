/**
 * Verifies that schema-scoped CodeGen runs (`includeSchemas` / `excludeSchemas`) do not emit
 * metadata UPDATE/INSERT statements for entities outside the active schema scope into
 * `CodeGen_Run_*.sql` (#7579).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Metadata, type EntityInfo, type UserInfo } from '@memberjunction/core';
import { GetDialect } from '@memberjunction/sql-dialect';
import fs from 'node:fs';

const state = vi.hoisted(() => ({
    config: {
        mjCoreSchema: '__mj',
        includeSchemas: [] as string[],
        excludeSchemas: [] as string[],
        additionalSchemaInfo: '/tmp/fake-additional-schema-info.json',
    },
    softPKFKConfig: null as Record<string, unknown> | null,
}));

vi.mock('@memberjunction/server-bootstrap-lite/mj-class-registrations', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));
vi.mock('mssql', () => ({}));
vi.mock('../Config/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Config/config')>();
    return {
        ...actual,
        configInfo: state.config,
        MjCoreSchema: () => '__mj',
        mj_core_schema: () => '__mj',
    };
});

import { ManageMetadataBase } from '../Database/manage-metadata';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { AdvancedGeneration } from '../Misc/advanced_generation';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';

class ScopedMetadataHarness extends ManageMetadataBase {
    public ProcessedVirtualEntities: string[] = [];
    public LoggedSQL: Array<{ sql: string; description: string }> = [];
    public AppliedSoftKeyTables: Array<{ SchemaName: string; TableName: string }> = [];
    public VirtualEntityRows: Array<Record<string, unknown>> = [];
    public ExternalEntityRows: Array<Record<string, unknown>> = [];
    public QueriedSchemas: string[] = [];
    public AppliedOrganicKeyOwners: string[] = [];
    public DecoratedVirtualEntities: string[] = [];
    public NullabilityFixCalls: Array<{ coreSchema: string; excludeSchemas: string[] | undefined }> = [];

    protected override get dbProvider() {
        return {
            Dialect: GetDialect('postgresql'),
            NeedsVirtualFieldNullabilityFix: true,
            getViewExistsSQL: () => 'SELECT 1',
            callRoutineSQL: () => 'SELECT 1',
            getFixVirtualFieldNullabilitySQL: (coreSchema: string, excludeSchemas?: string[]) => {
                this.NullabilityFixCalls.push({ coreSchema, excludeSchemas });
                return '';
            },
        } as unknown as ManageMetadataBase['dbProvider'];
    }

    protected override async entityHasExternalDataSourceColumn(_pool: CodeGenConnection): Promise<boolean> {
        return true;
    }

    protected override async runQuery(_pool: CodeGenConnection, sql: string): Promise<CodeGenQueryResult> {
        if (sql.includes('VirtualEntity')) {
            return { recordset: this.VirtualEntityRows };
        }
        if (sql.includes('ExternalDataSourceID IS NOT NULL')) {
            return { recordset: this.ExternalEntityRows };
        }
        return { recordset: [] };
    }

    protected override async runQueryWithParams(
        _pool: CodeGenConnection,
        sql: string,
        params: Record<string, unknown>,
    ): Promise<CodeGenQueryResult> {
        if (params.SchemaName) {
            this.QueriedSchemas.push(String(params.SchemaName));
        }
        if (sql.includes('vwEntities') && params.BaseTable) {
            return {
                recordset: [
                    {
                        ID: `id-${params.SchemaName}-${params.BaseTable}`,
                        Name: `${params.SchemaName}: ${params.BaseTable}`,
                        TrackRecordChanges: false,
                    },
                ],
            };
        }
        if (sql.includes('vwEntities') && params.ParentName) {
            return {
                recordset: [{ ID: 'parent-id', Name: String(params.ParentName) }],
            };
        }
        if (sql.includes('vwEntities') && params.ChildName) {
            return {
                recordset: [
                    {
                        ID: `child-${params.ISASchemaName ?? 'unknown'}`,
                        Name: String(params.ChildName),
                        SchemaName: params.ISASchemaName ?? '__mj',
                        ParentID: null,
                    },
                ],
            };
        }
        return { recordset: [] };
    }

    protected override async logSQLAndExecute(
        _pool: CodeGenConnection,
        sql: string,
        description: string,
    ): Promise<CodeGenQueryResult['recordset']> {
        this.LoggedSQL.push({ sql, description });
        return [];
    }

    protected override async manageSingleVirtualEntity(
        _pool: CodeGenConnection,
        virtualEntity: EntityInfo,
    ): Promise<{ success: boolean; updatedEntity: boolean }> {
        this.ProcessedVirtualEntities.push(`${virtualEntity.SchemaName}.${virtualEntity.Name}`);
        return { success: true, updatedEntity: true };
    }

    protected override async applySoftKeysToTables(
        _pool: CodeGenConnection,
        tables: Array<{ SchemaName: string; TableName: string }>,
        _clearUniqueOnCompositeKey: boolean,
    ): Promise<number> {
        this.AppliedSoftKeyTables.push(...tables.map((t) => ({ SchemaName: t.SchemaName, TableName: t.TableName })));
        return tables.length;
    }

    protected override async loadEntityRefsForRetraction(_pool: CodeGenConnection) {
        return [
            { ID: 'ent-mj-user', Name: 'MJ: Users', SchemaName: '__mj', BaseTable: 'User' },
            { ID: 'ent-app-item', Name: 'App: Items', SchemaName: 'app_openapp', BaseTable: 'Item' },
        ];
    }

    protected override async loadOrganicKeyRows(_pool: CodeGenConnection) {
        return [];
    }

    protected override async loadOrganicKeyRelatedRows(_pool: CodeGenConnection) {
        return [];
    }

    protected override async applyOrganicKey(
        _pool: CodeGenConnection,
        _entities: unknown,
        tableConfig: { SchemaName: string; TableName: string },
    ): Promise<'created' | 'updated' | 'unchanged' | 'failed'> {
        this.AppliedOrganicKeyOwners.push(`${tableConfig.SchemaName}.${tableConfig.TableName}`);
        return 'created';
    }

    protected override async decorateSingleVirtualEntityWithLLM(
        _pool: CodeGenConnection,
        entity: EntityInfo,
    ): Promise<'decorated' | 'skipped'> {
        this.DecoratedVirtualEntities.push(`${entity.SchemaName}.${entity.Name}`);
        return 'decorated';
    }

    protected override async createNewEntityFieldsFromSchema(): Promise<boolean> {
        return true;
    }

    protected override async updateExistingEntityFieldsFromSchema(): Promise<boolean> {
        return true;
    }

    protected override async syncEntityUniqueKeys(): Promise<boolean> {
        return true;
    }

    protected override async syncEntityIndexes(): Promise<boolean> {
        return true;
    }

    protected override async createEntityFieldValuesFromConstraints(): Promise<boolean> {
        return true;
    }

    protected override async updateEntityFieldValuesFromConstraints(): Promise<boolean> {
        return true;
    }

    // Expose protected methods for direct unit testing.
    public RunProcessOrganicKeyConfig(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { processOrganicKeyConfig: (p: CodeGenConnection, e?: string[]) => Promise<{ success: boolean; createdCount: number }> })
            .processOrganicKeyConfig(pool, excludeSchemas);
    }

    public RunApplySoftPKFKConfig(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { applySoftPKFKConfig: (p: CodeGenConnection, e?: string[]) => Promise<boolean> })
            .applySoftPKFKConfig(pool, excludeSchemas);
    }

    public RunDecorateVirtualEntitiesWithLLM(pool: CodeGenConnection, user: UserInfo, excludeSchemas?: string[]) {
        return (this as unknown as { decorateVirtualEntitiesWithLLM: (p: CodeGenConnection, u: UserInfo, e?: string[]) => Promise<void> })
            .decorateVirtualEntitiesWithLLM(pool, user, excludeSchemas);
    }
    public RunManageVirtualEntities(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { manageVirtualEntities: (p: CodeGenConnection, e?: string[]) => Promise<{ success: boolean; anyUpdates: boolean }> })
            .manageVirtualEntities(pool, excludeSchemas);
    }

    public RunProcessEntityConfigs(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { processEntityConfigs: (p: CodeGenConnection, e?: string[]) => Promise<{ success: boolean; updatedCount: number }> })
            .processEntityConfigs(pool, excludeSchemas);
    }

    public RunProcessVirtualEntityConfig(pool: CodeGenConnection, user: UserInfo, md: Metadata, excludeSchemas?: string[]) {
        return (this as unknown as { processVirtualEntityConfig: (p: CodeGenConnection, u: UserInfo, m: Metadata, e?: string[]) => Promise<{ success: boolean; createdCount: number }> })
            .processVirtualEntityConfig(pool, user, md, excludeSchemas);
    }

    public RunProcessISARelationshipConfig(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { processISARelationshipConfig: (p: CodeGenConnection, e?: string[]) => Promise<{ success: boolean; updatedCount: number }> })
            .processISARelationshipConfig(pool, excludeSchemas);
    }

    public RunApplyVirtualEntitySoftKeys(pool: CodeGenConnection, excludeSchemas?: string[]) {
        return (this as unknown as { applyVirtualEntitySoftKeys: (p: CodeGenConnection, e?: string[]) => Promise<{ success: boolean; writeCount: number }> })
            .applyVirtualEntitySoftKeys(pool, excludeSchemas);
    }

    public RunManageExternalEntities(pool: CodeGenConnection, user: UserInfo, excludeSchemas?: string[]) {
        return (this as unknown as { manageExternalEntities: (p: CodeGenConnection, u: UserInfo, e?: string[]) => Promise<{ success: boolean; anyUpdates: boolean }> })
            .manageExternalEntities(pool, user, excludeSchemas);
    }
}

const dummyPool = {} as CodeGenConnection;
const dummyUser = {} as UserInfo;
const dummyMd = { Entities: [] } as unknown as Metadata;

beforeEach(() => {
    state.config.includeSchemas = ['app_openapp'];
    state.config.excludeSchemas = ['__mj', 'dbo'];
    state.softPKFKConfig = null;
    vi.restoreAllMocks();
});

describe('Schema scope enforcement in ManageMetadataBase (#7579)', () => {
    it('manageVirtualEntities skips core MJ virtual entities outside includeSchemas / in excludeSchemas', async () => {
        const harness = new ScopedMetadataHarness();
        harness.VirtualEntityRows = [
            { ID: 've-mj', Name: 'MJ: Latest Feature Values', SchemaName: '__mj', BaseView: 'vwLatestFeatureValues' },
            { ID: 've-app', Name: 'App: Summary View', SchemaName: 'app_openapp', BaseView: 'vwAppSummary' },
        ];

        const result = await harness.RunManageVirtualEntities(dummyPool, state.config.excludeSchemas);

        expect(result.success).toBe(true);
        expect(harness.ProcessedVirtualEntities).toEqual(['app_openapp.App: Summary View']);
    });

    it('manageVirtualEntities enforces configInfo.includeSchemas even when excludeSchemas is empty', async () => {
        const harness = new ScopedMetadataHarness();
        harness.VirtualEntityRows = [
            { ID: 've-mj', Name: 'MJ: Latest Feature Values', SchemaName: '__mj', BaseView: 'vwLatestFeatureValues' },
            { ID: 've-app', Name: 'App: Summary View', SchemaName: 'app_openapp', BaseView: 'vwAppSummary' },
        ];

        const result = await harness.RunManageVirtualEntities(dummyPool, []);

        expect(result.success).toBe(true);
        expect(harness.ProcessedVirtualEntities).toEqual(['app_openapp.App: Summary View']);
    });

    it('processEntityConfigs skips Entity attribute updates for schemas outside scope', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(ManageMetadataBase, 'getSoftPKFKConfig').mockReturnValue({
            Entities: [
                { SchemaName: '__mj', BaseTable: 'AIAgentRun', TrackRecordChanges: true },
                { SchemaName: 'app_openapp', BaseTable: 'CallSession', TrackRecordChanges: true },
            ],
        } as never);

        const result = await harness.RunProcessEntityConfigs(dummyPool, state.config.excludeSchemas);

        expect(result.success).toBe(true);
        expect(result.updatedCount).toBe(1);
        expect(harness.LoggedSQL).toHaveLength(1);
        expect(harness.LoggedSQL[0].description).toContain('app_openapp: CallSession');
        expect(harness.LoggedSQL[0].description).not.toContain('__mj');
    });

    it('processVirtualEntityConfig skips virtual entity declarations outside scope', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            VirtualEntities: [
                { SchemaName: '__mj', ViewName: 'vwLatestFeatureValues', EntityName: 'MJ: Latest Feature Values' },
                { SchemaName: 'app_openapp', ViewName: 'vwAppSummary', EntityName: 'App: Summary' },
            ],
        } as never);

        await harness.RunProcessVirtualEntityConfig(dummyPool, dummyUser, dummyMd, state.config.excludeSchemas);

        expect([...new Set(harness.QueriedSchemas)]).toEqual(['app_openapp']);
    });

    it('processISARelationshipConfig skips IS-A ParentID updates for schemas outside scope', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(ManageMetadataBase, 'getSoftPKFKConfig').mockReturnValue({
            ISARelationships: [
                { SchemaName: '__mj', ParentEntity: 'Parent', ChildEntity: 'CoreChild' },
                { SchemaName: 'app_openapp', ParentEntity: 'Parent', ChildEntity: 'AppChild' },
            ],
        } as never);

        const result = await harness.RunProcessISARelationshipConfig(dummyPool, state.config.excludeSchemas);

        expect(result.success).toBe(true);
        expect(result.updatedCount).toBe(1);
        expect(harness.LoggedSQL).toHaveLength(1);
        expect(harness.LoggedSQL[0].description).toContain('AppChild');
    });

    it('applyVirtualEntitySoftKeys skips out-of-scope virtual entities', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            VirtualEntities: [
                { SchemaName: '__mj', ViewName: 'vwLatestFeatureValues', PrimaryKey: ['ID'] },
                { SchemaName: 'app_openapp', ViewName: 'vwAppSummary', PrimaryKey: ['ID'] },
            ],
        } as never);

        await harness.RunApplyVirtualEntitySoftKeys(dummyPool, state.config.excludeSchemas);

        expect(harness.AppliedSoftKeyTables).toEqual([{ SchemaName: 'app_openapp', TableName: 'vwAppSummary' }]);
    });

    it('manageExternalEntities skips external entities outside scope without loading drivers', async () => {
        const harness = new ScopedMetadataHarness();
        harness.ExternalEntityRows = [
            { ID: 'ext-mj', Name: 'MJ: External Core', SchemaName: '__mj', ExternalDataSourceID: 'ds-1' },
        ];

        const result = await harness.RunManageExternalEntities(dummyPool, dummyUser, state.config.excludeSchemas);

        expect(result.success).toBe(true);
        expect(result.anyUpdates).toBe(false);
        expect(harness.LoggedSQL).toHaveLength(0);
    });

    it('getFixVirtualFieldNullabilitySQL scopes the UPDATE away from excluded schemas', () => {
        const provider = new PostgreSQLCodeGenProvider();
        const scopedSQL = provider.getFixVirtualFieldNullabilitySQL('__mj', ['__mj', 'dbo']);
        expect(scopedSQL).toContain('LOWER(e."SchemaName") NOT IN (LOWER(\'__mj\'),LOWER(\'dbo\'))');
        expect(scopedSQL).toContain('e."ID" = vf."EntityID"');

        const unscopedSQL = provider.getFixVirtualFieldNullabilitySQL('__mj', []);
        expect(unscopedSQL).not.toContain('NOT IN');
    });

    it('processOrganicKeyConfig skips organic keys on schemas outside scope', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(ManageMetadataBase, 'getSoftPKFKConfig').mockReturnValue({
            __mj: [{ TableName: 'User', OrganicKeys: [{ Name: 'Email', MatchFieldNames: ['Email'], RelatedEntities: [] }] }],
            app_openapp: [{ TableName: 'Item', OrganicKeys: [{ Name: 'Code', MatchFieldNames: ['Code'], RelatedEntities: [] }] }],
        } as never);

        const result = await harness.RunProcessOrganicKeyConfig(dummyPool, state.config.excludeSchemas);

        expect(result.success).toBe(true);
        expect(result.createdCount).toBe(1);
        expect(harness.AppliedOrganicKeyOwners).toEqual(['app_openapp.Item']);
    });

    it('applySoftPKFKConfig filters out tables on schemas outside scope before applying soft keys', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(fs, 'existsSync').mockReturnValue(true);
        vi.spyOn(ManageMetadataBase, 'getSoftPKFKConfig').mockReturnValue({
            __mj: [{ TableName: 'User', PrimaryKey: [{ FieldName: 'ID' }] }],
            app_openapp: [{ TableName: 'Item', PrimaryKey: [{ FieldName: 'ID' }] }],
        } as never);

        const ok = await harness.RunApplySoftPKFKConfig(dummyPool, state.config.excludeSchemas);

        expect(ok).toBe(true);
        expect(harness.AppliedSoftKeyTables).toEqual([{ SchemaName: 'app_openapp', TableName: 'Item' }]);
    });

    it('decorateVirtualEntitiesWithLLM skips virtual entities on schemas outside scope', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(AdvancedGeneration.prototype, 'featureEnabled').mockReturnValue(true);
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([
            { Name: 'MJ: Latest Feature Values', SchemaName: '__mj', VirtualEntity: true, PrimaryKeys: [] },
            { Name: 'App: Summary View', SchemaName: 'app_openapp', VirtualEntity: true, PrimaryKeys: [] },
        ] as unknown as EntityInfo[]);

        await harness.RunDecorateVirtualEntitiesWithLLM(dummyPool, dummyUser, state.config.excludeSchemas);

        expect(harness.DecoratedVirtualEntities).toEqual(['app_openapp.App: Summary View']);
    });

    it('ManageEntityFields forwards excludeSchemas to dbProvider.getFixVirtualFieldNullabilitySQL', async () => {
        const harness = new ScopedMetadataHarness();
        vi.spyOn(Metadata.prototype, 'Refresh').mockResolvedValue(true);
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);

        await harness.ManageEntityFields(
            dummyPool,
            state.config.excludeSchemas,
            true,  // skipCreatedAtUpdatedAtDeletedAtFieldValidation
            true,  // skipEntityFieldValues
            dummyUser,
            true,  // skipAdvancedGeneration
            true,  // skipDeleteUnneededFields
        );

        expect(harness.NullabilityFixCalls).toEqual([
            { coreSchema: '__mj', excludeSchemas: ['__mj', 'dbo'] },
        ]);
    });
});
