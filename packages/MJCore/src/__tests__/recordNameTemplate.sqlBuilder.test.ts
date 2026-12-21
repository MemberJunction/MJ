import { describe, expect, it } from 'vitest';
import { GetDialect } from '@memberjunction/sql-dialect';
import { EntityInfo } from '../generic/entityInfo';
import {
    DefaultRecordNameJoinAllocator,
    RecordNameTemplate,
    RecordNameTemplateSQLBuilder,
    type RecordNameJoin,
    type RecordNameJoinAllocator,
} from '../generic/recordNameTemplate';

interface FieldSpec {
    Name: string;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    IsVirtual?: boolean;
    IsComputed?: boolean;
    RelatedEntityID?: string | null;
    RelatedEntityNameFieldMap?: string | null;
}

function makeEntity(
    id: string,
    name: string,
    fields: FieldSpec[],
    recordNameTemplate: string | null = null
): EntityInfo {
    const clean = name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: clean,
        BaseView: `vw${clean}`,
        RecordNameTemplate: recordNameTemplate,
        Fields: fields.map((f, idx) => ({
            ID: `${id}-f-${idx}`,
            EntityID: id,
            Entity: name,
            Name: f.Name,
            CodeName: f.Name,
            Type: 'nvarchar',
            Sequence: idx + 1,
            IsPrimaryKey: f.IsPrimaryKey ?? f.Name === 'ID',
            IsNameField: f.IsNameField ?? false,
            IsVirtual: f.IsVirtual ?? false,
            IsComputed: f.IsComputed ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
        })),
    });
}

describe('RecordNameTemplateSQLBuilder', () => {
    const ss = GetDialect('sqlserver');
    const pg = GetDialect('postgresql');

    it('emits exact D-7 SQL for 1 part (with and without literals) on SQL Server and PostgreSQL', () => {
        const plain = makeEntity('e1', 'Items', [{ Name: 'ID' }, { Name: 'Name' }], '{Name}');
        const wrapped = makeEntity('e2', 'Wrapped', [{ Name: 'ID' }, { Name: 'Name' }], "[O'Brien: {Name}]");
        const lookup = RecordNameTemplate.CreateLookup([plain, wrapped]);

        const plainSS = RecordNameTemplateSQLBuilder.BuildSQL(
            ss,
            RecordNameTemplate.Resolve(plain, lookup),
            'r',
            new DefaultRecordNameJoinAllocator()
        );
        expect(plainSS.Joins).toHaveLength(0);
        expect(plainSS.Expression).toBe(
            "CASE WHEN NULLIF(TRIM(CAST(r.[Name] AS NVARCHAR(MAX))), '') IS NOT NULL THEN CAST(NULLIF(TRIM(CAST(r.[Name] AS NVARCHAR(MAX))), '') AS NVARCHAR(450)) END"
        );

        const plainPG = RecordNameTemplateSQLBuilder.BuildSQL(
            pg,
            RecordNameTemplate.Resolve(plain, lookup),
            'r',
            new DefaultRecordNameJoinAllocator()
        );
        expect(plainPG.Expression).toBe(
            "CASE WHEN NULLIF(TRIM(CAST(r.\"Name\" AS TEXT)), '') IS NOT NULL THEN CAST(NULLIF(TRIM(CAST(r.\"Name\" AS TEXT)), '') AS VARCHAR(450)) END"
        );

        const wrappedSS = RecordNameTemplateSQLBuilder.BuildSQL(
            ss,
            RecordNameTemplate.Resolve(wrapped, lookup),
            'r',
            new DefaultRecordNameJoinAllocator()
        );
        expect(wrappedSS.Expression).toBe(
            "CASE WHEN NULLIF(TRIM(CAST(r.[Name] AS NVARCHAR(MAX))), '') IS NOT NULL THEN CAST(CONCAT('[O''Brien: ', NULLIF(TRIM(CAST(r.[Name] AS NVARCHAR(MAX))), ''), ']') AS NVARCHAR(450)) END"
        );

        const wrappedPG = RecordNameTemplateSQLBuilder.BuildSQL(
            pg,
            RecordNameTemplate.Resolve(wrapped, lookup),
            'r',
            new DefaultRecordNameJoinAllocator()
        );
        expect(wrappedPG.Expression).toBe(
            "CASE WHEN NULLIF(TRIM(CAST(r.\"Name\" AS TEXT)), '') IS NOT NULL THEN CAST(CONCAT('[O''Brien: ', NULLIF(TRIM(CAST(r.\"Name\" AS TEXT)), ''), ']') AS VARCHAR(450)) END"
        );
    });

    it('emits exact D-7 SQL for 2 parts with non-ASCII separator and leading/trailing literals', () => {
        const twoPart = makeEntity(
            'e2p',
            'TaskDeps',
            [{ Name: 'ID' }, { Name: 'Source' }, { Name: 'Target' }],
            '({Source} → {Target})'
        );
        const lookup = RecordNameTemplate.CreateLookup([twoPart]);
        const resolved = RecordNameTemplate.Resolve(twoPart, lookup);

        const resSS = RecordNameTemplateSQLBuilder.BuildSQL(ss, resolved, 't', new DefaultRecordNameJoinAllocator());
        const p0SS = "NULLIF(TRIM(CAST(t.[Source] AS NVARCHAR(MAX))), '')";
        const p1SS = "NULLIF(TRIM(CAST(t.[Target] AS NVARCHAR(MAX))), '')";
        expect(resSS.Expression).toBe(
            `CASE WHEN ${p0SS} IS NOT NULL OR ${p1SS} IS NOT NULL THEN CAST(CONCAT('(', ${p0SS}, CASE WHEN ${p1SS} IS NOT NULL AND ${p0SS} IS NOT NULL THEN N' → ' END, ${p1SS}, ')') AS NVARCHAR(450)) END`
        );

        const resPG = RecordNameTemplateSQLBuilder.BuildSQL(pg, resolved, 't', new DefaultRecordNameJoinAllocator());
        const p0PG = "NULLIF(TRIM(CAST(t.\"Source\" AS TEXT)), '')";
        const p1PG = "NULLIF(TRIM(CAST(t.\"Target\" AS TEXT)), '')";
        expect(resPG.Expression).toBe(
            `CASE WHEN ${p0PG} IS NOT NULL OR ${p1PG} IS NOT NULL THEN CAST(CONCAT('(', ${p0PG}, CASE WHEN ${p1PG} IS NOT NULL AND ${p0PG} IS NOT NULL THEN ' → ' END, ${p1PG}, ')') AS VARCHAR(450)) END`
        );
    });

    it('emits exact D-7 SQL for 3 parts with leading/trailing literals and cumulative earlier-part checks', () => {
        const threePart = makeEntity(
            'e3p',
            'Triples',
            [{ Name: 'ID' }, { Name: 'A' }, { Name: 'B' }, { Name: 'C' }],
            '<{A} · {B} - {C}>'
        );
        const lookup = RecordNameTemplate.CreateLookup([threePart]);
        const resolved = RecordNameTemplate.Resolve(threePart, lookup);

        const resSS = RecordNameTemplateSQLBuilder.BuildSQL(ss, resolved, 'r', new DefaultRecordNameJoinAllocator());
        const aSS = "NULLIF(TRIM(CAST(r.[A] AS NVARCHAR(MAX))), '')";
        const bSS = "NULLIF(TRIM(CAST(r.[B] AS NVARCHAR(MAX))), '')";
        const cSS = "NULLIF(TRIM(CAST(r.[C] AS NVARCHAR(MAX))), '')";
        expect(resSS.Expression).toBe(
            `CASE WHEN ${aSS} IS NOT NULL OR ${bSS} IS NOT NULL OR ${cSS} IS NOT NULL THEN CAST(CONCAT('<', ${aSS}, CASE WHEN ${bSS} IS NOT NULL AND ${aSS} IS NOT NULL THEN N' · ' END, ${bSS}, CASE WHEN ${cSS} IS NOT NULL AND (${aSS} IS NOT NULL OR ${bSS} IS NOT NULL) THEN ' - ' END, ${cSS}, '>') AS NVARCHAR(450)) END`
        );

        const resPG = RecordNameTemplateSQLBuilder.BuildSQL(pg, resolved, 'r', new DefaultRecordNameJoinAllocator());
        const aPG = "NULLIF(TRIM(CAST(r.\"A\" AS TEXT)), '')";
        const bPG = "NULLIF(TRIM(CAST(r.\"B\" AS TEXT)), '')";
        const cPG = "NULLIF(TRIM(CAST(r.\"C\" AS TEXT)), '')";
        expect(resPG.Expression).toBe(
            `CASE WHEN ${aPG} IS NOT NULL OR ${bPG} IS NOT NULL OR ${cPG} IS NOT NULL THEN CAST(CONCAT('<', ${aPG}, CASE WHEN ${bPG} IS NOT NULL AND ${aPG} IS NOT NULL THEN ' · ' END, ${bPG}, CASE WHEN ${cPG} IS NOT NULL AND (${aPG} IS NOT NULL OR ${bPG} IS NOT NULL) THEN ' - ' END, ${cPG}, '>') AS VARCHAR(450)) END`
        );
    });

    it('inlines nested Via: Template targets over base tables and routes virtual column terminals to View', () => {
        const ENTITIES_ID = '10000000-0000-0000-0000-000000000001';
        const ACTIONS_ID = '10000000-0000-0000-0000-000000000002';
        const EA_ID = '10000000-0000-0000-0000-000000000003';
        const INV_TYPES_ID = '10000000-0000-0000-0000-000000000004';
        const EAI_ID = '10000000-0000-0000-0000-000000000005';

        const entities = makeEntity(ENTITIES_ID, 'MJ: Entities', [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }]);
        const actions = makeEntity(ACTIONS_ID, 'MJ: Actions', [
            { Name: 'ID' },
            { Name: 'Name', IsNameField: true },
            { Name: 'VirtualDesc', IsVirtual: true, IsComputed: false },
            { Name: 'ComputedCode', IsVirtual: true, IsComputed: true },
        ]);
        const entityActions = makeEntity(
            EA_ID,
            'MJ: Entity Actions',
            [
                { Name: 'ID' },
                { Name: 'EntityID', RelatedEntityID: ENTITIES_ID },
                { Name: 'ActionID', RelatedEntityID: ACTIONS_ID },
            ],
            '{EntityID} · {ActionID}'
        );
        const invTypes = makeEntity(INV_TYPES_ID, 'MJ: Entity Action Invocation Types', [
            { Name: 'ID' },
            { Name: 'Name', IsNameField: true },
        ]);
        const eai = makeEntity(
            EAI_ID,
            'MJ: Entity Action Invocations',
            [
                { Name: 'ID' },
                { Name: 'EntityActionID', RelatedEntityID: EA_ID },
                { Name: 'InvocationTypeID', RelatedEntityID: INV_TYPES_ID },
            ],
            '{EntityActionID} · {InvocationTypeID}'
        );

        const lookup = RecordNameTemplate.CreateLookup([entities, actions, entityActions, invTypes, eai]);
        const resolved = RecordNameTemplate.Resolve(eai, lookup);
        const res = RecordNameTemplateSQLBuilder.BuildSQL(ss, resolved, 'eai', new DefaultRecordNameJoinAllocator());

        expect(res.Joins.map((j) => `${j.FromAlias}.${j.FKField.Name}->${j.Target.Name}:${j.Relation}:${j.Alias}`)).toEqual([
            'eai.EntityActionID->MJ: Entity Actions:Table:h1',
            'h1.EntityID->MJ: Entities:Table:h2',
            'h1.ActionID->MJ: Actions:Table:h3',
            'eai.InvocationTypeID->MJ: Entity Action Invocation Types:Table:h4',
        ]);
        expect(res.Expression).toContain('h2.[Name]');
        expect(res.Expression).toContain('h3.[Name]');
        expect(res.Expression).toContain('h4.[Name]');

        // Virtual column terminal uses View; computed column uses Table
        const viewCheck = makeEntity(
            'vc-1',
            'ViewCheck',
            [{ Name: 'ID' }, { Name: 'ActionID', RelatedEntityID: ACTIONS_ID }],
            '{ActionID.VirtualDesc} · {ActionID.ComputedCode}'
        );
        const vcRes = RecordNameTemplateSQLBuilder.BuildSQL(
            pg,
            RecordNameTemplate.Resolve(viewCheck, RecordNameTemplate.CreateLookup([actions, viewCheck])),
            'v',
            new DefaultRecordNameJoinAllocator()
        );
        expect(vcRes.Joins.map((j) => `${j.Relation}:${j.Alias}`)).toEqual(['View:h1', 'Table:h2']);
    });

    it('deduplicates identical hops within the same template build', () => {
        const people = makeEntity('p-1', 'People', [
            { Name: 'ID' },
            { Name: 'FirstName' },
            { Name: 'LastName' },
        ]);
        const memberships = makeEntity(
            'm-1',
            'Memberships',
            [{ Name: 'ID' }, { Name: 'PersonID', RelatedEntityID: 'p-1' }],
            '{PersonID.FirstName} {PersonID.LastName}'
        );
        const lookup = RecordNameTemplate.CreateLookup([people, memberships]);
        const res = RecordNameTemplateSQLBuilder.BuildSQL(
            ss,
            RecordNameTemplate.Resolve(memberships, lookup),
            'm',
            new DefaultRecordNameJoinAllocator()
        );
        expect(res.Joins).toHaveLength(1);
        expect(res.Expression).toContain('h1.[FirstName]');
        expect(res.Expression).toContain('h1.[LastName]');
    });

    it('handles multi-field NameFields targets by joining their fields with spaces', () => {
        const people = makeEntity('p-2', 'People', [
            { Name: 'ID' },
            { Name: 'FirstName', IsNameField: true },
            { Name: 'LastName', IsNameField: true },
        ]);
        const memberships = makeEntity(
            'm-2',
            'Memberships',
            [{ Name: 'ID' }, { Name: 'PersonID', RelatedEntityID: 'p-2' }],
            '{PersonID}'
        );
        const lookup = RecordNameTemplate.CreateLookup([people, memberships]);
        const res = RecordNameTemplateSQLBuilder.BuildSQL(
            pg,
            RecordNameTemplate.Resolve(memberships, lookup),
            'm',
            new DefaultRecordNameJoinAllocator()
        );
        expect(res.Joins).toHaveLength(1);
        expect(res.Expression).toContain('h1."FirstName"');
        expect(res.Expression).toContain('h1."LastName"');
        expect(res.Expression).toContain("THEN ' ' END");
    });

    it('respects RecordNameSecurityContext: withheld parts emit NULL with no join, and hop filters produce FilteredView joins', () => {
        const apps = makeEntity('a-1', 'Apps', [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }]);
        const roles = makeEntity('r-1', 'Roles', [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }]);
        const appRoles = makeEntity(
            'ar-1',
            'AppRoles',
            [
                { Name: 'ID' },
                { Name: 'AppID', RelatedEntityID: 'a-1' },
                { Name: 'RoleID', RelatedEntityID: 'r-1' },
            ],
            '{AppID} · {RoleID}'
        );
        const lookup = RecordNameTemplate.CreateLookup([apps, roles, appRoles]);
        const resolved = RecordNameTemplate.Resolve(appRoles, lookup);

        const allocateCalls: string[] = [];
        const spyAllocator: RecordNameJoinAllocator = {
            Allocate: (fromAlias, fkField, target, relation) => {
                allocateCalls.push(`${fromAlias}.${fkField.Name}->${target.Name}:${relation}`);
                return `h${allocateCalls.length}`;
            },
        };

        const res = RecordNameTemplateSQLBuilder.BuildSQL(pg, resolved, 'r', spyAllocator, {
            IsPartWithheld: (part) => part.Part.Path === 'RoleID',
            GetTargetReadFilter: (target) => (target.Name === 'Apps' ? 'IsActive = true' : ''),
        });

        expect(allocateCalls).toEqual(['r.AppID->Apps:FilteredView']);
        expect(res.Joins).toHaveLength(1);
        const join: RecordNameJoin = res.Joins[0];
        expect(join.Relation).toBe('FilteredView');
        expect(join.FilterSQL).toBe('IsActive = true');
        expect(res.Expression).toBe(
            "CASE WHEN NULLIF(TRIM(CAST(h1.\"Name\" AS TEXT)), '') IS NOT NULL OR NULL IS NOT NULL THEN CAST(CONCAT(NULLIF(TRIM(CAST(h1.\"Name\" AS TEXT)), ''), CASE WHEN NULL IS NOT NULL AND NULLIF(TRIM(CAST(h1.\"Name\" AS TEXT)), '') IS NOT NULL THEN ' · ' END, NULL) AS VARCHAR(450)) END"
        );

        // When all parts are withheld, no joins are allocated and expression still returns SQL NULL
        const allWithheld = RecordNameTemplateSQLBuilder.BuildSQL(
            ss,
            resolved,
            'r',
            new DefaultRecordNameJoinAllocator(),
            { IsPartWithheld: () => true }
        );
        expect(allWithheld.Joins).toHaveLength(0);
        expect(allWithheld.Expression).toBe(
            "CASE WHEN NULL IS NOT NULL OR NULL IS NOT NULL THEN CAST(CONCAT(NULL, CASE WHEN NULL IS NOT NULL AND NULL IS NOT NULL THEN N' · ' END, NULL) AS NVARCHAR(450)) END"
        );
    });
});
