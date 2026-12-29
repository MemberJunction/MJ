import { describe, it, expect } from 'vitest';
import {
    BuildFieldProcExcludedSchemaNames,
    BuildOpenAppRefreshMetadataSQL,
    IsOpenAppSchema,
} from '../install/open-app-metadata-refresh';

describe('isOpenAppSchema', () => {
    it('is false for the core schema', () => {
        expect(IsOpenAppSchema('__mj', '__mj')).toBe(false);
        expect(IsOpenAppSchema('__MJ', '__mj')).toBe(false);
    });

    it('is true for any other schema', () => {
        expect(IsOpenAppSchema('__mj_BizAppsCommon', '__mj')).toBe(true);
    });
});

describe('buildFieldProcExcludedSchemaNames', () => {
    it('always excludes sys and staging and never excludes the app schema', () => {
        expect(
            BuildFieldProcExcludedSchemaNames('__mj_BizAppsCommon', ['__mj', '__mj_BizAppsCommon', '__mj_BizAppsOrders']),
        ).toBe('sys,staging,__mj,__mj_BizAppsOrders');
    });
});

describe('buildOpenAppRefreshMetadataSQL', () => {
    it('SQL Server includes the app schema on view refresh and excludes siblings on field procs', () => {
        const sql = BuildOpenAppRefreshMetadataSQL('sqlserver', '__mj', '__mj_BizAppsCommon', ['__mj', '__mj_BizAppsOrders']);
        expect(sql).toContain("@IncludedSchemaNames=N'__mj_BizAppsCommon'");
        expect(sql).toContain('spRecompileAllViews');
        expect(sql).toContain('spUpdateExistingEntityFieldsFromSchema');
        expect(sql).not.toContain('spRecompileAllProceduresInDependencyOrder');
        expect(sql).not.toMatch(/spRecompileAllViews[^\n]*__mj_BizAppsOrders/);
    });

    it('PostgreSQL disables nested-loop catalog scans, restars layered outers, heals AllowsNull and field catalog, and resets enable_nestloop', () => {
        const sql = BuildOpenAppRefreshMetadataSQL('postgresql', '__mj', '__mj_BizAppsCommon', ['__mj']);
        expect(sql.startsWith('SET enable_nestloop = off;\n')).toBe(true);
        expect(sql.endsWith('\nRESET enable_nestloop;')).toBe(true);
        expect(sql).toContain('spRebindLayeredOuterViewsInSchema');
        expect(sql.indexOf('SET enable_nestloop = off;')).toBeLessThan(sql.indexOf('spRebindLayeredOuterViewsInSchema'));
        expect(sql.indexOf('spRebindLayeredOuterViewsInSchema')).toBeLessThan(sql.indexOf('"AllowsNull"'));
        expect(sql).toContain('"AllowsNull"');
        expect(sql).toContain('spDeleteUnneededEntityFields');
        expect(sql).toContain('spUpdateExistingEntityFieldsFromSchema');
        expect(sql.indexOf('spUpdateExistingEntityFieldsFromSchema')).toBeLessThan(sql.indexOf('RESET enable_nestloop;'));
        expect(sql).not.toContain('spRecompileAllViews');
        expect(sql).toContain(`e."SchemaName" = '__mj_bizappscommon'`);
    });

    it('PostgreSQL AllowsNull heal skips virtual entities, whose view columns PostgreSQL always reports nullable (#6570)', () => {
        const sql = BuildOpenAppRefreshMetadataSQL('postgresql', '__mj', '__mj_BizAppsCommon', ['__mj']);
        const allowsNullUpdate = sql.slice(sql.indexOf(`UPDATE "__mj"."EntityField"`), sql.indexOf('spUpdateExistingEntitiesFromSchema'));
        expect(allowsNullUpdate).toContain('"AllowsNull"');
        expect(allowsNullUpdate).toContain(`e."VirtualEntity" = false`);
    });
});
