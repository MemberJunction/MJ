/**
 * CanonicalSchemaName backfill (#5641): fills NULL CanonicalSchemaName rows from installed
 * Open App records; never overwrites a value (including one declared via an `MJ: Schema Info`
 * metadata-sync record pushed before CodeGen), case-insensitive, honors excluded schemas.
 */
import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    ResolveCanonicalSchemaNames,
    BuildCanonicalSchemaCandidatesSQL,
    BuildCanonicalSchemaUpdateSQL,
    BuildOpenAppSchemaNamesSQL,
} from '../Database/canonical-schema-backfill';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';

const rows = [
    { ID: 'a1', SchemaName: '__mj_bizappscommon' },
    { ID: 'b2', SchemaName: 'crm' },
    { ID: 'c3', SchemaName: 'staging' },
    { ID: 'd4', SchemaName: 'other' },
];

describe('ResolveCanonicalSchemaNames', () => {
    it('fills NULL candidates from installed Open App records, case-insensitively', () => {
        const r = ResolveCanonicalSchemaNames(rows, ['__mj_BizAppsCommon'], []);
        expect(r.Assignments).toEqual([
            { ID: 'a1', SchemaName: '__mj_bizappscommon', CanonicalSchemaName: '__mj_BizAppsCommon', Source: 'OpenApp' },
        ]);
    });

    it('skips excluded schemas, case-insensitively', () => {
        const r = ResolveCanonicalSchemaNames(rows, ['__mj_BizAppsCommon', 'Staging'], ['__MJ_BIZAPPSCOMMON', 'staging']);
        expect(r.Assignments).toEqual([]);
    });

    it('does nothing with no matching Open App records or no NULL candidates', () => {
        expect(ResolveCanonicalSchemaNames(rows, [], []).Assignments).toEqual([]);
        expect(ResolveCanonicalSchemaNames([], ['__mj_BizAppsCommon'], []).Assignments).toEqual([]);
    });
});

describe('canonical schema SQL', () => {
    const assignment = { ID: 'a1', SchemaName: '__mj_bizappscommon', CanonicalSchemaName: "__mj_Biz'Apps", Source: 'OpenApp' as const };

    it('PostgreSQL: quoted identifiers, NULL guard, escaped literal', () => {
        const d = new PostgreSQLDialect();
        const candidates = BuildCanonicalSchemaCandidatesSQL(d, '__mj');
        expect(candidates).toMatch(/^SELECT "ID", "SchemaName" FROM .*"SchemaInfo" WHERE "CanonicalSchemaName" IS NULL$/);
        const sql = BuildCanonicalSchemaUpdateSQL(d, '__mj', assignment);
        expect(sql).toContain(`SET "CanonicalSchemaName" = '__mj_Biz''Apps'`);
        // Keyed on SchemaName, which matches on every database; SchemaInfo IDs differ per database.
        expect(sql).toContain(`WHERE "SchemaName" = '__mj_bizappscommon' AND "CanonicalSchemaName" IS NULL`);
        expect(sql).not.toContain('a1');
        expect(BuildOpenAppSchemaNamesSQL(d, '__mj')).toContain('"SchemaName" IS NOT NULL');
    });

    it('SQL Server: bracketed identifiers, NULL guard', () => {
        const d = new SQLServerDialect();
        const sql = BuildCanonicalSchemaUpdateSQL(d, '__mj', assignment);
        expect(sql).toContain('UPDATE [__mj].[SchemaInfo] SET [CanonicalSchemaName] = ');
        expect(sql).toContain("[SchemaName] = '__mj_bizappscommon' AND [CanonicalSchemaName] IS NULL");
    });

    it('spUpdateSchemaInfoFromDatabase preserves a pre-existing metadata-synced SchemaInfo row on first CodeGen run', () => {
        // When a non-Open-App schema declares its casing via `mj sync push` (an `MJ: Schema Info`
        // metadata record with lowercase physical `SchemaName` and mixed-case `CanonicalSchemaName`)
        // before the first `mj codegen` run, `spUpdateSchemaInfoFromDatabase`:
        // 1. joins on `SchemaName` and inserts only missing rows (`si."ID" IS NULL`),
        // 2. never overwrites a non-NULL `CanonicalSchemaName` (`si."CanonicalSchemaName" IS NULL`).
        const ddl = BuildMetadataSupportObjectsSQL('__mj');
        const start = ddl.indexOf('CREATE OR REPLACE FUNCTION __mj."spUpdateSchemaInfoFromDatabase"');
        const end = ddl.indexOf('$func$;', start);
        const body = ddl.slice(start, end);
        expect(body).toContain('LEFT JOIN __mj."SchemaInfo" si ON ss."SchemaName" = si."SchemaName"');
        expect(body).toContain('WHERE si."ID" IS NULL');
        expect(body).toContain('AND si."CanonicalSchemaName" IS NULL');
    });
});
