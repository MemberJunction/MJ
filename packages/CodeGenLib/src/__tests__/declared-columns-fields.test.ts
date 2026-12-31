/**
 * What declarations write to `EntityField` rows (design §3 `Field`, §4 records) and the order views
 * are written in (§4 "View order").
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { CanonicalJSON, MergeFieldConfiguration, PlanFieldChanges } from '../Database/declared-columns/field-settings';
import {
    ClearRecordSQL, PlanCombinedRecords, PlanEntityFieldSync, type EntityFieldPlan,
} from '../Database/declared-columns/field-sync';
import { SQLLiteral, UpdateFieldSQL } from '../Database/declared-columns/field-update-sql';
import { OrderViews, ViewCycleError, type ViewDependency } from '../Database/declared-columns/view-order';
import { fieldRow, record, recordWrite } from './fixtures/declared-columns';

const tsql = new SQLServerDialect();
const pg = new PostgreSQLDialect();

describe('PlanFieldChanges', () => {
    const changes = (declared: IDeclaredColumnField, extra = {}) => PlanFieldChanges(fieldRow('Label', extra), declared);

    it('writes a property and turns off its AutoUpdate flag', () => {
        expect(changes({ Description: 'd', IsNameField: true }).Sets).toEqual({
            Description: 'd', AutoUpdateDescription: false, IsNameField: true, AutoUpdateIsNameField: false,
        });
    });

    it('gives nothing when run again on its own result, as either database returns it', () => {
        const declared: IDeclaredColumnField = { Description: 'd', IsNameField: true };
        expect(changes(declared, { Description: 'd', AutoUpdateDescription: 0, IsNameField: 1, AutoUpdateIsNameField: false }).Sets).toEqual({});
    });

    it('leaves a flag the declaration sets itself', () => {
        expect(changes({ Description: 'd', AutoUpdateDescription: true }).Sets).toEqual({ Description: 'd' });
    });

    it('never writes ID or Configuration here, and skips undefined', () => {
        expect(changes({ ID: 'x', Configuration: { a: 1 }, Description: undefined }).Sets).toEqual({});
    });

    it.each(['EntityID', 'Name'])('reports %s, which would move the row to another column, and never writes it', property => {
        const result = changes({ [property]: 'x' } as IDeclaredColumnField);
        expect(result.Sets).toEqual({});
        expect(result.Mismatches).toEqual([`"${property}" cannot be set in "Field": it comes from the entity and the entry's own "Name".`]);
    });

    it('reports a property EntityField does not have', () => {
        const unknown = { Nope: 1 } as unknown as IDeclaredColumnField;
        expect(changes(unknown).Mismatches).toEqual(['"Nope" is not an EntityField property.']);
    });

    it.each(['Type', 'Length', 'Precision', 'Scale', 'AllowsNull', 'Sequence', 'IsVirtual', 'IsComputed', 'AllowUpdateAPI'])(
        'reports %s when the view disagrees and never writes it', property => {
            const result = PlanFieldChanges(fieldRow('Label', { [property]: 'real' }), { [property]: 'claimed' } as IDeclaredColumnField);
            expect(result.Sets).toEqual({});
            expect(result.Mismatches).toEqual([`"${property}" is declared as "claimed", but the view gives "real".`]);
        });

    it('accepts a describing property the view agrees with, ignoring type-name case and number form', () => {
        expect(changes({ Type: 'NVARCHAR', Length: 100, IsVirtual: true }, { Length: '100', IsVirtual: 1 }).Mismatches).toEqual([]);
    });

    it('a change of letter case in text is a change: the declaration wins over an edit', () => {
        expect(changes({ Description: 'The Name' }, { Description: 'the name', AutoUpdateDescription: false }).Sets).toEqual({ Description: 'The Name' });
    });

    it('compares UUIDs without case', () => {
        const id = 'ABCDEF00-0000-0000-0000-000000000001';
        expect(changes({ RelatedEntityID: id }, { RelatedEntityID: id.toLowerCase(), AutoUpdateRelatedEntityInfo: false }).Sets).toEqual({});
    });

    it('compares JSON values without regard to key order, and writes null', () => {
        const stored = { RelatedEntityJoinFields: '{"b":1,"a":[2]}', AutoUpdateRelatedEntityInfo: false };
        expect(changes({ RelatedEntityJoinFields: '{ "a": [2], "b": 1 }' } as IDeclaredColumnField, stored).Sets).toEqual({});
        expect(changes({ Description: null }, { Description: 'x', AutoUpdateDescription: false }).Sets).toEqual({ Description: null });
        expect(changes({ Description: null }, { AutoUpdateDescription: false }).Sets).toEqual({});
    });

    it('CanonicalJSON drops undefined and sorts keys', () => {
        expect(CanonicalJSON({ b: [1, null], a: undefined, c: 'x' })).toBe('{"b":[1,null],"c":"x"}');
        expect(CanonicalJSON(undefined)).toBe('null');
    });
});

describe('MergeFieldConfiguration', () => {
    const stored = JSON.stringify({ Hierarchy: { IsHierarchy: true }, Clone: { Policy: 'Reset' }, Unknown: 7 });
    const rec: IDeclaredColumnRecord = { Sources: [{ Entity: 'E', Field: 'F' }] };

    it('writing DeclaredColumn leaves Hierarchy, Clone and unknown keys unchanged, and so does removing it', () => {
        const written = MergeFieldConfiguration(stored, { DeclaredColumn: rec });
        expect(JSON.parse(written!)).toEqual({ ...JSON.parse(stored), DeclaredColumn: rec });
        expect(JSON.parse(MergeFieldConfiguration(written!, { DeclaredColumn: null })!)).toEqual(JSON.parse(stored));
    });

    it('is undefined when nothing changes, and null when nothing is left', () => {
        expect(MergeFieldConfiguration(null, {})).toBeUndefined();
        expect(MergeFieldConfiguration('  ', { DeclaredColumn: null })).toBeUndefined();
        expect(MergeFieldConfiguration(JSON.stringify({ DeclaredColumn: rec }), {})).toBeUndefined();
        expect(MergeFieldConfiguration(JSON.stringify({ DeclaredColumn: rec }), { DeclaredColumn: null })).toBeNull();
    });

    it('sets the declaration\'s other keys, which can never write the record', () => {
        const written = MergeFieldConfiguration(null, { Keys: { Clone: { Policy: 'Copy' }, DeclaredColumn: { Sources: [] } } });
        expect(JSON.parse(written!)).toEqual({ Clone: { Policy: 'Copy' } });
    });

    it.each(['{bad', '[]', '"x"'])('throws rather than overwrite %s', value => {
        expect(() => MergeFieldConfiguration(value, { DeclaredColumn: rec })).toThrow('not a JSON object');
    });
});

describe('field statements', () => {
    it('writes each kind of literal for each database', () => {
        expect([null, true, 3, "O'k", '→'].map(v => SQLLiteral(v, tsql))).toEqual(['NULL', '1', '3', "'O''k'", "N'→'"]);
        expect(SQLLiteral(false, pg)).toBe('false');
        expect(SQLLiteral(new Date('2026-01-02T03:04:05.000Z'), pg)).toContain('2026-01-02T03:04:05.000Z');
    });

    it('builds the UPDATE for each database', () => {
        const key = { EntityID: 'e1', Name: "It's" };
        expect(UpdateFieldSQL(key, { IsNameField: true }, '__mj', tsql)).toBe("UPDATE [__mj].[EntityField] SET [IsNameField] = 1 WHERE [EntityID] = 'e1' AND [Name] = 'It''s'");
        expect(UpdateFieldSQL(key, { IsNameField: true }, '__mj', pg)).toContain('"IsNameField" = true WHERE "EntityID" = \'e1\' AND "Name" = \'It\'\'s\'');
    });

    it('PostgreSQL changes Configuration in a DO block whose tag the values do not contain', () => {
        const Record: IDeclaredColumnRecord = { ...newRecord, Declaration: { Name: 'Label', Expressions: [{ Platform: 'postgresql', SQL: "'$mj_field$'" }] } };
        const sql = UpdateFieldSQL({ EntityID: 'e1', Name: 'Label' }, { IsNameField: true }, '__mj', pg, { Record: { Kind: 'replace', Record } });
        expect(sql.startsWith('DO $mj_field_$\n')).toBe(true);
        expect(sql.endsWith('END $mj_field_$')).toBe(true);
        expect(sql).toContain('SET "IsNameField" = true, "Configuration" = v_text WHERE');
        expect(sql).not.toMatch(/IS JSON|pg_input_is_valid/);
    });
});

function plan(extra: Partial<EntityFieldPlan> = {}): EntityFieldPlan {
    return { EntityName: 'Cats', Settings: new Map(), NamesDecided: new Set(), Records: new Map(), Columns: [], ...extra };
}

const newRecord: IDeclaredColumnRecord = { Declaration: { Name: 'Label', Expressions: [{ Platform: 'sqlserver', SQL: 'Name' }] }, Sources: [{ Entity: 'Cats', Field: 'Name' }] };

describe('PlanEntityFieldSync', () => {
    const sync = (rows: Parameters<typeof PlanEntityFieldSync>[0], p: EntityFieldPlan) => PlanEntityFieldSync(rows, p, '__mj', tsql);

    it('applies settings and the record, and a second run writes nothing', () => {
        const p = plan({ Columns: ['Label'], Settings: new Map([['label', { Description: 'd' }]]), Records: new Map([['label', newRecord]]) });
        const first = sync([fieldRow('Label')], p);
        expect(first.Failures).toEqual([]);
        expect(first.Statements).toHaveLength(1);
        expect(first.Statements[0]).toContain('[AutoUpdateDescription] = 0');
        expect(recordWrite(first.Statements[0])).toEqual({ Field: 'Label', Kind: 'replace', Record: newRecord });
        const done = fieldRow('Label', { Description: 'd', AutoUpdateDescription: false, Configuration: JSON.stringify({ DeclaredColumn: newRecord }) });
        expect(sync([done], p)).toEqual({ Statements: [], Failures: [] });
    });

    it('writes the record of a field this run created even when it is right here, for a database that had the field', () => {
        const row = fieldRow('Label', { Configuration: JSON.stringify({ DeclaredColumn: newRecord }) });
        const p = plan({ Columns: ['Label'], Records: new Map([['label', newRecord]]), Created: new Set(['label']) });
        expect(sync([row], p).Statements.map(recordWrite)).toEqual([{ Field: 'Label', Kind: 'replace', Record: newRecord }]);
        expect(sync([row], { ...p, Unfinished: new Set(['label']) }).Statements).toEqual([]);
    });

    it('fails when a declared column has no field', () => {
        expect(sync([], plan({ Columns: ['Label'] })).Failures[0]).toContain('Cats.Label: the declared column has no field');
    });

    it('fails when the view disagrees with a Field value', () => {
        const result = sync([fieldRow('Label')], plan({ Settings: new Map([['label', { Type: 'int' }]]) }));
        expect(result.Failures).toEqual(['Cats.Label: "Type" is declared as "int", but the view gives "nvarchar".']);
    });

    it('takes the name field away from a field CodeGen only guessed', () => {
        const rows = [fieldRow('Label'), fieldRow('Title', { IsNameField: true })];
        const result = sync(rows, plan({ Settings: new Map([['label', { IsNameField: true }]]) }));
        expect(result.Statements).toHaveLength(2);
        // The statement is a migration too, and in another database a person may have chosen that name.
        expect(result.Statements[1]).toMatch(/\[IsNameField\] = 0 WHERE \[EntityID\] = 'e' AND \[Name\] = 'Title' AND \[AutoUpdateIsNameField\] = 1$/);
    });

    it('claims the name only where no other field was pinned by hand, as a database that gets the statement may have one', () => {
        const p = plan({ Columns: ['Old', 'Label'], NamesDecided: new Set(['old', 'label']), Settings: new Map([['label', { IsNameField: true }]]) });
        const [statement] = sync([fieldRow('Label')], p).Statements;
        expect(statement).toContain("[IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [__mj].[EntityField] pinned WHERE pinned.[EntityID] = 'e' AND pinned.[IsNameField] = 1 " +
            "AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('label', 'old')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0");
    });

    it('leaves the name to a field pinned by hand, logs the same claim, and then writes nothing', () => {
        const p = plan({ Columns: ['Label'], NamesDecided: new Set(['label']), Settings: new Map([['label', { IsNameField: true }]]) });
        const byHand = fieldRow('Title', { IsNameField: 1, AutoUpdateIsNameField: 0 });
        const first = sync([fieldRow('Label'), byHand], p).Statements;
        expect(first).toEqual([expect.stringContaining('[IsNameField] = CASE WHEN EXISTS')]);
        expect(sync([fieldRow('Label', { IsNameField: 0, AutoUpdateIsNameField: 0 }), byHand], p).Statements).toEqual([]);
        // Two pinned names, as an earlier version of the migration left them, become one.
        expect(sync([fieldRow('Label', { IsNameField: 1, AutoUpdateIsNameField: 0 }), byHand], p).Statements).toEqual(
            [expect.stringMatching(/^UPDATE \[__mj\]\.\[EntityField\] SET \[IsNameField\] = CASE WHEN EXISTS .*\[Name\] = 'Label'$/)]);
    });

    it('moves the name from one declared column to another, leaving one name field', () => {
        const rows = [fieldRow('Old', { IsNameField: true, AutoUpdateIsNameField: false }), fieldRow('Label')];
        const result = sync(rows, plan({ Columns: ['Old', 'Label'], NamesDecided: new Set(['old', 'label']), Settings: new Map([['label', { IsNameField: true }]]) }));
        expect(result.Statements[0]).toContain("[IsNameField] = 0 WHERE [EntityID] = 'e' AND [Name] = 'Old'");
    });

    it('removes a record nothing plans any more', () => {
        const result = sync([fieldRow('Agent', { Configuration: record([['Agents', 'Label']]) })], plan());
        expect(recordWrite(result.Statements[0])).toEqual({ Field: 'Agent', Kind: 'clear' });
    });

    it('leaves the record of a removed declared column, and of a column whose change is not finished', () => {
        const old = record([['Cats', 'Secret']], { Declaration: newRecord.Declaration });
        expect(sync([fieldRow('Gone', { Configuration: old })], plan()).Statements).toEqual([]);
        const half = plan({ Settings: new Map([['label', { Description: 'd' }]]), Records: new Map([['label', newRecord]]), Unfinished: new Set(['label']) });
        const [statement] = sync([fieldRow('Label', { Configuration: old })], half).Statements;
        expect(statement).toContain('[Description]');
        expect(statement).not.toContain('[Configuration]');
    });

    it('merges the declaration\'s other Configuration keys and reports an unreadable stored value', () => {
        const p = plan({ Settings: new Map([['a', { Configuration: { Clone: { Policy: 'Copy' } } }], ['b', { Configuration: { Clone: { Policy: 'Copy' } } }]]) });
        const result = sync([fieldRow('A'), fieldRow('B', { Configuration: '{bad' })], p);
        expect(result.Statements).toHaveLength(1);
        expect(result.Failures).toEqual(['Cats.B: the stored Configuration is not a JSON object: {bad']);
    });
});

describe('PlanCombinedRecords (saved before a view is rewritten)', () => {
    const run = (rows: Parameters<typeof PlanCombinedRecords>[0]) => PlanCombinedRecords(rows, plan({ Records: new Map([['label', newRecord]]) }), '__mj', tsql);

    it('keeps the declaration stored in the database it runs on, and adds the new sources', () => {
        const old: Partial<IDeclaredColumnRecord> = { Declaration: { Name: 'Label', Expressions: [{ Platform: 'sqlserver', SQL: 'Secret' }] } };
        const [statement] = run([fieldRow('Label', { Configuration: record([['Cats', 'Secret']], old) })]);
        expect(recordWrite(statement)).toEqual({ Field: 'Label', Kind: 'combine stored', Record: newRecord });
    });

    it('is logged when only the declaration changed, because another database can lack the sources', () => {
        const old: Partial<IDeclaredColumnRecord> = { Declaration: { Name: 'Label', Expressions: [{ Platform: 'sqlserver', SQL: 'LOWER(Name)' }] } };
        expect(run([fieldRow('Label', { Configuration: record([['Cats', 'Name']], old) })])).toHaveLength(1);
    });

    it('gives a field with no record one before its view changes', () => {
        expect(run([fieldRow('Label')]).map(recordWrite)).toEqual([{ Field: 'Label', Kind: 'combine stored', Record: newRecord }]);
    });

    it('writes nothing for an unchanged record or an unplanned field', () => {
        expect(run([fieldRow('Label', { Configuration: JSON.stringify({ DeclaredColumn: newRecord }) }), fieldRow('Other')])).toEqual([]);
    });

    it('stops rather than overwrite an unreadable Configuration', () => {
        expect(() => run([fieldRow('Label', { Configuration: '{bad' })])).toThrow('not a JSON object');
    });
});

describe('ClearRecordSQL', () => {
    it('takes only the record away, and writes nothing when there is none', () => {
        const row = fieldRow('Label', { Configuration: JSON.stringify({ Clone: {}, DeclaredColumn: newRecord }) });
        expect(recordWrite(ClearRecordSQL(row, '__mj', tsql)!)).toEqual({ Field: 'Label', Kind: 'clear' });
        expect(ClearRecordSQL(fieldRow('Label'), '__mj', tsql)).toBeNull();
    });
});

describe('OrderViews', () => {
    const dep = (From: string, To: string, Declared = false): ViewDependency => ({ From, To, Declared });
    const order = (keys: string[], deps: ViewDependency[]) => OrderViews(keys, deps, k => k.toUpperCase());

    it('puts every view after the views it joins, through chains of any length', () => {
        expect(order(['a', 'b', 'c', 'd'], [dep('a', 'b'), dep('b', 'c'), dep('c', 'd', true)])).toEqual(['d', 'c', 'b', 'a']);
    });

    it('keeps the given order where no join forces another, ignoring self and unknown joins', () => {
        expect(order(['a', 'b'], [dep('a', 'a', true), dep('a', 'z'), dep('z', 'b')])).toEqual(['a', 'b']);
    });

    it('keeps a loop with no declared column in the given order', () => {
        expect(order(['b', 'a', 'c'], [dep('a', 'b'), dep('b', 'a'), dep('c', 'a', true)])).toEqual(['b', 'a', 'c']);
    });

    it('stops on two views that need each other through a declared column, naming all', () => {
        const run = () => order(['b', 'a', 'c'], [dep('a', 'b', true), dep('b', 'c'), dep('c', 'a')]);
        expect(run).toThrow(ViewCycleError);
        expect(run).toThrow('A, B, C');
    });
});

describe('IDeclaredColumnField matches the generated MJEntityFieldEntity (design §3)', () => {
    const read = (relative: string) => fs.readFileSync(path.resolve(__dirname, '../../..', relative), 'utf8');
    const generated = read('MJCoreEntities/src/generated/entities/__mj.ts');
    const start = generated.indexOf('export class MJEntityFieldEntity ');
    const entityClass = generated.slice(start, generated.indexOf('\nexport class ', start + 10));
    const accessors = (kind: 'get' | 'set') => [...entityClass.matchAll(new RegExp(`^    ${kind} (\\w+)\\(`, 'gm'))].map(m => m[1]);
    const body = /export interface IDeclaredColumnField \{([\s\S]*?)\n}/.exec(read('MJCore/src/generic/JSONType-interfaces/IEntityConfiguration.ts'))![1];
    const declarable = [...body.matchAll(/^    (\w+)\??:/gm)].map(m => m[1]);

    it('names only EntityField properties', () => {
        expect(declarable.length).toBeGreaterThan(50);
        expect(declarable.filter(p => !accessors('get').includes(p))).toEqual([]);
    });

    it('includes every property that can be set on the entity', () => {
        // The *Object accessors are typed views of a column that is listed.
        const columns = accessors('set').filter(p => !p.endsWith('Object') && p !== 'EntityID' && p !== 'Name');
        expect(columns.filter(p => !declarable.includes(p))).toEqual([]);
    });
});
