import { describe, it, expect } from 'vitest';
import {
    BuildPostgreSQLRLSCatalogStampSQL,
    BuildPostgreSQLRLSViewGraphSQL,
} from '../rlsViewGraphSQL';

describe('PostgreSQL RLS view graph & catalog stamp SQL', () => {
    it('hashes roles, cmd, with_check, and permissive alongside qual in both catalog stamp queries', () => {
        const stampSQL = BuildPostgreSQLRLSCatalogStampSQL().toLowerCase();
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();

        for (const sql of [stampSQL, graphSQL]) {
            expect(sql).toContain('qual');
            expect(sql).toContain('roles');
            expect(sql).toContain('cmd');
            expect(sql).toContain('with_check');
            expect(sql).toContain('permissive');
        }
    });

    it('detects whitespace before parentheses, additional volatile functions, and treats NULL view_def as unresolvable', () => {
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();
        expect(graphSQL).toContain('regexp_replace');
        expect(graphSQL).toContain('view_def is null');
        expect(graphSQL).toContain('sysdatetimeoffset(');
        expect(graphSQL).toContain('sysdatetime(');
        expect(graphSQL).toContain('current_date');
        expect(graphSQL).toContain('context_info(');
        expect(graphSQL).toContain("pol\\_rls\\_%");
    });

    it('includes view reloptions, table relrowsecurity/relforcerowsecurity, policy comments, and fn_rls_%_check defs in CatalogStamp', () => {
        const stampSQL = BuildPostgreSQLRLSCatalogStampSQL().toLowerCase();
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();
        for (const sql of [stampSQL, graphSQL]) {
            expect(sql).toContain('reloptions');
            expect(sql).toContain('relrowsecurity');
            expect(sql).toContain('relforcerowsecurity');
            expect(sql).toContain("obj_description(p.oid, 'pg_policy')");
            expect(sql).toContain('pg_get_functiondef');
            expect(sql).toContain("fn\\_rls\\_%\\_check");
        }
    });
});
