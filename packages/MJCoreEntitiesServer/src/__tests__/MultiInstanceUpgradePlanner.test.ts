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
    { ID: 'aaaa0001-0000-0000-0000-000000000001', Name: 'Bill.com - Blue Cypress', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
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
                'aaaa0001-0000-0000-0000-000000000001': 'blue_cypress',
            },
        });

        expect(plan.Valid).toBe(true);
        expect(plan.Errors).toEqual([]);
        expect(plan.SchemaName).toBe('bill_com');
        expect(plan.Connections.map(c => c.AssignedInstanceCode)).toEqual([
            'blue_cypress',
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

        // Phase 2: record-map backfill with IS NULL guard
        expect(plan.SQL).toContain("SET t.[__mj_integration_InstanceCode] = 'blue_cypress'");
        expect(plan.SQL).toContain("rm.[EntityRecordID] = CAST(t.[id] AS NVARCHAR(MAX))");
        expect(plan.SQL).toContain('WHERE t.[__mj_integration_InstanceCode] IS NULL');

        // Phase 3: drop legacy PK index + create leading-column non-unique PK index
        expect(plan.SQL).toContain('IX_bill_com_customers_PK');
        expect(plan.SQL).toContain('([__mj_integration_InstanceCode], [id])');
        expect(plan.SQL).not.toContain('CREATE UNIQUE INDEX');

        // Phase 4: idempotent EntityRecordID rewrite using RIGHT(...) rather than LIKE
        expect(plan.SQL).toContain("RIGHT([EntityRecordID], 13) <> '|blue_cypress'");
        expect(plan.SQL).not.toContain('NOT LIKE');

        // Phase 5: stamp CompanyIntegration.InstanceCode + StorageMode
        expect(plan.SQL).toContain(
            "SET [InstanceCode] = 'blue_cypress', [StorageMode] = 'Shared'"
        );
        expect(plan.SQL).toContain("WHERE [ID] = 'aaaa0001-0000-0000-0000-000000000001' AND [InstanceCode] IS NULL");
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
        expect(plan.SQL).toContain('("__mj_integration_InstanceCode", "code", "eventCode")');
        expect(plan.SQL).toContain(`RIGHT("EntityRecordID", 12) <> '|annual_conf'`);
        expect(plan.SQL).toContain(`"EntityRecordID" = "EntityRecordID" || '|annual_conf'`);
        // Fallback unmapped update emitted when DefaultUnmappedInstanceCode is set
        expect(plan.SQL).toContain(`UPDATE "pheedloop"."attendees"\nSET "__mj_integration_InstanceCode" = 'annual_conf'\nWHERE "__mj_integration_InstanceCode" IS NULL;`);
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

    it('ParseExplicitCodeMapEntries parses key=value pairs and rejects malformed entries', () => {
        expect(ParseExplicitCodeMapEntries(['ci-1=alpha', 'Bill.com - Beta=beta'])).toEqual({
            Valid: true,
            Map: { 'ci-1': 'alpha', 'Bill.com - Beta': 'beta' },
            Errors: [],
        });
        const bad = ParseExplicitCodeMapEntries(['missing_equals']);
        expect(bad.Valid).toBe(false);
        expect(bad.Errors[0]).toMatch(/key=code/);
    });
});
