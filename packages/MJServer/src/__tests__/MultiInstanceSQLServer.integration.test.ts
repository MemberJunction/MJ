/**
 * Live SQL Server end-to-end integration & stress test for multi-instance connectors.
 *
 * Exercises BOTH storage modes against a real SQL Server instance, real SchemaBuilder DDL,
 * real CodeGenLib metadata/view/sproc generation, and real IntegrationEngine syncs:
 *
 *   1. Shared mode (`sqlsharedtest` schema): 3 SQL Server source databases
 *      (`SrcShared_Alpha`, `SrcShared_Beta`, `SrcShared_Gamma`) with overlapping PKs (`id = 1..250`),
 *      parent-child FK (`Orders.customer_id -> Customers.id`), monotonic column widening,
 *      account-specific extra columns, narrowing refusal, and cross-family type conflict overflow.
 *   2. PerInstance mode (`sqlisotest_bluecypress` & `sqlisotest_pushingsend` schemas):
 *      2 SQL Server source databases (`SrcIso_BlueCypress`, `SrcIso_PushingSend`) with
 *      dedicated schemas, idempotent `SchemaInfo` prefixes, single-column natural Soft PKs,
 *      and completely independent schemas (`sent_count INT` vs `NVARCHAR(100)`).
 *   3. Concurrent multi-instance sync (`Promise.all` across all 3 Shared accounts).
 *   4. Idempotent ContentHash skip + composite-PK `LastReconciledAt` batch touch.
 *   5. Single-instance update + delete/orphan sweep isolation.
 *   6. Re-key protection (`IdentityKeyFields` ignores `__mj_integration_InstanceCode`;
 *      `ClearRekeyedObjectData` deletes only the target connection's rows).
 *   7. Fail-closed legacy single-PK overwrite guard (`LEGACY_SHARED_TABLE_CONFLICT`),
 *      in-place adoption of legacy `InstanceCode = NULL` connections, and post-mapping immutability.
 *
 * Opt-in: skipped unless `RUN_MULTI_INSTANCE_SQL_INTEGRATION=1` is set.
 *
 * Example:
 *   RUN_MULTI_INSTANCE_SQL_INTEGRATION=1 \
 *   MULTI_INSTANCE_TEST_DB_HOST=127.0.0.1 MULTI_INSTANCE_TEST_DB_PORT=14338 MULTI_INSTANCE_TEST_DB_DATABASE=MJ_MultiInstance \
 *   MULTI_INSTANCE_TEST_DB_USERNAME=MJ_Connect MULTI_INSTANCE_TEST_DB_PASSWORD='...' \
 *   MULTI_INSTANCE_TEST_CODEGEN_DB_USERNAME=MJ_CodeGen MULTI_INSTANCE_TEST_CODEGEN_DB_PASSWORD='...' \
 *   vitest run src/__tests__/MultiInstanceSQLServer.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import mssql from 'mssql';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    Metadata,
    RunView,
    SetProvider,
    type UserInfo,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJCompanyEntity,
    MJCompanyIntegrationEntity,
    MJCompanyIntegrationEntityMapEntity,
    MJCompanyIntegrationFieldMapEntity,
    MJIntegrationEntity,
} from '@memberjunction/core-entities';
import '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import {
    BaseIntegrationConnector,
    IntegrationEngine,
    type ConnectionTestResult,
    type ExternalFieldSchema,
    type ExternalObjectSchema,
    type ExternalRecord,
    type FetchBatchResult,
    type FetchContext,
    type SourceSchemaInfo,
} from '@memberjunction/integration-engine';
import {
    SchemaBuilder,
    SchemaEvolution,
    TypeMapper,
    type ExistingTableInfo,
    type SchemaBuilderInput,
    type TargetColumnConfig,
    type TargetTableConfig,
} from '@memberjunction/integration-schema-builder';
import {
    ApplyMultiInstancePrimaryKeys,
    BuildSchemaInfoPrefixForConnection,
    DeriveConnectionSchemaName,
    IsTypeFamilyConflict,
} from '../integration/MultiInstanceResolverHelpers.js';
import { ClearRekeyedObjectData, DecideRekeyed, IdentityKeyFields } from '../integration/EntityMapLifecycle.js';

const RUN = process.env.RUN_MULTI_INSTANCE_SQL_INTEGRATION === '1';
const describeIfLive = describe.skipIf(!RUN);

function requireTestEnv(name: string): string {
    const val = process.env[name]?.trim();
    if (!val && RUN) {
        throw new Error(`MultiInstanceSQLServer.integration.test requires dedicated env var ${name} when RUN_MULTI_INSTANCE_SQL_INTEGRATION=1.`);
    }
    return val ?? '';
}

const DB_HOST = process.env.MULTI_INSTANCE_TEST_DB_HOST ?? '127.0.0.1';
const DB_PORT = Number(process.env.MULTI_INSTANCE_TEST_DB_PORT ?? 14338);
const DB_DATABASE = requireTestEnv('MULTI_INSTANCE_TEST_DB_DATABASE');
const DB_USERNAME = process.env.MULTI_INSTANCE_TEST_DB_USERNAME ?? 'MJ_Connect';
const DB_PASSWORD = requireTestEnv('MULTI_INSTANCE_TEST_DB_PASSWORD');
const CODEGEN_DB_USERNAME = process.env.MULTI_INSTANCE_TEST_CODEGEN_DB_USERNAME ?? 'MJ_CodeGen';
const CODEGEN_DB_PASSWORD = requireTestEnv('MULTI_INSTANCE_TEST_CODEGEN_DB_PASSWORD');

const REPO_ROOT = path.resolve(process.cwd(), '../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/MJCLI/bin/run.js');
const TEMP_ADDITIONAL_SCHEMA_PATH = '/tmp/mj-multi-instance-additionalSchemaInfo.json';
const TEMP_SQL_OUTPUT_DIR = '/tmp/mj-multi-instance-codegen-sql';

const SOURCE_DBS = {
    alpha: 'SrcShared_Alpha',
    beta: 'SrcShared_Beta',
    gamma: 'SrcShared_Gamma',
    bluecypress: 'SrcIso_BlueCypress',
    pushingsend: 'SrcIso_PushingSend',
} as const;

/** Pool cache for source SQL Server databases used by LocalMultiInstanceSQLConnector. */
const sourcePools = new Map<string, mssql.ConnectionPool>();

async function getSourcePool(database: string): Promise<mssql.ConnectionPool> {
    const existing = sourcePools.get(database);
    if (existing?.connected) return existing;
    const pool = await new mssql.ConnectionPool({
        server: DB_HOST,
        port: DB_PORT,
        database,
        user: DB_USERNAME,
        password: DB_PASSWORD,
        options: { encrypt: false, trustServerCertificate: true },
        pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    }).connect();
    sourcePools.set(database, pool);
    return pool;
}

/**
 * Real SQL Server connector for multi-instance stress testing.
 * Connects to the external SQL Server database named in `CompanyIntegration.Configuration.sourceDatabase`,
 * introspects INFORMATION_SCHEMA tables/columns/PKs/FKs, and streams records via SQL queries.
 */
@RegisterClass(BaseIntegrationConnector, 'LocalMultiInstanceSQLConnector')
class LocalMultiInstanceSQLConnector extends BaseIntegrationConnector {
    public override get IntegrationName(): string {
        return 'LocalMultiInstanceSQL';
    }

    private sourceDatabaseFor(ci: MJCompanyIntegrationEntity): string {
        const parsed = JSON.parse(ci.Configuration ?? '{}') as { sourceDatabase?: string };
        if (!parsed.sourceDatabase) {
            throw new Error(`Missing sourceDatabase in Configuration for CompanyIntegration ${ci.ID}`);
        }
        return parsed.sourceDatabase;
    }

    public async TestConnection(ci: MJCompanyIntegrationEntity): Promise<ConnectionTestResult> {
        const db = this.sourceDatabaseFor(ci);
        const pool = await getSourcePool(db);
        await pool.request().query('SELECT 1 AS ok');
        return { Success: true, Message: `Connected to ${db}` };
    }

    public async DiscoverObjects(ci: MJCompanyIntegrationEntity): Promise<ExternalObjectSchema[]> {
        const db = this.sourceDatabaseFor(ci);
        const pool = await getSourcePool(db);
        const res = await pool.request().query<{ TABLE_NAME: string }>(
            `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'dbo' AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`
        );
        return res.recordset.map(r => ({
            Name: r.TABLE_NAME,
            Label: r.TABLE_NAME,
            SupportsIncrementalSync: true,
            SupportsWrite: false,
        }));
    }

    public async DiscoverFields(ci: MJCompanyIntegrationEntity, objectName: string): Promise<ExternalFieldSchema[]> {
        const db = this.sourceDatabaseFor(ci);
        const pool = await getSourcePool(db);
        const cols = await pool.request()
            .input('tbl', mssql.NVarChar, objectName)
            .query<{
                COLUMN_NAME: string;
                DATA_TYPE: string;
                CHARACTER_MAXIMUM_LENGTH: number | null;
                NUMERIC_PRECISION: number | null;
                NUMERIC_SCALE: number | null;
                IS_NULLABLE: string;
                IS_PK: number;
                FK_TABLE: string | null;
            }>(`
                SELECT
                    c.COLUMN_NAME,
                    c.DATA_TYPE,
                    c.CHARACTER_MAXIMUM_LENGTH,
                    c.NUMERIC_PRECISION,
                    c.NUMERIC_SCALE,
                    c.IS_NULLABLE,
                    CASE WHEN kcu.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS IS_PK,
                    fk_target.TABLE_NAME AS FK_TABLE
                FROM INFORMATION_SCHEMA.COLUMNS c
                LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
                    ON tc.TABLE_SCHEMA = c.TABLE_SCHEMA AND tc.TABLE_NAME = c.TABLE_NAME AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
                LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
                    ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND kcu.TABLE_NAME = c.TABLE_NAME AND kcu.COLUMN_NAME = c.COLUMN_NAME
                LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE fk_kcu
                    ON fk_kcu.TABLE_SCHEMA = c.TABLE_SCHEMA AND fk_kcu.TABLE_NAME = c.TABLE_NAME AND fk_kcu.COLUMN_NAME = c.COLUMN_NAME
                LEFT JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS rc
                    ON rc.CONSTRAINT_NAME = fk_kcu.CONSTRAINT_NAME
                LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS fk_target
                    ON fk_target.CONSTRAINT_NAME = rc.UNIQUE_CONSTRAINT_NAME
                WHERE c.TABLE_SCHEMA = 'dbo' AND c.TABLE_NAME = @tbl
                ORDER BY c.ORDINAL_POSITION
            `);
        return cols.recordset.map(r => ({
            Name: r.COLUMN_NAME,
            Label: r.COLUMN_NAME,
            DataType: mapSqlToGenericType(r.DATA_TYPE),
            IsRequired: r.IS_NULLABLE === 'NO',
            IsUniqueKey: r.IS_PK === 1,
            IsPrimaryKey: r.IS_PK === 1,
            IsReadOnly: false,
            MaxLength: r.CHARACTER_MAXIMUM_LENGTH,
            Precision: r.NUMERIC_PRECISION,
            Scale: r.NUMERIC_SCALE,
            ForeignKeyTarget: r.FK_TABLE,
        }));
    }

    public override async IntrospectSchema(ci: MJCompanyIntegrationEntity): Promise<SourceSchemaInfo> {
        const objects = await this.DiscoverObjects(ci);
        const resultObjects: SourceSchemaInfo['Objects'] = [];
        for (const obj of objects) {
            const fields = await this.DiscoverFields(ci, obj.Name);
            const pkFields = fields.filter(f => f.IsPrimaryKey).map(f => f.Name);
            const relationships = fields
                .filter(f => f.ForeignKeyTarget)
                .map(f => ({
                    FieldName: f.Name,
                    TargetObject: f.ForeignKeyTarget!,
                    TargetField: 'id',
                }));
            resultObjects.push({
                ExternalName: obj.Name,
                ExternalLabel: obj.Label,
                Fields: fields.map(f => ({
                    Name: f.Name,
                    Label: f.Label,
                    SourceType: f.DataType,
                    IsRequired: f.IsRequired,
                    MaxLength: f.MaxLength ?? null,
                    Precision: f.Precision ?? null,
                    Scale: f.Scale ?? null,
                    DefaultValue: null,
                    IsPrimaryKey: f.IsPrimaryKey === true,
                    IsForeignKey: Boolean(f.ForeignKeyTarget),
                    ForeignKeyTarget: f.ForeignKeyTarget ?? null,
                })),
                PrimaryKeyFields: pkFields,
                Relationships: relationships,
            });
        }
        return { Objects: resultObjects };
    }

    public async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
        const db = this.sourceDatabaseFor(ctx.CompanyIntegration);
        const pool = await getSourcePool(db);
        const tableName = ctx.ObjectName.replace(/[^A-Za-z0-9_]/g, '');
        const offset = ctx.CurrentOffset ?? 0;
        const batchSize = Math.min(ctx.BatchSize || 100, 100);
        const watermark = ctx.WatermarkValue;

        const req = pool.request();
        req.input('offset', mssql.Int, offset);
        req.input('limit', mssql.Int, batchSize);
        let whereClause = '';
        if (watermark) {
            req.input('wm', mssql.DateTime2, new Date(watermark));
            whereClause = 'WHERE updated_at > @wm';
        }
        const res = await req.query<Record<string, unknown>>(
            `SELECT * FROM dbo.[${tableName}] ${whereClause} ORDER BY id ASC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`
        );

        const records: ExternalRecord[] = res.recordset.map(row => ({
            ExternalID: String(row.id),
            ObjectType: ctx.ObjectName,
            Fields: row,
            ModifiedAt: row.updated_at instanceof Date ? row.updated_at : undefined,
            IsDeleted: false,
        }));
        const hasMore = res.recordset.length === batchSize;
        let maxUpdated: Date | undefined;
        for (const r of records) {
            if (r.ModifiedAt && (!maxUpdated || r.ModifiedAt > maxUpdated)) {
                maxUpdated = r.ModifiedAt;
            }
        }
        return {
            Records: records,
            HasMore: hasMore,
            NextOffset: hasMore ? offset + res.recordset.length : undefined,
            NewWatermarkValue: maxUpdated ? maxUpdated.toISOString() : watermark,
        };
    }
}

function mapSqlToGenericType(sqlType: string): string {
    const t = sqlType.toLowerCase();
    if (t === 'int' || t === 'smallint' || t === 'tinyint') return 'integer';
    if (t === 'bigint') return 'bigint';
    if (t === 'decimal' || t === 'numeric' || t === 'money') return 'decimal';
    if (t === 'float' || t === 'real') return 'float';
    if (t === 'bit') return 'boolean';
    if (t === 'datetime2' || t === 'datetime' || t === 'datetimeoffset') return 'datetime';
    if (t === 'date') return 'date';
    if (t === 'uniqueidentifier') return 'uuid';
    return 'string';
}

function buildTargetConfigsFromSource(
    schemaName: string,
    sourceSchema: SourceSchemaInfo,
    storageMode: 'Shared' | 'Per Instance',
    existingEntitiesByKey: ReadonlyMap<string, { PrimaryKeys: ReadonlyArray<{ Name: string }> }>
): TargetTableConfig[] {
    const mapper = new TypeMapper();
    const raw: TargetTableConfig[] = sourceSchema.Objects.map(obj => {
        const columns: TargetColumnConfig[] = obj.Fields.map(f => ({
            SourceFieldName: f.Name,
            TargetColumnName: f.Name,
            TargetSqlType: mapper.MapSourceType(f.SourceType, 'sqlserver', f),
            IsNullable: true,
            MaxLength: f.MaxLength,
            Precision: f.Precision,
            Scale: f.Scale,
            DefaultValue: null,
        }));
        return {
            SourceObjectName: obj.ExternalName,
            SchemaName: schemaName,
            TableName: obj.ExternalName,
            EntityName: obj.ExternalLabel,
            PrimaryKeyFields: [...obj.PrimaryKeyFields],
            Columns: columns,
            SoftForeignKeys: [],
        };
    });
    return ApplyMultiInstancePrimaryKeys(raw, storageMode, existingEntitiesByKey, storageMode === 'Shared' ? 'alpha' : null);
}

/** Splits T-SQL migration scripts on standalone GO lines and executes each batch. */
async function executeBatchedSQL(pool: mssql.ConnectionPool, sqlText: string): Promise<void> {
    const batches = sqlText
        .split(/^\s*GO\s*$/im)
        .map(b => b.trim())
        .filter(b => b.length > 0);
    for (const batch of batches) {
        await pool.request().batch(batch);
    }
}

/** Runs real MJ CodeGen (`--skipfiles --no-ai`) against our isolated DB using the temp additionalSchemaInfo JSON. */
function runCodeGenSkipFiles(): void {
    execFileSync(
        process.execPath,
        [
            CLI_ENTRY,
            'codegen',
            '--skipfiles',
            '--no-ai',
            '--skip-commands',
            '--skip-cache-clear',
            '--no-interactive',
            '--no-banner',
            '--sql-output-dir',
            TEMP_SQL_OUTPUT_DIR,
        ],
        {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                DB_HOST,
                DB_PORT: String(DB_PORT),
                DB_DATABASE,
                DB_USERNAME,
                DB_PASSWORD,
                CODEGEN_DB_USERNAME,
                CODEGEN_DB_PASSWORD,
                DB_TRUST_SERVER_CERTIFICATE: 'true',
                RSU_ADDITIONAL_SCHEMA_INFO_PATH: TEMP_ADDITIONAL_SCHEMA_PATH,
            },
            stdio: 'pipe',
            timeout: 180_000,
        }
    );
}

class LiveMultiInstanceProvider extends SQLServerDataProvider {
    protected override async HandleEntityActions(): Promise<never[]> {
        return [];
    }
    protected override async HandleEntityAIActions(): Promise<void> {}
}

describeIfLive('Multi-Instance Connectors — Live SQL Server End-to-End & Stress Tests', () => {
    let mjPool: mssql.ConnectionPool;
    let provider: LiveMultiInstanceProvider;
    let systemUser: UserInfo;
    let connector: LocalMultiInstanceSQLConnector;

    let companyID = '';
    let sharedIntegrationID = '';
    let isoIntegrationID = '';
    let legacyIntegrationID = '';

    let ciAlpha!: MJCompanyIntegrationEntity;
    let ciBeta!: MJCompanyIntegrationEntity;
    let ciGamma!: MJCompanyIntegrationEntity;
    let ciBlueCypress!: MJCompanyIntegrationEntity;
    let ciPushingSend!: MJCompanyIntegrationEntity;

    const sharedSchema = DeriveConnectionSchemaName('SQLSharedTest', 'alpha', 'Shared'); // 'sqlsharedtest'
    const bcSchema = DeriveConnectionSchemaName('SQLIsoTest', 'bluecypress', 'Per Instance'); // 'sqlisotest_bluecypress'
    const psSchema = DeriveConnectionSchemaName('SQLIsoTest', 'pushingsend', 'Per Instance'); // 'sqlisotest_pushingsend'
    const legacySchema = 'sqllegacytest';

    async function createCompanyIntegration(params: {
        integrationID: string;
        name: string;
        instanceCode: string | null;
        storageMode: 'Shared' | 'Per Instance';
        sourceDatabase: string;
    }): Promise<MJCompanyIntegrationEntity> {
        const ci = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        ci.NewRecord();
        ci.CompanyID = companyID;
        ci.IntegrationID = params.integrationID;
        ci.Name = params.name;
        ci.InstanceCode = params.instanceCode;
        ci.StorageMode = params.storageMode;
        ci.IsActive = true;
        ci.Configuration = JSON.stringify({
            sourceDatabase: params.sourceDatabase,
            catalogSource: 'shared',
        });
        const ok = await ci.Save();
        if (!ok) {
            throw new Error(`Failed to save CompanyIntegration '${params.name}': ${ci.LatestResult?.CompleteMessage}`);
        }
        return ci;
    }

    async function createEntityAndFieldMapsForConnection(
        ci: MJCompanyIntegrationEntity,
        schemaName: string,
        sourceSchema: SourceSchemaInfo
    ): Promise<void> {
        for (const obj of sourceSchema.Objects) {
            const entity = provider.Entities.find(
                e => e.SchemaName.toLowerCase() === schemaName.toLowerCase() &&
                    e.BaseTable.toLowerCase() === obj.ExternalName.toLowerCase()
            );
            if (!entity) {
                throw new Error(`Entity not found after CodeGen for ${schemaName}.${obj.ExternalName}`);
            }
            const em = await provider.GetEntityObject<MJCompanyIntegrationEntityMapEntity>(
                'MJ: Company Integration Entity Maps',
                systemUser
            );
            em.NewRecord();
            em.CompanyIntegrationID = ci.ID;
            em.ExternalObjectName = obj.ExternalName;
            em.EntityID = entity.ID;
            em.SyncDirection = 'Pull';
            em.SyncEnabled = true;
            em.Status = 'Active';
            em.Priority = obj.Relationships.length > 0 ? 10 : 1;
            em.DeleteBehavior = 'SoftDelete';
            em.ConflictResolution = 'SourceWins';
            if (!await em.Save()) {
                throw new Error(`Failed saving EntityMap ${ci.InstanceCode}.${obj.ExternalName}: ${em.LatestResult?.CompleteMessage}`);
            }

            const physicalColByName = new Map(
                entity.Fields.filter(f => !f.IsVirtual).map(f => [f.Name.toLowerCase(), f] as const)
            );
            for (const f of obj.Fields) {
                const existingCol = physicalColByName.get(f.Name.toLowerCase());
                if (!existingCol) continue;
                if (IsTypeFamilyConflict(f.SourceType, existingCol.SQLFullType || existingCol.Type)) {
                    // Type-family conflict: intentionally skip field map so values route to __mj_integration_CustomOverflow
                    continue;
                }
                const fm = await provider.GetEntityObject<MJCompanyIntegrationFieldMapEntity>(
                    'MJ: Company Integration Field Maps',
                    systemUser
                );
                fm.NewRecord();
                fm.EntityMapID = em.ID;
                fm.SourceFieldName = f.Name;
                fm.DestinationFieldName = existingCol.Name;
                fm.IsKeyField = f.IsPrimaryKey;
                fm.IsRequired = false;
                fm.Direction = 'SourceToDest';
                fm.Status = 'Active';
                fm.Priority = 0;
                if (!await fm.Save()) {
                    throw new Error(`Failed saving FieldMap ${f.Name}: ${fm.LatestResult?.CompleteMessage}`);
                }
            }
        }
    }

    beforeAll(async () => {
        if (existsSync(TEMP_ADDITIONAL_SCHEMA_PATH)) {
            unlinkSync(TEMP_ADDITIONAL_SCHEMA_PATH);
        }

        mjPool = await new mssql.ConnectionPool({
            server: DB_HOST,
            port: DB_PORT,
            database: DB_DATABASE,
            user: CODEGEN_DB_USERNAME,
            password: CODEGEN_DB_PASSWORD,
            options: { encrypt: false, trustServerCertificate: true },
            connectionTimeout: 30000,
            requestTimeout: 60000,
        }).connect();

        // Clean any leftover test schemas from an earlier run on the same DB
        await executeBatchedSQL(mjPool, `
            DELETE FROM __mj.CompanyIntegrationFieldMap WHERE EntityMapID IN (
                SELECT ID FROM __mj.CompanyIntegrationEntityMap WHERE CompanyIntegrationID IN (
                    SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                        SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                    )
                )
            );
            DELETE FROM __mj.CompanyIntegrationRecordMap WHERE CompanyIntegrationID IN (
                SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                    SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                )
            );
            DELETE FROM __mj.CompanyIntegrationSyncWatermark WHERE EntityMapID IN (
                SELECT ID FROM __mj.CompanyIntegrationEntityMap WHERE CompanyIntegrationID IN (
                    SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                        SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                    )
                )
            );
            DELETE FROM __mj.CompanyIntegrationRunDetail WHERE CompanyIntegrationRunID IN (
                SELECT ID FROM __mj.CompanyIntegrationRun WHERE CompanyIntegrationID IN (
                    SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                        SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                    )
                )
            );
            DELETE FROM __mj.CompanyIntegrationRun WHERE CompanyIntegrationID IN (
                SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                    SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                )
            );
            DELETE FROM __mj.CompanyIntegrationEntityMap WHERE CompanyIntegrationID IN (
                SELECT ID FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                    SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
                )
            );
            DELETE FROM __mj.CompanyIntegration WHERE IntegrationID IN (
                SELECT ID FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest')
            );
            DELETE FROM __mj.Integration WHERE Name IN ('SQLSharedTest', 'SQLIsoTest', 'SQLLegacyTest');
            DELETE FROM __mj.SchemaInfo WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}');
            IF OBJECT_ID('${sharedSchema}.vwOrders', 'V') IS NOT NULL DROP VIEW ${sharedSchema}.vwOrders;
            IF OBJECT_ID('${sharedSchema}.vwCustomers', 'V') IS NOT NULL DROP VIEW ${sharedSchema}.vwCustomers;
            IF OBJECT_ID('${sharedSchema}.Orders', 'U') IS NOT NULL DROP TABLE ${sharedSchema}.Orders;
            IF OBJECT_ID('${sharedSchema}.Customers', 'U') IS NOT NULL DROP TABLE ${sharedSchema}.Customers;
            IF OBJECT_ID('${bcSchema}.vwBlastActions', 'V') IS NOT NULL DROP VIEW ${bcSchema}.vwBlastActions;
            IF OBJECT_ID('${bcSchema}.vwBlasts', 'V') IS NOT NULL DROP VIEW ${bcSchema}.vwBlasts;
            IF OBJECT_ID('${bcSchema}.BlastActions', 'U') IS NOT NULL DROP TABLE ${bcSchema}.BlastActions;
            IF OBJECT_ID('${bcSchema}.Blasts', 'U') IS NOT NULL DROP TABLE ${bcSchema}.Blasts;
            IF OBJECT_ID('${psSchema}.vwBlastActions', 'V') IS NOT NULL DROP VIEW ${psSchema}.vwBlastActions;
            IF OBJECT_ID('${psSchema}.vwBlasts', 'V') IS NOT NULL DROP VIEW ${psSchema}.vwBlasts;
            IF OBJECT_ID('${psSchema}.BlastActions', 'U') IS NOT NULL DROP TABLE ${psSchema}.BlastActions;
            IF OBJECT_ID('${psSchema}.Blasts', 'U') IS NOT NULL DROP TABLE ${psSchema}.Blasts;
            IF OBJECT_ID('${legacySchema}.vwLegacyCustomers', 'V') IS NOT NULL DROP VIEW ${legacySchema}.vwLegacyCustomers;
            IF OBJECT_ID('${legacySchema}.LegacyCustomers', 'U') IS NOT NULL DROP TABLE ${legacySchema}.LegacyCustomers;
            UPDATE __mj.EntityField SET RelatedEntityID = NULL WHERE RelatedEntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.ApplicationEntity WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.RecordChange WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.EntityIndexField WHERE EntityIndexID IN (
                SELECT ID FROM __mj.EntityIndex WHERE EntityID IN (
                    SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
                )
            );
            DELETE FROM __mj.EntityIndex WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.EntityFieldValue WHERE EntityFieldID IN (
                SELECT ID FROM __mj.EntityField WHERE EntityID IN (
                    SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
                )
            );
            DELETE FROM __mj.EntityField WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.EntityRelationship WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            ) OR RelatedEntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DELETE FROM __mj.EntityPermission WHERE EntityID IN (
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}')
            );
            DECLARE @eid UNIQUEIDENTIFIER;
            DECLARE cur CURSOR LOCAL FAST_FORWARD FOR
                SELECT ID FROM __mj.Entity WHERE SchemaName IN ('${sharedSchema}', '${bcSchema}', '${psSchema}', '${legacySchema}');
            OPEN cur;
            FETCH NEXT FROM cur INTO @eid;
            WHILE @@FETCH_STATUS = 0
            BEGIN
                EXEC __mj.spDeleteEntity @ID = @eid;
                FETCH NEXT FROM cur INTO @eid;
            END
            CLOSE cur;
            DEALLOCATE cur;
        `);

        provider = new LiveMultiInstanceProvider();
        await provider.Config(new SQLServerProviderConfigData(mjPool, '__mj', 0));
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider);
        systemUser = UserCache.Instance.GetSystemUser() ?? UserCache.Users.find(u => u.IsActive)!;
        expect(systemUser).toBeDefined();

        connector = new LocalMultiInstanceSQLConnector();

        // Create Company + 3 Integration definitions
        const comp = await provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', systemUser);
        comp.NewRecord();
        comp.Name = `MultiInstance Stress Co ${Date.now()}`;
        comp.Description = 'Multi-instance SQL Server stress test company';
        if (!await comp.Save()) {
            throw new Error(`Failed to save Company: ${comp.LatestResult?.CompleteMessage}`);
        }
        companyID = comp.ID;

        const createIntegration = async (name: string): Promise<string> => {
            const integ = await provider.GetEntityObject<MJIntegrationEntity>('MJ: Integrations', systemUser);
            integ.NewRecord();
            integ.Name = name;
            integ.ClassName = 'LocalMultiInstanceSQLConnector';
            integ.NavigationBaseURL = 'https://localhost';
            if (!await integ.Save()) {
                throw new Error(`Failed to save Integration '${name}': ${integ.LatestResult?.CompleteMessage}`);
            }
            return integ.ID;
        };
        sharedIntegrationID = await createIntegration('SQLSharedTest');
        isoIntegrationID = await createIntegration('SQLIsoTest');
        legacyIntegrationID = await createIntegration('SQLLegacyTest');

        // Create 5 connections via MJCompanyIntegrationEntityServer (runs ValidateAsync)
        ciAlpha = await createCompanyIntegration({
            integrationID: sharedIntegrationID,
            name: 'Shared Alpha',
            instanceCode: 'alpha',
            storageMode: 'Shared',
            sourceDatabase: SOURCE_DBS.alpha,
        });
        ciBeta = await createCompanyIntegration({
            integrationID: sharedIntegrationID,
            name: 'Shared Beta',
            instanceCode: 'beta',
            storageMode: 'Shared',
            sourceDatabase: SOURCE_DBS.beta,
        });
        ciGamma = await createCompanyIntegration({
            integrationID: sharedIntegrationID,
            name: 'Shared Gamma',
            instanceCode: 'gamma',
            storageMode: 'Shared',
            sourceDatabase: SOURCE_DBS.gamma,
        });
        ciBlueCypress = await createCompanyIntegration({
            integrationID: isoIntegrationID,
            name: 'Blue Cypress',
            instanceCode: 'bluecypress',
            storageMode: 'Per Instance',
            sourceDatabase: SOURCE_DBS.bluecypress,
        });
        ciPushingSend = await createCompanyIntegration({
            integrationID: isoIntegrationID,
            name: 'Pushing Send',
            instanceCode: 'pushingsend',
            storageMode: 'Per Instance',
            sourceDatabase: SOURCE_DBS.pushingsend,
        });

        // Introspect real source SQL Server schemas
        const alphaSchema = await connector.IntrospectSchema(ciAlpha);
        const bcSourceSchema = await connector.IntrospectSchema(ciBlueCypress);
        const psSourceSchema = await connector.IntrospectSchema(ciPushingSend);

        const builder = new SchemaBuilder();
        const emptyMap = new Map<string, { PrimaryKeys: ReadonlyArray<{ Name: string }> }>();

        // 1) Shared tables DDL (built from Alpha — composite Soft PK [id, __mj_integration_InstanceCode])
        const sharedConfigs = buildTargetConfigsFromSource(sharedSchema, alphaSchema, 'Shared', emptyMap);
        const sharedOut = builder.BuildSchema({
            SourceSchema: alphaSchema,
            TargetConfigs: sharedConfigs,
            Platform: 'sqlserver',
            MJVersion: '6.3.0',
            SourceType: 'SQLSharedTest',
            AdditionalSchemaInfoPath: TEMP_ADDITIONAL_SCHEMA_PATH,
            MigrationsDir: '/tmp/mj-mig',
            MetadataDir: '/tmp/mj-meta',
            ExistingTables: [],
            EntitySettingsForTargets: {},
        });
        expect(sharedOut.Errors).toEqual([]);
        writeFileSync(TEMP_ADDITIONAL_SCHEMA_PATH, sharedOut.AdditionalSchemaInfoUpdate!.Content, 'utf-8');

        // 2) PerInstance BlueCypress DDL (+ SchemaInfo prefix)
        const bcConfigs = buildTargetConfigsFromSource(bcSchema, bcSourceSchema, 'Per Instance', emptyMap);
        const bcOut = builder.BuildSchema({
            SourceSchema: bcSourceSchema,
            TargetConfigs: bcConfigs,
            Platform: 'sqlserver',
            MJVersion: '6.3.0',
            SourceType: 'SQLIsoTest',
            AdditionalSchemaInfoPath: TEMP_ADDITIONAL_SCHEMA_PATH,
            MigrationsDir: '/tmp/mj-mig',
            MetadataDir: '/tmp/mj-meta',
            ExistingTables: [],
            EntitySettingsForTargets: {},
            SchemaInfoPrefixes: BuildSchemaInfoPrefixForConnection('SQLIsoTest', 'bluecypress', 'Per Instance', bcSchema),
        });
        expect(bcOut.Errors).toEqual([]);
        writeFileSync(TEMP_ADDITIONAL_SCHEMA_PATH, bcOut.AdditionalSchemaInfoUpdate!.Content, 'utf-8');

        // 3) PerInstance PushingSend DDL (+ SchemaInfo prefix)
        const psConfigs = buildTargetConfigsFromSource(psSchema, psSourceSchema, 'Per Instance', emptyMap);
        const psOut = builder.BuildSchema({
            SourceSchema: psSourceSchema,
            TargetConfigs: psConfigs,
            Platform: 'sqlserver',
            MJVersion: '6.3.0',
            SourceType: 'SQLIsoTest',
            AdditionalSchemaInfoPath: TEMP_ADDITIONAL_SCHEMA_PATH,
            MigrationsDir: '/tmp/mj-mig',
            MetadataDir: '/tmp/mj-meta',
            ExistingTables: [],
            EntitySettingsForTargets: {},
            SchemaInfoPrefixes: BuildSchemaInfoPrefixForConnection('SQLIsoTest', 'pushingsend', 'Per Instance', psSchema),
        });
        expect(psOut.Errors).toEqual([]);
        writeFileSync(TEMP_ADDITIONAL_SCHEMA_PATH, psOut.AdditionalSchemaInfoUpdate!.Content, 'utf-8');

        // 4) Legacy single-PK table (pre-release simulation — no __mj_integration_InstanceCode in PK)
        const legacySource: SourceSchemaInfo = {
            Objects: [{
                ExternalName: 'LegacyCustomers',
                ExternalLabel: 'Legacy Customers',
                PrimaryKeyFields: ['id'],
                Relationships: [],
                Fields: [
                    { Name: 'id', Label: 'ID', SourceType: 'integer', IsRequired: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: true, IsForeignKey: false, ForeignKeyTarget: null },
                    { Name: 'name', Label: 'Name', SourceType: 'string', IsRequired: false, MaxLength: 200, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: false, IsForeignKey: false, ForeignKeyTarget: null },
                ],
            }],
        };
        const legacyConfigs = buildTargetConfigsFromSource(legacySchema, legacySource, 'Per Instance', emptyMap);
        const legacyOut = builder.BuildSchema({
            SourceSchema: legacySource,
            TargetConfigs: legacyConfigs,
            Platform: 'sqlserver',
            MJVersion: '6.3.0',
            SourceType: 'SQLLegacyTest',
            AdditionalSchemaInfoPath: TEMP_ADDITIONAL_SCHEMA_PATH,
            MigrationsDir: '/tmp/mj-mig',
            MetadataDir: '/tmp/mj-meta',
            ExistingTables: [],
            EntitySettingsForTargets: {},
        });
        expect(legacyOut.Errors).toEqual([]);
        writeFileSync(TEMP_ADDITIONAL_SCHEMA_PATH, legacyOut.AdditionalSchemaInfoUpdate!.Content, 'utf-8');

        // Execute ALL generated DDL against real SQL Server
        for (const out of [sharedOut, bcOut, psOut, legacyOut]) {
            for (const mig of out.MigrationFiles) {
                await executeBatchedSQL(mjPool, mig.Content);
            }
        }

        // Run REAL MJ CodeGen (--skipfiles --no-ai) to generate Entities, EntityFields, vw* base views, and sp* procs
        runCodeGenSkipFiles();

        // Enable base-view label join on Orders.customer_id -> Customers.name and regenerate views so we
        // verify CodeGen's instance-scoped LEFT OUTER JOIN on live SQL Server!
        await executeBatchedSQL(mjPool, `
            UPDATE ef
            SET IsNameField = 1, AutoUpdateIsNameField = 0
            FROM __mj.EntityField ef
            JOIN __mj.Entity e ON e.ID = ef.EntityID
            WHERE e.SchemaName = '${sharedSchema}' AND e.BaseTable = 'Customers' AND ef.Name = 'name';

            UPDATE ef
            SET IncludeRelatedEntityNameFieldInBaseView = 1,
                RelatedEntityNameFieldMap = 'Customer',
                AutoUpdateRelatedEntityInfo = 0
            FROM __mj.EntityField ef
            JOIN __mj.Entity e ON e.ID = ef.EntityID
            WHERE e.SchemaName = '${sharedSchema}' AND e.BaseTable = 'Orders' AND ef.Name = 'customer_id';
        `);
        runCodeGenSkipFiles();

        // Reload provider metadata + IntegrationEngineBase caches
        await provider.Refresh();
        await IntegrationEngineBase.Instance.Config(true, systemUser);
        await IntegrationEngine.Instance.Config(true, systemUser);

        // Create EntityMaps + FieldMaps for all 5 connections
        const betaSchema = await connector.IntrospectSchema(ciBeta);
        const gammaSchema = await connector.IntrospectSchema(ciGamma);
        await createEntityAndFieldMapsForConnection(ciAlpha, sharedSchema, alphaSchema);
        await createEntityAndFieldMapsForConnection(ciBeta, sharedSchema, betaSchema);
        await createEntityAndFieldMapsForConnection(ciGamma, sharedSchema, gammaSchema);
        await createEntityAndFieldMapsForConnection(ciBlueCypress, bcSchema, bcSourceSchema);
        await createEntityAndFieldMapsForConnection(ciPushingSend, psSchema, psSourceSchema);
        await IntegrationEngineBase.Instance.Config(true, systemUser);
    }, 300_000);

    afterAll(async () => {
        for (const pool of sourcePools.values()) {
            await pool.close();
        }
        sourcePools.clear();
        if (mjPool?.connected) {
            await mjPool.close();
        }
    });

    it('1. Migration & ValidateAsync: enforces InstanceCode format, uniqueness per integration, and StorageMode', async () => {
        // Reject invalid InstanceCode slug
        const badSlug = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        badSlug.NewRecord();
        badSlug.CompanyID = companyID;
        badSlug.IntegrationID = sharedIntegrationID;
        badSlug.Name = 'Bad Slug';
        badSlug.InstanceCode = 'Invalid-Slug|Pipe';
        badSlug.StorageMode = 'Shared';
        expect(await badSlug.Save()).toBe(false);

        // Reject duplicate InstanceCode under same IntegrationID
        const dup = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        dup.NewRecord();
        dup.CompanyID = companyID;
        dup.IntegrationID = sharedIntegrationID;
        dup.Name = 'Duplicate Alpha';
        dup.InstanceCode = 'alpha';
        dup.StorageMode = 'Shared';
        expect(await dup.Save()).toBe(false);

        // Allow same InstanceCode under a DIFFERENT IntegrationID
        const other = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        other.NewRecord();
        other.CompanyID = companyID;
        other.IntegrationID = legacyIntegrationID;
        other.Name = 'Legacy Alpha';
        other.InstanceCode = 'alpha';
        other.StorageMode = 'Shared';
        expect(await other.Save()).toBe(true);
        expect(await other.Delete()).toBe(true);
    });

    it('2. CodeGen & DDL: generates composite PKs, leading non-unique index, instance-scoped base views, and PerInstance SchemaInfo prefixes', async () => {
        const sharedCustomers = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Customers'
        )!;
        const sharedOrders = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Orders'
        )!;
        expect(sharedCustomers).toBeDefined();
        expect(sharedOrders).toBeDefined();

        // Shared composite Soft PK
        expect(sharedCustomers.PrimaryKeys.map(pk => pk.Name).sort()).toEqual(['__mj_integration_InstanceCode', 'id']);
        expect(sharedOrders.PrimaryKeys.map(pk => pk.Name).sort()).toEqual(['__mj_integration_InstanceCode', 'id']);

        // Non-unique PK index has __mj_integration_InstanceCode as leading key column (key_ordinal = 1)
        const idxRes = await mjPool.request().query<{ is_unique: boolean; col_name: string; key_ordinal: number }>(`
            SELECT i.is_unique, c.name AS col_name, ic.key_ordinal
            FROM sys.indexes i
            JOIN sys.index_columns ic ON i.object_id = ic.object_id AND i.index_id = ic.index_id
            JOIN sys.columns c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
            WHERE i.object_id = OBJECT_ID('${sharedSchema}.Customers') AND i.name = 'IX_${sharedSchema}_Customers_PK'
            ORDER BY ic.key_ordinal
        `);
        expect(idxRes.recordset.length).toBe(2);
        expect(idxRes.recordset[0].is_unique).toBe(false);
        expect(idxRes.recordset[0].col_name).toBe('__mj_integration_InstanceCode');
        expect(idxRes.recordset[1].col_name).toBe('id');

        // Base view LEFT OUTER JOIN scopes by __mj_integration_InstanceCode
        const viewRes = await mjPool.request().query<{ def: string }>(`
            SELECT OBJECT_DEFINITION(OBJECT_ID('${sharedSchema}.${sharedOrders.BaseView}')) AS def
        `);
        expect(viewRes.recordset[0].def).toContain('__mj_integration_InstanceCode');
        expect(viewRes.recordset[0].def).toMatch(/AND\s+\[o\]\.\[__mj_integration_InstanceCode\]\s*=\s*[^\s]+\.\[__mj_integration_InstanceCode\]/i);

        // PerInstance SchemaInfo prefixes created idempotently (<=25 chars) and distinct entity names generated
        const siRes = await mjPool.request().query<{ SchemaName: string; EntityNamePrefix: string }>(`
            SELECT SchemaName, EntityNamePrefix FROM __mj.SchemaInfo
            WHERE SchemaName IN ('${bcSchema}', '${psSchema}')
            ORDER BY SchemaName
        `);
        expect(siRes.recordset.length).toBe(2);
        for (const row of siRes.recordset) {
            expect(row.EntityNamePrefix.length).toBeLessThanOrEqual(25);
            expect(row.EntityNamePrefix.endsWith(': ')).toBe(true);
        }

        const bcBlasts = provider.Entities.find(e => e.SchemaName.toLowerCase() === bcSchema && e.BaseTable === 'Blasts')!;
        const psBlasts = provider.Entities.find(e => e.SchemaName.toLowerCase() === psSchema && e.BaseTable === 'Blasts')!;
        expect(bcBlasts.Name).not.toBe(psBlasts.Name);
        expect(bcBlasts.PrimaryKeys.map(pk => pk.Name)).toEqual(['id']);
        expect(psBlasts.PrimaryKeys.map(pk => pk.Name)).toEqual(['id']);
        expect(bcBlasts.Fields.find(f => f.Name === 'sent_count')!.Type.toLowerCase()).toBe('int');
        expect(psBlasts.Fields.find(f => f.Name === 'sent_count')!.Type.toLowerCase()).toBe('nvarchar');
    });

    it('3. Shared Mode: syncs 3 overlapping-PK accounts (600 Customers + 600 Orders) with zero overwrites, clean base-view joins, and overflow routing', async () => {
        const resAlpha = await IntegrationEngine.Instance.RunSync(ciAlpha.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(resAlpha.Success).toBe(true);
        expect(resAlpha.RecordsErrored).toBe(0);

        const resBeta = await IntegrationEngine.Instance.RunSync(ciBeta.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(resBeta.Success).toBe(true);
        expect(resBeta.RecordsErrored).toBe(0);

        const resGamma = await IntegrationEngine.Instance.RunSync(ciGamma.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(resGamma.Success).toBe(true);
        expect(resGamma.RecordsErrored).toBe(0);

        // Exact 600 rows in Customers and 600 in Orders (200 per instance)
        const counts = await mjPool.request().query<{ inst: string; c: number }>(`
            SELECT __mj_integration_InstanceCode AS inst, COUNT(*) AS c
            FROM ${sharedSchema}.Customers
            GROUP BY __mj_integration_InstanceCode
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(counts.recordset).toEqual([
            { inst: 'alpha', c: 200 },
            { inst: 'beta', c: 200 },
            { inst: 'gamma', c: 200 },
        ]);

        // Overlapping id = 42 holds 3 completely distinct rows
        const row42 = await mjPool.request().query<{ inst: string; name: string; custom_score: number | null; overflow: string | null }>(`
            SELECT __mj_integration_InstanceCode AS inst, name, custom_score, __mj_integration_CustomOverflow AS overflow
            FROM ${sharedSchema}.Customers
            WHERE id = 42
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(row42.recordset.map(r => ({ inst: r.inst, name: r.name }))).toEqual([
            { inst: 'alpha', name: 'Alpha Customer 42' },
            { inst: 'beta', name: 'Beta Customer 42' },
            { inst: 'gamma', name: 'Gamma Customer 42' },
        ]);
        // Gamma's conflicting string custom_score routed safely to __mj_integration_CustomOverflow
        const gamma42 = row42.recordset.find(r => r.inst === 'gamma')!;
        expect(gamma42.custom_score).toBeNull();
        expect(gamma42.overflow).toBeTruthy();
        expect(JSON.parse(gamma42.overflow!).custom_score).toBe('tier-gold-42');

        // Base view vwOrders returns 600 rows (ZERO 3x Cartesian fan-out!) with exact instance-matched Customer label
        const sharedOrders = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Orders'
        )!;
        const vwCount = await mjPool.request().query<{ c: number }>(`SELECT COUNT(*) AS c FROM ${sharedSchema}.${sharedOrders.BaseView}`);
        expect(vwCount.recordset[0].c).toBe(600);

        const virtualLabelField = sharedOrders.Fields.find(f => f.IsVirtual && f.Name.toLowerCase().includes('customer'));
        const labelCol = virtualLabelField?.Name || 'customer_id_Virtual';
        const vw42 = await mjPool.request().query<{ inst: string; order_code: string; CustomerLabel: string }>(`
            SELECT __mj_integration_InstanceCode AS inst, order_code, [${labelCol}] AS CustomerLabel
            FROM ${sharedSchema}.${sharedOrders.BaseView}
            WHERE id = 42
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(vw42.recordset).toEqual([
            { inst: 'alpha', order_code: 'ALPHA-ORD-42', CustomerLabel: 'Alpha Customer 42' },
            { inst: 'beta', order_code: 'BETA-ORD-42', CustomerLabel: 'Beta Customer 42' },
            { inst: 'gamma', order_code: 'GAMMA-ORD-42', CustomerLabel: 'Gamma Customer 42' },
        ]);

        // Explorer related-record tab filtering via EntityInfo.BuildRelationshipViewParams
        const sharedCustomers = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Customers'
        )!;
        const rel = sharedCustomers.RelatedEntities.find(r => r.RelatedEntityID === sharedOrders.ID)!;
        expect(rel).toBeDefined();
        const alphaCustEntity = await provider.GetEntityObject(sharedCustomers.Name, systemUser);
        const loaded = await alphaCustEntity.InnerLoad(new CompositeKey([
            { FieldName: 'id', Value: 42 },
            { FieldName: '__mj_integration_InstanceCode', Value: 'alpha' },
        ]));
        expect(loaded).toBe(true);
        const relParams = EntityInfo.BuildRelationshipViewParams(alphaCustEntity, rel);
        expect(relParams.ExtraFilter).toContain('__mj_integration_InstanceCode');
        const rv = new RunView();
        const childRows = await rv.RunView<{ order_code: string; __mj_integration_InstanceCode: string }>(relParams, systemUser);
        expect(childRows.Success).toBe(true);
        expect(childRows.Results).toHaveLength(1);
        expect(childRows.Results[0].order_code).toBe('ALPHA-ORD-42');
    }, 120_000);

    it('4. PerInstance Mode: syncs 2 accounts into dedicated schemas with independent column types', async () => {
        const resBC = await IntegrationEngine.Instance.RunSync(ciBlueCypress.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(resBC.Success).toBe(true);
        expect(resBC.RecordsErrored).toBe(0);

        const resPS = await IntegrationEngine.Instance.RunSync(ciPushingSend.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(resPS.Success).toBe(true);
        expect(resPS.RecordsErrored).toBe(0);

        const bcRow = await mjPool.request().query<{ c: number; title: string; sent_count: number; inst: string }>(`
            SELECT (SELECT COUNT(*) FROM ${bcSchema}.Blasts) AS c, title, sent_count, __mj_integration_InstanceCode AS inst
            FROM ${bcSchema}.Blasts WHERE id = 42
        `);
        expect(bcRow.recordset[0]).toEqual({
            c: 150,
            title: 'BlueCypress Blast 42',
            sent_count: 4200,
            inst: 'bluecypress',
        });

        const psRow = await mjPool.request().query<{ c: number; title: string; sent_count: string; metric: number; inst: string }>(`
            SELECT (SELECT COUNT(*) FROM ${psSchema}.Blasts) AS c, title, sent_count, pushingsend_only_metric AS metric, __mj_integration_InstanceCode AS inst
            FROM ${psSchema}.Blasts WHERE id = 42
        `);
        expect(psRow.recordset[0]).toEqual({
            c: 150,
            title: 'PushingSend Blast 42',
            sent_count: 'sent-42',
            metric: 63,
            inst: 'pushingsend',
        });
    }, 120_000);

    it('5. Concurrent Stress Test: runs all 3 Shared-mode syncs simultaneously with new overlapping PKs (201..250)', async () => {
        // Insert 50 new overlapping rows (id = 201..250) into ALL 3 source DBs
        for (const [inst, db, prefix] of [
            ['alpha', SOURCE_DBS.alpha, 'ALPHA'],
            ['beta', SOURCE_DBS.beta, 'BETA'],
            ['gamma', SOURCE_DBS.gamma, 'GAMMA'],
        ] as const) {
            const p = await getSourcePool(db);
            const scoreExpr = inst === 'gamma' ? `CONCAT('tier-platinum-', n)` : `n * 77`;
            const extraCols = inst === 'beta' ? ', beta_only_tag' : '';
            const extraVals = inst === 'beta' ? `, CONCAT('beta-new-', n)` : '';
            await p.request().batch(`
                ;WITH Nums AS (
                    SELECT TOP (50) 200 + ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects
                )
                INSERT INTO dbo.Customers (id, name, email, notes, custom_score${extraCols}, updated_at)
                SELECT n, CONCAT('${prefix} Concurrent ', n), CONCAT('conc_', n, '@example.com'), CONCAT('${prefix} note ', n), ${scoreExpr}${extraVals}, DATEADD(HOUR, 1, GETUTCDATE())
                FROM Nums;

                ;WITH Nums AS (
                    SELECT TOP (50) 200 + ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects
                )
                INSERT INTO dbo.Orders (id, customer_id, order_code, amount, updated_at)
                SELECT n, n, CONCAT('${prefix}-CONC-', n), CAST(n * 5.0 AS DECIMAL(12,2)), DATEADD(HOUR, 1, GETUTCDATE())
                FROM Nums;
            `);
        }

        // Launch all 3 syncs concurrently into the SAME shared SQL Server tables
        const [rA, rB, rC] = await Promise.all([
            IntegrationEngine.Instance.RunSync(ciAlpha.ID, systemUser, 'Manual', undefined, undefined, { FullSync: false }),
            IntegrationEngine.Instance.RunSync(ciBeta.ID, systemUser, 'Manual', undefined, undefined, { FullSync: false }),
            IntegrationEngine.Instance.RunSync(ciGamma.ID, systemUser, 'Manual', undefined, undefined, { FullSync: false }),
        ]);

        expect(rA.Success).toBe(true);
        expect(rB.Success).toBe(true);
        expect(rC.Success).toBe(true);
        expect(rA.RecordsErrored + rB.RecordsErrored + rC.RecordsErrored).toBe(0);

        const totals = await mjPool.request().query<{ inst: string; customers: number; orders: number }>(`
            SELECT
                c.__mj_integration_InstanceCode AS inst,
                COUNT(DISTINCT c.id) AS customers,
                (SELECT COUNT(*) FROM ${sharedSchema}.Orders o WHERE o.__mj_integration_InstanceCode = c.__mj_integration_InstanceCode) AS orders
            FROM ${sharedSchema}.Customers c
            GROUP BY c.__mj_integration_InstanceCode
            ORDER BY c.__mj_integration_InstanceCode
        `);
        expect(totals.recordset).toEqual([
            { inst: 'alpha', customers: 250, orders: 250 },
            { inst: 'beta', customers: 250, orders: 250 },
            { inst: 'gamma', customers: 250, orders: 250 },
        ]);
    }, 120_000);

    it('6. Idempotent Re-Sync & Composite-PK LastReconciledAt Touch: 100% skips with zero re-writes', async () => {
        // Clear LastReconciledAt on Alpha's Customers to verify composite-PK touch populates it
        await mjPool.request().query(`
            UPDATE ${sharedSchema}.Customers
            SET __mj_integration_LastReconciledAt = NULL
            WHERE __mj_integration_InstanceCode = 'alpha'
        `);

        const res = await IntegrationEngine.Instance.RunSync(ciAlpha.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(res.Success).toBe(true);
        expect(res.RecordsCreated).toBe(0);
        expect(res.RecordsUpdated).toBe(0);
        expect(res.RecordsSkipped).toBe(500); // 250 Customers + 250 Orders

        const touched = await mjPool.request().query<{ touched: number }>(`
            SELECT COUNT(*) AS touched
            FROM ${sharedSchema}.Customers
            WHERE __mj_integration_InstanceCode = 'alpha' AND __mj_integration_LastReconciledAt IS NOT NULL
        `);
        expect(touched.recordset[0].touched).toBe(250);
    }, 90_000);

    it('7. Single-Instance Update & Orphan Delete Isolation: mutating Alpha leaves Beta & Gamma untouched', async () => {
        const alphaPool = await getSourcePool(SOURCE_DBS.alpha);
        await alphaPool.request().batch(`
            UPDATE dbo.Customers SET name = 'Alpha Customer 42 UPDATED', updated_at = '2026-06-01T00:00:00' WHERE id = 42;
            DELETE FROM dbo.Orders WHERE id = 99;
            DELETE FROM dbo.Customers WHERE id = 99;
        `);

        const res = await IntegrationEngine.Instance.RunSync(ciAlpha.ID, systemUser, 'Manual', undefined, undefined, { FullSync: true });
        expect(res.Success).toBe(true);
        expect(res.RecordsErrored).toBe(0);

        // Verify #42 updated ONLY for alpha
        const row42 = await mjPool.request().query<{ inst: string; name: string }>(`
            SELECT __mj_integration_InstanceCode AS inst, name
            FROM ${sharedSchema}.Customers WHERE id = 42
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(row42.recordset).toEqual([
            { inst: 'alpha', name: 'Alpha Customer 42 UPDATED' },
            { inst: 'beta', name: 'Beta Customer 42' },
            { inst: 'gamma', name: 'Gamma Customer 42' },
        ]);

        // Verify #99 archived/tombstoned ONLY for alpha; beta & gamma stay Active
        const row99 = await mjPool.request().query<{ inst: string; status: string }>(`
            SELECT __mj_integration_InstanceCode AS inst, __mj_integration_SyncStatus AS status
            FROM ${sharedSchema}.Customers WHERE id = 99
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(row99.recordset).toEqual([
            { inst: 'alpha', status: 'Archived' },
            { inst: 'beta', status: 'Active' },
            { inst: 'gamma', status: 'Active' },
        ]);
    }, 90_000);

    it('8. Shared-Table Monotonic Schema Evolution: widens NVARCHAR(100)->NVARCHAR(500), adds beta_only_tag, never narrows to NVARCHAR(50)', async () => {
        const sharedCustomers = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Customers'
        )!;
        const existingBefore: ExistingTableInfo = {
            SchemaName: sharedCustomers.SchemaName,
            TableName: sharedCustomers.BaseTable,
            Columns: sharedCustomers.Fields.filter(f => !f.IsVirtual).map(f => ({
                Name: f.Name,
                SqlType: f.SQLFullType || f.Type,
                IsNullable: f.AllowsNull,
                MaxLength: f.MaxLength > 0 ? f.MaxLength : null,
                Precision: f.Precision > 0 ? f.Precision : null,
                Scale: f.Scale > 0 ? f.Scale : null,
            })),
        };

        const betaSchema = await connector.IntrospectSchema(ciBeta);
        const existingByKey = new Map([[`${sharedSchema}|customers`, sharedCustomers]]);
        const betaConfigs = buildTargetConfigsFromSource(sharedSchema, betaSchema, 'Shared', existingByKey)
            .filter(c => c.TableName === 'Customers');

        const evo = new SchemaEvolution();
        const betaDiff = evo.DiffSchema(
            betaSchema.Objects.find(o => o.ExternalName === 'Customers')!,
            betaConfigs[0],
            existingBefore,
            'sqlserver'
        );
        expect(betaDiff.AddedColumns.map(c => c.TargetColumnName)).toContain('beta_only_tag');
        const notesMod = betaDiff.ModifiedColumns.find(m => m.ColumnName === 'notes');
        expect(notesMod).toBeDefined();

        // Apply evolution DDL on live SQL Server
        const alterSql = evo.GenerateEvolutionMigration(betaDiff, sharedSchema, 'Customers', 'sqlserver');
        await executeBatchedSQL(mjPool, alterSql);

        // Verify physical column widened beyond the initial 400 chars (or NVARCHAR(MAX) = -1) and beta_only_tag exists
        const colCheck = await mjPool.request().query<{ COLUMN_NAME: string; CHARACTER_MAXIMUM_LENGTH: number | null }>(`
            SELECT COLUMN_NAME, CHARACTER_MAXIMUM_LENGTH
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = '${sharedSchema}' AND TABLE_NAME = 'Customers'
              AND COLUMN_NAME IN ('notes', 'beta_only_tag')
            ORDER BY COLUMN_NAME
        `);
        const betaTagCol = colCheck.recordset.find(c => c.COLUMN_NAME === 'beta_only_tag');
        const notesCol = colCheck.recordset.find(c => c.COLUMN_NAME === 'notes');
        expect(betaTagCol).toBeDefined();
        expect(notesCol).toBeDefined();
        expect(notesCol!.CHARACTER_MAXIMUM_LENGTH === -1 || (notesCol!.CHARACTER_MAXIMUM_LENGTH ?? 0) >= 500).toBe(true);

        // Now diff with Gamma (notes NVARCHAR(50) -> mapped smaller than widened notes, custom_score NVARCHAR(200)):
        // must NOT narrow notes and MUST warn & skip cross-family custom_score!
        const existingWidened: ExistingTableInfo = {
            ...existingBefore,
            Columns: [
                ...existingBefore.Columns.map(c => c.Name === 'notes' ? { ...c, SqlType: notesMod!.NewType, MaxLength: notesCol!.CHARACTER_MAXIMUM_LENGTH } : c),
                { Name: 'beta_only_tag', SqlType: 'NVARCHAR(400)', IsNullable: true, MaxLength: 400, Precision: null, Scale: null },
            ],
        };
        const gammaSchema = await connector.IntrospectSchema(ciGamma);
        const gammaConfigs = buildTargetConfigsFromSource(sharedSchema, gammaSchema, 'Shared', existingByKey)
            .filter(c => c.TableName === 'Customers');
        const gammaDiff = evo.DiffSchema(
            gammaSchema.Objects.find(o => o.ExternalName === 'Customers')!,
            gammaConfigs[0],
            existingWidened,
            'sqlserver'
        );
        expect(gammaDiff.ModifiedColumns).toHaveLength(0);
        expect(gammaDiff.Warnings.some(w => w.includes("Column 'custom_score' type family changed"))).toBe(true);
    });

    it('9. Re-Key Safety: IdentityKeyFields excludes InstanceCode & ClearRekeyedObjectData deletes ONLY the target instance rows', async () => {
        const sharedOrders = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === sharedSchema && e.BaseTable === 'Orders'
        )!;
        const builtKey = IdentityKeyFields(
            sharedOrders.Fields.map(f => ({ Name: f.Name, IsPrimaryKey: f.IsPrimaryKey, Sequence: f.Sequence }))
        );
        expect(builtKey).toEqual(['id']);
        expect(DecideRekeyed(builtKey, ['id'])).toBe(false);

        // Simulate clearing re-keyed rows for Alpha ONLY on Orders
        const rv = new RunView();
        const alphaOrdersMap = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID='${ciAlpha.ID}' AND ExternalObjectName='Orders'`,
            Fields: ['ID'],
            ResultType: 'simple',
        }, systemUser);
        const cleared = await ClearRekeyedObjectData(
            [{
                ExternalObjectName: 'Orders',
                EntityMapID: alphaOrdersMap.Results[0].ID,
                EntityID: sharedOrders.ID,
                SchemaName: sharedOrders.SchemaName,
                BaseTable: sharedOrders.BaseTable,
            }],
            ciAlpha.ID,
            systemUser,
            provider,
            100,
            'alpha'
        );
        expect(cleared).toEqual(['Orders']);

        // Alpha's orders are gone; Beta's 250 and Gamma's 250 remain completely untouched!
        const afterClear = await mjPool.request().query<{ inst: string; c: number }>(`
            SELECT __mj_integration_InstanceCode AS inst, COUNT(*) AS c
            FROM ${sharedSchema}.Orders
            GROUP BY __mj_integration_InstanceCode
            ORDER BY __mj_integration_InstanceCode
        `);
        expect(afterClear.recordset).toEqual([
            { inst: 'beta', c: 250 },
            { inst: 'gamma', c: 250 },
        ]);
    });

    it('10. Fail-Closed Legacy Overwrite Guard, In-Place Adoption & Immutability', async () => {
        // 10a. Fail-closed overwrite guard on legacy single-PK table
        const legacyEntity = provider.Entities.find(
            e => e.SchemaName.toLowerCase() === legacySchema && e.BaseTable === 'LegacyCustomers'
        )!;
        expect(legacyEntity.PrimaryKeys.map(pk => pk.Name)).toEqual(['id']);

        const legacyConn1 = await createCompanyIntegration({
            integrationID: legacyIntegrationID,
            name: 'Legacy Conn 1',
            instanceCode: null,
            storageMode: 'Shared',
            sourceDatabase: SOURCE_DBS.alpha,
        });
        const legacyConn2 = await createCompanyIntegration({
            integrationID: legacyIntegrationID,
            name: 'Legacy Conn 2',
            instanceCode: 'second',
            storageMode: 'Shared',
            sourceDatabase: SOURCE_DBS.beta,
        });

        const mapLegacy = async (ciID: string) => {
            const em = await provider.GetEntityObject<MJCompanyIntegrationEntityMapEntity>(
                'MJ: Company Integration Entity Maps',
                systemUser
            );
            em.NewRecord();
            em.CompanyIntegrationID = ciID;
            em.ExternalObjectName = 'Customers';
            em.EntityID = legacyEntity.ID;
            em.SyncDirection = 'Pull';
            em.SyncEnabled = true;
            em.Status = 'Active';
            expect(await em.Save()).toBe(true);
        };
        await mapLegacy(legacyConn1.ID);
        await mapLegacy(legacyConn2.ID);

        // Attempting to sync legacyConn2 in Shared mode against legacyEntity MUST fail closed
        await expect(
            IntegrationEngine.Instance.RunSync(legacyConn2.ID, systemUser, 'Manual')
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);

        // 10b. Post-mapping immutability on ciAlpha (InstanceCode already set + entity maps exist)
        const reloadAlpha = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        expect(await reloadAlpha.Load(ciAlpha.ID)).toBe(true);
        reloadAlpha.InstanceCode = 'alpha_renamed';
        expect(await reloadAlpha.Save()).toBe(false);

        // 10c. In-place adoption: legacy InstanceCode=NULL connection whose entities already live in sqlisotest_bluecypress
        const adoptConn = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        adoptConn.NewRecord();
        adoptConn.CompanyID = companyID;
        adoptConn.IntegrationID = isoIntegrationID;
        adoptConn.Name = 'Stopgap Connection';
        adoptConn.InstanceCode = null;
        adoptConn.StorageMode = 'Shared';
        adoptConn.IsActive = true;
        // Bypass default auto-fill by saving then nulling InstanceCode via SQL to simulate pre-release 6.2.2 stopgap row
        expect(await adoptConn.Save()).toBe(true);
        await mjPool.request()
            .input('id', mssql.UniqueIdentifier, adoptConn.ID)
            .query(`UPDATE __mj.CompanyIntegration SET InstanceCode = NULL, StorageMode = 'Shared' WHERE ID = @id`);

        // Map it to sqlisotest_bluecypress.Blasts (simulating 6.2.2 stopgap)
        const bcBlasts = provider.Entities.find(e => e.SchemaName.toLowerCase() === bcSchema && e.BaseTable === 'Blasts')!;
        const adoptMap = await provider.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', systemUser);
        adoptMap.NewRecord();
        adoptMap.CompanyIntegrationID = adoptConn.ID;
        adoptMap.ExternalObjectName = 'Blasts';
        adoptMap.EntityID = bcBlasts.ID;
        adoptMap.SyncDirection = 'Pull';
        adoptMap.SyncEnabled = true;
        adoptMap.Status = 'Active';
        expect(await adoptMap.Save()).toBe(true);

        // Reload as a legacy NULL connection; adopting with wrong slug must fail
        const reloadAdopt = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        expect(await reloadAdopt.Load(adoptConn.ID)).toBe(true);
        reloadAdopt.StorageMode = 'Per Instance';
        reloadAdopt.InstanceCode = 'wrongslug';
        expect(await reloadAdopt.Save()).toBe(false);

        // Free up 'bluecypress' slug on ciBlueCypress so we can verify in-place adoption to 'bluecypress' succeeds!
        await mjPool.request()
            .input('id', mssql.UniqueIdentifier, ciBlueCypress.ID)
            .query(`UPDATE __mj.CompanyIntegration SET InstanceCode = 'bluecypress_orig' WHERE ID = @id`);

        const reloadAdopt2 = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', systemUser);
        expect(await reloadAdopt2.Load(adoptConn.ID)).toBe(true);
        reloadAdopt2.StorageMode = 'Per Instance';
        reloadAdopt2.InstanceCode = 'bluecypress';
        expect(await reloadAdopt2.Save()).toBe(true);
    });
});
