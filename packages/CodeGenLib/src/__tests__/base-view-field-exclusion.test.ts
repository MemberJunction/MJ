/**
 * KEEPING A COLUMN OUT OF A BASE VIEW, and the interlock that makes it safe.
 *
 * A base view is what every read goes through, and both providers emit `SELECT alias.*` — so a
 * column no component reads is still fetched and held on every `RunView`, every `Load`, every grid.
 * Measured on one integration mirror: a single JSON bookkeeping column was 52-70% of the table's
 * stored bytes (96 MB of one table's 137 MB) and nothing read it.
 *
 * There is no column list to filter, so excluding a column means ENUMERATING columns. Three
 * properties make that shippable rather than a system-wide rewrite, and all three are pinned here:
 *
 *  1. `alias.*` UNLESS something is actually excluded. With the default (empty) config, every base
 *     view in every tenant is byte-identical to before — this is the golden-master guard.
 *  2. Exclusions are DISABLED until something explicitly permits them. The permission depends on a
 *     database fact (see 3), and the default must be the safe one.
 *  3. The interlock. CodeGen's own field prune asks "is this column in the base VIEW?" — the catalog
 *     view resolves columns view-first on both dialects — so an excluded column's `EntityField` row
 *     looks orphaned and gets DELETED on the next run. Verified against live PostgreSQL 16: the row
 *     is deleted without the protected list and survives with it. So the exclusion is only honoured
 *     where the prune can be told to leave that metadata alone.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('mssql', () => ({}));

import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import {
    ExcludedBaseViewFieldNames,
    SetBaseViewExclusionsPermitted,
    ResetBaseViewExclusionsPermitted,
    BaseViewExclusionsPermitted,
} from '../Database/codeGenDatabaseProvider';
import type { BaseViewGenerationContext } from '../Database/codeGenDatabaseProvider';
import { BuildHealSchemaRoutineParams } from '../Database/heal-schema-params';
import { configInfo } from '../Config/config';
import { EntityInfo } from '@memberjunction/core';

function field(name: string, sequence: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ID: `f-${name}`, Name: name, Type: 'nvarchar', Length: 100, Sequence: sequence,
        IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AutoIncrement: false,
        RelatedEntityID: null, ...extra,
    };
}

const SNAPSHOT = '__mj_integration_LastSyncedSnapshot';

function invoices(): EntityInfo {
    return new EntityInfo({
        ID: 'e-1', Name: 'Invoices', SchemaName: 'app', BaseTable: 'Invoice',
        BaseTableCodeName: 'Invoice', BaseView: 'vwInvoices', VirtualEntity: false,
        EntityFields: [
            field('ID', 1, { IsPrimaryKey: true, Type: 'uniqueidentifier' }),
            field('Number', 2),
            field('Total', 3),
            field(SNAPSHOT, 4),
            field('CustomerName', 5, { IsVirtual: true }),
        ],
    });
}

const emptyContext = (entity: EntityInfo): BaseViewGenerationContext => ({
    entity, relatedFieldsSelect: '', relatedFieldsJoins: '',
    parentFieldsSelect: '', parentJoins: '', rootFieldsSelect: '', rootJoins: '',
});

// configInfo is a module singleton; restore what we change.
let savedExclusions: string[];
beforeEach(() => {
    savedExclusions = configInfo.baseViewExcludedFields ?? [];
    ResetBaseViewExclusionsPermitted();
});
afterEach(() => {
    configInfo.baseViewExcludedFields = savedExclusions;
    ResetBaseViewExclusionsPermitted();
});

describe('ExcludedBaseViewFieldNames — matching, and the default-off switch', () => {
    it('is EMPTY until something permits exclusions, however the config is set', () => {
        expect(BaseViewExclusionsPermitted()).toBe(false);
        expect(ExcludedBaseViewFieldNames('Invoices', [SNAPSHOT]).size).toBe(0);
    });

    it('matches a bare field name against every entity, case-insensitively', () => {
        SetBaseViewExclusionsPermitted(true);
        expect([...ExcludedBaseViewFieldNames('Invoices', ['  __MJ_Integration_LastSyncedSnapshot '])])
            .toEqual([SNAPSHOT.toLowerCase()]);
        expect(ExcludedBaseViewFieldNames('Orders', [SNAPSHOT]).size).toBe(1);
    });

    it('scopes an EntityName.FieldName entry to that entity only', () => {
        SetBaseViewExclusionsPermitted(true);
        expect(ExcludedBaseViewFieldNames('Invoices', [`Invoices.${SNAPSHOT}`]).size).toBe(1);
        expect(ExcludedBaseViewFieldNames('Orders', [`Invoices.${SNAPSHOT}`]).size).toBe(0);
    });

    it('handles an MJ entity name containing a colon and a space', () => {
        SetBaseViewExclusionsPermitted(true);
        expect(ExcludedBaseViewFieldNames('MJ: Entities', ['MJ: Entities.Description']).size).toBe(1);
        expect(ExcludedBaseViewFieldNames('MJ: Entity Fields', ['MJ: Entities.Description']).size).toBe(0);
    });

    it('ignores blank entries and a trailing dot', () => {
        SetBaseViewExclusionsPermitted(true);
        expect(ExcludedBaseViewFieldNames('Invoices', ['', '   ']).size).toBe(0);
        // "Invoices." names no field; treated as a bare (unmatchable) name, not a wildcard.
        expect(ExcludedBaseViewFieldNames('Invoices', ['Invoices.']).has('')).toBe(false);
    });
});

describe('base view emission — the star survives unless something is excluded', () => {
    it('SQL Server emits alias.* with exclusions off', () => {
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const sql = new SQLServerCodeGenProvider().generateBaseView(emptyContext(invoices()));
        expect(sql).toContain('    i.*');
        expect(sql).not.toContain('[Number]');
    });

    it('SQL Server emits alias.* when exclusions are ON but nothing matches this entity', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = ['Orders.SomethingElse'];
        expect(new SQLServerCodeGenProvider().generateBaseView(emptyContext(invoices()))).toContain('    i.*');
    });

    it('SQL Server enumerates base-table columns, minus the excluded one, in Sequence order', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const sql = new SQLServerCodeGenProvider().generateBaseView(emptyContext(invoices()));
        expect(sql).not.toContain('i.*');
        expect(sql).not.toContain(SNAPSHOT);
        expect(sql).toContain('i.[ID],\n    i.[Number],\n    i.[Total]');
        // Virtual fields are the view's own joined columns; the caller appends them, so the
        // base-table list must not project them a second time.
        expect(sql).not.toContain('[CustomerName]');
    });

    it('PostgreSQL enumerates the same set with PG quoting', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const sql = new PostgreSQLCodeGenProvider().generateBaseView(emptyContext(invoices()));
        expect(sql).not.toContain(SNAPSHOT);
        expect(sql).toContain('i."ID"');
        expect(sql).toContain('i."Number"');
    });

    it('keeps a computed column of the table, and leaves out one an IS-A parent has', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const computed = { IsVirtual: true, IsComputed: true };
        const spec = (id: string, name: string, extra: Record<string, unknown>, fields: Record<string, unknown>[]) => new EntityInfo({
            ID: id, Name: name, SchemaName: 'app', BaseTable: name, BaseTableCodeName: name, BaseView: `vw${name}`, EntityFields: [field('ID', 1, { IsPrimaryKey: true }), ...fields], ...extra,
        });
        const parent = spec('p-1', 'Papers', {}, [field('Slug', 2, computed)]);
        const child = spec('c-1', 'Bills', {}, [field(SNAPSHOT, 2), field('Upper', 3, computed), field('Slug', 4, computed)]);
        vi.spyOn(child, 'ParentChain', 'get').mockReturnValue([parent]);
        const sql = new SQLServerCodeGenProvider().generateBaseView(emptyContext(child));
        expect(sql).toContain('[Upper]');
        expect(sql).not.toContain('[Slug]');
        expect(sql).not.toContain(SNAPSHOT);
    });

    it.each([
        ['SQL Server', () => new SQLServerCodeGenProvider(), (n: string) => `[${n}]`],
        ['PostgreSQL', () => new PostgreSQLCodeGenProvider(), (n: string) => `"${n}"`],
    ])('%s: adds a column the metadata does not have yet, and never one that is withheld or excluded', (_name, make, q) => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const sql = make().generateBaseView({
            ...emptyContext(invoices()),
            WithheldTableColumns: new Set(['total', 'label']),
            extraBaseTableColumns: ['Region', 'Label', SNAPSHOT],
        });
        expect(sql).toContain(`i.${q('Region')}`);
        expect(sql).toContain(`i.${q('Number')}`);
        for (const name of ['Total', 'Label', SNAPSHOT]) expect(sql).not.toContain(q(name));
    });

    it('withholds a column and adds a new one with no configured exclusion', () => {
        const sql = new SQLServerCodeGenProvider().generateBaseView({
            ...emptyContext(invoices()), WithheldTableColumns: new Set(['total']), extraBaseTableColumns: ['Region'],
        });
        expect(sql).not.toContain('i.*');
        expect(sql).toContain('i.[Region]');
        expect(sql).not.toContain('[Total]');
    });

    it('adds a new column of an IS-A child without naming its parent\'s computed one', () => {
        const computed = { IsVirtual: true, IsComputed: true };
        const child = invoices();
        const parent = new EntityInfo({
            ID: 'p-1', Name: 'Papers', SchemaName: 'app', BaseTable: 'Paper', BaseView: 'vwPapers',
            EntityFields: [field('ID', 1, { IsPrimaryKey: true }), field('Slug', 2, computed)],
        });
        const withCopy = new EntityInfo({
            ID: child.ID, Name: child.Name, SchemaName: 'app', BaseTable: 'Invoice', BaseTableCodeName: 'Invoice', BaseView: 'vwInvoices',
            EntityFields: [field('ID', 1, { IsPrimaryKey: true }), field('Total', 2), field('Slug', 3, computed)],
        });
        vi.spyOn(withCopy, 'ParentChain', 'get').mockReturnValue([parent]);
        const sql = new SQLServerCodeGenProvider().generateBaseView({
            ...emptyContext(withCopy), WithheldTableColumns: new Set(['total']), extraBaseTableColumns: ['Region'],
        });
        expect(sql).toContain('i.[Region]');
        expect(sql).not.toContain('[Slug]');
        expect(sql).not.toContain('[Total]');
    });

    it('falls back to alias.* rather than emitting a zero-column view', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = ['ID', 'Number', 'Total', SNAPSHOT];
        expect(new SQLServerCodeGenProvider().generateBaseView(emptyContext(invoices()))).toContain('    i.*');
    });

    it('M11: retains stored computed columns (IsVirtual=true, IsComputed=true) in explicit base-table projection when another field is excluded', () => {
        SetBaseViewExclusionsPermitted(true);
        configInfo.baseViewExcludedFields = [SNAPSHOT];
        const entityWithComputed = new EntityInfo({
            ID: 'e-comp', Name: 'Invoices', SchemaName: 'app', BaseTable: 'Invoice',
            BaseTableCodeName: 'Invoice', BaseView: 'vwInvoices', VirtualEntity: false,
            EntityFields: [
                field('ID', 1, { IsPrimaryKey: true, Type: 'uniqueidentifier' }),
                field('Number', 2),
                field('TotalWithTax', 3, { IsVirtual: true, IsComputed: true }),
                field(SNAPSHOT, 4),
                field('CustomerName', 5, { IsVirtual: true, IsComputed: false }),
            ],
        });

        const pgSQL = new PostgreSQLCodeGenProvider().generateBaseView(emptyContext(entityWithComputed));
        expect(pgSQL).not.toContain('i.*');
        expect(pgSQL).not.toContain(SNAPSHOT);
        expect(pgSQL).toContain('i."TotalWithTax"');
        expect(pgSQL).not.toContain('i."CustomerName"');

        const ssSQL = new SQLServerCodeGenProvider().generateBaseView(emptyContext(entityWithComputed));
        expect(ssSQL).not.toContain('i.*');
        expect(ssSQL).not.toContain(SNAPSHOT);
        expect(ssSQL).toContain('i.[TotalWithTax]');
        expect(ssSQL).not.toContain('i.[CustomerName]');
    });
});

describe('the prune interlock — protected field names reach the routine call', () => {
    it('omits ProtectedFieldNames entirely when none are protected (EXEC shape unchanged)', () => {
        const p = BuildHealSchemaRoutineParams({ authoredExclude: ['sys', 'staging'] });
        expect(p.Names).toEqual(['ExcludedSchemaNames']);
    });

    it('appends ProtectedFieldNames last, after the existing parameters', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys'], entityIDs: ['id-1'], includeSchemas: ['app'],
            protectedFieldNames: [SNAPSHOT],
        });
        expect(p.Names).toEqual(['ExcludedSchemaNames', 'EntityIDs', 'IncludedSchemaNames', 'ProtectedFieldNames']);
        expect(p.Values[3]).toBe(`'${SNAPSHOT}'`);
    });

    it('renders as a named parameter both dialects accept', () => {
        const p = BuildHealSchemaRoutineParams({ authoredExclude: ['sys'], protectedFieldNames: [SNAPSHOT] });
        expect(new SQLServerCodeGenProvider().callRoutineSQL('__mj', 'spDeleteUnneededEntityFields', p.Values, p.Names))
            .toContain(`@ProtectedFieldNames='${SNAPSHOT}'`);
        expect(new PostgreSQLCodeGenProvider().callRoutineSQL('__mj', 'spDeleteUnneededEntityFields', p.Values, p.Names))
            .toContain(`p_ProtectedFieldNames => '${SNAPSHOT}'`);
    });

    it('drops blanks and escapes a quote rather than breaking the literal', () => {
        const p = BuildHealSchemaRoutineParams({ authoredExclude: ['sys'], protectedFieldNames: ['  ', "Od'd"] });
        expect(p.Values[1]).toBe("'Od''d'");
    });
});
