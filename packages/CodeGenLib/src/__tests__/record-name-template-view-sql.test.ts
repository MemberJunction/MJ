/**
 * Record-name templates in generated base views (D-16, D-17, D-23, D-24): the template column, the
 * join allocator (reuse versus a new join through the shared FK join builder), inlining of a
 * same-schema target's template into a referrer's FK name join, the cross-schema column read,
 * SQL Server `CREATE OR ALTER` and the PostgreSQL probe, and the PostgreSQL wave edges.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));

import { EntityInfo, RecordNameTemplate, RecordNameTemplateSQLBuilder, type RecordNameJoinAllocator } from '@memberjunction/core';
import { GetDialect } from '@memberjunction/sql-dialect';
import { SQLCodeGenBase, PartitionEntitiesIntoConflictFreeWaves, type BaseViewPieces } from '../Database/sql_codegen';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { SplitSQLServerBatches, StripSQLServerComments } from '../Database/providers/sqlserver/sqlServerScriptText';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { RecordNameTemplateCodeGen, RecordNameViewJoinAllocator } from '../Database/recordNameTemplateCodeGen';
import type { CodeGenConnection, CodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';
import { SQLLogging } from '../Misc/sql_logging';
import {
    APPLICATIONS, CATEGORIES, ROLES, AppRolesFixture, RoleNotesFixture, AppNotesFixture, InstallMetadata, MakeEntity, TargetOf,
    SUMMARIES_ID, SUMMARY_NOTES_ID, type EntityFixture, type FieldFixture,
} from './fixtures/recordNameTemplateFixtures';

const POOL = {
    query: async () => { throw new Error('view generation must not query the database'); },
} as unknown as CodeGenConnection;

class ViewCodeGen extends SQLCodeGenBase {
    constructor(provider: CodeGenDatabaseProvider) {
        super();
        this._dbProvider = provider;
    }
    public Pieces(entity: EntityInfo): Promise<BaseViewPieces> {
        return this.GenerateBaseViewPieces(POOL, entity);
    }
    public get BuilderViews(): ReadonlyMap<string, string> {
        return this.recordNameBuilderViews;
    }
    public Allocator(rootAlias: string): RecordNameViewJoinAllocator {
        return this.CreateRecordNameJoinAllocator(rootAlias);
    }
    public TemplateColumn(entity: EntityInfo, allocator: RecordNameViewJoinAllocator): string {
        return this.GenerateRecordNameTemplateColumnSelect(entity, allocator);
    }
}

/** Builds and installs the fixture graph, returning the entities by name. */
function install(appRoles: EntityFixture, extra: EntityFixture[] = []): Map<string, EntityInfo> {
    const entities = [APPLICATIONS, CATEGORIES, ROLES, appRoles, RoleNotesFixture(), AppNotesFixture(), ...extra].map(MakeEntity);
    restore = InstallMetadata(entities);
    return new Map(entities.map((e) => [e.Name, e]));
}

let restore: () => void = () => undefined;
let restoreSQLOutput: () => void = () => undefined;

beforeEach(() => {
    restoreSQLOutput = SQLLogging.suppressOutputForTests();
});
afterEach(() => {
    restore();
    restoreSQLOutput();
    vi.restoreAllMocks();
});

/** Maps each root hop to the alias of the existing base-view FK join (what the allocator should reuse). */
const EXISTING_JOINS: RecordNameJoinAllocator = {
    Allocate: (_from, fk) => (fk.Name === 'ApplicationID' ? 'Application_ApplicationID' : 'Role_RoleID'),
};

describe('template column in the entity\'s own view', () => {
    it('SQL Server and PostgreSQL compile the same template into each dialect\'s view, reusing the existing FK joins', async () => {
        for (const [platform, provider, column] of [
            ['sqlserver', new SQLServerCodeGenProvider(), '[RecordName]'],
            ['postgresql', new PostgreSQLCodeGenProvider(), '"RecordName"'],
        ] as const) {
            const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));
            const appRoles = byName.get('Application Roles')!;
            const expected = RecordNameTemplateSQLBuilder.BuildSQL(GetDialect(platform), RecordNameTemplate.Resolve(appRoles, RecordNameTemplate.CreateLookup([...byName.values()])), 'a', EXISTING_JOINS);

            const { viewSQL } = await new ViewCodeGen(provider).Pieces(appRoles);

            expect(viewSQL).toContain(`${expected.Expression} AS ${column}`);
            expect(viewSQL).not.toContain('__mj_rn_');
            restore();
        }
    });

    it('SQL Server emits CREATE OR ALTER VIEW (no DROP) for a builder view, and no probe', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));
        const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());

        const pieces = await codegen.Pieces(byName.get('Application Roles')!);

        expect(pieces.viewSQL).toContain('CREATE OR ALTER VIEW [__mj].[vwApplicationRoles]');
        expect(pieces.viewSQL).not.toContain('DROP VIEW');
        expect(pieces.recordNameProbeSQL).toBeNull();
        expect(codegen.BuilderViews.get('__mj.vwapplicationroles')).toBe('Application Roles');
    });

    it('SQL Server starts the builder view in its own batch, so appended after another entity\'s GRANT batch it still runs first', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));
        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(byName.get('Application Roles')!);
        const combined = `GRANT SELECT ON [__mj].[vwApplications] TO [cdp_UI]\n\n${viewSQL}`;

        const viewBatch = SplitSQLServerBatches(combined).find((b) => b.includes('CREATE OR ALTER VIEW'));

        expect(viewBatch).toBeDefined();
        expect(StripSQLServerComments(viewBatch!).trim().startsWith('CREATE OR ALTER VIEW [__mj].[vwApplicationRoles]')).toBe(true);
    });

    it('SQL Server keeps DROP + CREATE VIEW for a view with no template SQL', async () => {
        const byName = install(AppRolesFixture(null));
        const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());

        const pieces = await codegen.Pieces(byName.get('Applications')!);

        expect(pieces.viewSQL).toContain("IF OBJECT_ID('[__mj].[vwApplications]', 'V') IS NOT NULL\n    DROP VIEW [__mj].[vwApplications];\nGO\n\nCREATE VIEW [__mj].[vwApplications]");
        expect(pieces.viewSQL).not.toContain('CREATE OR ALTER');
        expect(codegen.BuilderViews.size).toBe(0);
    });

    it('PostgreSQL returns a zero-row probe of the same view body', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));

        const pieces = await new ViewCodeGen(new PostgreSQLCodeGenProvider()).Pieces(byName.get('Application Roles')!);

        expect(pieces.recordNameProbeSQL).not.toBeNull();
        const probe = pieces.recordNameProbeSQL!;
        expect(probe.startsWith('SELECT * FROM (SELECT\n')).toBe(true);
        expect(probe.endsWith(') AS probe LIMIT 0')).toBe(true);
        const body = probe.slice('SELECT * FROM ('.length, probe.length - ') AS probe LIMIT 0'.length);
        expect(pieces.viewSQL).toContain(`AS\n${body}`);
    });

    it('a template part over an FK with no base-view join adds a new join through the shared FK join builder', async () => {
        const byName = install(AppRolesFixture('{RoleID.CategoryID}'));
        const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());
        const allocator = codegen.Allocator('a');
        allocator.RegisterExistingJoins(byName.get('Application Roles')!.Fields.map((f) => {
            f._RelatedEntityTableAlias = `${f.RelatedEntityClassName}_${f.Name}`;
            f._RelatedEntityJoinFieldMappings = f.RelatedEntityID ? [{ sourceField: 'Name', alias: f.Name, isVirtual: false, isComputed: false }] : [];
            return f;
        }));

        const select = codegen.TemplateColumn(byName.get('Application Roles')!, allocator);

        // RoleID reuses the view's Role_RoleID join; CategoryID has no join from there, so one is added.
        expect(allocator.ReusedCount).toBe(1);
        expect(allocator.AddedCount).toBe(1);
        expect(allocator.JoinsSQL).toBe('LEFT OUTER JOIN\n    [__mj].[RoleCategory] AS __mj_rn_1\n  ON\n    Role_RoleID.[CategoryID] = __mj_rn_1.[ID]');
        expect(select).toContain('__mj_rn_1.[Name]');
        expect(select.endsWith(' AS [RecordName]')).toBe(true);
    });

    it('the whole view carries the added join after the FK joins', async () => {
        const byName = install(AppRolesFixture('{RoleID.CategoryID}'));

        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(byName.get('Application Roles')!);

        const roleJoin = viewSQL.indexOf('AS Role_RoleID');
        const addedJoin = viewSQL.indexOf('[__mj].[RoleCategory] AS __mj_rn_1');
        expect(roleJoin).toBeGreaterThan(-1);
        expect(addedJoin).toBeGreaterThan(roleJoin);
    });

    it('uses RecordName_Virtual when the table already has a RecordName column', async () => {
        const byName = install(AppRolesFixture('{ApplicationID}', [{ Name: 'RecordName' }]));

        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(byName.get('Application Roles')!);

        expect(viewSQL).toContain(' AS [RecordName_Virtual]');
        expect(viewSQL).not.toContain(' AS [RecordName]\n');
    });
});

describe('FK name joins to a template entity (D-24)', () => {
    it('a same-schema referrer inlines the template over base tables and never reads vwT.RecordName', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));
        const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());

        const { viewSQL } = await codegen.Pieces(byName.get('AAA Role Notes')!);

        expect(viewSQL).toContain('[__mj].[ApplicationRole] AS ApplicationRole_ApplicationRoleID');
        expect(viewSQL).toContain('LEFT OUTER JOIN\n    [__mj].[Application] AS __mj_rn_1\n  ON\n    ApplicationRole_ApplicationRoleID.[ApplicationID] = __mj_rn_1.[ID]');
        expect(viewSQL).toContain('LEFT OUTER JOIN\n    [__mj].[Role] AS __mj_rn_2\n  ON\n    ApplicationRole_ApplicationRoleID.[RoleID] = __mj_rn_2.[ID]');
        expect(viewSQL).toMatch(/CASE WHEN .*__mj_rn_1\.\[Name\].* AS \[ApplicationRole\]/);
        expect(viewSQL).not.toContain('vwApplicationRoles');
        expect(viewSQL).not.toContain('[RecordName]');
        expect(viewSQL).toContain('CREATE OR ALTER VIEW [__mj].[vwRoleNotes]');
        expect(codegen.BuilderViews.get('__mj.vwrolenotes')).toBe('AAA Role Notes');
    });

    it('a referrer that sorts before its target has no dependency on the target view', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));
        const notes = byName.get('AAA Role Notes')!;
        expect(notes.Name.localeCompare('Application Roles')).toBeLessThan(0);

        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(notes);

        // The only objects the view reads are base tables.
        const objects = [...viewSQL.matchAll(/\[__mj\]\.\[(\w+)\] AS/g)].map((m) => m[1]);
        expect(objects).toEqual(['RoleNote', 'ApplicationRole', 'Application', 'Role']);
    });

    it('a referrer in another schema selects the target view\'s template column instead of inlining', async () => {
        const byName = install(AppRolesFixture('{ApplicationID} · {RoleID}'));

        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(byName.get('App Notes')!);

        expect(viewSQL).toContain('ApplicationRole_ApplicationRoleID.[RecordName] AS [ApplicationRole]');
        expect(viewSQL).toContain('[__mj].[vwApplicationRoles] AS ApplicationRole_ApplicationRoleID');
        expect(viewSQL).not.toContain('__mj_rn_');
        expect(viewSQL).toContain('CREATE VIEW [app].[vwAppNotes]');
    });

    it('a referrer of a template entity CodeGen does not own a view for gets no name join (D-16)', async () => {
        for (const owner of [{ VirtualEntity: true }, { BaseViewGenerated: false }]) {
            const summaries: EntityFixture = {
                ID: SUMMARIES_ID, Name: 'Role Summaries', BaseTable: 'RoleSummary', Template: '{Name}', ...owner,
                Fields: [{ Name: 'ID' }, { Name: 'Name' }],
            };
            const summaryNotes: EntityFixture = {
                ID: SUMMARY_NOTES_ID, Name: 'Summary Notes', BaseTable: 'SummaryNote',
                Fields: [{ Name: 'ID' }, { Name: 'RoleSummaryID', FK: { Target: TargetOf(summaries), NameMap: 'RoleSummary' } }],
            };
            const byName = install(AppRolesFixture(null), [summaries, summaryNotes]);
            const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());

            const { viewSQL } = await codegen.Pieces(byName.get('Summary Notes')!);
            const ownColumn = codegen.TemplateColumn(byName.get('Role Summaries')!, codegen.Allocator('r'));

            expect(viewSQL).not.toContain('RoleSummary_RoleSummaryID');
            expect(viewSQL).not.toContain('[RoleSummary]');
            expect(ownColumn).toBe('');
            expect(RecordNameTemplateCodeGen.EmitsTemplateColumn(byName.get('Role Summaries')!)).toBe(false);
            restore();
        }
    });

    it('a target with a cleared template and a leftover RecordName field keeps no name join on it', async () => {
        const appRoles = AppRolesFixture(null, [{ Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false }]);
        const byName = install(appRoles);

        const { viewSQL } = await new ViewCodeGen(new SQLServerCodeGenProvider()).Pieces(byName.get('AAA Role Notes')!);

        expect(viewSQL).not.toContain('ApplicationRole_ApplicationRoleID');
        expect(viewSQL).toContain('DROP VIEW [__mj].[vwRoleNotes]');
    });
});

describe('PostgreSQL waves for template paths', () => {
    it('orders every hop target of a multi-hop path before the view that compiles it', () => {
        const byName = install(AppRolesFixture('{RoleID.CategoryID}'));
        const lookup = RecordNameTemplate.CreateLookup([...byName.values()]);
        // Application Roles has no FK to Role Categories: only the template path supplies that edge.
        const appRoles = byName.get('Application Roles')!;
        const categories = byName.get('Role Categories')!;

        expect(RecordNameTemplateCodeGen.ViewDependencies(appRoles, lookup).map((e) => e.Name)).toEqual(['Roles', 'Role Categories']);

        const waves = PartitionEntitiesIntoConflictFreeWaves([appRoles, categories], 4, lookup);
        const waveOf = (e: EntityInfo) => waves.findIndex((w) => w.includes(e));
        expect(waveOf(categories)).toBeLessThan(waveOf(appRoles));
    });

    it('orders the hop targets of an inlined template before the referrer', () => {
        const byName = install(AppRolesFixture('{RoleID.CategoryID}'));
        const lookup = RecordNameTemplate.CreateLookup([...byName.values()]);
        const notes = byName.get('AAA Role Notes')!;
        const categories = byName.get('Role Categories')!;

        expect(RecordNameTemplateCodeGen.ViewDependencies(notes, lookup).map((e) => e.Name)).toEqual(['Roles', 'Role Categories']);

        const waves = PartitionEntitiesIntoConflictFreeWaves([notes, categories], 4, lookup);
        expect(waves.findIndex((w) => w.includes(categories))).toBeLessThan(waves.findIndex((w) => w.includes(notes)));
    });

    it('adds no edges for an entity without template paths', () => {
        const byName = install(AppRolesFixture(null));
        const lookup = RecordNameTemplate.CreateLookup([...byName.values()]);
        const notes = byName.get('AAA Role Notes')!;
        const categories = byName.get('Role Categories')!;

        expect(RecordNameTemplateCodeGen.ViewDependencies(notes, lookup)).toEqual([]);
        expect(PartitionEntitiesIntoConflictFreeWaves([notes, categories], 4, lookup)).toEqual([[notes, categories]]);
    });
});

/** Installs the fixture graph with Roles carrying `rolesTemplate` and extra Roles fields. */
function installWithRolesTemplate(rolesTemplate: string, appRolesTemplate: string, rolesExtra: FieldFixture[] = []): Map<string, EntityInfo> {
    const roles: EntityFixture = { ...ROLES, Template: rolesTemplate, Fields: [...ROLES.Fields, ...rolesExtra] };
    const entities = [APPLICATIONS, CATEGORIES, roles, AppRolesFixture(appRolesTemplate), RoleNotesFixture(), AppNotesFixture()].map(MakeEntity);
    restore = InstallMetadata(entities);
    return new Map(entities.map((e) => [e.Name, e]));
}

describe('nested templates', () => {
    it('adds the hop targets of a template inlined inside an inlined template to the wave edges', () => {
        // AAA Role Notes inlines Application Roles' template, which inlines Roles' template.
        const byName = installWithRolesTemplate('{CategoryID}', '{RoleID}');
        const lookup = RecordNameTemplate.CreateLookup([...byName.values()]);

        expect(RecordNameTemplateCodeGen.ViewDependencies(byName.get('AAA Role Notes')!, lookup).map((e) => e.Name)).toEqual(['Roles', 'Role Categories']);
    });
});

describe('the allocator', () => {
    it('returns the same alias, and adds one join, for the same hop allocated twice', () => {
        const byName = install(AppRolesFixture(null));
        const notes = byName.get('AAA Role Notes')!;
        const appRoles = byName.get('Application Roles')!;
        const allocator = new ViewCodeGen(new SQLServerCodeGenProvider()).Allocator('r');
        const fk = notes.Fields.find((f) => f.Name === 'ApplicationRoleID')!;

        const first = allocator.Allocate('r', fk, appRoles, 'Table');
        const second = allocator.Allocate('r', fk, appRoles, 'Table');

        expect(second).toBe(first);
        expect(allocator.AddedCount).toBe(1);
    });
});

describe('pre-flight: view-only columns of the starting relation', () => {
    it('refuses a part that reads a view-only column of the entity\'s own base table', () => {
        const byName = install(AppRolesFixture('{Application}', [{ Name: 'Application', IsVirtual: true }]));
        const problems = RecordNameTemplateCodeGen.Validate([byName.get('Application Roles')!], RecordNameTemplate.CreateLookup([...byName.values()]), []);

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ EntityName: 'Application Roles', Path: 'Application', Reason: 'RootViewOnlyColumn' });
    });

    it('refuses the same inside an inlined template, naming the entity whose view compiles it', () => {
        const byName = installWithRolesTemplate('{Category}', '{RoleID}', [{ Name: 'Category', IsVirtual: true }]);
        const problems = RecordNameTemplateCodeGen.Validate([byName.get('Application Roles')!], RecordNameTemplate.CreateLookup([...byName.values()]), []);

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ EntityName: 'Application Roles', Path: 'Category', Reason: 'RootViewOnlyColumn' });
    });
});

describe('a template that reads a target whose own template was just cleared (D-24)', () => {
    const LEFTOVER: FieldFixture = { Name: 'RecordName', IsVirtual: true, IsNameField: true, AutoUpdateIsNameField: false };

    /** Roles with no template, a leftover RecordName field, and `Name` flagged as a name field or not. */
    function installClearedRoles(rolesNameIsNameField: boolean): Map<string, EntityInfo> {
        const roles: EntityFixture = {
            ...ROLES,
            Template: null,
            Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: rolesNameIsNameField }, ROLES.Fields[2], LEFTOVER],
        };
        const entities = [APPLICATIONS, CATEGORIES, roles, AppRolesFixture('{ApplicationID} · {RoleID}'), RoleNotesFixture(), AppNotesFixture()].map(MakeEntity);
        restore = InstallMetadata(entities);
        return new Map(entities.map((e) => [e.Name, e]));
    }

    it('fails pre-flight when the leftover template column was the target\'s only name field', () => {
        const byName = installClearedRoles(false);
        const problems = RecordNameTemplateCodeGen.Validate([byName.get('Application Roles')!], RecordNameTemplateCodeGen.CreateLookup([...byName.values()]), []);

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatchObject({ EntityName: 'Application Roles', Path: 'RoleID', Reason: 'TargetHasNoName' });
    });

    it('fails the whole run before any view is written', () => {
        const byName = installClearedRoles(false);

        expect(() => RecordNameTemplateCodeGen.AssertValid([...byName.values()], RecordNameTemplateCodeGen.CreateLookup([...byName.values()]), []))
            .toThrow(/targets "Roles", which has neither a RecordNameTemplate nor a name field/);
    });

    it('compiles the dependent template against the target\'s remaining name field, never the leftover column', async () => {
        const byName = installClearedRoles(true);
        expect(RecordNameTemplateCodeGen.Validate([...byName.values()], RecordNameTemplateCodeGen.CreateLookup([...byName.values()]), [])).toEqual([]);
        const codegen = new ViewCodeGen(new SQLServerCodeGenProvider());

        const column = codegen.TemplateColumn(byName.get('Application Roles')!, codegen.Allocator('a'));

        expect(column).toContain('.[Name]');
        expect(column).not.toContain('[RecordName] AS NVARCHAR');
        expect(column).not.toMatch(/\.\[RecordName\]/);
    });

    it('the CodeGen lookup leaves the leftover column out of a target\'s name fields', () => {
        const byName = installClearedRoles(true);
        const roles = byName.get('Roles')!;

        expect(RecordNameTemplate.RecordNameFieldsOf(roles).map((f) => f.Name).sort()).toEqual(['Name', 'RecordName']);
        expect(RecordNameTemplateCodeGen.NameFieldsExcludingLeftover(roles).map((f) => f.Name)).toEqual(['Name']);
        expect(RecordNameTemplateCodeGen.CreateLookup([...byName.values()]).NameFieldsOf!(roles).map((f) => f.Name)).toEqual(['Name']);
    });

    it('keeps a target\'s template column as a name field while its template is still set', () => {
        const roles = MakeEntity({ ...ROLES, Template: '{Name}', Fields: [...ROLES.Fields, LEFTOVER] });

        expect(RecordNameTemplateCodeGen.NameFieldsExcludingLeftover(roles).map((f) => f.Name).sort()).toEqual(['Name', 'RecordName']);
    });
});
