import { describe, it, expect } from 'vitest';
import { BuildSQLServerDeclaredRelationReferencesSQL } from '../declaredRelationReferenceSQL';

describe('BuildSQLServerDeclaredRelationReferencesSQL', () => {
    it('lists every declared relation, with names escaped as N-string literals', () => {
        const sql = BuildSQLServerDeclaredRelationReferencesSQL([
            { SchemaName: '__mj', ObjectName: 'vwAIUsageFacts', ReadsEntities: ['MJ: AI Prompt Runs'] },
            { SchemaName: 'app', ObjectName: "vw'Odd", ReadsEntities: ['X'] },
        ]);
        expect(sql).toContain("(N'__mj', N'vwAIUsageFacts'), (N'app', N'vw''Odd')");
    });

    it('marks a relation readable only for a T-SQL view or table function the login may fully inspect', () => {
        const sql = BuildSQLServerDeclaredRelationReferencesSQL([{ SchemaName: '__mj', ObjectName: 'v', ReadsEntities: ['X'] }]);
        expect(sql).toContain("o.type IN ('V', 'IF', 'TF')");
        expect(sql).toContain("HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION')");
        expect(sql).toContain("HAS_PERMS_BY_NAME(N'sys.sql_expression_dependencies', N'OBJECT', N'SELECT')");
    });

    it('refuses an empty relation list', () => {
        expect(() => BuildSQLServerDeclaredRelationReferencesSQL([])).toThrow(/at least one/);
    });
});
