import { describe, expect, it } from 'vitest';
import { EntityInfo, FieldPermissionAccess } from '../generic/entityInfo';
import { FieldSecuritySQLGate, type FieldSecuritySQLContext } from '../generic/fieldSecuritySQLGate';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';

const entityId = 'E0000000-0000-0000-0000-0000000000C1';
const staff = 'A0000000-0000-0000-0000-0000000000C2';
const admin = 'A0000000-0000-0000-0000-0000000000C1';
const runs = new EntityInfo({
    ID: entityId, Name: 'Runs', SchemaName: 'dbo', BaseTable: 'Run', BaseView: 'vwRuns', EnableFieldLevelSecurity: true,
    Permissions: [admin, staff].map(RoleID => ({ EntityID: entityId, RoleID, CanRead: true })),
    Fields: [
        { ID: 'id', EntityID: entityId, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { ID: 'items', EntityID: entityId, Sequence: 2, Name: 'Iterations', Type: 'nvarchar',
          EntityFieldPermissions: [{ ID: 'read-items', EntityFieldID: 'items', RoleID: staff, ReadAccess: FieldPermissionAccess.Allow }] },
        { ID: 'hidden', EntityID: entityId, Sequence: 3, Name: 'PrivateData', Type: 'nvarchar',
          EntityFieldPermissions: [{ ID: 'restriction', EntityFieldID: 'hidden', RoleID: admin, ReadAccess: FieldPermissionAccess.Allow }] },
    ],
});

function check(sql: string, options: Partial<FieldSecuritySQLContext> = {}) {
    const user = new UserInfo(null, {
        ID: 'user', IsActive: true, UserRoles: [new UserRoleInfo({ UserID: 'user', RoleID: staff, Role: 'Staff' })],
    });
    return FieldSecuritySQLGate.FindViolation(sql, {
        User: user, Dialect: 'sqlserver', Catalog: [runs], ReadEntities: [runs],
        RefuseUnknownRelations: true, AllowDeclaredRelations: true, ...options,
    });
}

describe('SQL Server OPENJSON in saved queries', () => {
    const query = "SELECT it.[index] FROM dbo.vwRuns t CROSS APPLY OPENJSON(t.Iterations) WITH ([index] int '$.index') AS it";

    it('reads the GetAgentRunTree iteration projection while checking its input fields', () => {
        expect(check(query)).toBeNull();
        expect(check(query.replace('OPENJSON', 'OpenJson'))).toBeNull();
        expect(check(query.replace('Iterations', 'PrivateData'))?.Kind).toBe('DeniedField');
        expect(check(query.replace('t.Iterations', 'COALESCE(t.[PrivateData], t.Iterations)'))?.Kind).toBe('DeniedField');
    });

    it('retains the unknown-relation refusal outside the saved SQL Server query gate', () => {
        expect(check(query, { AllowDeclaredRelations: false })?.Kind).toBe('UnknownRelation');
        expect(check('SELECT 1 FROM OPENJSON(x)', { Dialect: 'postgresql' })?.Kind).toBe('UnknownRelation');
    });

    it.each(['dbo.OPENJSON', '[OPENJSON]', '"OPENJSON"', 'OPENJSONX', 'other.fn'])('refuses %s', name => {
        expect(check(query.replace('OPENJSON', name))?.Kind).toBe('UnknownRelation');
    });

    it('keeps ordinary tables and unrelated or nested reads subject to relation checks', () => {
        expect(check('SELECT 1 FROM OPENJSON')?.Kind).toBe('UnknownRelation');
        expect(check(query + ' JOIN UnknownTable u ON u.ID = t.ID')?.Kind).toBe('UnknownRelation');
        expect(check(query.replace('t.Iterations', '(SELECT Data FROM UnknownTable)'))?.Kind).toBe('UnknownRelation');
    });
});
