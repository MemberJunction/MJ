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

    it('detects whitespace before parentheses and treats NULL view_def as unresolvable', () => {
        const graphSQL = BuildPostgreSQLRLSViewGraphSQL().toLowerCase();
        expect(graphSQL).toContain('regexp_replace');
        expect(graphSQL).toContain('view_def is null');
    });
});
