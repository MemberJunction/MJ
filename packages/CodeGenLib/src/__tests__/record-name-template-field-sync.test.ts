/**
 * The record-name template field sync (D-25), the VirtualEntities template sync and the
 * `Entities[]` refusal (D-3): the SQL CodeGen writes for a new template field, a template-text-only
 * change, a cleared template, a template view missing its column and a failed view, plus the
 * pin-conflict pre-flight check.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));

import '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { EntityInfo, RecordNameTemplate, type UserInfo } from '@memberjunction/core';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { RecordNameTemplateCodeGen, type RecordNameFieldRow } from '../Database/recordNameTemplateCodeGen';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLLogging } from '../Misc/sql_logging';
import {
    APPLICATIONS, CATEGORIES, ROLES, APP_ROLES_ID, AppRolesFixture, InstallMetadata, MakeEntity, type EntityFixture, type FieldFixture,
} from './fixtures/recordNameTemplateFixtures';

const USER = {} as unknown as UserInfo;
const TEMPLATE = '{ApplicationID} · {RoleID}';
const COLUMN_FIELD_ID = '30000000-0000-0000-0000-000000000001';
const OLD_NAME_FIELD_ID = '30000000-0000-0000-0000-000000000002';

/** Exposes the protected config writers. */
class TestManageMetadata extends ManageMetadataBase {
    public ProcessEntityConfigs(pool: CodeGenConnection): Promise<{ success: boolean; updatedCount: number }> {
        return this.processEntityConfigs(pool);
    }
    public ApplyVirtualEntityTemplates(pool: CodeGenConnection): Promise<{ success: boolean; writeCount: number }> {
        return this.applyVirtualEntityRecordNameTemplates(pool, []);
    }
}

/** A database stub: EntityField reads come from `fieldReads` in order, view columns from `viewColumns`. */
interface FakeDatabase {
    pool: CodeGenConnection;
    queries: string[];
    fieldReads: RecordNameFieldRow[][];
    viewColumns: string[];
    entityRows: Array<Record<string, unknown>>;
}

function fakeDatabase(): FakeDatabase {
    const db: FakeDatabase = {
        queries: [], fieldReads: [], viewColumns: [], entityRows: [],
        pool: undefined as unknown as CodeGenConnection,
    };
    const respond = (sql: string): CodeGenQueryResult => {
        db.queries.push(sql);
        if (sql.includes('information_schema.columns')) {
            return { recordset: db.viewColumns.map((c) => ({ schema_name: '__mj', view_name: 'vwApplicationRoles', column_name: c })) } as CodeGenQueryResult;
        }
        if (sql.includes('[EntityField]')) {
            const rows = db.fieldReads.length > 1 ? db.fieldReads.shift()! : db.fieldReads[0] ?? [];
            return { recordset: rows.map((r) => ({ ...r, EntityID: APP_ROLES_ID })) } as CodeGenQueryResult;
        }
        if (sql.includes('[Entity]') || sql.includes('[vwEntities]')) {
            return { recordset: db.entityRows } as CodeGenQueryResult;
        }
        return { recordset: [] } as CodeGenQueryResult;
    };
    db.pool = {
        query: async (sql: string) => respond(sql),
        queryWithParams: async (sql: string) => respond(sql),
    } as unknown as CodeGenConnection;
    return db;
}

function fieldRow(partial: Partial<RecordNameFieldRow> & Pick<RecordNameFieldRow, 'ID' | 'Name'>): RecordNameFieldRow {
    return {
        IsVirtual: false, IsNameField: false, AutoUpdateIsNameField: true, AllowUpdateAPI: true,
        IncludeInUserSearchAPI: true, AutoUpdateDescription: true, Description: null, ...partial,
    };
}

const NEW_COLUMN_ROW = fieldRow({ ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true });
const OLD_AUTO_NAME_ROW = fieldRow({ ID: OLD_NAME_FIELD_ID, Name: 'Code', IsNameField: true });

let restore: () => void = () => undefined;
let restoreSQLOutput: () => void = () => undefined;
let executed: string[];

let installed: EntityInfo[] = [];

function install(appRoles: EntityFixture): EntityInfo {
    installed = [APPLICATIONS, CATEGORIES, ROLES, appRoles].map(MakeEntity);
    restore = InstallMetadata(installed);
    return installed[3];
}

beforeEach(() => {
    restoreSQLOutput = SQLLogging.suppressOutputForTests();
    executed = [];
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql: string) => {
        executed.push(sql);
        return [];
    });
    ManageMetadataBase.RecordNameTemplatePlacementProblems = [];
});
afterEach(() => {
    restore();
    restoreSQLOutput();
    vi.restoreAllMocks();
    ManageMetadataBase.RecordNameTemplatePlacementProblems = [];
});

const LEFTOVER_FIELD: FieldFixture = { Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false };

describe('SyncRecordNameTemplateFields', () => {
    it('creates the missing template field (scoped), then pins it and clears the other auto name field', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const db = fakeDatabase();
        db.viewColumns = ['ID', 'ApplicationID', 'RoleID', 'RecordName'];
        db.fieldReads = [[OLD_AUTO_NAME_ROW], [OLD_AUTO_NAME_ROW, NEW_COLUMN_ROW]];
        const mm = new TestManageMetadata();
        const manageFields = vi.spyOn(mm, 'ManageEntityFields').mockResolvedValue(true);

        const result = await mm.SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(result).toEqual({ Success: true, Failures: [] });
        expect(manageFields).toHaveBeenCalledTimes(1);
        expect(manageFields.mock.calls[0][7]).toEqual(['Application Roles']);
        const description = RecordNameTemplateCodeGen.DescribeTemplate(RecordNameTemplate.Resolve(entity, RecordNameTemplate.CreateLookup(installed)));
        expect(executed).toHaveLength(2);
        expect(executed[0]).toContain('[IsNameField] = 1, [AutoUpdateIsNameField] = 0, [AllowUpdateAPI] = 0, [IncludeInUserSearchAPI] = 0');
        expect(executed[0]).toContain(`[Description] = '${description.replace(/'/g, "''")}', [AutoUpdateDescription] = 0`);
        expect(executed[0]).toContain(`WHERE [ID] = '${COLUMN_FIELD_ID}'`);
        expect(executed[1]).toContain('[IsNameField] = 0');
        expect(executed[1]).toContain(`WHERE [ID] = '${OLD_NAME_FIELD_ID}'`);
    });

    it('rewrites only the description when only the template text changed and CodeGen wrote the old one', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({
            ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false,
            AllowUpdateAPI: false, IncludeInUserSearchAPI: false, AutoUpdateDescription: false,
            Description: 'Record name: the role\'s name. ' + RecordNameTemplateCodeGen.DescriptionSuffix,
        })]];

        await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(executed).toHaveLength(1);
        expect(executed[0]).toMatch(/SET \[__mj_UpdatedAt\] = [^,]+, \[Description\] = 'Record name: the application''s name, then the role''s name\. Built by CodeGen from this entity''s RecordNameTemplate\.' WHERE/);
        expect(executed[0]).not.toContain('IsNameField');
        expect(executed[0]).not.toContain('AutoUpdateDescription');
    });

    it('pins a template column that is already the auto-managed name field, and never clears it as an "other" name field', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const description = RecordNameTemplateCodeGen.DescribeTemplate(RecordNameTemplate.Resolve(entity, RecordNameTemplate.CreateLookup(installed)));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({
            ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: true,
            AllowUpdateAPI: false, IncludeInUserSearchAPI: false, AutoUpdateDescription: false, Description: description,
        })]];

        await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(executed).toHaveLength(1);
        expect(executed[0]).toMatch(/SET \[__mj_UpdatedAt\] = [^,]+, \[AutoUpdateIsNameField\] = 0 WHERE/);
        expect(executed[0]).not.toContain('[IsNameField] = 0');
    });

    it('turns AutoUpdateDescription off on a matching description, so the schema sync cannot reset it to the view column\'s empty SQL description', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const description = RecordNameTemplateCodeGen.DescribeTemplate(RecordNameTemplate.Resolve(entity, RecordNameTemplate.CreateLookup(installed)));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({
            ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false,
            AllowUpdateAPI: false, IncludeInUserSearchAPI: false, AutoUpdateDescription: true, Description: description,
        })]];

        await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(executed).toHaveLength(1);
        expect(executed[0]).toMatch(/SET \[__mj_UpdatedAt\] = [^,]+, \[AutoUpdateDescription\] = 0 WHERE/);
    });

    it('writes nothing in steady state: CodeGen\'s description already matches the template and AutoUpdateDescription is off', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const description = RecordNameTemplateCodeGen.DescribeTemplate(RecordNameTemplate.Resolve(entity, RecordNameTemplate.CreateLookup(installed)));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({
            ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false,
            AllowUpdateAPI: false, IncludeInUserSearchAPI: false, AutoUpdateDescription: false, Description: description,
        })]];

        const result = await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(result).toEqual({ Success: true, Failures: [] });
        expect(executed).toEqual([]);
    });

    it('leaves a hand-written description alone (AutoUpdateDescription=0) and writes nothing when nothing differs', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({
            ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false,
            AllowUpdateAPI: false, IncludeInUserSearchAPI: false, AutoUpdateDescription: false, Description: 'Mine',
        })]];

        const result = await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(result.Success).toBe(true);
        expect(executed).toEqual([]);
    });

    it('deletes the field of a cleared template once its column is gone from the view', async () => {
        const entity = install(AppRolesFixture(null, [LEFTOVER_FIELD]));
        const db = fakeDatabase();
        db.viewColumns = ['ID', 'ApplicationID', 'RoleID'];
        db.fieldReads = [[fieldRow({ ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false })]];

        const result = await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(result).toEqual({ Success: true, Failures: [] });
        expect(executed).toHaveLength(1);
        expect(executed[0]).toContain('spDeleteUnneededEntityFields');
        expect(executed[0]).toContain(APP_ROLES_ID);
    });

    it('keeps the field of a cleared template while the view still has the column', async () => {
        const entity = install(AppRolesFixture(null, [LEFTOVER_FIELD]));
        const db = fakeDatabase();
        db.viewColumns = ['RecordName'];
        db.fieldReads = [[fieldRow({ ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true })]];

        await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(executed).toEqual([]);
    });

    it('reports a template view missing its column as a failure and deletes or changes nothing', async () => {
        const entity = install(AppRolesFixture(TEMPLATE, [LEFTOVER_FIELD]));
        const db = fakeDatabase();
        db.viewColumns = ['ID', 'ApplicationID', 'RoleID'];
        db.fieldReads = [[fieldRow({ ID: COLUMN_FIELD_ID, Name: 'RecordName', IsVirtual: true })]];

        const result = await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

        expect(result.Success).toBe(true);
        expect(result.Failures).toHaveLength(1);
        expect(result.Failures[0].EntityName).toBe('Application Roles');
        expect(result.Failures[0].Cause).toContain('has no "RecordName" column');
        expect(executed).toEqual([]);
    });

    it('skips an entity whose view failed this run', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const db = fakeDatabase();
        db.viewColumns = [];
        db.fieldReads = [[OLD_AUTO_NAME_ROW]];
        const mm = new TestManageMetadata();
        const manageFields = vi.spyOn(mm, 'ManageEntityFields').mockResolvedValue(true);

        const result = await mm.SyncRecordNameTemplateFields(db.pool, [entity], new Set(['Application Roles']), [], USER);

        expect(result).toEqual({ Success: true, Failures: [] });
        expect(manageFields).not.toHaveBeenCalled();
        expect(executed).toEqual([]);
    });

    it('does not touch a virtual or BaseViewGenerated=0 template entity (no query, no field)', async () => {
        for (const fixture of [{ ...AppRolesFixture(TEMPLATE), VirtualEntity: true }, { ...AppRolesFixture(TEMPLATE), BaseViewGenerated: false }]) {
            const entity = install(fixture);
            const db = fakeDatabase();

            const result = await new TestManageMetadata().SyncRecordNameTemplateFields(db.pool, [entity], new Set(), [], USER);

            expect(result).toEqual({ Success: true, Failures: [] });
            expect(db.queries).toEqual([]);
            expect(executed).toEqual([]);
            restore();
        }
    });

    it('returns Success=false when a read throws, without writing', async () => {
        const entity = install(AppRolesFixture(TEMPLATE));
        const pool = { query: async () => { throw new Error('connection reset'); } } as unknown as CodeGenConnection;

        const result = await new TestManageMetadata().SyncRecordNameTemplateFields(pool, [entity], new Set(), [], USER);

        expect(result).toEqual({ Success: false, Failures: [] });
        expect(executed).toEqual([]);
    });
});

describe('pin conflict (pre-flight)', () => {
    it('refuses a template when another field is pinned as the name field, naming the field', () => {
        const entity = install(AppRolesFixture(TEMPLATE, [{ Name: 'Code', IsNameField: true, AutoUpdateIsNameField: false }]));
        const lookup = RecordNameTemplate.CreateLookup(installed);

        const problems = RecordNameTemplateCodeGen.Validate([entity], lookup, []);

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ EntityName: 'Application Roles', Reason: 'PinConflict' });
        expect(problems[0].Message).toContain('Field "Code" is pinned');
    });

    it('accepts an auto-managed name field next to the template', () => {
        const entity = install(AppRolesFixture(TEMPLATE, [{ Name: 'Code', IsNameField: true, AutoUpdateIsNameField: true }]));

        expect(RecordNameTemplateCodeGen.Validate([entity], RecordNameTemplate.CreateLookup(installed), [])).toEqual([]);
    });
});

describe('VirtualEntities RecordNameTemplate sync (compare-first)', () => {
    const VIRTUAL_ROW = { ID: '40000000-0000-0000-0000-000000000001', Name: 'Sales Summary' };

    function arrange(entry: Record<string, unknown>, storedTemplate: string | null, found = true): FakeDatabase {
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({ VirtualEntities: [{ ViewName: 'vwSalesSummary', SchemaName: 'app', ...entry }] });
        const db = fakeDatabase();
        db.entityRows = found ? [{ ...VIRTUAL_ROW, RecordNameTemplate: storedTemplate }] : [];
        return db;
    }

    it('writes nothing when the stored template already matches', async () => {
        const db = arrange({ RecordNameTemplate: '{Region}' }, '{Region}');

        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db.pool)).toEqual({ success: true, writeCount: 0 });
        expect(executed).toEqual([]);
    });

    it('writes one UPDATE when the template differs, N-prefixed for non-ASCII text', async () => {
        const db = arrange({ RecordNameTemplate: '{Region} · {Year}' }, '{Region}');

        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db.pool)).toEqual({ success: true, writeCount: 1 });
        expect(executed).toHaveLength(1);
        expect(executed[0]).toContain("[RecordNameTemplate] = N'{Region} · {Year}'");
        expect(executed[0]).toContain(`WHERE [ID] = '${VIRTUAL_ROW.ID}'`);
    });

    it('clears the template for null, and treats a blank stored value as already clear', async () => {
        const db = arrange({ RecordNameTemplate: null }, '{Region}');
        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db.pool)).toEqual({ success: true, writeCount: 1 });
        expect(executed[0]).toContain('[RecordNameTemplate] = NULL');

        executed = [];
        const db2 = arrange({ RecordNameTemplate: '' }, '   ');
        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db2.pool)).toEqual({ success: true, writeCount: 0 });
        expect(executed).toEqual([]);
    });

    it('leaves the stored template alone when the entry has no RecordNameTemplate key', async () => {
        const db = arrange({}, '{Region}');

        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db.pool)).toEqual({ success: true, writeCount: 0 });
        expect(db.queries).toEqual([]);
    });

    it('writes nothing for a virtual entity that is not in metadata', async () => {
        const db = arrange({ RecordNameTemplate: '{Region}' }, null, false);

        expect(await new TestManageMetadata().ApplyVirtualEntityTemplates(db.pool)).toEqual({ success: true, writeCount: 0 });
        expect(executed).toEqual([]);
    });
});

describe('Entities[] refusal (D-3)', () => {
    it('records a placement problem, never writes RecordNameTemplate, and still applies the other attributes', async () => {
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Entities: [{ BaseTable: 'Organization', SchemaName: 'crm', RecordNameTemplate: '{Name}', TrackRecordChanges: true }],
        });
        const db = fakeDatabase();
        db.entityRows = [{ ID: '50000000-0000-0000-0000-000000000001', Name: 'Organizations', TrackRecordChanges: false }];

        const result = await new TestManageMetadata().ProcessEntityConfigs(db.pool);

        expect(result.updatedCount).toBe(1);
        expect(ManageMetadataBase.RecordNameTemplatePlacementProblems).toHaveLength(1);
        expect(ManageMetadataBase.RecordNameTemplatePlacementProblems[0]).toMatchObject({ EntityName: 'crm.Organization', Reason: 'Placement' });
        expect(db.queries.join('\n')).not.toContain('RecordNameTemplate');
        expect(executed).toHaveLength(1);
        expect(executed[0]).toContain('[TrackRecordChanges] = 1');
        expect(executed[0]).not.toContain('RecordNameTemplate');

        const problems = RecordNameTemplateCodeGen.Validate([], RecordNameTemplate.CreateLookup([]), ManageMetadataBase.RecordNameTemplatePlacementProblems);
        expect(problems.map((p) => p.Reason)).toEqual(['Placement']);
    });

    it('records nothing for an entry without the key', async () => {
        vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
            Entities: [{ BaseTable: 'Organization', SchemaName: 'crm', TrackRecordChanges: true }],
        });
        const db = fakeDatabase();
        db.entityRows = [{ ID: '50000000-0000-0000-0000-000000000001', Name: 'Organizations', TrackRecordChanges: true }];

        await new TestManageMetadata().ProcessEntityConfigs(db.pool);

        expect(ManageMetadataBase.RecordNameTemplatePlacementProblems).toEqual([]);
    });
});
