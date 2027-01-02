import { describe, it, expect } from 'vitest';
import {
    BuildSharedMultiInstanceUpgradePlan,
    ParseExplicitCodeMapEntries,
    UpdateAdditionalSchemaInfoForSharedUpgrade,
    type LegacySharedConnectionInput,
    type LegacySharedTableInput,
} from '../custom/MultiInstanceUpgradePlanner';

const BILLCOM_TABLES: LegacySharedTableInput[] = [
    {
        EntityID: '11111111-1111-1111-1111-111111111111',
        EntityName: 'Bill.com Customers',
        SchemaName: 'bill_com',
        TableName: 'customers',
        PrimaryKeyFields: ['id'],
    },
    {
        EntityID: '22222222-2222-2222-2222-222222222222',
        EntityName: 'Bill.com Invoices',
        SchemaName: 'bill_com',
        TableName: 'invoices',
        PrimaryKeyFields: ['id'],
    },
];

const BILLCOM_CONNECTIONS: LegacySharedConnectionInput[] = [
    { ID: 'aaaa0001-0000-0000-0000-000000000001', Name: 'Bill.com - Northstar Industrial', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
    { ID: 'aaaa0002-0000-0000-0000-000000000002', Name: 'Bill.com - Sidecar', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
    { ID: 'aaaa0003-0000-0000-0000-000000000003', Name: 'Bill.com - Sidecar', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
];

describe('MultiInstanceUpgradePlanner', () => {
    it('generates a complete, idempotent SQL Server upgrade migration for legacy Shared connections', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            CoreSchema: '__mj',
            Connections: BILLCOM_CONNECTIONS,
            Tables: BILLCOM_TABLES,
            ExplicitCodeMap: {
                'aaaa0001-0000-0000-0000-000000000001': 'northstar_west',
            },
        });

        expect(plan.Valid).toBe(true);
        expect(plan.Errors).toEqual([]);
        expect(plan.SchemaName).toBe('bill_com');
        expect(plan.Connections.map(c => c.AssignedInstanceCode)).toEqual([
            'northstar_west',
            'bill_com_sidecar',
            'bill_com_sidecar_2',
        ]);

        // Phase 1: idempotent ALTER TABLE ADD column separated by GO before UPDATE statements
        const addColIdx = plan.SQL.indexOf("IF COL_LENGTH(N'[bill_com].[customers]', N'__mj_integration_InstanceCode') IS NULL");
        const goIdx = plan.SQL.indexOf('\nGO\n', addColIdx);
        const backfillIdx = plan.SQL.indexOf('FROM [bill_com].[customers] AS t');
        expect(addColIdx).toBeGreaterThan(-1);
        expect(goIdx).toBeGreaterThan(addColIdx);
        expect(backfillIdx).toBeGreaterThan(goIdx);

        // Phase 2: record-map backfill with IS NULL guard and COLLATE DATABASE_DEFAULT
        expect(plan.SQL).toContain("SET t.[__mj_integration_InstanceCode] = 'northstar_west'");
        expect(plan.SQL).toContain("COLLATE DATABASE_DEFAULT");
        expect(plan.SQL).toContain('WHERE t.[__mj_integration_InstanceCode] IS NULL');

        // Phase 3: drop legacy UQ constraint & PK index + create leading-column non-unique PK index
        expect(plan.SQL).toContain('UQ_bill_com_customers_PK');
        expect(plan.SQL).toContain('IX_bill_com_customers_PK');
        expect(plan.SQL).toContain('([__mj_integration_InstanceCode], [id])');
        expect(plan.SQL).not.toContain('CREATE UNIQUE INDEX');

        // Phase 4: join to stamped mirror row so missed rows never have their maps rewritten
        const phase4Start = plan.SQL.indexOf('-- Phase 4:');
        const phase5Start = plan.SQL.indexOf('-- Phase 5:');
        expect(phase4Start).toBeGreaterThan(-1);
        expect(phase5Start).toBeGreaterThan(phase4Start);
        const phase4Sql = plan.SQL.slice(phase4Start, phase5Start);
        expect(phase4Sql).toContain('INNER JOIN [bill_com].[customers] AS t');
        expect(phase4Sql).toContain("AND t.[__mj_integration_InstanceCode] = 'northstar_west'");
        expect(phase4Sql).toContain("AND rm.[CompanyIntegrationID] = 'aaaa0001-0000-0000-0000-000000000001'");
        expect(phase4Sql).toContain("ON rm.[EntityID] = '11111111-1111-1111-1111-111111111111'");
        expect(phase4Sql).toContain('rm.[EntityRecordID] COLLATE DATABASE_DEFAULT =');
        expect(plan.SQL).not.toContain('NOT LIKE');

        // Phase 5: stamp CompanyIntegration.InstanceCode + StorageMode
        expect(plan.SQL).toContain(
            "SET [InstanceCode] = 'northstar_west', [StorageMode] = 'Shared'"
        );
        expect(plan.SQL).toContain("WHERE [ID] = 'aaaa0001-0000-0000-0000-000000000001' AND [InstanceCode] IS NULL");

        // Header + Phase 6: QUOTED_IDENTIFIER ON, single-database warning, and remaining-NULL count query
        expect(plan.SQL).toContain('SET QUOTED_IDENTIFIER ON;');
        expect(plan.SQL).toMatch(/specific to this database/i);
        expect(plan.SQL).toContain('RemainingNullRows');
    });

    it('generates valid PostgreSQL DDL, backfill, index, and record-map SQL including multi-column natural keys', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'PheedLoop',
            Platform: 'postgresql',
            CoreSchema: '__mj',
            Connections: [
                { ID: 'bbbb0001-0000-0000-0000-000000000001', Name: 'Annual Conf', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
            ],
            Tables: [
                {
                    EntityID: '33333333-3333-3333-3333-333333333333',
                    EntityName: 'PheedLoop Attendees',
                    SchemaName: 'pheedloop',
                    TableName: 'attendees',
                    PrimaryKeyFields: ['code', 'eventCode'],
                },
            ],
            DefaultUnmappedInstanceCode: 'annual_conf',
        });

        expect(plan.Valid).toBe(true);
        expect(plan.SQL).toContain('ALTER TABLE "pheedloop"."attendees" ADD COLUMN IF NOT EXISTS "__mj_integration_InstanceCode" VARCHAR(50) NULL;');
        expect(plan.SQL).toContain('UPDATE "pheedloop"."attendees" AS t');
        expect(plan.SQL).toContain(`rm."EntityRecordID" = CAST(t."code" AS TEXT) || '|' || CAST(t."eventCode" AS TEXT)`);
        expect(plan.SQL).toContain('DROP CONSTRAINT IF EXISTS "UQ_pheedloop_attendees_PK"');
        expect(plan.SQL).toContain('("__mj_integration_InstanceCode", "code", "eventCode")');
        // Phase 4 joins to stamped mirror table rather than blind RIGHT() suffix check
        expect(plan.SQL).toContain('UPDATE "__mj"."CompanyIntegrationRecordMap" AS rm');
        expect(plan.SQL).toContain('FROM "pheedloop"."attendees" AS t');
        expect(plan.SQL).toContain(`t."__mj_integration_InstanceCode" = 'annual_conf'`);
        expect(plan.SQL).toContain(`"EntityRecordID" = rm."EntityRecordID" || '|annual_conf'`);
        // Fallback unmapped update emitted when DefaultUnmappedInstanceCode is set
        expect(plan.SQL).toContain(`UPDATE "pheedloop"."attendees"\nSET "__mj_integration_InstanceCode" = 'annual_conf'\nWHERE "__mj_integration_InstanceCode" IS NULL;`);
        expect(plan.SQL).toContain('RemainingNullRows');
    });

    it('reserves existing InstanceCodes across ALL storage modes (including Per Instance) so Phase 5 never hits the unique index', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: [
                { ID: 'aaaa0001-0000-0000-0000-000000000001', Name: 'Beta', InstanceCode: 'beta', StorageMode: 'Per Instance', IsActive: true },
                { ID: 'aaaa0002-0000-0000-0000-000000000002', Name: 'Alpha', InstanceCode: 'alpha', StorageMode: 'Shared', IsActive: true },
                { ID: 'aaaa0003-0000-0000-0000-000000000003', Name: 'Beta', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                { ID: 'aaaa0004-0000-0000-0000-000000000004', Name: 'Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
            ],
            Tables: BILLCOM_TABLES,
        });

        expect(plan.Valid).toBe(true);
        // Per Instance connection is NOT included in Shared upgrade connections, but its code 'beta' WAS reserved!
        expect(plan.Connections.map(c => ({ id: c.CompanyIntegrationID, code: c.AssignedInstanceCode, update: c.NeedsUpdate }))).toEqual([
            { id: 'aaaa0002-0000-0000-0000-000000000002', code: 'alpha', update: false },
            { id: 'aaaa0003-0000-0000-0000-000000000003', code: 'beta_2', update: true },
            { id: 'aaaa0004-0000-0000-0000-000000000004', code: 'alpha_2', update: true },
        ]);
        expect(plan.SQL).not.toContain('aaaa0001-0000-0000-0000-000000000001');
    });

    it('stamps only Shared connections that map at least one upgraded table and fails when 0 tables need upgrading', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: [
                { ID: 'aaaa0001-0000-0000-0000-000000000001', Name: 'Shared Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                { ID: 'aaaa0002-0000-0000-0000-000000000002', Name: 'Custom Schema Sidecar', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
            ],
            Tables: [
                {
                    ...BILLCOM_TABLES[0],
                    MappedCompanyIntegrationIDs: ['aaaa0001-0000-0000-0000-000000000001'],
                },
            ],
        });

        expect(plan.Valid).toBe(true);
        expect(plan.Connections.map(c => c.CompanyIntegrationID)).toEqual(['aaaa0001-0000-0000-0000-000000000001']);
        expect(plan.SkippedUnmappedConnections).toEqual(['Custom Schema Sidecar (aaaa0002-0000-0000-0000-000000000002)']);
        expect(plan.SQL).not.toContain('aaaa0002-0000-0000-0000-000000000002');

        // Zero upgradeable tables MUST fail rather than emitting SQL that stamps connections
        const emptyPlan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: [
                {
                    ...BILLCOM_TABLES[0],
                    PrimaryKeyFields: ['id', '__mj_integration_InstanceCode'],
                },
            ],
        });
        expect(emptyPlan.Valid).toBe(false);
        expect(emptyPlan.SQL).toBe('');
        expect(emptyPlan.Errors[0]).toMatch(/no legacy single-PK tables/i);
    });

    it('normalizes DECIMAL/FLOAT keys for backfill matching and skips SQL Server index creation on NVARCHAR(MAX) keys', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: [
                {
                    EntityID: '11111111-1111-1111-1111-111111111111',
                    EntityName: 'Bill.com Decimal Keys',
                    SchemaName: 'bill_com',
                    TableName: 'decimal_items',
                    PrimaryKeyFields: ['num_id'],
                    PrimaryKeyColumnMeta: { num_id: { SqlType: 'decimal', MaxLength: null } },
                },
                {
                    EntityID: '22222222-2222-2222-2222-222222222222',
                    EntityName: 'Bill.com Float Keys',
                    SchemaName: 'bill_com',
                    TableName: 'float_items',
                    PrimaryKeyFields: ['flt_id'],
                    PrimaryKeyColumnMeta: { flt_id: { SqlType: 'float', MaxLength: null } },
                },
                {
                    EntityID: '33333333-3333-3333-3333-333333333333',
                    EntityName: 'Bill.com Max Keys',
                    SchemaName: 'bill_com',
                    TableName: 'max_items',
                    PrimaryKeyFields: ['big_id'],
                    PrimaryKeyColumnMeta: { big_id: { SqlType: 'nvarchar', MaxLength: -1 } },
                },
            ],
        });

        expect(plan.Valid).toBe(true);
        // Decimal trims trailing .00 via separate equality UPDATEs (no O(N^2) OR join in Phase 2 or Phase 4!)
        expect(plan.SQL).toContain("CHARINDEX(N'.'");
        const phase2Sql = plan.SQL.slice(plan.SQL.indexOf('-- Phase 2:'), plan.SQL.indexOf('-- Phase 3:'));
        const phase4Sql = plan.SQL.slice(plan.SQL.indexOf('-- Phase 4:'), plan.SQL.indexOf('-- Phase 5:'));
        expect(phase2Sql).not.toMatch(/\sOR\s/);
        expect(phase4Sql).not.toMatch(/\sOR\s/);
        // Float uses exact IEEE-754 TRY_CAST equality (avoids STR rounding 1e-12 to 0)
        expect(plan.SQL).toContain('TRY_CAST(rm.[EntityRecordID] AS FLOAT) = t.[flt_id]');
        // NVARCHAR(MAX) skips CREATE INDEX to prevent SQL Server error 1919
        expect(plan.SQL).not.toContain('CREATE INDEX [IX_bill_com_max_items_PK]');
        expect(plan.Warnings.some(w => w.includes('bill_com.max_items') && /index/i.test(w))).toBe(true);
    });

    it('rejects unmatched ExplicitCodeMap typos and DefaultUnmappedInstanceCode values not assigned to any upgraded connection', () => {
        const badMap = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: BILLCOM_TABLES,
            ExplicitCodeMap: { 'Nonexistent Connection': 'typo_code' },
        });
        expect(badMap.Valid).toBe(false);
        expect(badMap.Errors.some(e => e.includes('Nonexistent Connection'))).toBe(true);

        const badFallback = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: BILLCOM_TABLES,
            ExplicitCodeMap: { 'aaaa0001-0000-0000-0000-000000000001': 'alpha' },
            DefaultUnmappedInstanceCode: 'nonexistent_code',
        });
        expect(badFallback.Valid).toBe(false);
        expect(badFallback.Errors.some(e => e.includes('nonexistent_code'))).toBe(true);
    });

    it('skips tables that already include __mj_integration_InstanceCode in PrimaryKeyFields', () => {
        const plan = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: [
                ...BILLCOM_TABLES,
                {
                    EntityID: '44444444-4444-4444-4444-444444444444',
                    EntityName: 'Bill.com Payments',
                    SchemaName: 'bill_com',
                    TableName: 'payments',
                    PrimaryKeyFields: ['id', '__mj_integration_InstanceCode'],
                },
            ],
        });

        expect(plan.Valid).toBe(true);
        expect(plan.SkippedAlreadyCompositeTables).toEqual(['bill_com.payments']);
        expect(plan.TablesToUpgrade.map(t => t.TableName)).toEqual(['customers', 'invoices']);
    });

    it('fails closed on invalid or duplicate InstanceCode assignments and unsafe SQL identifiers', () => {
        const badCode = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: BILLCOM_TABLES,
            ExplicitCodeMap: { 'aaaa0001-0000-0000-0000-000000000001': 'Bad__Slug_' },
        });
        expect(badCode.Valid).toBe(false);
        expect(badCode.Errors[0]).toMatch(/Invalid InstanceCode/i);

        const dupCode = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 2),
            Tables: BILLCOM_TABLES,
            ExplicitCodeMap: {
                'aaaa0001-0000-0000-0000-000000000001': 'same_code',
                'aaaa0002-0000-0000-0000-000000000002': 'same_code',
            },
        });
        expect(dupCode.Valid).toBe(false);
        expect(dupCode.Errors[0]).toMatch(/Duplicate InstanceCode/i);

        const badIdent = BuildSharedMultiInstanceUpgradePlan({
            IntegrationName: 'Bill.com',
            Platform: 'sqlserver',
            Connections: BILLCOM_CONNECTIONS.slice(0, 1),
            Tables: [{
                EntityID: '11111111-1111-1111-1111-111111111111',
                EntityName: 'Bad',
                SchemaName: 'bill_com',
                TableName: 'customers; DROP TABLE users--',
                PrimaryKeyFields: ['id'],
            }],
        });
        expect(badIdent.Valid).toBe(false);
        expect(badIdent.Errors[0]).toMatch(/Invalid SQL identifier/i);
    });

    it('UpdateAdditionalSchemaInfoForSharedUpgrade appends __mj_integration_InstanceCode while preserving FKs and other schemas', () => {
        const existing = JSON.stringify({
            other_schema: [{ TableName: 'foo', PrimaryKey: [{ FieldName: 'id' }] }],
            bill_com: [
                {
                    TableName: 'customers',
                    PrimaryKey: [{ FieldName: 'id', Description: 'Bill.com customer ID' }],
                    ForeignKeys: [{ FieldName: 'parent_id', SchemaName: 'bill_com', RelatedTable: 'customers', RelatedField: 'id' }],
                },
            ],
        }, null, 2);

        const updated = UpdateAdditionalSchemaInfoForSharedUpgrade(existing, BILLCOM_TABLES);
        const parsed = JSON.parse(updated.UpdatedJSON);

        expect(parsed.other_schema).toHaveLength(1);
        const cust = parsed.bill_com.find((t: { TableName: string }) => t.TableName === 'customers');
        expect(cust.PrimaryKey.map((p: { FieldName: string }) => p.FieldName)).toEqual(['id', '__mj_integration_InstanceCode']);
        expect(cust.ForeignKeys).toHaveLength(1);
        const inv = parsed.bill_com.find((t: { TableName: string }) => t.TableName === 'invoices');
        expect(inv.PrimaryKey.map((p: { FieldName: string }) => p.FieldName)).toEqual(['id', '__mj_integration_InstanceCode']);

        // Idempotent on second run
        const second = UpdateAdditionalSchemaInfoForSharedUpgrade(updated.UpdatedJSON, BILLCOM_TABLES);
        expect(JSON.parse(second.UpdatedJSON)).toEqual(parsed);
        expect(second.ModifiedTables).toEqual([]);
    });

    it('UpdateAdditionalSchemaInfoForSharedUpgrade updates flat { Tables: [...] } format in place without creating top-level schema keys', () => {
        const existing = JSON.stringify({
            Tables: [
                {
                    SchemaName: 'bill_com',
                    TableName: 'customers',
                    PrimaryKey: [{ FieldName: 'id', Description: 'Customer ID' }],
                    ForeignKeys: [{ FieldName: 'parent_id', SchemaName: 'bill_com', RelatedTable: 'customers', RelatedField: 'id' }],
                },
                {
                    SchemaName: 'other_schema',
                    TableName: 'untouched',
                    PrimaryKey: [{ FieldName: 'id' }],
                },
            ],
        }, null, 2);

        const updated = UpdateAdditionalSchemaInfoForSharedUpgrade(existing, BILLCOM_TABLES);
        const parsed = JSON.parse(updated.UpdatedJSON);

        // Must NOT create a top-level bill_com key when Tables array format is used (CodeGen ignores top-level keys when Tables exists)
        expect(parsed.bill_com).toBeUndefined();
        expect(Array.isArray(parsed.Tables)).toBe(true);
        const cust = parsed.Tables.find((t: { SchemaName: string; TableName: string }) => t.SchemaName === 'bill_com' && t.TableName === 'customers');
        expect(cust.PrimaryKey.map((p: { FieldName: string }) => p.FieldName)).toEqual(['id', '__mj_integration_InstanceCode']);
        expect(cust.ForeignKeys).toHaveLength(1);
        const inv = parsed.Tables.find((t: { SchemaName: string; TableName: string }) => t.SchemaName === 'bill_com' && t.TableName === 'invoices');
        expect(inv).toBeDefined();
        expect(inv.PrimaryKey.map((p: { FieldName: string }) => p.FieldName)).toEqual(['id', '__mj_integration_InstanceCode']);
        expect(updated.ModifiedTables).toEqual(['bill_com.customers', 'bill_com.invoices']);

        // Idempotent on second run
        const second = UpdateAdditionalSchemaInfoForSharedUpgrade(updated.UpdatedJSON, BILLCOM_TABLES);
        expect(second.ModifiedTables).toEqual([]);
    });

    it('ParseExplicitCodeMapEntries parses key=value pairs (including names containing =) and rejects malformed entries', () => {
        expect(ParseExplicitCodeMapEntries(['ci-1=alpha', 'Bill.com - Beta=beta', 'Org A=B=org_ab'])).toEqual({
            Valid: true,
            Map: { 'ci-1': 'alpha', 'Bill.com - Beta': 'beta', 'Org A=B': 'org_ab' },
            Errors: [],
        });
        const bad = ParseExplicitCodeMapEntries(['missing_equals']);
        expect(bad.Valid).toBe(false);
        expect(bad.Errors[0]).toMatch(/key=code/);
    });
});
