import { describe, it, expect, beforeEach } from 'vitest';
import {
    ShouldEmitCascadeForRelatedEntity,
    EntityInCustomBaseViewRefreshScope,
} from '../Database/schema-filters';
import {
    BuildHealSchemaRoutineParams,
    ExpandWildcardExcludeSchemas,
    SnapshotAuthoredExcludeSchemas,
    GetAuthoredExcludeSchemas,
    ResetAuthoredExcludeSnapshot,
} from '../Database/heal-schema-params';
import { ApplyIncludeSchemaScope } from '../Database/schema-scope';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';

describe('shouldEmitCascadeForRelatedEntity', () => {
    it('emits intra-schema cascade when the flag is off', () => {
        expect(ShouldEmitCascadeForRelatedEntity('__mj_BizAppsCommon', '__mj_BizAppsCommon', false)).toBe(true);
    });

    it('does not emit inter-schema cascade when the flag is off', () => {
        expect(ShouldEmitCascadeForRelatedEntity('__mj_BizAppsCommon', '__mj_BizAppsOrders', false)).toBe(false);
    });

    it('matches schema names case-insensitively', () => {
        expect(ShouldEmitCascadeForRelatedEntity('__mj_BizAppsCommon', '__MJ_BIZAPPSCOMMON', false)).toBe(true);
    });

    it('emits inter-schema cascade only when the flag is on', () => {
        expect(ShouldEmitCascadeForRelatedEntity('__mj_BizAppsCommon', '__mj_BizAppsOrders', true)).toBe(true);
    });
});

describe('entityInCustomBaseViewRefreshScope', () => {
    it('drops schemas in excludeSchemas even with no include list', () => {
        expect(EntityInCustomBaseViewRefreshScope('sys', ['sys', 'staging'])).toBe(false);
        expect(EntityInCustomBaseViewRefreshScope('__mj', ['sys', 'staging'])).toBe(true);
    });

    it('with includeSchemas set, keeps only that list (minus excludes)', () => {
        expect(EntityInCustomBaseViewRefreshScope(
            '__mj_BizAppsCommon',
            ['sys', 'staging'],
            ['__mj_BizAppsCommon'],
        )).toBe(true);
        expect(EntityInCustomBaseViewRefreshScope(
            '__mj_BizAppsOrders',
            ['sys', 'staging'],
            ['__mj_BizAppsCommon'],
        )).toBe(false);
    });

    it('still drops an included schema that is also excluded', () => {
        expect(EntityInCustomBaseViewRefreshScope(
            '__mj_BizAppsCommon',
            ['__mj_BizAppsCommon'],
            ['__mj_BizAppsCommon'],
        )).toBe(false);
    });
});

describe('buildHealSchemaRoutineParams', () => {
    it('omits IncludedSchemaNames when includeSchemas is empty (classic MJ)', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys', 'staging'],
        });
        expect(p.Names).toEqual(['ExcludedSchemaNames']);
        expect(p.Values).toEqual([`'sys,staging'`]);
    });

    it('adds IncludedSchemaNames from includeSchemas and never a sibling snapshot', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys', 'staging'],
            includeSchemas: ['__mj_BizAppsCommon'],
        });
        expect(p.Names).toEqual(['ExcludedSchemaNames', 'IncludedSchemaNames']);
        expect(p.Values).toEqual([`'sys,staging'`, `'__mj_BizAppsCommon'`]);
        expect(p.Values.join(',')).not.toContain('Orders');
        expect(p.Values.join(',')).not.toContain('Accounting');
    });

    it('places EntityIDs before IncludedSchemaNames', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys'],
            includeSchemas: ['__mj_BizAppsCommon'],
            entityIDs: ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'],
        });
        expect(p.Names).toEqual(['ExcludedSchemaNames', 'EntityIDs', 'IncludedSchemaNames']);
    });

    it('SQL Server named EXEC with include does not list sibling Open Apps', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys', 'staging'],
            includeSchemas: ['__mj_BizAppsCommon'],
        });
        const sql = new SQLServerCodeGenProvider().callRoutineSQL(
            '__mj',
            'spUpdateExistingEntitiesFromSchema',
            p.Values,
            p.Names,
        );
        expect(sql).toBe(
            `EXEC [__mj].[spUpdateExistingEntitiesFromSchema] @ExcludedSchemaNames='sys,staging', @IncludedSchemaNames='__mj_BizAppsCommon'`,
        );
        expect(sql).not.toMatch(/BizAppsOrders/);
    });

    it('M10: escapes apostrophes in authoredExclude and includeSchemas without breaking SQL literals', () => {
        const p = BuildHealSchemaRoutineParams({
            authoredExclude: ["O'Brien", 'staging'],
            includeSchemas: ["D'Angelo"],
        });
        expect(p.Values).toEqual([`'O''Brien,staging'`, `'D''Angelo'`]);
    });

    it('Low #16: uses plain escaped CSV on SQL Server even with commas/brackets so STRING_SPLIT preserves sibling exclusions, and lossless JSON arrays on PostgreSQL', () => {
        // Default configInfo.dbPlatform is 'sqlserver' — commas/brackets MUST NOT switch to JSON on SQL Server
        const ssDefault = BuildHealSchemaRoutineParams({
            authoredExclude: ["O'Brien,LLC", 'staging'],
            includeSchemas: ['Sales,West', '[Custom]'],
        });
        expect(ssDefault.Values[0]).toBe(`'O''Brien,LLC,staging'`);
        expect(ssDefault.Values[1]).toBe(`'Sales,West,[Custom]'`);

        const ssExplicit = BuildHealSchemaRoutineParams({
            authoredExclude: ["O'Brien,LLC", 'staging'],
            includeSchemas: ['Sales,West', '[Custom]'],
            protectedFieldNames: ['Hidden,Comma', 'Plain'],
            platform: 'sqlserver',
        });
        expect(ssExplicit.Values[0]).toBe(`'O''Brien,LLC,staging'`);
        expect(ssExplicit.Values[1]).toBe(`'Sales,West,[Custom]'`);
        expect(ssExplicit.Values[2]).toBe(`'Hidden,Comma,Plain'`);

        const ssSql = new SQLServerCodeGenProvider().callRoutineSQL(
            '__mj',
            'spUpdateExistingEntitiesFromSchema',
            ssDefault.Values,
            ssDefault.Names,
        );
        expect(ssSql).toContain(`@ExcludedSchemaNames='O''Brien,LLC,staging'`);
        expect(ssSql).not.toContain('["');

        // PostgreSQL uses lossless JSON array serialization for commas / leading brackets
        const pgExplicit = BuildHealSchemaRoutineParams({
            authoredExclude: ["O'Brien,LLC", 'staging'],
            includeSchemas: ['Sales,West', '[Custom]'],
            protectedFieldNames: ['Hidden,Comma', 'Plain'],
            platform: 'postgresql',
        });
        expect(pgExplicit.Values[0]).toBe(`'["O''Brien,LLC","staging"]'`);
        expect(pgExplicit.Values[1]).toBe(`'["Sales,West","[Custom]"]'`);
        expect(pgExplicit.Values[2]).toBe(`'["Hidden,Comma","Plain"]'`);

        const pgPlain = BuildHealSchemaRoutineParams({
            authoredExclude: ['sys', 'staging'],
            includeSchemas: ['app'],
            platform: 'postgresql',
        });
        expect(pgPlain.Values).toEqual([`'sys,staging'`, `'app'`]);
    });

    it('Med #7: ExpandWildcardExcludeSchemas expands % patterns case-insensitively with deduplication and preserves unmatched patterns', () => {
        expect(
            ExpandWildcardExcludeSchemas(
                ['sys', 'app_legacy', 'APP_%', 'missing_%', '[_]%'],
                ['__mj', 'dbo', 'sys', 'app_legacy', 'app_temp', 'appXlegacy', '_internal', 'sales'],
            ),
        ).toEqual(['sys', 'app_legacy', 'app_temp', 'missing_%', '__mj', '_internal']);
    });
});

describe('authored exclude snapshot vs include compile', () => {
    beforeEach(() => {
        ResetAuthoredExcludeSnapshot();
    });

    it('heal params keep sys,staging after includeSchemas compiles siblings into excludeSchemas', () => {
        const config = {
            includeSchemas: ['__mj_BizAppsCommon'],
            excludeSchemas: ['sys', 'staging'],
        };
        SnapshotAuthoredExcludeSchemas(config.excludeSchemas);
        ApplyIncludeSchemaScope(
            ['__mj_BizAppsCommon', '__mj_BizAppsOrders', '__mj_BizAppsAccounting', 'sys', 'staging'],
            config,
        );
        expect(config.excludeSchemas).toContain('__mj_BizAppsOrders');
        expect(GetAuthoredExcludeSchemas()).toEqual(['sys', 'staging']);

        const p = BuildHealSchemaRoutineParams({
            authoredExclude: GetAuthoredExcludeSchemas(),
            includeSchemas: config.includeSchemas,
        });
        expect(p.Values[0]).toBe(`'sys,staging'`);
        expect(p.Values.join(',')).not.toContain('Orders');
    });
});

describe('PostgreSQL metadata support objects include the new parameter', () => {
    it('declares p_IncludedSchemaNames on the heal functions', () => {
        const sql = new PostgreSQLCodeGenProvider().getMetadataSupportObjectsSQL('__mj');
        expect(sql).toBeTruthy();
        expect(sql!).toContain('p_IncludedSchemaNames');
        expect(sql!).toContain('spUpdateExistingEntitiesFromSchema');
        expect(sql!).toContain('spDeleteUnneededEntityFields');
    });
});
