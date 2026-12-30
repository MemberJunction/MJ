/**
 * A failed save or delete must reach its caller as a sentence about the record, never as the
 * executed SQL. Unique-key and foreign-key violations become plain messages built from metadata
 * (entity and field display names). Other driver failures use a generic refusal.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { BaseEntityResult } from '../generic/baseEntity';
import {
    ApplyCallerSafeWriteFailure,
    GENERIC_MISSING_REFERENCE_MESSAGE,
    GENERIC_UNIQUE_VIOLATION_MESSAGE,
    IsAccessDenied,
    IsConstraintViolation,
    IsUniqueViolation,
    ParseAccessDenied,
    ParseConstraintViolation,
    ReadConstraintViolation,
    SingularEntityDisplayName,
    TRANSACTION_ROLLED_BACK_MESSAGE,
    WriteErrorForCaller,
    WriteErrorContext,
} from '../generic/constraintViolationMessages';

const genericWriteError = 'The record could not be saved due to a database constraint or write error.';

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

/**
 * Employees, under field-level security: the staff role may not read Salary or RoleID (a foreign
 * key to Roles); HR may read everything.
 */
function employees(): EntityInfo {
    const denied = new Set(['Salary', 'RoleID']);
    const permissions = (name: string) => [
        { ID: `P-${name}-hr`, EntityFieldID: `E0000000-F-${name}`, RoleID: HR_ROLE, ReadAccess: 'Allow', UpdateAccess: 'Allow', CreateAccess: 'Allow' },
        { ID: `P-${name}-staff`, EntityFieldID: `E0000000-F-${name}`, RoleID: STAFF_ROLE, ReadAccess: denied.has(name) ? 'Deny' : 'Allow', UpdateAccess: 'No Access', CreateAccess: 'No Access' },
    ];
    const f = (i: number, name: string, extra: Record<string, unknown> = {}) => ({ ...field(EMPLOYEES_ID, i, name, extra), ID: `E0000000-F-${name}`, EntityFieldPermissions: permissions(name) });
    const fields = [f(1, 'ID'), f(2, 'Email'), f(3, 'Salary'), f(4, 'RoleID', { DisplayName: 'Role', RelatedEntityID: ROLES_ID })];
    return entity(EMPLOYEES_ID, 'Employees', 'Employees', 'Employee', fields, {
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

/** The context of one item of a failed transaction group, whose error every item receives. */
function groupItem(target: EntityInfo, operation: 'save' | 'delete'): WriteErrorContext {
    return { ...context(target, operation), Entities: [users(), roles(), userRoles(), employees()], SharedFailure: true };
}

/** A missing Role on an Employee save (SQL Server names only the referenced table). */
const SQLSERVER_EMPLOYEE_MISSING_ROLE =
    'The INSERT statement conflicted with the FOREIGN KEY constraint "FK_Employee_Role". The conflict occurred in database "D", table "__mj.Role", column \'ID\'.';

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

        it('does not name a foreign-key field field-level security hides from the caller', () => {
            expect(WriteErrorForCaller(SQLSERVER_EMPLOYEE_MISSING_ROLE, context(employees(), 'save', user(HR_ROLE))).Message).toBe(
                'Role refers to a record that does not exist in Roles.',
            );
            const restricted = WriteErrorForCaller(SQLSERVER_EMPLOYEE_MISSING_ROLE, context(employees(), 'save', user(STAFF_ROLE)));
            expect(restricted.Message).toBe(GENERIC_MISSING_REFERENCE_MESSAGE);
            expect(restricted.Errors).toEqual([]);
            expect(restricted.Violation).toEqual({ Kind: 'missing-reference', EntityName: 'Employees', FieldNames: [], RelatedEntityName: null });
        });

        it('gives a generic sentence for a missing reference it cannot place', () => {
            const msg = 'insert or update on table "UserRole" violates foreign key constraint "FK_UserRole_Role"';
            expect(WriteErrorForCaller(msg, context(userRoles(), 'save')).Message).toBe(GENERIC_MISSING_REFERENCE_MESSAGE);
        });
    });

    describe('other errors', () => {
        it('hides CHECK details even for unrestricted callers', () => {
            const msg = "Error executing SQL\n    Error: The INSERT statement conflicted with the CHECK constraint \"CK_User_Type\".\n    Query: EXEC spCreateUser @Type=N'Bogus'\n    Parameters: None";
            const out = WriteErrorForCaller(msg, context(users(), 'save'));
            expect(out.Message).toBe(genericWriteError);
            expect(out.Errors).toEqual([]);
        });

        it('still redacts echoed values for a caller field-level security restricts', () => {
            const msg = "Error executing SQL\n    Error: String or binary data would be truncated in table 'db.dbo.Employee', column 'Salary'. Truncated value: '90000'.\n    Query: EXEC spUpdateEmployee\n    Parameters: None";
            const out = WriteErrorForCaller(msg, context(employees(), 'save', user(STAFF_ROLE)));
            expect(out.Message).toBe(genericWriteError);
            expect(out.Message).not.toContain('90000');
            expect(out.Message).not.toContain('Query:');
        });

        it('preserves a framework refusal only when the entire message matches', () => {
            const message = 'UPDATE not allowed for entity MJ: Users';
            expect(WriteErrorForCaller(message, context(users(), 'save')).Message).toBe(message);
            expect(WriteErrorForCaller(message + ' in dbo.Users', context(users(), 'save')).Message).toBe(genericWriteError);
        });

        it.each([
            'null value in column "Name" of relation "Customer" violates not-null constraint',
            'Cannot insert the value NULL into column "Name", table "db.dbo.Customer"',
            'Trigger refused update on private.Customer',
            'Driver exception 50000',
        ])('does not expose driver text: %s', message => {
            expect(WriteErrorForCaller(message, context(users(), 'save'))).toEqual({
                Message: genericWriteError, Errors: [], Violation: null,
            });
        });

        it('does not read database wording inside the executed SQL as the error', () => {
            // A truncation on a row whose own data (here an earlier error, also in the audit JSON)
            // quotes a unique violation: the error is the truncation, not a duplicate.
            const stored = "Violation of UNIQUE KEY constraint ''UQ_User_Email''. Cannot insert duplicate key in object ''__mj.User''.";
            const msg = "Error executing SQL\n    Error: String or binary data would be truncated in table 'db.__mj.User', column 'Name'. Truncated value: 'x'.\n" +
                `    Query: EXEC [__mj].spUpdateUser @Name=N'x', @Notes=N'${stored}'; EXEC [__mj].spCreateRecordChange_Internal @FullRecordJSON=N'{"Notes":"${stored}"}'\n    Parameters: None`;
            const out = WriteErrorForCaller(msg, context(users(), 'save'));
            expect(out.Message).toBe(genericWriteError);
            expect(out.Message).not.toContain('already exists');
            expect(out.Violation).toBeNull();
        });
    });

    describe('the typed violation', () => {
        it('names the entity and key fields of a unique violation', () => {
            expect(WriteErrorForCaller(SQLSERVER_DUPLICATE_EMAIL, context(users(), 'save')).Violation).toEqual({
                Kind: 'unique', EntityName: 'MJ: Users', FieldNames: ['Email'], RelatedEntityName: null,
            });
        });

        it('keeps the kind but names no field field-level security hides', () => {
            const msg = "Violation of UNIQUE KEY constraint 'UQ_Employee_Email_Salary'. The duplicate key value is (a@example.com, 90000).";
            expect(WriteErrorForCaller(msg, context(employees(), 'save', user(STAFF_ROLE))).Violation).toEqual({
                Kind: 'unique', EntityName: 'Employees', FieldNames: [], RelatedEntityName: null,
            });
        });

        it('is still a unique violation when no key set matches (the generic sentence)', () => {
            const msg = "Cannot insert duplicate key row in object '__mj.User' with unique index 'IX_Unlisted'. The duplicate key value is (secret).";
            const out = WriteErrorForCaller(msg, context(users(), 'save'));
            expect(out.Message).toBe(GENERIC_UNIQUE_VIOLATION_MESSAGE);
            expect(out.Violation?.Kind).toBe('unique');
        });

        it('names the referencing entity of a blocked delete', () => {
            expect(WriteErrorForCaller(SQLSERVER_ROLE_IN_USE, context(roles(), 'delete')).Violation).toEqual({
                Kind: 'referenced', EntityName: 'MJ: Roles', FieldNames: [], RelatedEntityName: 'MJ: User Roles',
            });
        });

        it('names the foreign-key field and target entity of a missing reference', () => {
            const msg = 'The INSERT statement conflicted with the FOREIGN KEY constraint "FK_UserRole_Role". The conflict occurred in database "D", table "__mj.Role", column \'ID\'.';
            expect(WriteErrorForCaller(msg, context(userRoles(), 'save')).Violation).toEqual({
                Kind: 'missing-reference', EntityName: 'MJ: User Roles', FieldNames: ['RoleID'], RelatedEntityName: 'MJ: Roles',
            });
        });

        it('is null for any other error', () => {
            expect(WriteErrorForCaller('The INSERT statement conflicted with the CHECK constraint "CK_x".', context(users(), 'save')).Violation).toBeNull();
        });
    });

    describe('in a transaction group, whose one error reaches every item', () => {
        it('describes a blocked delete only to the item being deleted; the others were rolled back', () => {
            expect(WriteErrorForCaller(SQLSERVER_ROLE_IN_USE, groupItem(roles(), 'delete')).Message).toBe(
                "This Role can't be deleted because other records still reference it (User Roles via Role).",
            );
            const other = WriteErrorForCaller(SQLSERVER_ROLE_IN_USE, groupItem(employees(), 'delete'));
            expect(other.Message).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
            expect(other.Violation).toBeNull();
            expect(other.Errors).toEqual([]);
        });

        it('attributes a PostgreSQL blocked delete by the table it names', () => {
            const msg = 'update or delete on table "Role" violates foreign key constraint "FK_UserRole_RoleName" on table "UserRole"';
            expect(WriteErrorForCaller(msg, groupItem(roles(), 'delete')).Violation?.Kind).toBe('referenced');
            expect(WriteErrorForCaller(msg, groupItem(users(), 'delete')).Message).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
        });

        it('attributes a SQL Server unique violation by the table it names', () => {
            expect(WriteErrorForCaller(SQLSERVER_DUPLICATE_EMAIL, groupItem(users(), 'save')).Message).toBe('A User with this Email already exists.');
            expect(WriteErrorForCaller(SQLSERVER_DUPLICATE_EMAIL, groupItem(roles(), 'save')).Message).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
        });

        it('attributes a PostgreSQL unique violation by the entity that declares the key', () => {
            const msg = 'duplicate key value violates unique constraint "UQ_User_Email"';
            expect(IsUniqueViolation({ ConstraintViolation: WriteErrorForCaller(msg, groupItem(users(), 'save')).Violation })).toBe(true);
            expect(WriteErrorForCaller(msg, groupItem(employees(), 'save')).Message).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
        });

        it('attributes a missing reference to the item with a foreign key to the table named', () => {
            expect(WriteErrorForCaller(SQLSERVER_EMPLOYEE_MISSING_ROLE, groupItem(employees(), 'save')).Message).toBe(
                'Role refers to a record that does not exist in Roles.',
            );
            expect(WriteErrorForCaller(SQLSERVER_EMPLOYEE_MISSING_ROLE, groupItem(users(), 'save')).Message).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
        });

        it('describes the violation when the message does not say which item it concerns', () => {
            const msg = 'duplicate key value violates unique constraint "uq_nobody_declares"';
            expect(WriteErrorForCaller(msg, groupItem(roles(), 'save')).Message).toBe(GENERIC_UNIQUE_VIOLATION_MESSAGE);
            const unmappedTable = "Cannot insert duplicate key row in object 'audit.Unmapped' with unique index 'IX_x'. The duplicate key value is (1).";
            expect(WriteErrorForCaller(unmappedTable, groupItem(roles(), 'save')).Violation?.Kind).toBe('unique');
        });

        it('hides unrecognized database details on every transaction item', () => {
            const msg = 'The INSERT statement conflicted with the CHECK constraint "CK_x".';
            expect(WriteErrorForCaller(msg, groupItem(roles(), 'save')).Message).toBe(genericWriteError);
        });
    });
});

describe('ApplyCallerSafeWriteFailure', () => {
    it('records the caller message, field errors and typed violation on the result', () => {
        const result = new BaseEntityResult(false);
        ApplyCallerSafeWriteFailure(result, new Error(SQLSERVER_DUPLICATE_EMAIL), context(users(), 'save'));
        expect(result.Message).toBe('A User with this Email already exists.');
        expect(result.CompleteMessage).toBe('A User with this Email already exists.');
        expect(result.Errors?.map((e: { Source: string }) => e.Source)).toEqual(['Email']);
        expect(IsUniqueViolation(result)).toBe(true);
        expect(result.CompleteMessage).not.toMatch(/Query:|UQ_User_Email|qa-user-1/);
    });

    it('clears the typed violation for an error that is not one', () => {
        const result = new BaseEntityResult(false);
        ApplyCallerSafeWriteFailure(result, 'plain failure', context(users(), 'save'));
        expect(result.Message).toBe(genericWriteError);
        expect(result.ConstraintViolation).toBeNull();
        expect(IsConstraintViolation(result)).toBe(false);
    });
});

describe('access denied by the database', () => {
    const BLOCK_PREDICATE =
        "Error executing SQL\n    Error: The attempted operation failed because the target object 'MJ.__mj.AIAgentRequest' has a block predicate " +
        'that conflicts with this operation. If the operation is performed on a view, the block predicate might be enforced on the underlying table.';

    it.each([
        ['SQL Server block predicate (33504)', BLOCK_PREDICATE],
        ['SQL Server object permission (229)', "The INSERT permission was denied on the object 'AIAgentRequest', database 'MJ', schema '__mj'."],
        ['SQL Server column permission (230)', "The UPDATE permission was denied on the column 'Status' of the object 'Task', database 'MJ', schema '__mj'."],
        ['PostgreSQL row-level security', 'new row violates row-level security policy for table "AIAgentRequest"'],
        ['PostgreSQL permission', 'permission denied for table AIAgentRequest'],
    ])('recognises %s', (_name, message) => {
        const result = new BaseEntityResult(false);
        ApplyCallerSafeWriteFailure(result, new Error(message), context(users(), 'save'));
        expect(IsAccessDenied(result)).toBe(true);
    });

    it.each([
        ['a deadlock', 'Transaction (Process ID 60) was deadlocked on lock resources with another process and has been chosen as the deadlock victim.'],
        ['a timeout', 'Timeout: Request failed to complete in 15000ms'],
        ['a duplicate key', SQLSERVER_DUPLICATE_EMAIL],
        ['no message', ''],
    ])('does not mistake %s for it', (_name, message) => {
        const result = new BaseEntityResult(false);
        ApplyCallerSafeWriteFailure(result, new Error(message), context(users(), 'save'));
        expect(IsAccessDenied(result)).toBe(false);
    });

    it('ignores the wording when it only appears in the executed SQL', () => {
        const result = new BaseEntityResult(false);
        const message = "Error executing SQL\n    Error: Timeout\n    Query: EXEC [__mj].spCreateUser @Name=N'The INSERT permission was denied on the object'\n    Parameters: None";
        ApplyCallerSafeWriteFailure(result, new Error(message), context(users(), 'save'));
        expect(IsAccessDenied(result)).toBe(false);
    });

    it('is not claimed for the items of a failed transaction group', () => {
        const result = new BaseEntityResult(false);
        ApplyCallerSafeWriteFailure(result, new Error(BLOCK_PREDICATE), { ...context(users(), 'save'), SharedFailure: true });
        expect(IsAccessDenied(result)).toBe(false);
    });

    it('is false without a result', () => {
        expect(IsAccessDenied(null)).toBe(false);
        expect(IsAccessDenied({})).toBe(false);
        expect(ParseAccessDenied('')).toBe(false);
    });
});

describe('IsConstraintViolation / IsUniqueViolation', () => {
    const unique = { ConstraintViolation: { Kind: 'unique' as const, EntityName: 'MJ: Users', FieldNames: [], RelatedEntityName: null } };
    it('reads the typed violation, of any kind or the kind asked for', () => {
        expect(IsConstraintViolation(unique)).toBe(true);
        expect(IsConstraintViolation(unique, 'unique')).toBe(true);
        expect(IsConstraintViolation(unique, 'referenced')).toBe(false);
        expect(IsUniqueViolation(unique)).toBe(true);
    });

    it('is false without one', () => {
        expect(IsConstraintViolation(null)).toBe(false);
        expect(IsConstraintViolation(undefined)).toBe(false);
        expect(IsUniqueViolation({ ConstraintViolation: null })).toBe(false);
        expect(IsUniqueViolation({})).toBe(false);
    });
});

describe('ReadConstraintViolation', () => {
    it('rebuilds a violation that crossed a wire', () => {
        const wire = JSON.parse(JSON.stringify({ Kind: 'referenced', EntityName: 'MJ: Roles', FieldNames: [], RelatedEntityName: 'MJ: User Roles' }));
        expect(ReadConstraintViolation(wire)).toEqual({ Kind: 'referenced', EntityName: 'MJ: Roles', FieldNames: [], RelatedEntityName: 'MJ: User Roles' });
    });

    it('drops anything that is not of the shape', () => {
        expect(ReadConstraintViolation(null)).toBeNull();
        expect(ReadConstraintViolation('unique')).toBeNull();
        expect(ReadConstraintViolation({ Kind: 'check', EntityName: 'X' })).toBeNull();
        expect(ReadConstraintViolation({ Kind: 'unique' })).toBeNull();
        expect(ReadConstraintViolation({ Kind: 'unique', EntityName: 'X', FieldNames: ['A', 3], Extra: 'Query: x' })).toEqual({
            Kind: 'unique', EntityName: 'X', FieldNames: ['A'], RelatedEntityName: null,
        });
    });
});

describe('ParseConstraintViolation', () => {
    it('reads a SQL Server REFERENCE violation as the referencing table and column', () => {
        expect(ParseConstraintViolation(SQLSERVER_ROLE_IN_USE)).toEqual({
            Kind: 'referenced', ConstraintName: 'FK_UserRole_RoleName', IsPrimaryKey: false, Table: null,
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
