import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { configInfo, ConfigInfoSchema, DEFAULT_CODEGEN_CONFIG } from '../Config/config';
import {
    BuildBoundedConstraintName,
    EXCLUDED_USER_AUDIT_ENTITIES,
    IsExcludedFromUserAuditColumns,
} from '../Database/codeGenDatabaseProvider';
import { IsTableExcludedByConfig } from '../Database/exclude-tables';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';

function buildEntity(opts: {
    name?: string;
    schema?: string;
    table?: string;
    config?: Record<string, unknown> | null;
    includeUpdatedAt?: boolean;
    includeUserAuditFields?: boolean;
    userAuditNullable?: boolean;
    extraFieldCount?: number;
    platform?: 'sqlserver' | 'postgresql';
} = {}): EntityInfo {
    const isPg = opts.platform === 'postgresql';
    const uuidType = isPg ? 'uuid' : 'uniqueidentifier';
    const tsType = isPg ? 'timestamptz' : 'datetimeoffset';
    const strType = isPg ? 'text' : 'nvarchar';
    const fields: Record<string, unknown>[] = [
        {
            ID: 'f-id',
            Name: 'ID',
            CodeName: 'ID',
            Type: uuidType,
            IsPrimaryKey: true,
            AllowsNull: false,
            AllowUpdateAPI: false,
            IsVirtual: false,
            AutoIncrement: false,
            DefaultValue: isPg ? 'gen_random_uuid()' : 'newsequentialid()',
        },
        {
            ID: 'f-name',
            Name: 'Name',
            CodeName: 'Name',
            Type: strType,
            Length: isPg ? 0 : 100,
            IsPrimaryKey: false,
            AllowsNull: false,
            AllowUpdateAPI: true,
            IsVirtual: false,
            AutoIncrement: false,
        },
    ];
    for (let i = 0; i < (opts.extraFieldCount ?? 0); i++) {
        fields.push({
            ID: `f-extra-${i}`,
            Name: `ExtraField${i}`,
            CodeName: `ExtraField${i}`,
            Type: strType,
            IsPrimaryKey: false,
            AllowsNull: true,
            AllowUpdateAPI: true,
            IsVirtual: false,
            AutoIncrement: false,
        });
    }
    if (opts.includeUpdatedAt !== false) {
        fields.push(
            {
                ID: 'f-ca',
                Name: '__mj_CreatedAt',
                CodeName: '__mj_CreatedAt',
                Type: tsType,
                IsPrimaryKey: false,
                AllowsNull: false,
                AllowUpdateAPI: false,
                IsVirtual: false,
                AutoIncrement: false,
            },
            {
                ID: 'f-ua',
                Name: '__mj_UpdatedAt',
                CodeName: '__mj_UpdatedAt',
                Type: tsType,
                IsPrimaryKey: false,
                AllowsNull: false,
                AllowUpdateAPI: false,
                IsVirtual: false,
                AutoIncrement: false,
            }
        );
    }
    if (opts.includeUserAuditFields) {
        const nullable = opts.userAuditNullable ?? true;
        fields.push(
            {
                ID: 'f-cbu',
                Name: '__mj_CreatedByUserID',
                CodeName: '__mj_CreatedByUserID',
                Type: uuidType,
                IsPrimaryKey: false,
                AllowsNull: nullable,
                AllowUpdateAPI: false,
                IsVirtual: false,
                AutoIncrement: false,
            },
            {
                ID: 'f-ubu',
                Name: '__mj_UpdatedByUserID',
                CodeName: '__mj_UpdatedByUserID',
                Type: uuidType,
                IsPrimaryKey: false,
                AllowsNull: nullable,
                AllowUpdateAPI: false,
                IsVirtual: false,
                AutoIncrement: false,
            }
        );
    }

    return new EntityInfo({
        ID: 'ent-test',
        Name: opts.name ?? 'Test Widgets',
        SchemaName: opts.schema ?? '__mj',
        BaseTable: opts.table ?? 'TestWidget',
        BaseTableCodeName: opts.table ?? 'TestWidget',
        BaseView: 'vwTestWidgets',
        CodeName: 'TestWidget',
        ClassName: 'TestWidget',
        Configuration: opts.config ? JSON.stringify(opts.config) : null,
        EntityFields: fields,
    });
}

describe('CodeGen Slice 0 — Optional System User-Audit Columns', () => {
    let origGlobalTrack: boolean | undefined;
    let origGlobalNullable: boolean | undefined;

    beforeEach(() => {
        origGlobalTrack = configInfo.trackUserAuditColumns;
        origGlobalNullable = configInfo.userAuditColumnsNullable;
        configInfo.trackUserAuditColumns = false;
        configInfo.userAuditColumnsNullable = true;
    });

    afterEach(() => {
        configInfo.trackUserAuditColumns = origGlobalTrack ?? false;
        configInfo.userAuditColumnsNullable = origGlobalNullable ?? true;
    });

    describe('configInfoSchema defaults & exclusions', () => {
        it('defaults trackUserAuditColumns=false and userAuditColumnsNullable=true', () => {
            expect(DEFAULT_CODEGEN_CONFIG.trackUserAuditColumns).toBe(false);
            expect(DEFAULT_CODEGEN_CONFIG.userAuditColumnsNullable).toBe(true);

            const parsed = ConfigInfoSchema.parse(DEFAULT_CODEGEN_CONFIG);
            expect(parsed.trackUserAuditColumns).toBe(false);
            expect(parsed.userAuditColumnsNullable).toBe(true);

            const overridden = ConfigInfoSchema.parse({
                ...DEFAULT_CODEGEN_CONFIG,
                trackUserAuditColumns: true,
                userAuditColumnsNullable: false,
            });
            expect(overridden.trackUserAuditColumns).toBe(true);
            expect(overridden.userAuditColumnsNullable).toBe(false);
        });

        it('filters entities using tri-state config, EXCLUDED_USER_AUDIT_ENTITIES, and excludeTables', () => {
            expect(EXCLUDED_USER_AUDIT_ENTITIES.has('MJ: Record Changes')).toBe(true);
            expect(IsExcludedFromUserAuditColumns('MJ: Record Changes')).toBe(true);
            expect(IsExcludedFromUserAuditColumns('  mj: record changes ')).toBe(true);
            expect(IsExcludedFromUserAuditColumns('MJ: Metadata Overrides')).toBe(false);

            const entities = [
                { Name: 'DefaultEntity', SchemaName: 'dbo', BaseTable: 'DefaultEntity', Configuration: null },
                { Name: 'OptedInEntity', SchemaName: 'dbo', BaseTable: 'OptedInEntity', Configuration: JSON.stringify({ TrackUserAuditColumns: true }) },
                { Name: 'OptedOutEntity', SchemaName: 'dbo', BaseTable: 'OptedOutEntity', Configuration: JSON.stringify({ TrackUserAuditColumns: false }) },
                { Name: 'MJ: Record Changes', SchemaName: '__mj', BaseTable: 'RecordChange', Configuration: JSON.stringify({ TrackUserAuditColumns: true }) },
                { Name: 'ExcludedTableEntity', SchemaName: 'dbo', BaseTable: 'sysdiagrams', Configuration: JSON.stringify({ TrackUserAuditColumns: true }) },
            ];
            const excludeTables = [{ schema: '%', table: 'sys%' }];

            expect(IsTableExcludedByConfig('dbo', 'sysdiagrams', excludeTables)).toBe(true);
            expect(IsTableExcludedByConfig('dbo', 'OptedInEntity', excludeTables)).toBe(false);

            // Global OFF: only explicit opt-in survives (excluding Record Changes and excluded tables)
            const whenGlobalOff = ManageMetadataBase.FilterEntitiesForUserAuditColumns(entities, false, excludeTables);
            expect(whenGlobalOff.map(e => e.Name)).toEqual(['OptedInEntity']);

            // Global ON: inherited + opted-in survive; opted-out, Record Changes, and excluded tables are skipped
            const whenGlobalOn = ManageMetadataBase.FilterEntitiesForUserAuditColumns(entities, true, excludeTables);
            expect(whenGlobalOn.map(e => e.Name)).toEqual(['DefaultEntity', 'OptedInEntity']);
        });

        it('keeps bounded constraint names distinct and within PostgreSQL 63-char and SQL Server 128-char limits', () => {
            const longTable = 'VeryLongEnterpriseMultiTenantOrganizationConfigurationHistoryTable';
            const pgCreated = BuildBoundedConstraintName('FK', longTable, '__mj_CreatedByUserID', 63);
            const pgUpdated = BuildBoundedConstraintName('FK', longTable, '__mj_UpdatedByUserID', 63);
            expect(pgCreated.length).toBeLessThanOrEqual(63);
            expect(pgUpdated.length).toBeLessThanOrEqual(63);
            expect(pgCreated).not.toBe(pgUpdated);
            expect(pgCreated.endsWith('__mj_CreatedByUserID')).toBe(true);
            expect(pgUpdated.endsWith('__mj_UpdatedByUserID')).toBe(true);

            const ssCreated = BuildBoundedConstraintName('FK', longTable, '__mj_CreatedByUserID', 128);
            expect(ssCreated.length).toBeLessThanOrEqual(128);
        });
    });

    describe('SQLServerCodeGenProvider', () => {
        const provider = new SQLServerCodeGenProvider();

        it('emits DEFAULT (<sessionUserExpr>) on BOTH nullable and NOT NULL user-audit columns and NO ACTION FKs', () => {
            const nullableDDL = provider.AddUserAuditColumnSQL('__mj', 'MetadataOverride', '__mj_CreatedByUserID', true);
            expect(nullableDDL).toContain('[__mj_CreatedByUserID] UNIQUEIDENTIFIER NULL');
            expect(nullableDDL).toContain("DEFAULT (TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(36), SESSION_CONTEXT(N'mj.user_id')), N'')))");

            const notNullDDL = provider.AddUserAuditColumnSQL('__mj', 'HighIntegrityTx', '__mj_CreatedByUserID', false);
            expect(notNullDDL).toContain('[__mj_CreatedByUserID] UNIQUEIDENTIFIER NOT NULL');
            expect(notNullDDL).toContain("DEFAULT (TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(36), SESSION_CONTEXT(N'mj.user_id')), N'')))");

            const fkDDL = provider.AddUserAuditForeignKeySQL('__mj', 'MetadataOverride', '__mj_CreatedByUserID', '__mj');
            expect(fkDDL).toContain('FOREIGN KEY ([__mj_CreatedByUserID]) REFERENCES [__mj].[User]([ID]) ON DELETE NO ACTION');
        });

        it('recognizes SQL Server catalog-normalized session-user default expressions idempotently', () => {
            expect(provider.IsSessionUserDefaultEquivalent(provider.SessionUserExpression)).toBe(true);
            expect(
                provider.IsSessionUserDefaultEquivalent(
                    "(try_convert(uniqueidentifier,nullif(CONVERT([nvarchar](36),session_context(N'mj.user_id')),N'')))"
                )
            ).toBe(true);
            // SQL Server 2022 catalog normalizes TRY_CONVERT(UNIQUEIDENTIFIER, x) to TRY_CAST(x AS [uniqueidentifier])
            expect(
                provider.IsSessionUserDefaultEquivalent(
                    "(TRY_CAST(nullif(CONVERT([nvarchar](36),session_context(N'mj.user_id')),N'') AS [uniqueidentifier]))"
                )
            ).toBe(true);
            expect(provider.IsSessionUserDefaultEquivalent('(getutcdate())')).toBe(false);
            expect(provider.IsSessionUserDefaultEquivalent(null)).toBe(false);
        });

        it('emits session-user assignments in spCreate, spUpdate, and unified trgUpdate when opted in, and omits them when opted out', () => {
            const optedIn = buildEntity({
                config: { TrackUserAuditColumns: true },
                includeUserAuditFields: true,
                platform: 'sqlserver',
            });
            const createSQL = provider.generateCRUDCreate(optedIn);
            expect(createSQL).not.toContain('@__mj_CreatedByUserID');
            expect(createSQL).not.toContain('@__mj_UpdatedByUserID');
            expect(createSQL).toContain('[__mj_CreatedByUserID]');
            expect(createSQL).toContain('[__mj_UpdatedByUserID]');
            expect(createSQL).toContain(provider.SessionUserExpression);

            const updateSQL = provider.generateCRUDUpdate(optedIn);
            expect(updateSQL).not.toContain('@__mj_CreatedByUserID');
            expect(updateSQL).not.toContain('@__mj_UpdatedByUserID');
            expect(updateSQL).toContain(`[__mj_UpdatedByUserID] = ${provider.SessionUserExpression}`);
            // Trigger must guard only against self-recursion (TRIGGER_NESTLEVEL), never skip attribution
            // when a direct SQL UPDATE supplies __mj_UpdatedAt or attempts to spoof __mj_UpdatedByUserID.
            expect(updateSQL).toContain('IF TRIGGER_NESTLEVEL(@@PROCID) > 1');
            expect(updateSQL).not.toContain('NOT UPDATE([__mj_UpdatedByUserID])');
            expect(updateSQL).toContain('__mj_UpdatedAt = GETUTCDATE()');

            // Non-destructive opt-out: columns still exist on table, TrackUserAuditColumns flipped to false
            const optedOut = buildEntity({
                config: { TrackUserAuditColumns: false },
                includeUserAuditFields: true,
                platform: 'sqlserver',
            });
            const optedOutCreate = provider.generateCRUDCreate(optedOut);
            expect(optedOutCreate).not.toContain('[__mj_CreatedByUserID]');
            expect(optedOutCreate).not.toContain('SESSION_CONTEXT');

            const optedOutUpdate = provider.generateCRUDUpdate(optedOut);
            expect(optedOutUpdate).not.toContain('[__mj_UpdatedByUserID]');
            expect(optedOutUpdate).toContain('IF NOT UPDATE([__mj_UpdatedAt])\n');
        });

        it('emits recursion-guarded trigger for opted-in entity without __mj_UpdatedAt', () => {
            const noTimestamps = buildEntity({
                config: { TrackUserAuditColumns: true },
                includeUpdatedAt: false,
                includeUserAuditFields: true,
                platform: 'sqlserver',
            });
            const updateSQL = provider.generateCRUDUpdate(noTimestamps);
            expect(updateSQL).toContain('IF TRIGGER_NESTLEVEL(@@PROCID) > 1');
            expect(updateSQL).not.toContain('NOT UPDATE([__mj_UpdatedByUserID])');
            expect(updateSQL).toContain(`[__mj_UpdatedByUserID] = ${provider.SessionUserExpression}`);
            expect(updateSQL).not.toContain('__mj_UpdatedAt');
        });

        it('keeps addDefaultConstraintSQL constraint names bounded within SQL Server 128-char identifier limit', () => {
            const longTable = 'EnterpriseMultiTenantOrganizationConfigurationVersionHistoryArchiveLedgerRecordTableExtraLongIdentifierName12345';
            expect(longTable.length).toBeGreaterThan(110);

            const createdSQL = provider.addDefaultConstraintSQL('__mj', longTable, '__mj_CreatedByUserID', `(${provider.SessionUserExpression})`);
            const updatedSQL = provider.addDefaultConstraintSQL('__mj', longTable, '__mj_UpdatedByUserID', `(${provider.SessionUserExpression})`);
            const createdMatch = createdSQL.match(/ADD CONSTRAINT \[([^\]]+)\]/);
            const updatedMatch = updatedSQL.match(/ADD CONSTRAINT \[([^\]]+)\]/);

            expect(createdMatch).not.toBeNull();
            expect(updatedMatch).not.toBeNull();
            expect(createdMatch![1].length).toBeLessThanOrEqual(128);
            expect(updatedMatch![1].length).toBeLessThanOrEqual(128);
            expect(createdMatch![1]).not.toBe(updatedMatch![1]);
            expect(createdMatch![1].endsWith('__mj_CreatedByUserID')).toBe(true);
            expect(updatedMatch![1].endsWith('__mj_UpdatedByUserID')).toBe(true);
        });

        it('marks user-audit columns AllowUpdateAPI = 0 in pending fields query and returns them in datestamps_only mode', () => {
            const pendingSQL = provider.getPendingEntityFieldsSQL('__mj');
            expect(pendingSQL).toContain("sf.FieldName = '__mj_CreatedByUserID'");
            expect(pendingSQL).toContain("sf.FieldName = '__mj_UpdatedByUserID'");

            const dsEntity = buildEntity({
                config: { TrackUserAuditColumns: true, SaveReturnMode: 'datestamps_only' },
                includeUserAuditFields: true,
                platform: 'sqlserver',
            });
            const createSQL = provider.generateCRUDCreate(dsEntity);
            expect(createSQL).toContain('SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt], [__mj_CreatedByUserID], [__mj_UpdatedByUserID] FROM');
        });
    });

    describe('PostgreSQLCodeGenProvider', () => {
        const provider = new PostgreSQLCodeGenProvider();

        it('emits DEFAULT <sessionUserExpr> on BOTH nullable and NOT NULL user-audit columns and NO ACTION FKs', () => {
            const nullableDDL = provider.AddUserAuditColumnSQL('__mj', 'MetadataOverride', '__mj_CreatedByUserID', true);
            expect(nullableDDL).toContain('"__mj_CreatedByUserID" UUID NULL DEFAULT (CASE WHEN NULLIF(current_setting(\'mj.user_id\', true), \'\')');

            const notNullDDL = provider.AddUserAuditColumnSQL('__mj', 'HighIntegrityTx', '__mj_CreatedByUserID', false);
            expect(notNullDDL).toContain('"__mj_CreatedByUserID" UUID NOT NULL DEFAULT (CASE WHEN NULLIF(current_setting(\'mj.user_id\', true), \'\')');

            const fkDDL = provider.AddUserAuditForeignKeySQL('__mj', 'MetadataOverride', '__mj_CreatedByUserID', '__mj');
            expect(fkDDL).toContain('FOREIGN KEY ("__mj_CreatedByUserID") REFERENCES "__mj"."User"("ID") ON DELETE NO ACTION');
        });

        it('recognizes PostgreSQL pg_attrdef-normalized session-user default expressions idempotently', () => {
            expect(provider.IsSessionUserDefaultEquivalent(provider.SessionUserExpression)).toBe(true);
            expect(
                provider.IsSessionUserDefaultEquivalent(
                    "CASE WHEN (NULLIF(current_setting('mj.user_id'::text, true), ''::text) ~* '^[0-9a-f]{8}-'::text) THEN (current_setting('mj.user_id'::text, true))::uuid ELSE NULL::uuid END"
                )
            ).toBe(true);
            expect(provider.IsSessionUserDefaultEquivalent('now()')).toBe(false);
        });

        it('emits session-user assignments in standard CRUD functions and BEFORE UPDATE trigger when opted in', () => {
            const optedIn = buildEntity({
                config: { TrackUserAuditColumns: true, SaveReturnMode: 'datestamps_only' },
                includeUserAuditFields: true,
                platform: 'postgresql',
            });
            const createSQL = provider.generateCRUDCreate(optedIn);
            expect(createSQL).not.toContain('p___mj_createdbyuserid');
            expect(createSQL).toContain('"__mj_CreatedByUserID"');
            expect(createSQL).toContain('"__mj_UpdatedByUserID"');
            expect(createSQL).toContain(provider.SessionUserExpression);
            expect(createSQL).toContain('RETURNS TABLE("ID" uuid, "__mj_CreatedAt" timestamptz, "__mj_UpdatedAt" timestamptz, "__mj_CreatedByUserID" uuid, "__mj_UpdatedByUserID" uuid)');

            const updateSQL = provider.generateCRUDUpdate(optedIn);
            expect(updateSQL).toContain(`"__mj_UpdatedByUserID" = ${provider.SessionUserExpression}`);
            expect(updateSQL).toContain(`NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';`);
            expect(updateSQL).toContain(`NEW."__mj_UpdatedByUserID" := ${provider.SessionUserExpression};`);

            // Non-destructive opt-out
            const optedOut = buildEntity({
                config: { TrackUserAuditColumns: false },
                includeUserAuditFields: true,
                platform: 'postgresql',
            });
            const optedOutUpdate = provider.generateCRUDUpdate(optedOut);
            expect(optedOutUpdate).not.toContain('NEW."__mj_UpdatedByUserID"');
            expect(optedOutUpdate).not.toContain('"__mj_UpdatedByUserID" =');
        });

        it('emits session-user assignments in PostgreSQL JSON-arg CRUD functions for wide entities', () => {
            // 50 nullable fields -> 50 + 50 clear companions + 1 PK = 101 >= 90 -> JSON-arg shape
            const wideOptedIn = buildEntity({
                config: { TrackUserAuditColumns: true },
                includeUserAuditFields: true,
                extraFieldCount: 50,
                platform: 'postgresql',
            });
            const createSQL = provider.generateCRUDCreate(wideOptedIn);
            expect(createSQL).toContain('(JSON-arg shape)');
            expect(createSQL).toContain(`quote_ident('__mj_CreatedByUserID')`);
            expect(createSQL).toContain(`quote_ident('__mj_UpdatedByUserID')`);
            expect(createSQL).toContain("current_setting(''mj.user_id'', true)");

            const updateSQL = provider.generateCRUDUpdate(wideOptedIn);
            expect(updateSQL).toContain('(JSON-arg shape)');
            expect(updateSQL).toContain(`"__mj_UpdatedByUserID" = ${provider.SessionUserExpression}`);
        });

        it('marks user-audit columns AllowUpdateAPI = FALSE in pending fields query', () => {
            const pendingSQL = provider.getPendingEntityFieldsSQL('__mj');
            expect(pendingSQL).toContain(`WHEN sf."FieldName" = '__mj_CreatedByUserID' THEN FALSE`);
            expect(pendingSQL).toContain(`WHEN sf."FieldName" = '__mj_UpdatedByUserID' THEN FALSE`);
        });
    });
});
