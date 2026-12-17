import { describe, it, expect } from 'vitest';
import { BuildPostgreSQLDeclaredRelationReferencesSQL } from '../declaredRelationReferenceSQL';

describe('BuildPostgreSQLDeclaredRelationReferencesSQL', () => {
    it('lists every declared relation, with names escaped as string literals', () => {
        const sql = BuildPostgreSQLDeclaredRelationReferencesSQL([
            { SchemaName: '__mj', ObjectName: 'vwAIUsageFacts', ReadsEntities: ['MJ: AI Prompt Runs'] },
            { SchemaName: 'app', ObjectName: "vw'Odd", ReadsEntities: ['X'] },
        ]);
        expect(sql).toContain("('__mj', 'vwAIUsageFacts'), ('app', 'vw''Odd')");
    });

    it('marks only a plain view readable, never a materialized view or a function', () => {
        const sql = BuildPostgreSQLDeclaredRelationReferencesSQL([{ SchemaName: '__mj', ObjectName: 'v', ReadsEntities: ['X'] }]);
        expect(sql).toContain("c.relkind = 'v'");
        expect(sql).toContain("dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN pp.proname");
    });

    it('marks a view readable only when it runs with the caller\'s rights behind a security barrier (#7624 review)', () => {
        const sql = BuildPostgreSQLDeclaredRelationReferencesSQL([{ SchemaName: '__mj', ObjectName: 'v', ReadsEntities: ['X'] }]);
        // PostgreSQL stores a view option as written (on, 1, yes, true), so each value is read with its own boolean cast.
        // The cast sits inside CASE: PostgreSQL may evaluate a WHERE's AND in any order, and casting another
        // option's value (check_option=local) fails the whole query. Only a database run can catch that.
        expect(sql).toContain("CASE WHEN lower(split_part(o.opt, '=', 1)) = 'security_invoker' THEN split_part(o.opt, '=', 2)::boolean ELSE false END");
        expect(sql).toContain("CASE WHEN lower(split_part(o.opt, '=', 1)) = 'security_barrier' THEN split_part(o.opt, '=', 2)::boolean ELSE false END");
        expect(sql).not.toContain("AND split_part(o.opt, '=', 2)::boolean");
        expect(sql).not.toContain("'security_invoker=true'");
    });

    it('refuses an empty relation list', () => {
        expect(() => BuildPostgreSQLDeclaredRelationReferencesSQL([])).toThrow(/at least one/);
    });
});
