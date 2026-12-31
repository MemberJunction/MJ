import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * #3975 item 1: when an object fails to create, the first failure must be the loudest output.
 *
 * - The SQL Server provider records each failed batch, named by its object, for the SQL pass.
 * - The SQL pass ties each one to the entity whose view or CRUD routine it names.
 * - ApplyPermissions skips the GRANT files of those entities (they would only fail with
 *   `Cannot find the object`) and logs one line per entity naming the first failure.
 * - The SQL_PASS run summary quotes the first recorded failure.
 */

const batchQuery = vi.fn<(sql: string) => Promise<void>>();
vi.mock('mssql', () => ({}));
vi.mock('../Config/db-connection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Config/db-connection')>();
    return {
        ...actual,
        MSSQLConnection: async () => ({ request: () => ({ query: (sql: string) => batchQuery(sql) }) }),
    };
});
const logErrorSpy = vi.fn();
const logWarningSpy = vi.fn();
vi.mock('../Misc/status_logging', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Misc/status_logging')>();
    return {
        ...actual,
        logError: (...args: unknown[]) => logErrorSpy(...args),
        LogWarning: (...args: unknown[]) => logWarningSpy(...args),
    };
});

import { EntityInfo } from '@memberjunction/core';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { NeverWritesView, SQLObjectKeyFromDescription, SQLPassFailureSummary, type SQLPassFailure } from '../Database/sqlPassFailures';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'sql-pass-first-cause-'));
}

function entity(name: string, baseTable: string, overrides: Record<string, unknown> = {}): EntityInfo {
    return new EntityInfo({
        ID: `e-${baseTable}`, Name: name, SchemaName: 'app', BaseTable: baseTable, BaseTableCodeName: baseTable,
        BaseView: `vw${baseTable}s`, BaseViewGenerated: true, IncludeInAPI: true, VirtualEntity: false,
        AllowCreateAPI: true, AllowUpdateAPI: false, AllowDeleteAPI: false,
        EntityFields: [], EntityPermissions: [], ...overrides,
    });
}

describe('SQLServerCodeGenProvider records object-level failures', () => {
    beforeEach(() => {
        batchQuery.mockReset();
        logErrorSpy.mockReset();
    });

    it('records each failed batch with its file and object, and clears on request', async () => {
        batchQuery.mockImplementation(async (sql: string) => {
            if (sql.includes('CREATE VIEW [app].[vwContracts]')) throw new Error("Invalid column name 'Amount'.");
            if (sql.startsWith('GRANT SELECT ON [app].[vwContracts]')) throw new Error("Cannot find the object 'vwContracts'.");
        });
        const file = path.join(tempDir(), 'batch.sql');
        fs.writeFileSync(file, [
            'CREATE VIEW [app].[vwContracts] AS SELECT Amount FROM app.Contract',
            'GO',
            'GRANT SELECT ON [app].[vwContracts] TO [cdp_UI]',
            'GO',
            'CREATE PROCEDURE [app].[spCreateContract] AS SELECT 1',
        ].join('\n'));
        const provider = new SQLServerCodeGenProvider();

        expect(await provider.executeSQLFileViaShell(file)).toBe(false);

        expect(provider.SQLObjectFailures).toEqual([
            { File: file, Object: 'CREATE VIEW [app].[vwContracts]', Message: "Invalid column name 'Amount'." },
            { File: file, Object: 'GRANT ON [app].[vwContracts]', Message: "Cannot find the object 'vwContracts'." },
        ]);
        provider.ClearSQLObjectFailures();
        expect(provider.SQLObjectFailures).toEqual([]);
    });

    it('records nothing when every batch succeeds', async () => {
        batchQuery.mockResolvedValue(undefined);
        const file = path.join(tempDir(), 'ok.sql');
        fs.writeFileSync(file, 'SELECT 1\nGO\nSELECT 2\n');
        const provider = new SQLServerCodeGenProvider();

        expect(await provider.executeSQLFileViaShell(file)).toBe(true);
        expect(provider.SQLObjectFailures).toEqual([]);
    });
});

describe('SQLObjectKeyFromDescription', () => {
    it.each([
        ['CREATE VIEW [app].[vwContracts]', 'app.vwcontracts'],
        ['CREATE OR ALTER PROCEDURE app.spCreateContract', 'app.spcreatecontract'],
        ['GRANT ON [app].[spCreateContract]', 'app.spcreatecontract'],
        ["EXEC sp_refreshview 'app.vwContracts'", 'app.vwcontracts'],
    ])('reads %s as %s', (description, expected) => {
        expect(SQLObjectKeyFromDescription(description)).toBe(expected);
    });

    it.each([
        'CREATE INDEX IDX_AUTO_MJ_FKEY_Contract_OwnerID',
        'UPDATE app.Contract SET Amount = 0',
        'EXEC sp_refreshview',
    ])('returns null for %s', (description) => {
        expect(SQLObjectKeyFromDescription(description)).toBeNull();
    });
});

class TestableSQLCodeGen extends SQLCodeGenBase {
    public RecordObjectFailures(step: string, entities: EntityInfo[]): number {
        return this.RecordSQLObjectFailures(step, entities);
    }
    public ExecuteFiles(files: string[], entities: EntityInfo[]): Promise<boolean> {
        return this.ExecuteEntitySQLFiles(files, entities);
    }
    public get ViewOutcomeUnknown(): boolean {
        return this.viewOutcomeUnknown;
    }
    public SeedFailures(failures: SQLPassFailure[]): void {
        this.sqlPassFailures = [...failures];
    }
}

describe('SQLCodeGenBase ties object failures to entities', () => {
    it('attributes a failed view or CRUD routine to its entity and keeps an unknown object entity-less', () => {
        const provider = new SQLServerCodeGenProvider();
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = provider;
        const contracts = entity('Contracts', 'Contract');
        const invoices = entity('Invoices', 'Invoice', { spCreate: 'spInvoiceInsert' });
        const failures = [
            { File: 'f.sql', Object: 'CREATE VIEW [app].[vwContracts]', Message: "Invalid column name 'Amount'." },
            { File: 'f.sql', Object: 'CREATE PROCEDURE [app].[spInvoiceInsert]', Message: 'Incorrect syntax.' },
            { File: 'f.sql', Object: 'CREATE TRIGGER [app].[trgUpdateContract]', Message: 'Trigger failed.' },
        ];
        vi.spyOn(provider, 'SQLObjectFailures', 'get').mockReturnValue(failures);

        expect(gen.RecordObjectFailures('Executing entity SQL files', [contracts, invoices])).toBe(3);

        expect(gen.SQLPassFailures).toEqual([
            { Step: 'Executing entity SQL files', EntityName: 'Contracts', Message: "CREATE VIEW [app].[vwContracts]: Invalid column name 'Amount'." },
            { Step: 'Executing entity SQL files', EntityName: 'Invoices', Message: 'CREATE PROCEDURE [app].[spInvoiceInsert]: Incorrect syntax.' },
            { Step: 'Executing entity SQL files', EntityName: null, Message: 'CREATE TRIGGER [app].[trgUpdateContract]: Trigger failed.' },
        ]);
        vi.restoreAllMocks();
    });

    it('records nothing and returns 0 when the provider collected no object failures', () => {
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = new SQLServerCodeGenProvider();
        expect(gen.RecordObjectFailures('Executing entity SQL files', [entity('Contracts', 'Contract')])).toBe(0);
        expect(gen.SQLPassFailures).toEqual([]);
    });
});

describe('SQLCodeGenBase ties each generated object name to its entity', () => {
    const layered = entity('Contracts', 'Contract', {
        BaseView: 'vwContractsCustom', GeneratedBaseViewName: 'vwContractsGenerated',
        spCreate: 'spContractInsert', spUpdate: 'spContractSave', spDelete: 'spContractRemove',
    });

    it.each([
        'CREATE VIEW [app].[vwContractsCustom]',
        'CREATE VIEW [app].[vwContractsGenerated]',
        'CREATE PROCEDURE [app].[spContractInsert]',
        'CREATE PROCEDURE [app].[spContractSave]',
        'CREATE PROCEDURE [app].[spContractRemove]',
    ])('attributes %s to the entity', (object) => {
        const provider = new SQLServerCodeGenProvider();
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = provider;
        vi.spyOn(provider, 'SQLObjectFailures', 'get').mockReturnValue([{ File: 'f.sql', Object: object, Message: 'failed' }]);

        gen.RecordObjectFailures('Executing entity SQL files', [layered]);

        expect(gen.SQLPassFailures.map((f) => f.EntityName)).toEqual(['Contracts']);
        vi.restoreAllMocks();
    });

    it('attributes an alternate base view to its entity', () => {
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = new SQLServerCodeGenProvider();
        const e = entity('Contracts', 'Contract', { EntityAlternateBaseViews: [{ ID: 'v', Name: 'Active', ViewName: 'vwContractsActive', SchemaName: null }] });
        expect(e.AlternateBaseViews).toHaveLength(1);
        vi.spyOn(gen.DBProvider, 'SQLObjectFailures', 'get').mockReturnValue([{ File: 'f.sql', Object: "EXEC sp_refreshview '[app].[vwContractsActive]'", Message: 'failed' }]);
        gen.RecordObjectFailures('Executing entity SQL files', [e]);
        expect(gen.SQLPassFailures.map((f) => f.EntityName)).toEqual(['Contracts']);
        vi.restoreAllMocks();
    });

    it('cuts a recorded message at 400 characters', () => {
        const provider = new SQLServerCodeGenProvider();
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = provider;
        vi.spyOn(provider, 'SQLObjectFailures', 'get').mockReturnValue([
            { File: 'f.sql', Object: 'CREATE VIEW [app].[vwContractsCustom]', Message: 'x'.repeat(1000) },
        ]);

        gen.RecordObjectFailures('Executing entity SQL files', [layered]);

        expect(gen.SQLPassFailures[0].Message).toBe(`CREATE VIEW [app].[vwContractsCustom]: ${'x'.repeat(400)}`);
        vi.restoreAllMocks();
    });
});

describe('SQLCodeGenBase.ExecuteEntitySQLFiles', () => {
    const contracts = entity('Contracts', 'Contract');

    beforeEach(() => {
        batchQuery.mockReset();
        logErrorSpy.mockReset();
    });

    function sqlFile(name: string, batches: string[]): string {
        const file = path.join(tempDir(), name);
        fs.writeFileSync(file, batches.join('\nGO\n'));
        return file;
    }

    it('records failures the provider collected while executing through SQLUtilityObject, with default wiring', async () => {
        // No DBProvider assignment: the generator and its SQLUtilityObject each resolve a provider
        // from the class factory, and the failures must still reach the SQL pass.
        batchQuery.mockImplementation(async (sql: string) => {
            if (sql.includes('CREATE PROCEDURE [app].[spDeleteContract]')) throw new Error("Incorrect syntax near the keyword 'FROM'.");
        });
        const gen = new TestableSQLCodeGen();
        const file = sqlFile('entity.sql', [
            'CREATE VIEW [app].[vwContracts] AS SELECT 1 AS ID',
            'CREATE PROCEDURE [app].[spDeleteContract] AS DELETE FROM FROM app.Contract',
        ]);

        expect(await gen.ExecuteFiles([file], [contracts])).toBe(false);

        expect(gen.SQLUtilityObject.DBProvider).toBe(gen.DBProvider);
        expect(gen.SQLPassFailures).toEqual([{
            Step: 'Executing entity SQL files',
            EntityName: 'Contracts',
            Message: "CREATE PROCEDURE [app].[spDeleteContract]: Incorrect syntax near the keyword 'FROM'.",
        }]);
    });

    it('clears failures an earlier step left on the provider before executing', async () => {
        batchQuery.mockImplementation(async (sql: string) => {
            if (sql.includes('before-sql')) throw new Error('Script failed.');
        });
        const gen = new TestableSQLCodeGen();
        // A before-sql script that recreates the entity's view and fails leaves a failure on the provider.
        await gen.SQLUtilityObject.executeSQLFile(sqlFile('before.sql', ['CREATE VIEW [app].[vwContracts] AS SELECT 1 /* before-sql */']));
        expect(gen.DBProvider.SQLObjectFailures).toHaveLength(1);

        expect(await gen.ExecuteFiles([sqlFile('entity.sql', ['CREATE VIEW [app].[vwContracts] AS SELECT 1 AS ID'])], [contracts])).toBe(true);

        expect(gen.DBProvider.SQLObjectFailures).toEqual([]);
        expect(gen.SQLPassFailures).toEqual([]);
    });

    it('records one step-level failure when the provider gives no object detail', async () => {
        const gen = new TestableSQLCodeGen();
        vi.spyOn(gen.DBProvider, 'executeSQLFileViaShell').mockResolvedValue(false);

        expect(await gen.ExecuteFiles(['unused.sql'], [contracts])).toBe(false);

        expect(gen.SQLPassFailures).toEqual([
            { Step: 'Executing entity SQL files', EntityName: null, Message: 'One or more entity SQL files had failed batches' },
        ]);
        vi.restoreAllMocks();
    });

    it('records nothing when every file succeeds', async () => {
        batchQuery.mockResolvedValue(undefined);
        const gen = new TestableSQLCodeGen();

        expect(await gen.ExecuteFiles([sqlFile('ok.sql', ['SELECT 1'])], [contracts])).toBe(true);
        expect(gen.SQLPassFailures).toEqual([]);
        expect(gen.ViewOutcomeUnknown).toBe(false);
    });

    /** Runs the files on a database that rejects every batch containing `fails`. */
    async function execute(files: string[], fails: string): Promise<TestableSQLCodeGen> {
        batchQuery.mockImplementation(async (sql: string) => { if (sql.includes(fails)) throw new Error('rejected'); });
        const gen = new TestableSQLCodeGen();
        expect(await gen.ExecuteFiles(files, [contracts])).toBe(false);
        return gen;
    }

    it('a failure with detail does not hide a file that failed as a whole', async () => {
        const gen = await execute([sqlFile('a.sql', ['CREATE VIEW [app].[vwContracts] AS SELECT fails']), path.join(tempDir(), 'gone.sql')], 'fails');
        expect(gen.SQLPassFailures.map(f => [f.EntityName, f.Message])).toEqual([
            ['Contracts', 'CREATE VIEW [app].[vwContracts]: rejected'],
            [null, '1 entity SQL file(s) failed as a whole: gone.sql'],
        ]);
        expect(gen.ViewOutcomeUnknown).toBe(true);
    });

    it.each([
        ['the view of an entity', 'CREATE VIEW [app].[vwContracts] AS SELECT fails', false],
        ['a view of no known entity', 'CREATE VIEW [app].[vwElsewhere] AS SELECT fails', true],
        ['a statement that could do anything', 'EXEC app.rebuild_fails', true],
        ['a trigger of no known entity', 'CREATE TRIGGER [app].[trgUpdateContract] ON app.Contract AFTER UPDATE AS SELECT fails', false],
        ['a routine of no known entity', 'CREATE PROCEDURE [app].[spOther] AS SELECT fails', false],
    ])('when %s fails, says whether any view may have (%s)', async (_what, batch, unknown) => {
        expect((await execute([sqlFile('a.sql', [batch])], 'fails')).ViewOutcomeUnknown).toBe(unknown);
    });
});

describe('NeverWritesView', () => {
    it.each(['CREATE OR ALTER PROCEDURE app.x', 'CREATE FUNCTION [app].[f]', 'DROP TRIGGER app.t', 'CREATE INDEX IX_x', 'GRANT ON [app].[vwContracts]: no such object'])('is true for %s', text => {
        expect(NeverWritesView(text)).toBe(true);
    });
    it.each(['CREATE VIEW [app].[vwContracts]', 'CREATE OR ALTER VIEW app.x', 'DROP VIEW app.x', "EXEC sp_refreshview 'app.x'", 'IF OBJECT_ID', ''])('is false for %j', text => {
        expect(NeverWritesView(text)).toBe(false);
    });
});

describe('SQLCodeGenBase.ApplyPermissions', () => {
    let executed: string[];
    let pool: CodeGenConnection;
    let dir: string;

    function writePermissionFiles(gen: SQLCodeGenBase, e: EntityInfo): void {
        for (const f of gen.GetEntityPermissionFileNames(e)) {
            const full = path.join(dir, f);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, `GRANT SELECT ON ${f} TO [cdp_UI]`);
        }
    }

    beforeEach(() => {
        executed = [];
        dir = tempDir();
        logErrorSpy.mockReset();
        logWarningSpy.mockReset();
        pool = {
            query: async (sql: string): Promise<CodeGenQueryResult> => {
                executed.push(sql);
                return { recordset: [] } as CodeGenQueryResult;
            },
        } as unknown as CodeGenConnection;
    });

    it('skips the permissions of an entity whose objects failed, naming the first failure once', async () => {
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = new SQLServerCodeGenProvider();
        const contracts = entity('Contracts', 'Contract');
        const invoices = entity('Invoices', 'Invoice');
        writePermissionFiles(gen, contracts);
        writePermissionFiles(gen, invoices);
        gen.SeedFailures([
            { Step: 'Executing entity SQL files', EntityName: 'Contracts', Message: "CREATE VIEW [app].[vwContracts]: Invalid column name 'Amount'." },
            { Step: 'Executing entity SQL files', EntityName: 'Contracts', Message: "GRANT ON [app].[vwContracts]: Cannot find the object 'vwContracts'." },
        ]);

        expect(await gen.ApplyPermissions(pool, dir, [contracts, invoices])).toBe(true);

        expect(executed).toHaveLength(gen.GetEntityPermissionFileNames(invoices).length);
        expect(executed.join('\n')).not.toMatch(/Contract/);
        expect(logWarningSpy).toHaveBeenCalledTimes(1);
        const line = String(logWarningSpy.mock.calls[0][0]);
        expect(line).toContain('Skipping permissions for entity Contracts');
        expect(line).toContain("[Executing entity SQL files] Contracts: CREATE VIEW [app].[vwContracts]: Invalid column name 'Amount'.");
        expect(line).not.toContain('Cannot find the object');
        expect(logErrorSpy).not.toHaveBeenCalled();
    });

    it('runs every entity when nothing failed for any entity', async () => {
        const gen = new TestableSQLCodeGen();
        gen.DBProvider = new SQLServerCodeGenProvider();
        const contracts = entity('Contracts', 'Contract');
        writePermissionFiles(gen, contracts);
        gen.SeedFailures([{ Step: 'after-sql scripts', EntityName: null, Message: 'One or more after-sql scripts failed' }]);

        expect(await gen.ApplyPermissions(pool, dir, [contracts])).toBe(true);

        expect(executed).toHaveLength(gen.GetEntityPermissionFileNames(contracts).length);
        expect(logWarningSpy).not.toHaveBeenCalled();
    });
});

describe('SQLPassFailureSummary', () => {
    it('quotes the first recorded failure and counts the rest', () => {
        const summary = SQLPassFailureSummary([
            { Step: 'Executing entity SQL files', EntityName: 'Contracts', Message: "CREATE VIEW [app].[vwContracts]: Invalid column name 'Amount'." },
            { Step: 'Applying permissions', EntityName: null, Message: 'One or more permissions files failed' },
        ]);
        expect(summary).toBe(
            "SQL generation/execution reported a failure. First failure: [Executing entity SQL files] Contracts: " +
            "CREATE VIEW [app].[vwContracts]: Invalid column name 'Amount'. (1 more logged above)",
        );
    });

    it('omits the count for a single failure and the entity for a step failure', () => {
        expect(SQLPassFailureSummary([{ Step: 'after-sql scripts', EntityName: null, Message: 'One or more after-sql scripts failed' }]))
            .toBe('SQL generation/execution reported a failure. First failure: [after-sql scripts] One or more after-sql scripts failed');
    });

    it('falls back to the logged errors when nothing was recorded', () => {
        expect(SQLPassFailureSummary([])).toBe('SQL generation/execution reported a failure; see the errors logged above');
    });
});
