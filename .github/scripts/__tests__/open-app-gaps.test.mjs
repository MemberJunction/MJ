import { describe, it, expect } from 'vitest';
import { ProcedureParams, ProcedureCalls, ProcedureCallGaps, NamedImports, ExportsName, ImportGaps, DeclaresType, GapsMarkdown } from '../lib/open-app-gaps.mjs';

const DEFINITION = `CREATE PROCEDURE [__mj].[spCreateThing]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255), -- the name
    @PipelineID uniqueidentifier,
    @Notes nvarchar(MAX) = NULL
AS
BEGIN
    DECLARE @x int = 1
END`;

describe('ProcedureParams', () => {
    it('reads each parameter of the header and if it has a default', () => {
        expect(ProcedureParams(DEFINITION)).toEqual([
            { Name: '@id', HasDefault: true },
            { Name: '@name', HasDefault: false },
            { Name: '@pipelineid', HasDefault: false },
            { Name: '@notes', HasDefault: true },
        ]);
    });
});

describe('ProcedureCalls', () => {
    it('finds the calls to MJ procedures with the parameters they give', () => {
        const sql = `-- EXEC [__mj].spIgnored @A = 1
EXEC [\${mjSchema}].[spCreateThing] @ID = '1', @Name = N'a = b';
EXEC __mj.spCreateOther @Type = 'x'
GO
EXEC [other].[spLocal] @Z = 1;
EXEC [\${flyway:defaultSchema}].[spCreateOwn] @Y = 1;`;
        expect(ProcedureCalls(sql)).toEqual([
            { Procedure: 'spCreateThing', Given: ['@id', '@name'] },
            { Procedure: 'spCreateOther', Given: ['@type'] },
        ]);
    });
});

describe('ProcedureCallGaps', () => {
    const surface = { Procedures: { spCreateThing: ProcedureParams(DEFINITION) } };

    it('reports a parameter the procedure does not have and a required one that is not given', () => {
        const gaps = ProcedureCallGaps([{ Procedure: 'spCreateThing', Given: ['@name', '@modelid'] }], surface);
        expect(gaps).toEqual([{ Rule: 'procedure-call', Severity: 'install', Object: 'spCreateThing',
            Detail: 'gives @modelid (not on this MJ); does not give @pipelineid (required)' }]);
    });

    it('reports a procedure that does not exist', () => {
        expect(ProcedureCallGaps([{ Procedure: 'spGone', Given: [] }], surface)).toEqual([
            { Rule: 'procedure-call', Severity: 'install', Object: 'spGone', Detail: 'the procedure does not exist on this MJ' }]);
    });

    it('reports nothing for a correct call, and one gap for the same call made many times', () => {
        const ok = { Procedure: 'spCreateThing', Given: ['@name', '@pipelineid'] };
        const bad = { Procedure: 'spCreateThing', Given: ['@name'] };
        expect(ProcedureCallGaps([ok], surface)).toEqual([]);
        expect(ProcedureCallGaps([bad, bad, bad], surface)).toHaveLength(1);
    });
});

describe('NamedImports', () => {
    it('reads value and type imports from MJ packages', () => {
        const code = `import { A, type B, C as D } from '@memberjunction/core';
import type { E } from "@memberjunction/ng-filter-builder";
import { F } from 'rxjs';
import {
    G,
} from '@memberjunction/global/sub';`;
        expect(NamedImports(code)).toEqual([
            { Package: '@memberjunction/core', Name: 'A', TypeOnly: false },
            { Package: '@memberjunction/core', Name: 'B', TypeOnly: true },
            { Package: '@memberjunction/core', Name: 'C', TypeOnly: false },
            { Package: '@memberjunction/ng-filter-builder', Name: 'E', TypeOnly: true },
            { Package: '@memberjunction/global', Name: 'G', TypeOnly: false },
        ]);
    });
});

describe('ExportsName', () => {
    it('finds a declared export and a name in an export list', () => {
        const source = 'export function IsCompositeFilter(x) {}\nexport abstract class Base {}\nexport { Other, Renamed as Public };\nconst hidden = 1;';
        expect(ExportsName(source, 'IsCompositeFilter')).toBe(true);
        expect(ExportsName(source, 'Base')).toBe(true);
        expect(ExportsName(source, 'Public')).toBe(true);
        expect(ExportsName(source, 'hidden')).toBe(false);
        expect(ExportsName(source, 'IsComposite')).toBe(false);
    });
});

describe('ImportGaps', () => {
    const sources = { '@memberjunction/core': 'export const A = 1;' };

    it('reports a missing value import as a build gap and a missing type as an app build gap', () => {
        const imports = [
            { Package: '@memberjunction/core', Name: 'A', TypeOnly: false },
            { Package: '@memberjunction/core', Name: 'Gone', TypeOnly: false },
            { Package: '@memberjunction/core', Name: 'GoneType', TypeOnly: true },
            { Package: '@memberjunction/removed', Name: 'X', TypeOnly: false },
        ];
        expect(ImportGaps(imports, sources)).toEqual([
            { Rule: 'import', Severity: 'build', Object: 'Gone', Detail: 'not exported by @memberjunction/core' },
            { Rule: 'import-type', Severity: 'app-build', Object: 'GoneType', Detail: 'not exported by @memberjunction/core' },
            { Rule: 'import', Severity: 'build', Object: '@memberjunction/removed', Detail: 'the package is not in this MJ' },
        ]);
    });
});

describe('ImportGaps with names it cannot be sure of', () => {
    it('does not report a name from a package that exports all of an external package', () => {
        const sources = { '@memberjunction/server': "export * from 'type-graphql';\nexport * from './local';" };
        expect(ImportGaps([{ Package: '@memberjunction/server', Name: 'Resolver', TypeOnly: false }], sources)).toEqual([]);
    });

    it('reports a missing name as a type when another MJ package declares it as a type', () => {
        const sources = { '@memberjunction/ng-filter-builder': 'export const X = 1;' };
        const imports = [{ Package: '@memberjunction/ng-filter-builder', Name: 'FilterDescriptor', TypeOnly: false },
            { Package: '@memberjunction/ng-filter-builder', Name: 'IsCompositeFilter', TypeOnly: false }];
        const isTypeName = (name) => DeclaresType('export interface FilterDescriptor {}\nexport function IsCompositeFilter() {}', name);
        expect(ImportGaps(imports, sources, isTypeName).map((gap) => `${gap.Object}:${gap.Severity}`)).toEqual(['FilterDescriptor:app-build', 'IsCompositeFilter:build']);
    });
});

describe('GapsMarkdown', () => {
    it('lists the gaps of each app, and says when there is none', () => {
        const report = { MJVersion: '6.3.0', Commit: 'abc', Apps: ['mj-committees', 'mj-bizapps-tasks'], Gaps: [
            { App: 'mj-committees', Version: '1.5.0', Rule: 'procedure-call', Severity: 'install', File: 'migrations/V1.sql', Object: 'spX', Detail: 'gives @a (not on this MJ)' }] };
        const text = GapsMarkdown(report);
        expect(text).toContain('# Open App gaps against MJ 6.3.0 (abc)');
        expect(text).toContain('## mj-committees 1.5.0');
        expect(text).toContain('- install: spX in migrations/V1.sql: gives @a (not on this MJ)');
        expect(text).toContain('No gap found: mj-bizapps-tasks');
    });
});
