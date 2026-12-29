import { describe, it, expect } from 'vitest';
import { BuildSQLServerRLSViewGraphSQL } from '../rlsViewGraphSQL';

describe('SQL Server RLS view graph SQL', () => {
    it('aligns session/volatile function list (including getutcdate and whitespace) and treats NULL OBJECT_DEFINITION as unresolvable', () => {
        const sql = BuildSQLServerRLSViewGraphSQL().toLowerCase();
        expect(sql).toContain('getutcdate(');
        expect(sql).toContain('replace(');
        expect(sql).toContain('object_definition(o.objectid) is null');
    });
});
