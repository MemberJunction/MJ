import { describe, it, expect } from 'vitest';
import {
    BuildPostgreSQLRLSCatalogStampSQL,
    BuildPostgreSQLRLSViewGraphSQL,
} from '../rlsViewGraphSQL';

describe('PostgreSQL RLS view graph & catalog stamp SQL', () => {
    it('builds a lock-free catalog stamp using catalog xmin/reloptions/relrowsecurity/relforcerowsecurity/comments without pg_get_viewdef or pg_get_functiondef', () => {
        const stampSQL = BuildPostgreSQLRLSCatalogStampSQL().toLowerCase();
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();

        // Lock-free stamp must NEVER call pg_get_viewdef or pg_get_functiondef (they acquire AccessShareLock on every view/table and deadlock with RLS DDL).
        expect(stampSQL).not.toContain('pg_get_viewdef');
        expect(stampSQL).not.toContain('pg_get_functiondef');

        for (const sql of [stampSQL, graphSQL]) {
            expect(sql).toContain('c.xmin');
            expect(sql).toContain('r.xmin');
            expect(sql).toContain('p.xmin');
            expect(sql).toContain('fn.xmin');
            expect(sql).toContain('reloptions');
            expect(sql).toContain('relrowsecurity');
            expect(sql).toContain('relforcerowsecurity');
            expect(sql).toContain("obj_description(p.oid, 'pg_policy')");
            expect(sql).toContain("fn\\_rls\\_%\\_check");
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
});
