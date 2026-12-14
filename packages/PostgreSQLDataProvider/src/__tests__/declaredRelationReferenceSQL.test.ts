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
        expect(sql).toContain("COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['security_invoker=true', 'security_barrier=true']::text[]");
    });

    it('refuses an empty relation list', () => {
        expect(() => BuildPostgreSQLDeclaredRelationReferencesSQL([])).toThrow(/at least one/);
    });
});
