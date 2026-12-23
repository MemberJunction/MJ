/**
 * Record-name templates at execution time (D-23, D-25): the pre-flight that aborts the SQL pass
 * before any view is written, the PostgreSQL zero-row probe and a failed builder view keeping the
 * existing view and fields, SQL Server's classification of failed builder-view batches, and the
 * exclusion of failed entities from the orphan-field prune and the RecordName field sync.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const batchQuery = vi.fn<(sql: string) => Promise<void>>();
let connectionFailure: Error | null = null;
vi.mock('mssql', () => ({}));
vi.mock('../Config/db-connection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../Config/db-connection')>();
    return {
        ...actual,
        MSSQLConnection: async () => {
            if (connectionFailure) throw connectionFailure;
            return { request: () => ({ query: (sql: string) => batchQuery(sql) }) };
        },
    };
});

import { EntityInfo, type UserInfo } from '@memberjunction/core';
import { SQLCodeGenBase, type BaseViewPieces, type PrecomputedEntityPhasedSQL } from '../Database/sql_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { CodeGenConnection, CodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';
import type { RecordNameTemplateFailure } from '../Database/recordNameTemplateCodeGen';
import { SQLLogging } from '../Misc/sql_logging';
import { TempBatchFile } from '../Misc/temp_batch_file';
import {
    APPLICATIONS, CATEGORIES, ROLES, APP_ROLES_ID, ROLE_NOTES_ID, AppRolesFixture, RoleNotesFixture, AppNotesFixture, InstallMetadata, MakeEntity, type EntityFixture,
} from './fixtures/recordNameTemplateFixtures';

const POOL = {
    query: async () => { throw new Error('this step must not query the database'); },
} as unknown as CodeGenConnection;
const USER = {} as unknown as UserInfo;
const TEMPLATE = '{ApplicationID} · {RoleID}';

/** Exposes the protected execution steps under test. */
class ExecutionCodeGen extends SQLCodeGenBase {
    public generationCalls = 0;
    constructor(provider: CodeGenDatabaseProvider) {
        super();
        this._dbProvider = provider;
    }
    public Pieces(entity: EntityInfo): Promise<BaseViewPieces> {
        return this.GenerateBaseViewPieces(POOL, entity);
    }
    public Preflight(entities: EntityInfo[]): boolean {
        return this.RunRecordNameTemplatePreflight(entities);
    }
    public ExecuteFiles(files: string[], entities: EntityInfo[]): Promise<boolean> {
        return this.ExecuteEntitySQLFiles(files, entities);
    }
    public SyncFields(manageMD: ManageMetadataBase, entities: EntityInfo[]): Promise<boolean> {
        return this.SyncRecordNameTemplateFields(POOL, manageMD, entities, USER);
    }
    public MarkViewFailed(entityName: string): void {
        this.RecordRecordNameTemplateFailure(entityName, 'the view DDL failed', true);
    }
    public get ViewFailed(): ReadonlySet<string> {
        return this.viewFailedEntityNames;
    }
    // The steps before the pre-flight that read the database.
    protected override async loadExistingRoutines(): Promise<void> {}
    protected override async loadExistingBaseViews(): Promise<void> {}
    protected override async loadExistingIndexes(): Promise<void> {}
    protected override async markEntitiesForCascadeDeleteRegeneration(): Promise<void> {}
}

let restore: () => void = () => undefined;
let restoreSQLOutput: () => void = () => undefined;
let installed: EntityInfo[] = [];

function install(appRoles: EntityFixture): Map<string, EntityInfo> {
    installed = [APPLICATIONS, CATEGORIES, ROLES, appRoles, RoleNotesFixture(), AppNotesFixture()].map(MakeEntity);
    restore = InstallMetadata(installed);
    return new Map(installed.map((e) => [e.Name, e]));
}

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'record-name-template-execution-'));
}

beforeEach(() => {
    restoreSQLOutput = SQLLogging.suppressOutputForTests();
    batchQuery.mockReset();
    connectionFailure = null;
    ManageMetadataBase.RecordNameTemplatePlacementProblems = [];
    ManageMetadataBase.FieldPruneExcludedEntityNames = [];
});
afterEach(() => {
    restore();
    restoreSQLOutput();
    vi.restoreAllMocks();
    ManageMetadataBase.RecordNameTemplatePlacementProblems = [];
    ManageMetadataBase.FieldPruneExcludedEntityNames = [];
});

describe('pre-flight validation (D-23)', () => {
    it('aborts the SQL pass with a named error before any generated file is deleted or any view is written', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {Nope}'));
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());
        vi.spyOn(gen, 'RunCustomSQLScripts').mockResolvedValue(true);
        const deleteFiles = vi.spyOn(gen, 'DeleteGeneratedEntityFiles');
        const generate = vi.spyOn(gen, 'GenerateAndExecuteEntitySQLToSeparateFiles');
        const directory = tempDir();

        const result = await gen.ManageSQLScriptsAndExecution(POOL, [...byName.values()], directory, USER);

        expect(result).toBe(false);
        expect(deleteFiles).not.toHaveBeenCalled();
        expect(generate).not.toHaveBeenCalled();
        expect(TempBatchFile.hasContent()).toBe(false);
        expect(gen.SQLPassFailures).toHaveLength(1);
        expect(gen.SQLPassFailures[0].Step).toBe('RecordNameTemplate validation');
        expect(gen.SQLPassFailures[0].Message).toContain('no view was written');
        expect(gen.SQLPassFailures[0].Message).toContain('Application Roles');
        expect(gen.SQLPassFailures[0].Message).toContain('Nope');
    });

    it('fails on a misplaced Entities[] template even when no entity has a template', () => {
        install(AppRolesFixture(null));
        ManageMetadataBase.RecordNameTemplatePlacementProblems = [{ EntityName: 'crm.Organization', Path: '', Reason: 'Placement', Message: 'sets RecordNameTemplate' }];
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());

        expect(gen.Preflight(installed)).toBe(false);
        expect(gen.SQLPassFailures[0].Message).toContain('crm.Organization');
        expect(gen.SQLPassFailures[0].Message).toContain('[Placement]');
    });

    it('passes valid templates, and passes without reading metadata when there is nothing to validate', () => {
        install(AppRolesFixture(TEMPLATE));
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());
        expect(gen.Preflight(installed)).toBe(true);
        restore();

        install(AppRolesFixture(null));
        restore(); // no metadata provider: the early return must not build a lookup
        expect(new ExecutionCodeGen(new SQLServerCodeGenProvider()).Preflight(installed)).toBe(true);
        expect(gen.SQLPassFailures).toEqual([]);
    });
});

/** A pooled PostgreSQL client that records every statement and throws on the ones `fails` matches. */
function usePGClient(provider: PostgreSQLCodeGenProvider, fails: (sql: string) => boolean): string[] {
    const sent: string[] = [];
    const client = {
        query: async (sql: string) => {
            sent.push(sql);
            if (fails(sql)) throw new Error('column "nope" does not exist');
            return { rows: [] };
        },
        release: () => undefined,
    };
    vi.spyOn(provider as unknown as { acquireCodeGenClient: () => Promise<typeof client> }, 'acquireCodeGenClient').mockResolvedValue(client);
    return sent;
}

function phased(pieces: BaseViewPieces, probe: string | null): PrecomputedEntityPhasedSQL {
    return {
        TvfSQL: '', ViewSQL: pieces.viewSQL, CrudCreateSQL: 'CREATE FUNCTION fn_create_x()', CrudUpdateSQL: '', CrudDeleteSQL: '',
        FtsSQL: '', ViewPermSQL: '', RecordNameProbeSQL: probe,
    };
}

async function runPhased(gen: ExecutionCodeGen, entity: EntityInfo, phasedSQL: PrecomputedEntityPhasedSQL): Promise<{ Success: boolean }> {
    vi.spyOn(gen, 'GenerateSingleEntitySQLToSeparateFiles').mockResolvedValue({ sql: '', permissionsSQL: '', files: [], phasedSQL });
    return gen.GenerateAndExecuteSingleEntitySQLToSeparateFiles({ pool: POOL, entity, directory: tempDir(), onlyPermissions: false, writeFiles: false, skipExecution: false });
}

describe('PostgreSQL: a failed probe or builder view keeps the existing view and fields', () => {
    it('a failed probe on the template entity skips its view and CRUD and records a template failure', async () => {
        const byName = install(AppRolesFixture(TEMPLATE));
        const provider = new PostgreSQLCodeGenProvider();
        const gen = new ExecutionCodeGen(provider);
        const pieces = await gen.Pieces(byName.get('Application Roles')!);
        expect(pieces.recordNameProbeSQL).not.toBeNull();
        const sent = usePGClient(provider, (sql) => sql === pieces.recordNameProbeSQL);

        const result = await runPhased(gen, byName.get('Application Roles')!, phased(pieces, pieces.recordNameProbeSQL));

        expect(result.Success).toBe(true);
        expect(sent).toEqual([pieces.recordNameProbeSQL]);
        expect(gen.RecordNameTemplateFailures).toHaveLength(1);
        expect(gen.RecordNameTemplateFailures[0].EntityName).toBe('Application Roles');
        expect(gen.RecordNameTemplateFailures[0].Cause).toContain('zero-row probe');
        expect([...gen.ViewFailed]).toEqual(['Application Roles']);
    });

    it('a failed probe on a referrer view that inlines the template does the same for the referrer', async () => {
        const byName = install(AppRolesFixture(TEMPLATE));
        const provider = new PostgreSQLCodeGenProvider();
        const gen = new ExecutionCodeGen(provider);
        const referrer = byName.get('AAA Role Notes')!;
        const pieces = await gen.Pieces(referrer);
        expect(pieces.recordNameProbeSQL).toContain('__mj_rn_');
        const sent = usePGClient(provider, (sql) => sql === pieces.recordNameProbeSQL);

        const result = await runPhased(gen, referrer, phased(pieces, pieces.recordNameProbeSQL));

        expect(result.Success).toBe(true);
        expect(sent).toEqual([pieces.recordNameProbeSQL]);
        expect(gen.RecordNameTemplateFailures.map((f) => f.EntityName)).toEqual(['AAA Role Notes']);
    });

    it('a failed builder view (after the probe) is a template failure, and CRUD is not run', async () => {
        const byName = install(AppRolesFixture(TEMPLATE));
        const provider = new PostgreSQLCodeGenProvider();
        const gen = new ExecutionCodeGen(provider);
        const pieces = await gen.Pieces(byName.get('Application Roles')!);
        const sent = usePGClient(provider, (sql) => sql.includes('CREATE OR REPLACE VIEW'));

        const result = await runPhased(gen, byName.get('Application Roles')!, phased(pieces, null));

        expect(result.Success).toBe(true);
        expect(sent.some((s) => s.startsWith('CREATE FUNCTION'))).toBe(false);
        expect(gen.RecordNameTemplateFailures[0].Cause).toContain('the view DDL failed');
        expect(gen.ViewFailed.has('Application Roles')).toBe(true);
    });

    it('a failed view that embeds no template SQL still fails the entity', async () => {
        const byName = install(AppRolesFixture(null));
        const provider = new PostgreSQLCodeGenProvider();
        const gen = new ExecutionCodeGen(provider);
        const pieces = await gen.Pieces(byName.get('Application Roles')!);
        expect(pieces.recordNameProbeSQL).toBeNull();
        usePGClient(provider, (sql) => sql.includes('CREATE OR REPLACE VIEW'));

        const result = await runPhased(gen, byName.get('Application Roles')!, phased(pieces, null));

        expect(result.Success).toBe(false);
        expect(gen.RecordNameTemplateFailures).toEqual([]);
        expect(gen.ViewFailed.size).toBe(0);
    });

    it('a CRUD failure on a builder-view entity still fails the entity', async () => {
        const byName = install(AppRolesFixture(TEMPLATE));
        const provider = new PostgreSQLCodeGenProvider();
        const gen = new ExecutionCodeGen(provider);
        const pieces = await gen.Pieces(byName.get('Application Roles')!);
        usePGClient(provider, (sql) => sql.startsWith('CREATE FUNCTION'));

        const result = await runPhased(gen, byName.get('Application Roles')!, phased(pieces, pieces.recordNameProbeSQL));

        expect(result.Success).toBe(false);
        expect(gen.RecordNameTemplateFailures).toEqual([]);
    });
});

describe('SQL Server: failed builder-view batches', () => {
    function sqlFile(batches: string[]): string {
        const file = path.join(tempDir(), 'entity.sql');
        fs.writeFileSync(file, batches.join('\nGO\n'));
        return file;
    }

    async function arrange(): Promise<{ gen: ExecutionCodeGen; pieces: BaseViewPieces; entities: EntityInfo[] }> {
        const byName = install(AppRolesFixture(TEMPLATE));
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());
        const pieces = await gen.Pieces(byName.get('Application Roles')!);
        return { gen, pieces, entities: [...byName.values()] };
    }

    it('records a failed CREATE OR ALTER of a builder view as a template failure and lets the pass succeed', async () => {
        const { gen, pieces, entities } = await arrange();
        batchQuery.mockImplementation(async (sql) => {
            if (sql.includes('CREATE OR ALTER VIEW [__mj].[vwApplicationRoles]')) throw new Error("Invalid column name 'Nope'.");
        });

        const ok = await gen.ExecuteFiles([sqlFile([pieces.viewSQL, 'CREATE PROCEDURE [__mj].[spCreateApplicationRole] AS SELECT 1'])], entities);

        expect(ok).toBe(true);
        expect(gen.SQLPassFailures).toEqual([]);
        expect(gen.RecordNameTemplateFailures).toHaveLength(1);
        expect(gen.RecordNameTemplateFailures[0]).toMatchObject({ EntityName: 'Application Roles' });
        expect(gen.RecordNameTemplateFailures[0].Cause).toContain("Invalid column name 'Nope'.");
        expect(gen.ViewFailed.has('Application Roles')).toBe(true);
    });

    it('fails the pass when another batch failed too, recording both', async () => {
        const { gen, pieces, entities } = await arrange();
        batchQuery.mockImplementation(async (sql) => {
            if (sql.includes('CREATE OR ALTER VIEW') || sql.includes('spCreateApplicationRole')) throw new Error('failed');
        });

        const ok = await gen.ExecuteFiles([sqlFile([pieces.viewSQL, 'CREATE PROCEDURE [__mj].[spCreateApplicationRole] AS SELECT 1'])], entities);

        expect(ok).toBe(false);
        expect(gen.RecordNameTemplateFailures.map((f) => f.EntityName)).toEqual(['Application Roles']);
        expect(gen.SQLPassFailures.map((f) => f.Message)).toEqual(['CREATE PROCEDURE [__mj].[spCreateApplicationRole]: failed']);
    });

    it('fails the pass when another file could not be read, next to a builder-view failure', async () => {
        const { gen, pieces, entities } = await arrange();
        batchQuery.mockImplementation(async (sql) => {
            if (sql.includes('CREATE OR ALTER VIEW')) throw new Error('failed');
        });

        const ok = await gen.ExecuteFiles([sqlFile([pieces.viewSQL]), path.join(tempDir(), 'missing.sql')], entities);

        expect(ok).toBe(false);
        expect(gen.SQLPassFailures.map((f) => f.Message)).toEqual([expect.stringMatching(/^READ FILE missing\.sql: /)]);
    });

    it('records a file whose execution threw', async () => {
        const provider = new SQLServerCodeGenProvider();
        connectionFailure = new Error('login failed');
        const file = sqlFile(['SELECT 1']);

        expect(await provider.executeSQLFileViaShell(file)).toBe(false);
        expect(provider.SQLObjectFailures).toEqual([{ File: file, Object: 'EXECUTE FILE entity.sql', Message: 'login failed' }]);
    });

    it('treats a failed GRANT on a builder view as a SQL-pass failure, not a template failure', async () => {
        const { gen, entities } = await arrange();
        batchQuery.mockImplementation(async (sql) => {
            if (sql.startsWith('GRANT')) throw new Error('Cannot find the user');
        });

        const ok = await gen.ExecuteFiles([sqlFile(['GRANT SELECT ON [__mj].[vwApplicationRoles] TO [cdp_UI]'])], entities);

        expect(ok).toBe(false);
        expect(gen.RecordNameTemplateFailures).toEqual([]);
        expect(gen.SQLPassFailures.map((f) => f.EntityName)).toEqual(['Application Roles']);
    });

    it('treats a failed plain CREATE VIEW of a non-builder view as a SQL-pass failure', async () => {
        const { gen, entities } = await arrange();
        batchQuery.mockImplementation(async (sql) => {
            if (sql.includes('vwRoleCategories')) throw new Error('failed');
        });

        const ok = await gen.ExecuteFiles([sqlFile(['CREATE VIEW [__mj].[vwRoleCategories] AS SELECT 1 AS ID'])], entities);

        expect(ok).toBe(false);
        expect(gen.RecordNameTemplateFailures).toEqual([]);
        expect(gen.SQLPassFailures.map((f) => f.EntityName)).toEqual(['Role Categories']);
    });
});

/** Exposes the orphan-field prune. */
class PruneManageMetadata extends ManageMetadataBase {
    public Prune(entityIDs?: string[]): Promise<{ success: boolean; prunedEntityNames: string[] }> {
        return this.deleteUnneededEntityFields(POOL, [], entityIDs);
    }
}

describe('failed entities are left out of the orphan-field prune and the RecordName field sync', () => {
    let executed: string[];

    beforeEach(() => {
        executed = [];
        vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql: string) => {
            executed.push(sql);
            return [];
        });
    });

    it('scopes an unscoped prune to every other entity', async () => {
        install(AppRolesFixture(TEMPLATE));
        ManageMetadataBase.FieldPruneExcludedEntityNames = ['Application Roles'];

        expect((await new PruneManageMetadata().Prune()).success).toBe(true);

        expect(executed).toHaveLength(1);
        expect(executed[0]).not.toContain(APP_ROLES_ID);
        expect(executed[0]).toContain(ROLE_NOTES_ID);
    });

    it('drops the excluded entity from a scoped prune, and runs no prune when nothing is left', async () => {
        install(AppRolesFixture(TEMPLATE));
        ManageMetadataBase.FieldPruneExcludedEntityNames = ['Application Roles'];
        const mm = new PruneManageMetadata();

        await mm.Prune([APP_ROLES_ID, ROLE_NOTES_ID]);
        expect(executed).toHaveLength(1);
        expect(executed[0]).not.toContain(APP_ROLES_ID);

        executed = [];
        expect(await mm.Prune([APP_ROLES_ID])).toEqual({ success: true, prunedEntityNames: [] });
        expect(executed).toEqual([]);
    });

    it('leaves the prune unchanged without exclusions', async () => {
        install(AppRolesFixture(TEMPLATE));

        await new PruneManageMetadata().Prune();

        expect(executed).toHaveLength(1);
        expect(executed[0]).not.toContain(APP_ROLES_ID);
        expect(executed[0]).not.toContain(ROLE_NOTES_ID);
    });

    it('hands the failed entities to the field sync and records its failures as template failures', async () => {
        install(AppRolesFixture(TEMPLATE));
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());
        gen.MarkViewFailed('Application Roles');
        const mm = new ManageMetadataBase();
        const failure: RecordNameTemplateFailure = { EntityName: 'AAA Role Notes', Cause: 'no column' };
        const sync = vi.spyOn(mm, 'SyncRecordNameTemplateFields').mockResolvedValue({ Success: true, Failures: [failure] });
        const sourceFailure: RecordNameTemplateFailure = { EntityName: 'Roles', Cause: 'not recorded' };
        const sources = vi.spyOn(mm, 'SyncRecordNameViewSources').mockResolvedValue({ Success: true, Failures: [sourceFailure] });

        expect(await gen.SyncFields(mm, installed)).toBe(true);

        expect([...sync.mock.calls[0][2]]).toEqual(['Application Roles']);
        expect([...sources.mock.calls[0][2]]).toEqual(['Application Roles']);
        expect(gen.RecordNameTemplateFailures.map((f) => f.EntityName)).toEqual(['Application Roles', 'AAA Role Notes', 'Roles']);
        expect(gen.ViewFailed.has('AAA Role Notes')).toBe(false);
    });

    it('sets the prune exclusions only while the post-SQL field pass runs', async () => {
        const byName = install(AppRolesFixture(TEMPLATE));
        const gen = new ExecutionCodeGen(new SQLServerCodeGenProvider());
        vi.spyOn(gen, 'RunCustomSQLScripts').mockResolvedValue(true);
        vi.spyOn(gen, 'DeleteGeneratedEntityFiles').mockReturnValue(undefined);
        vi.spyOn(gen, 'GenerateAndExecuteEntitySQLToSeparateFiles').mockImplementation(async () => {
            gen.MarkViewFailed('Application Roles');
            return { Success: true, Files: [] };
        });
        vi.spyOn(gen, 'CreateCombinedEntitySQLFiles').mockReturnValue([]);
        vi.spyOn(gen, 'RefreshCustomBaseViewsLive').mockResolvedValue(true);
        vi.spyOn(gen as unknown as { prepareFieldSecurityRunContext: () => Promise<void> }, 'prepareFieldSecurityRunContext').mockResolvedValue(undefined);
        vi.spyOn(gen as unknown as { ExecuteEntitySQLFiles: () => Promise<boolean> }, 'ExecuteEntitySQLFiles').mockResolvedValue(true);
        vi.spyOn(ManageMetadataBase.prototype, 'FindVirtualFieldDriftEntities').mockResolvedValue([]);
        vi.spyOn(ManageMetadataBase.prototype, 'CleanupStaleEntityRelationships').mockResolvedValue(true);
        let excludedDuringPass: string[] = [];
        vi.spyOn(ManageMetadataBase.prototype, 'manageEntityFields').mockImplementation(async () => {
            excludedDuringPass = [...ManageMetadataBase.FieldPruneExcludedEntityNames];
            return true;
        });
        let syncedFailedSet: string[] = [];
        vi.spyOn(ManageMetadataBase.prototype, 'SyncRecordNameTemplateFields').mockImplementation(async (_pool, _entities, failed) => {
            syncedFailedSet = [...failed];
            throw new Error('stop after STEP 3.2');
        });

        await gen.ManageSQLScriptsAndExecution(POOL, [...byName.values()], tempDir(), USER);

        expect(excludedDuringPass).toEqual(['Application Roles']);
        expect(ManageMetadataBase.FieldPruneExcludedEntityNames).toEqual([]);
        expect(syncedFailedSet).toEqual(['Application Roles']);
    });
});
