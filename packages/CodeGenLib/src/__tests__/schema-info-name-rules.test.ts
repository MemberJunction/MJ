/**
 * Entity name prefix/suffix resolution between `MJ: Schema Info` metadata and
 * `additionalSchemaInfo.json` (`Schemas[]`): `MJ: Schema Info` wins when it sets a prefix or
 * suffix, and the file applies when the schema has neither (plan §7, §9).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SQLServerDialect } from '@memberjunction/sql-dialect';

vi.mock('mssql', () => ({}));

import { configInfo } from '../Config/config';
import type { CodeGenConnection, CodeGenQueryResult, CodeGenTransaction } from '../Database/codeGenDatabaseProvider';
import { ManageMetadataBase } from '../Database/manage-metadata';

interface SchemaInfoTestRow {
    SchemaName: string;
    EntityNamePrefix: string | null;
    EntityNameSuffix: string | null;
}

class StubConnection implements CodeGenConnection {
    public readonly Dialect = new SQLServerDialect();
    private readonly rows: SchemaInfoTestRow[];

    constructor(rows: SchemaInfoTestRow[]) {
        this.rows = rows;
    }

    public async query(_sql: string): Promise<CodeGenQueryResult> {
        return { recordset: this.rows.map(row => ({ ...row })) };
    }

    public async queryWithParams(_sql: string, _params: Record<string, unknown>): Promise<CodeGenQueryResult> {
        return { recordset: [] };
    }

    public async executeStoredProcedure(_name: string, _params: Record<string, unknown>): Promise<CodeGenQueryResult> {
        return { recordset: [] };
    }

    public async beginTransaction(): Promise<CodeGenTransaction> {
        throw new Error('Transactions are not used in this test.');
    }
}

class TestManageMetadata extends ManageMetadataBase {
    public async LoadSchemaInfo(rows: SchemaInfoTestRow[]): Promise<void> {
        await this.loadSchemaInfoRecords(new StubConnection(rows));
    }

    public ApplyFilePrefixes(): void {
        this.applySchemaPrefixesFromConfig();
    }

    public NameRuleFor(schemaName: string) {
        return this.getNewEntityNameRule(schemaName);
    }
}

describe('Schema Info name prefix/suffix precedence over additionalSchemaInfo.json', () => {
    let savedNameRules: typeof configInfo.newEntityDefaults.NameRulesBySchema;

    beforeEach(() => {
        savedNameRules = configInfo.newEntityDefaults.NameRulesBySchema;
        configInfo.newEntityDefaults.NameRulesBySchema = [];
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        configInfo.newEntityDefaults.NameRulesBySchema = savedNameRules;
        // loadSchemaInfoRecords replaces the cache only when at least one row is returned.
        await new TestManageMetadata().LoadSchemaInfo([
            { SchemaName: '__test_reset__', EntityNamePrefix: null, EntityNameSuffix: null },
        ]);
    });

    it('keeps MJ: Schema Info prefix and suffix when both are set', async () => {
        const md = new TestManageMetadata();
        await md.LoadSchemaInfo([
            { SchemaName: 'crm', EntityNamePrefix: 'DB: ', EntityNameSuffix: ' (DB)' },
        ]);
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Schemas: [{ name: 'CRM', entityNamePrefix: 'File: ', entityNameSuffix: ' (File)' }],
        });

        md.ApplyFilePrefixes();

        expect(md.NameRuleFor('crm')).toEqual({
            SchemaName: 'crm',
            EntityNamePrefix: 'DB: ',
            EntityNameSuffix: ' (DB)',
        });
    });

    it('keeps MJ: Schema Info when only prefix or only suffix is set', async () => {
        const md = new TestManageMetadata();
        await md.LoadSchemaInfo([
            { SchemaName: 'prefix_only', EntityNamePrefix: 'DB: ', EntityNameSuffix: null },
            { SchemaName: 'suffix_only', EntityNamePrefix: null, EntityNameSuffix: ' (DB)' },
        ]);
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Schemas: [
                { name: 'prefix_only', entityNamePrefix: 'File: ', entityNameSuffix: ' (File)' },
                { name: 'suffix_only', entityNamePrefix: 'File: ', entityNameSuffix: ' (File)' },
            ],
        });

        md.ApplyFilePrefixes();

        expect(md.NameRuleFor('prefix_only')).toEqual({
            SchemaName: 'prefix_only',
            EntityNamePrefix: 'DB: ',
            EntityNameSuffix: '',
        });
        expect(md.NameRuleFor('suffix_only')).toEqual({
            SchemaName: 'suffix_only',
            EntityNamePrefix: '',
            EntityNameSuffix: ' (DB)',
        });
    });

    it('treats an empty-string prefix or suffix in MJ: Schema Info as set', async () => {
        const md = new TestManageMetadata();
        await md.LoadSchemaInfo([
            { SchemaName: 'explicit_empty', EntityNamePrefix: '', EntityNameSuffix: null },
        ]);
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Schemas: [{ name: 'explicit_empty', entityNamePrefix: 'File: ', entityNameSuffix: ' (File)' }],
        });

        md.ApplyFilePrefixes();

        expect(md.NameRuleFor('explicit_empty')).toEqual({
            SchemaName: 'explicit_empty',
            EntityNamePrefix: '',
            EntityNameSuffix: '',
        });
    });

    it('applies the file prefix and suffix when MJ: Schema Info has neither set', async () => {
        const md = new TestManageMetadata();
        await md.LoadSchemaInfo([
            { SchemaName: 'billing', EntityNamePrefix: null, EntityNameSuffix: null },
        ]);
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Schemas: [{ name: ' billing ', entityNamePrefix: 'Billing: ', entityNameSuffix: ' Item' }],
        });

        md.ApplyFilePrefixes();

        expect(md.NameRuleFor('billing')).toEqual({
            SchemaName: 'billing',
            EntityNamePrefix: 'Billing: ',
            EntityNameSuffix: ' Item',
        });
    });

    it('applies the file prefix and suffix when the schema has no MJ: Schema Info row', async () => {
        const md = new TestManageMetadata();
        await md.LoadSchemaInfo([
            { SchemaName: 'other', EntityNamePrefix: 'Other: ', EntityNameSuffix: '' },
        ]);
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Schemas: [{ name: 'inventory', entityNamePrefix: 'Inv: ', entityNameSuffix: ' Record' }],
        });

        md.ApplyFilePrefixes();

        expect(md.NameRuleFor('inventory')).toEqual({
            SchemaName: 'inventory',
            EntityNamePrefix: 'Inv: ',
            EntityNameSuffix: ' Record',
        });
    });
});
