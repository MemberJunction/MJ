/**
 * A failed save or delete must reach its caller as a sentence about the record, never as the
 * executed SQL. Unique-key and foreign-key violations become plain messages built from metadata
 * (entity and field display names); anything else is the database's message without the SQL,
 * with constraint values redacted when field-level security hides a column from the caller.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import {
    GENERIC_MISSING_REFERENCE_MESSAGE,
    GENERIC_UNIQUE_VIOLATION_MESSAGE,
    ParseConstraintViolation,
    SingularEntityDisplayName,
    WriteErrorForCaller,
    WriteErrorContext,
} from '../generic/constraintViolationMessages';
import { REDACTED_CONSTRAINT_VALUES } from '../generic/constraintErrorRedaction';

const USERS_ID = 'E0000000-0000-0000-0000-000000000001';
const ROLES_ID = 'E0000000-0000-0000-0000-000000000002';
const USER_ROLES_ID = 'E0000000-0000-0000-0000-000000000003';
const EMPLOYEES_ID = 'E0000000-0000-0000-0000-000000000004';
const HR_ROLE = 'A0000000-0000-0000-0000-000000000001';
const STAFF_ROLE = 'A0000000-0000-0000-0000-000000000002';

/** What SQL Server returned for an admin changing a user's email to one already in use. */
const SQLSERVER_DUPLICATE_EMAIL =
    "Error executing SQL\n    Error: Violation of UNIQUE KEY constraint 'UQ_User_Email'. Cannot insert duplicate key in object '__mj.User'. " +
    "The duplicate key value is (qa-user-1@sc.test).\n    Query: DECLARE @Name_9d8 NVARCHAR(100) = N'QA User 2', @Email_9d8 NVARCHAR(100) = N'qa-user-1@sc.test' " +
    "EXEC [__mj].spUpdateUser @Email=@Email_9d8; EXEC [__mj].spCreateRecordChange_Internal @FullRecordJSON=N'{\"Email\":\"qa-user-1@sc.test\"}'\n    Parameters: None";

/** What SQL Server returned for deleting a role that still has members. */
const SQLSERVER_ROLE_IN_USE =
    'Error executing SQL\n    Error: The DELETE statement conflicted with the REFERENCE constraint "FK_UserRole_RoleName". ' +
    "The conflict occurred in database \"MJ_SecurityCenter_jf\", table \"__mj.UserRole\", column 'RoleID'.\n    " +
    "Query: IF OBJECT_ID('tempdb..#ResultTable') IS NOT NULL DROP TABLE #ResultTable; EXEC [__mj].spDeleteRole @ID='57E8B08B'\n    Parameters: None";

function field(entityID: string, sequence: number, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ID: `${entityID.slice(0, 8)}-F${sequence}`, EntityID: entityID, Sequence: sequence, Name: name, Type: 'nvarchar',
        IsPrimaryKey: name === 'ID', ...extra,
    };
}

function entity(id: string, name: string, displayName: string, baseTable: string, fields: Record<string, unknown>[], extra: Record<string, unknown> = {}): EntityInfo {
    return new EntityInfo({
        ID: id, Name: name, DisplayName: displayName, SchemaName: '__mj', BaseTable: baseTable, BaseView: `vw${baseTable}s`,
        Permissions: [], EntityFields: fields, ...extra,
    });
}

function users(): EntityInfo {
    return entity(USERS_ID, 'MJ: Users', 'Users', 'User', [
        field(USERS_ID, 1, 'ID'), field(USERS_ID, 2, 'Name'), field(USERS_ID, 3, 'Email'),
    ], { EntityUniqueKeys: [{ ID: 'K1', EntityID: USERS_ID, Name: 'UQ_User_Email', FieldNames: 'Email' }] });
}

function roles(): EntityInfo {
    return entity(ROLES_ID, 'MJ: Roles', 'Roles', 'Role', [field(ROLES_ID, 1, 'ID'), field(ROLES_ID, 2, 'Name')]);
}

function userRoles(): EntityInfo {
    return entity(USER_ROLES_ID, 'MJ: User Roles', 'User Roles', 'UserRole', [
        field(USER_ROLES_ID, 1, 'ID'),
        field(USER_ROLES_ID, 2, 'UserID', { DisplayName: 'User', RelatedEntityID: USERS_ID }),
        field(USER_ROLES_ID, 3, 'RoleID', { DisplayName: 'Role', RelatedEntityID: ROLES_ID }),
    ]);
}

/** Employees, under field-level security: the staff role may not read Salary; HR may read everything. */
function employees(): EntityInfo {
    const permissions = (name: string) => [
        { ID: `P-${name}-hr`, EntityFieldID: `E0000000-F-${name}`, RoleID: HR_ROLE, ReadAccess: 'Allow', UpdateAccess: 'Allow', CreateAccess: 'Allow' },
        { ID: `P-${name}-staff`, EntityFieldID: `E0000000-F-${name}`, RoleID: STAFF_ROLE, ReadAccess: name === 'Salary' ? 'Deny' : 'Allow', UpdateAccess: 'No Access', CreateAccess: 'No Access' },
    ];
    const f = (i: number, name: string) => ({ ...field(EMPLOYEES_ID, i, name), ID: `E0000000-F-${name}`, EntityFieldPermissions: permissions(name) });
    return entity(EMPLOYEES_ID, 'Employees', 'Employees', 'Employee', [f(1, 'ID'), f(2, 'Email'), f(3, 'Salary')], {
        EnableFieldLevelSecurity: true,
        EntityUniqueKeys: [
            { ID: 'K2', EntityID: EMPLOYEES_ID, Name: 'UQ_Employee_Email', FieldNames: 'Email' },
            { ID: 'K3', EntityID: EMPLOYEES_ID, Name: 'UQ_Employee_Email_Salary', FieldNames: 'Email, Salary' },
        ],
    });
}

function user(roleID: string): UserInfo {
    return new UserInfo(null, {
        ID: `U-${roleID}`, Name: 'Test User', IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: `U-${roleID}`, RoleID: roleID, Role: 'R' })],
    });
}

function context(target: EntityInfo, operation: 'save' | 'delete', caller: UserInfo | undefined = user(HR_ROLE)): WriteErrorContext {
    return { EntityInfo: target, User: caller, Operation: operation, Entities: [users(), roles(), userRoles(), target] };
}

describe('WriteErrorForCaller', () => {
    describe('unique violations', () => {
        it('names the entity and the key field, with no SQL, constraint name or value (SQL Server)', () => {
            const out = WriteErrorForCaller(SQLSERVER_DUPLICATE_EMAIL, context(users(), 'save'));
            expect(out.Message).toBe('A User with this Email already exists.');
            expect(out.Errors.map((e) => [e.Source, e.Message, e.Value])).toEqual([['Email', 'A User with this Email already exists.', null]]);
        });

        it('reads a PostgreSQL unique violation the same way', () => {
            const msg = 'Transaction rolled back due to operation failure: duplicate key value violates unique constraint "UQ_User_Email"';
            expect(WriteErrorForCaller(msg, context(users(), 'save')).Message).toBe('A User with this Email already exists.');
        });

        it('reads a SQL Server unique index violation (2601)', () => {
            const msg = "Cannot insert duplicate key row in object '__mj.User' with unique index 'uq_user_email'. The duplicate key value is (x@y).";
            expect(WriteErrorForCaller(msg, context(users(), 'save')).Message).toBe('A User with this Email already exists.');
        });

        it('uses the primary key fields for a primary-key violation', () => {
            const msg = "Violation of PRIMARY KEY constraint 'PK_User'. Cannot insert duplicate key in object '__mj.User'. The duplicate key value is (abc).";
            expect(WriteErrorForCaller(msg, context(users(), 'save')).Message).toBe('A User with this ID already exists.');
        });

        it('falls back to a generic sentence when no key set matches the constraint', () => {
            const msg = "Violation of UNIQUE KEY constraint 'UQ_Unknown'. Cannot insert duplicate key in object '__mj.User'. The duplicate key value is (secret).";
            const out = WriteErrorForCaller(msg, context(users(), 'save'));
            expect(out.Message).toBe(GENERIC_UNIQUE_VIOLATION_MESSAGE);
            expect(out.Errors).toEqual([]);
        });

        it('does not name a key field field-level security hides from the caller', () => {
            const msg = "Violation of UNIQUE KEY constraint 'UQ_Employee_Email_Salary'. The duplicate key value is (a@example.com, 90000).";
            const out = WriteErrorForCaller(msg, context(employees(), 'save', user(STAFF_ROLE)));
            expect(out.Message).toBe(GENERIC_UNIQUE_VIOLATION_MESSAGE);
            expect(out.Message).not.toContain('Salary');
        });

        it('names the key fields for a caller allowed to read them', () => {
            const msg = "Violation of UNIQUE KEY constraint 'UQ_Employee_Email_Salary'. The duplicate key value is (a@example.com, 90000).";
            expect(WriteErrorForCaller(msg, context(employees(), 'save', user(HR_ROLE))).Message).toBe('An Employee with this Email and Salary already exists.');
            expect(WriteErrorForCaller(msg, context(employees(), 'save', user(STAFF_ROLE))).Message).not.toContain('90000');
        });
    });

    describe('foreign-key violations', () => {
        it('says which entity and field still reference a record being deleted (SQL Server)', () => {
            const out = WriteErrorForCaller(SQLSERVER_ROLE_IN_USE, context(roles(), 'delete'));
            expect(out.Message).toBe("This Role can't be deleted because other records still reference it (User Roles via Role).");
            expect(out.Message).not.toMatch(/FK_|Query|spDelete|MJ_SecurityCenter_jf/);
            expect(out.Errors).toEqual([]);
        });

        it('finds the referencing field from metadata when PostgreSQL names only the tables', () => {
            const msg = 'update or delete on table "Role" violates foreign key constraint "FK_UserRole_RoleName" on table "UserRole"';
            expect(WriteErrorForCaller(msg, context(roles(), 'delete')).Message).toBe(
                "This Role can't be deleted because other records still reference it (User Roles via Role).",
            );
        });

        it('falls back to a sentence without the referencing entity when the table is unknown', () => {
            const msg = 'The DELETE statement conflicted with the REFERENCE constraint "FK_X". The conflict occurred in database "D", table "dbo.Unknown", column \'RoleID\'.';
            expect(WriteErrorForCaller(msg, context(roles(), 'delete')).Message).toBe("This Role can't be deleted because other records still reference it.");
        });

        it('names the field whose value points at a missing record on a save', () => {
            const msg = 'The INSERT statement conflicted with the FOREIGN KEY constraint "FK_UserRole_Role". The conflict occurred in database "D", table "__mj.Role", column \'ID\'.';
            const out = WriteErrorForCaller(msg, context(userRoles(), 'save'));
            expect(out.Message).toBe('Role refers to a record that does not exist in Roles.');
            expect(out.Errors.map((e) => e.Source)).toEqual(['RoleID']);
        });

        it('gives a generic sentence for a missing reference it cannot place', () => {
            const msg = 'insert or update on table "UserRole" violates foreign key constraint "FK_UserRole_Role"';
            expect(WriteErrorForCaller(msg, context(userRoles(), 'save')).Message).toBe(GENERIC_MISSING_REFERENCE_MESSAGE);
        });
    });

    describe('other errors', () => {
        it('gives an unrestricted caller the database message without the executed SQL', () => {
            const msg = "Error executing SQL\n    Error: The INSERT statement conflicted with the CHECK constraint \"CK_User_Type\".\n    Query: EXEC spCreateUser @Type=N'Bogus'\n    Parameters: None";
            const out = WriteErrorForCaller(msg, context(users(), 'save'));
            expect(out.Message).toBe('The INSERT statement conflicted with the CHECK constraint "CK_User_Type".');
            expect(out.Errors).toEqual([]);
        });

        it('still redacts echoed values for a caller field-level security restricts', () => {
            const msg = "Error executing SQL\n    Error: String or binary data would be truncated in table 'db.dbo.Employee', column 'Salary'. Truncated value: '90000'.\n    Query: EXEC spUpdateEmployee\n    Parameters: None";
            const out = WriteErrorForCaller(msg, context(employees(), 'save', user(STAFF_ROLE)));
            expect(out.Message).toContain(REDACTED_CONSTRAINT_VALUES);
            expect(out.Message).not.toContain('90000');
            expect(out.Message).not.toContain('Query:');
        });

        it('leaves a message that is not a database error alone', () => {
            expect(WriteErrorForCaller('UPDATE not allowed for entity MJ: Users', context(users(), 'save')).Message).toBe('UPDATE not allowed for entity MJ: Users');
        });
    });
});

describe('ParseConstraintViolation', () => {
    it('reads a SQL Server REFERENCE violation as the referencing table and column', () => {
        expect(ParseConstraintViolation(SQLSERVER_ROLE_IN_USE)).toEqual({
            Kind: 'referenced', ConstraintName: 'FK_UserRole_RoleName', IsPrimaryKey: false,
            ReferencingTable: '__mj.UserRole', ReferencingColumn: 'RoleID', ReferencedTable: null,
        });
    });

    it('reads a self-referencing foreign key on SQL Server', () => {
        const msg = 'The INSERT statement conflicted with the FOREIGN KEY SAME TABLE constraint "FK_Node_Parent". The conflict occurred in database "D", table "dbo.Node", column \'ID\'.';
        expect(ParseConstraintViolation(msg)?.Kind).toBe('missing-reference');
    });

    it('does not read a CHECK or NOT NULL violation as a key violation', () => {
        expect(ParseConstraintViolation('The INSERT statement conflicted with the CHECK constraint "CK_x". The conflict occurred in database "D", table "dbo.T", column \'C\'.')).toBeNull();
        expect(ParseConstraintViolation('null value in column "Name" of relation "User" violates not-null constraint')).toBeNull();
        expect(ParseConstraintViolation('')).toBeNull();
    });

    it('stays linear on a crafted message', () => {
        const crafted = ' statement conflicted with the '.repeat(20000) + "'";
        const started = Date.now();
        ParseConstraintViolation(crafted);
        expect(Date.now() - started).toBeLessThan(1000);
    });
});

describe('SingularEntityDisplayName', () => {
    it('singularizes a regular plural display name', () => {
        expect(SingularEntityDisplayName(users())).toBe('User');
        expect(SingularEntityDisplayName(userRoles())).toBe('User Role');
        expect(SingularEntityDisplayName(entity('E5', 'Addresses', 'Addresses', 'Address', []))).toBe('Address');
        expect(SingularEntityDisplayName(entity('E6', 'Categories', 'Categories', 'Category', []))).toBe('Category');
    });

    it('keeps a display name that is already singular', () => {
        expect(SingularEntityDisplayName(entity('E7', 'Staff Member', 'Staff Member', 'StaffMember', []))).toBe('Staff Member');
    });
});
