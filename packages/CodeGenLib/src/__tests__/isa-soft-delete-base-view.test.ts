/**
 * Unit tests for #6805 PR 1 (#3607 Gap 3): IS-A child base views must hide rows
 * whose ancestor in `ParentChain` is soft-deleted, on both SQL Server and PostgreSQL.
 *
 * Covers plan scenarios:
 * - P1: Soft-delete an IS-A parent (1-level and multi-level chains, Hard or Soft child) ->
 *       child base view filters `__mj_isa_p<N>.[__mj_DeletedAt] IS NULL` / `__mj_isa_p<N>."__mj_DeletedAt" IS NULL`.
 * - P4 (regression): Non-IS-A entities (Hard or Soft) and Hard-parent IS-A chains emit the
 *       exact same WHERE clause as `next`.
 */
import { describe, it, expect, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import type { BaseViewGenerationContext } from '../Database/codeGenDatabaseProvider';

vi.mock('mssql', () => ({}));
vi.mock('../Config/config', () => ({
    configInfo: {},
    currentWorkingDirectory: '/tmp',
    GetSettingValue: vi.fn(),
    get getSettingValue() { return this.GetSettingValue; },
    MjCoreSchema: () => '__mj',
    get mj_core_schema() { return this.MjCoreSchema; },
    DbPlatform: () => 'sqlserver',
    get dbPlatform() { return this.DbPlatform; },
    OutputDir: '/tmp',
    get outputDir() { return this.OutputDir; },
}));
vi.mock('../Misc/status_logging', () => ({
    logError: vi.fn(),
    LogMessage: vi.fn(),
    get logMessage() { return this.LogMessage; },
    logStatus: vi.fn(),
    StartSpinner: vi.fn(),
    SucceedSpinner: vi.fn(),
    FailSpinner: vi.fn(),
}));
vi.mock('../Misc/sql_logging', () => ({
    SQLLogging: { LogSQLAndExecute: vi.fn(async () => undefined) },
}));

import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';

interface MockEntitySpec {
    name: string;
    schema?: string;
    baseTable: string;
    baseView: string;
    deleteType: 'Hard' | 'Soft';
    parentChain?: MockEntitySpec[];
}

function makeEntity(spec: MockEntitySpec): EntityInfo {
    const parentChain = (spec.parentChain ?? []).map(p => makeEntity(p));
    const isChild = parentChain.length > 0;
    const hasSoftDeleteInHierarchy =
        spec.deleteType === 'Soft' || (isChild && parentChain.some(p => p.DeleteType === 'Soft'));
    return {
        Name: spec.name,
        SchemaName: spec.schema ?? 'crm',
        BaseTable: spec.baseTable,
        BaseTableCodeName: spec.baseTable,
        BaseView: spec.baseView,
        GeneratedViewName: spec.baseView,
        ISAChildIncludeDeletedViewName: `${spec.baseView}_IncludeDeleted`,
        HasSoftDeleteInHierarchy: hasSoftDeleteInHierarchy,
        DeleteType: spec.deleteType,
        IsChildType: isChild,
        ParentChain: parentChain,
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [{ Name: 'ID', IsVirtual: false }],
        Permissions: [{ RoleSQLName: 'cdp_UI', CanRead: true }],
    } as unknown as EntityInfo;
}

function makeContext(entity: EntityInfo, dialect: 'sqlserver' | 'postgresql'): BaseViewGenerationContext {
    const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
    const parentJoins = entity.ParentChain.map((parent, idx) => {
        const parentAlias = `__mj_isa_p${idx + 1}`;
        const srcAlias = idx === 0 ? alias : `__mj_isa_p${idx}`;
        return dialect === 'sqlserver'
            ? `INNER JOIN\n    [${parent.SchemaName}].[${parent.BaseTable}] AS ${parentAlias}\n  ON\n    [${srcAlias}].[ID] = ${parentAlias}.[ID]`
            : `INNER JOIN\n    "${parent.SchemaName}"."${parent.BaseTable}" AS ${parentAlias}\n  ON\n    "${srcAlias}"."ID" = ${parentAlias}."ID"`;
    }).join('\n');

    return {
        entity,
        relatedFieldsSelect: '',
        relatedFieldsJoins: '',
        parentFieldsSelect: '',
        parentJoins,
        rootFieldsSelect: '',
        rootJoins: '',
    };
}

describe('IS-A ancestor soft-delete filter in base views (#6805 PR 1 / #3607 Gap 3)', () => {
    const ss = new SQLServerCodeGenProvider();
    const pg = new PostgreSQLCodeGenProvider();

    describe('P1: IS-A child hides rows whose ancestor is soft-deleted', () => {
        it('Hard child under Soft parent filters __mj_isa_p1.__mj_DeletedAt IS NULL (SQL Server & PostgreSQL)', () => {
            const child = makeEntity({
                name: 'Sales Contacts',
                baseTable: 'SalesContact',
                baseView: 'vwSalesContacts',
                deleteType: 'Hard',
                parentChain: [
                    { name: 'People', baseTable: 'Person', baseView: 'vwPeople', deleteType: 'Soft' },
                ],
            });

            const ssSQL = ss.generateBaseView(makeContext(child, 'sqlserver'));
            expect(ssSQL).toContain('WHERE\n    __mj_isa_p1.[__mj_DeletedAt] IS NULL\n');
            expect(ssSQL).not.toContain('s.[__mj_DeletedAt]');

            const pgSQL = pg.generateBaseView(makeContext(child, 'postgresql'));
            expect(pgSQL).toContain('WHERE\n    __mj_isa_p1."__mj_DeletedAt" IS NULL\n');
            expect(pgSQL).not.toContain('s."__mj_DeletedAt"');
        });

        it('Soft child under Soft parent filters both own and ancestor __mj_DeletedAt IS NULL (SQL Server & PostgreSQL)', () => {
            const child = makeEntity({
                name: 'Sales Contacts',
                baseTable: 'SalesContact',
                baseView: 'vwSalesContacts',
                deleteType: 'Soft',
                parentChain: [
                    { name: 'People', baseTable: 'Person', baseView: 'vwPeople', deleteType: 'Soft' },
                ],
            });

            const ssSQL = ss.generateBaseView(makeContext(child, 'sqlserver'));
            expect(ssSQL).toContain(
                'WHERE\n    s.[__mj_DeletedAt] IS NULL\n    AND __mj_isa_p1.[__mj_DeletedAt] IS NULL\n'
            );

            const pgSQL = pg.generateBaseView(makeContext(child, 'postgresql'));
            expect(pgSQL).toContain(
                'WHERE\n    s."__mj_DeletedAt" IS NULL\n    AND __mj_isa_p1."__mj_DeletedAt" IS NULL\n'
            );
        });

        it('3-level IS-A chain filters every Soft ancestor (e.g. Hard grandchild -> Hard child -> Soft root)', () => {
            const grandchild = makeEntity({
                name: 'Webinars',
                baseTable: 'Webinar',
                baseView: 'vwWebinars',
                deleteType: 'Hard',
                parentChain: [
                    { name: 'Meetings', baseTable: 'Meeting', baseView: 'vwMeetings', deleteType: 'Hard' },
                    { name: 'Products', baseTable: 'Product', baseView: 'vwProducts', deleteType: 'Soft' },
                ],
            });

            const ssSQL = ss.generateBaseView(makeContext(grandchild, 'sqlserver'));
            expect(ssSQL).toContain('WHERE\n    __mj_isa_p2.[__mj_DeletedAt] IS NULL\n');
            expect(ssSQL).not.toContain('__mj_isa_p1.[__mj_DeletedAt]');

            const pgSQL = pg.generateBaseView(makeContext(grandchild, 'postgresql'));
            expect(pgSQL).toContain('WHERE\n    __mj_isa_p2."__mj_DeletedAt" IS NULL\n');
            expect(pgSQL).not.toContain('__mj_isa_p1."__mj_DeletedAt"');
        });

        it('emits PK-only <BaseView>_IncludeDeleted view + SELECT grants for soft-delete IS-A children, and DROP VIEW for hard-only children', () => {
            const softChild = makeEntity({
                name: 'Sales Contacts',
                baseTable: 'SalesContact',
                baseView: 'vwSalesContacts',
                deleteType: 'Soft',
                parentChain: [
                    { name: 'People', baseTable: 'Person', baseView: 'vwPeople', deleteType: 'Hard' },
                ],
            });

            const ssSQL = ss.generateBaseView(makeContext(softChild, 'sqlserver'));
            expect(ssSQL).toContain('CREATE VIEW [crm].[vwSalesContacts_IncludeDeleted]');
            expect(ss.generateViewPermissions(softChild)).toContain('GRANT SELECT ON [crm].[vwSalesContacts_IncludeDeleted] TO [cdp_UI]');

            const pgSQL = pg.generateBaseView(makeContext(softChild, 'postgresql'));
            expect(pgSQL).toContain('CREATE OR REPLACE VIEW "crm"."vwSalesContacts_IncludeDeleted"');
            expect(pg.generateViewPermissions(softChild)).toContain('GRANT SELECT ON "crm"."vwSalesContacts_IncludeDeleted" TO "cdp_UI"');

            const hardChild = makeEntity({
                name: 'Meetings',
                baseTable: 'Meeting',
                baseView: 'vwMeetings',
                deleteType: 'Hard',
                parentChain: [
                    { name: 'Products', baseTable: 'Product', baseView: 'vwProducts', deleteType: 'Hard' },
                ],
            });
            expect(ss.generateBaseView(makeContext(hardChild, 'sqlserver'))).toContain('DROP VIEW [crm].[vwMeetings_IncludeDeleted]');
            expect(pg.generateBaseView(makeContext(hardChild, 'postgresql'))).toContain('DROP VIEW IF EXISTS "crm"."vwMeetings_IncludeDeleted"');
        });
    });

    describe('P4 (regression): non-IS-A entities and Hard-only IS-A chains are unchanged', () => {
        it('Non-IS-A Soft entity emits only its own __mj_DeletedAt IS NULL filter', () => {
            const soft = makeEntity({
                name: 'People',
                baseTable: 'Person',
                baseView: 'vwPeople',
                deleteType: 'Soft',
            });

            const ssSQL = ss.generateBaseView(makeContext(soft, 'sqlserver'));
            expect(ssSQL).toContain('WHERE\n    p.[__mj_DeletedAt] IS NULL\n');
            expect(ssSQL).not.toContain('__mj_isa_p');

            const pgSQL = pg.generateBaseView(makeContext(soft, 'postgresql'));
            expect(pgSQL).toContain('WHERE\n    p."__mj_DeletedAt" IS NULL\n');
            expect(pgSQL).not.toContain('__mj_isa_p');
        });

        it('Non-IS-A Hard entity and Hard child under Hard parent emit no WHERE clause', () => {
            const hardStandalone = makeEntity({
                name: 'Notes',
                baseTable: 'Note',
                baseView: 'vwNotes',
                deleteType: 'Hard',
            });
            const hardChild = makeEntity({
                name: 'Meetings',
                baseTable: 'Meeting',
                baseView: 'vwMeetings',
                deleteType: 'Hard',
                parentChain: [
                    { name: 'Products', baseTable: 'Product', baseView: 'vwProducts', deleteType: 'Hard' },
                ],
            });

            for (const entity of [hardStandalone, hardChild]) {
                expect(ss.generateBaseView(makeContext(entity, 'sqlserver'))).not.toContain('WHERE');
                const pgFull = pg.generateBaseView(makeContext(entity, 'postgresql'));
                const pgInnerView = pgFull.split('$vsql$')[1] ?? pgFull;
                expect(pgInnerView).not.toContain('WHERE');
            }
        });
    });
});
