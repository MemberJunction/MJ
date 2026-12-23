/**
 * A record-name template failure fails the run without failing the SQL pass (D-23): the post-SQL
 * steps still run (the RLS reconcile that re-applies a View-layer RLS wrapper included), the run
 * exits 1, and the run result names the entity and the cause. A non-template batch failure still
 * fails the SQL pass and skips those steps, as before.
 *
 * The pipeline runs for real; only its edges are faked, as in selfheal-sql-pass-failure-scope.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const reconcileRLS = vi.fn(async (..._args: unknown[]) => ({
    Success: true, FiltersClassified: 0, FiltersUpdated: 0, PlansGenerated: [], FilesWritten: [], Warnings: [],
    FailedApplyEntities: [], PoliciesApplied: [], PoliciesSkippedUnchanged: [],
}));
vi.mock('../Database/reconcileRLSEnforcement', () => ({
    CheckDBLoginRLSExemption: async () => ({ HasActivePolicies: true, ActivePolicyCount: 1, IsLoginExempt: true, CurrentLoginName: 'mj_codegen', BypassRoleName: 'mj_rls_bypass' }),
    ReconcileRLSEnforcement: (...args: unknown[]) => reconcileRLS(...args),
}));
vi.mock('@memberjunction/server-bootstrap-lite/mj-class-registrations', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));
vi.mock('mssql', () => ({}));
vi.mock('../Config/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Config/config')>();
    return {
        ...actual,
        configInfo: {
            ...actual.configInfo,
            newUserSetup: undefined,
            advancedGeneration: undefined,
            verboseOutput: true,
            logging: { ...actual.configInfo.logging, log: false, console: false },
        },
        Commands: () => [],
        OutputDir: () => '/tmp/mj-codegen-record-name-run-result-test',
        GetSettingValue: <T>(_settingName: string, defaultValue?: T) => defaultValue,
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
    },
}));
vi.mock('../Database/reconcileFieldLevelSecurity', () => ({ ReconcileFieldLevelSecurity: vi.fn(async () => true) }));


import { EntityInfo, IMetadataProvider, Metadata, UserInfo } from '@memberjunction/core';
import { RunCodeGenBase } from '../runCodeGen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { SystemIntegrityBase } from '../Misc/system_integrity';
import type { SQLPassFailure } from '../Database/sqlPassFailures';
import type { RecordNameTemplateFailure } from '../Database/recordNameTemplateCodeGen';
import type {
    CodeGenConnection,
    CodeGenDatabaseProvider,
    CodeGenQueryResult,
    CRUDValidationMissing,
    DataSourceResult,
} from '../Database/codeGenDatabaseProvider';

const ROLE_ASSIGNMENTS = new EntityInfo({
    ID: 'e-1', Name: 'Role Assignments', SchemaName: 'app', BaseTable: 'RoleAssignment', BaseView: 'vwRoleAssignments',
    IncludeInAPI: true, VirtualEntity: false, RecordNameTemplate: '{Nope}',
    EntityFields: [{ ID: 'f-1', Name: 'ID', Type: 'uniqueidentifier', Sequence: 1, AllowsNull: false, IsVirtual: false, IsPrimaryKey: true }],
});
const ENTITIES = [ROLE_ASSIGNMENTS];

const provider = {
    get Entities() { return ENTITIES; },
    EntityByName(name: string) { return ENTITIES.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()); },
    async Refresh() { return true; },
};
const FAKE_CONNECTION = { query: async (): Promise<CodeGenQueryResult> => ({ recordset: [] } as CodeGenQueryResult) } as unknown as CodeGenConnection;
const USER = { ID: 'u-1', Email: 'owner@test.local' } as unknown as UserInfo;
const DATA_SOURCE: DataSourceResult = {
    provider: provider as unknown as IMetadataProvider, connection: FAKE_CONNECTION, currentUser: USER, connectionInfo: 'test',
};

class TestRunCodeGen extends RunCodeGenBase {
    public async RunPipeline(): Promise<boolean> {
        return this.executeCodeGenPipeline(DATA_SOURCE, false, true);
    }
    public get Failures(): ReadonlyArray<{ context: string; message: string }> {
        return this.commandFailures;
    }
}

const TEMPLATE_FAILURE: RecordNameTemplateFailure = {
    EntityName: 'Role Assignments',
    Cause: 'the view DDL failed, so the existing view and fields were kept: Invalid column name \'Nope\'.',
};

describe('the run result of a record-name template failure', () => {
    let previousGlobalProvider: IMetadataProvider;
    const previousSkipCRUD = process.env.MJ_CODEGEN_SKIP_CRUD_VALIDATION;

    function arrange(sqlPassFailures: SQLPassFailure[], templateFailures: RecordNameTemplateFailure[]): void {
        vi.spyOn(SQLCodeGenBase.prototype, 'RunCustomSQLScripts').mockResolvedValue(true);
        vi.spyOn(ManageMetadataBase.prototype, 'ManageMetadata').mockResolvedValue(true);
        vi.spyOn(ManageMetadataBase.prototype, 'LoadGeneratedCode').mockResolvedValue(true);
        vi.spyOn(ManageMetadataBase.prototype, 'SyncEntityIndexes').mockResolvedValue(true);
        vi.spyOn(SystemIntegrityBase, 'RunIntegrityChecks').mockResolvedValue([{ Name: 'seq', Success: true, Message: 'ok' }]);
        vi.spyOn(SQLCodeGenBase.prototype, 'ManageSQLScriptsAndExecution').mockResolvedValue(sqlPassFailures.length === 0);
        vi.spyOn(SQLCodeGenBase.prototype, 'SQLPassFailures', 'get').mockReturnValue(sqlPassFailures);
        vi.spyOn(SQLCodeGenBase.prototype, 'RecordNameTemplateFailures', 'get').mockReturnValue(templateFailures);
        const dbProvider = {
            validateExpectedCRUDFunctions: async (): Promise<CRUDValidationMissing[]> => [],
            validateEntityFieldsResolve: async () => [],
        };
        vi.spyOn(SQLCodeGenBase.prototype, 'DBProvider', 'get').mockReturnValue(dbProvider as unknown as CodeGenDatabaseProvider);
    }

    beforeEach(() => {
        reconcileRLS.mockClear();
        previousGlobalProvider = Metadata.Provider;  // global-provider-ok: the test swaps the process-global provider and restores it
        Metadata.Provider = provider as unknown as IMetadataProvider;  // global-provider-ok: the pipeline reads `new Metadata()`
        delete process.env.MJ_CODEGEN_SKIP_CRUD_VALIDATION;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        Metadata.Provider = previousGlobalProvider;  // global-provider-ok: restores the process-global provider the test replaced
        if (previousSkipCRUD === undefined) delete process.env.MJ_CODEGEN_SKIP_CRUD_VALIDATION;
        else process.env.MJ_CODEGEN_SKIP_CRUD_VALIDATION = previousSkipCRUD;
    });

    it('still runs the RLS reconcile with the live connection, then fails the run naming the entity and cause', async () => {
        arrange([], [TEMPLATE_FAILURE]);
        const run = new TestRunCodeGen();

        expect(await run.RunPipeline()).toBe(false);

        expect(reconcileRLS).toHaveBeenCalledTimes(1);
        const args = reconcileRLS.mock.calls[0];
        expect(args[3]).toBe('/tmp/mj-codegen-record-name-run-result-test');
        expect(args[4]).toBe(FAKE_CONNECTION);
        expect(run.Failures).toEqual([{ context: 'RECORD_NAME_TEMPLATE', message: `Role Assignments: ${TEMPLATE_FAILURE.Cause}` }]);
    });

    it('succeeds when there is no template failure', async () => {
        arrange([], []);
        const run = new TestRunCodeGen();

        expect(await run.RunPipeline()).toBe(true);
        expect(reconcileRLS).toHaveBeenCalledTimes(1);
        expect(run.Failures).toEqual([]);
    });

    it('fails the SQL pass for a non-template batch failure and skips the RLS reconcile, as before', async () => {
        arrange([{ Step: 'Executing entity SQL files', EntityName: 'Role Assignments', Message: 'CREATE PROCEDURE [app].[spCreateRoleAssignment]: failed' }], []);
        const run = new TestRunCodeGen();

        expect(await run.RunPipeline()).toBe(false);
        expect(reconcileRLS).not.toHaveBeenCalled();
        expect(run.Failures.map((f) => f.context)).toEqual(['SQL_PASS']);
    });

    it('reports both when the SQL pass failed and a template failed', async () => {
        arrange([{ Step: 'Applying permissions', EntityName: null, Message: 'One or more permissions files failed' }], [TEMPLATE_FAILURE]);
        const run = new TestRunCodeGen();

        expect(await run.RunPipeline()).toBe(false);
        expect(run.Failures.map((f) => f.context)).toEqual(['SQL_PASS', 'RECORD_NAME_TEMPLATE']);
    });
});
