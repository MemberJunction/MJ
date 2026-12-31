import { describe, it, expect } from 'vitest';
import { BuildSQLServerRLSCatalogStampSQL, BuildSQLServerRLSViewGraphSQL } from '../rlsViewGraphSQL';

describe('SQL Server RLS view graph SQL', () => {
    it('aligns session/volatile function list (including getutcdate, sysdatetimeoffset, sysdatetime, current_date, context_info, whitespace) and treats NULL OBJECT_DEFINITION as unresolvable', () => {
        const sql = BuildSQLServerRLSViewGraphSQL().toLowerCase();
        expect(sql).toContain('getutcdate(');
        expect(sql).toContain('sysdatetimeoffset(');
        expect(sql).toContain('sysdatetime(');
        expect(sql).toContain('current_date');
        expect(sql).toContain('context_info(');
        expect(sql).toContain('replace(');
        expect(sql).toContain('object_definition(o.objectid) is null');
    });

    it('marks ro.object_id IS NULL unresolvable, returns ReadableSchemasJson, and escapes _ wildcards', () => {
        const graphSQL = BuildSQLServerRLSViewGraphSQL().toLowerCase();
        const stampSQL = BuildSQLServerRLSCatalogStampSQL().toLowerCase();
        expect(graphSQL).toContain('ro.object_id is null');
        expect(graphSQL).toContain('readableschemasjson');
        expect(graphSQL).toContain('view definition');
        expect(graphSQL).toContain("sp[_]rls[_]%");
        expect(graphSQL).toContain("fn[_]rls[_]%");
        expect(stampSQL).toContain("fn[_]rls[_]%");
    });

    it('reports UnreadablePolicySchemasJson for any user schema lacking VIEW DEFINITION so custom policies in other schemas cannot be missed', () => {
        const graphSQL = BuildSQLServerRLSViewGraphSQL().toLowerCase();
        expect(graphSQL).toContain('unreadablepolicyschemasjson');
        expect(graphSQL).toContain('sys.schemas');
    });
});
