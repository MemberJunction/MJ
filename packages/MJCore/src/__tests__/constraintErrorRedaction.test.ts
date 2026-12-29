/**
 * Constraint errors returned to a caller must not carry the value of a column field-level
 * security withholds from them. A duplicate-key error on a unique index lists every value in
 * the index, so a caller denied one of those columns would read its stored value in the error.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import {
    ContainsExecutedSQL,
    RedactConstraintValues,
    REDACTED_CONSTRAINT_VALUES,
    SaveErrorMessageForUser,
    StripExecutedSQL,
    UnwrapSQLExecutionError,
} from '../generic/constraintErrorRedaction';

const HR_ROLE = 'A0000000-0000-0000-0000-000000000001';
const STAFF_ROLE = 'A0000000-0000-0000-0000-000000000002';

describe('RedactConstraintValues', () => {
    it('removes the SQL Server unique key value list and keeps the constraint name', () => {
        const msg = "Violation of UNIQUE KEY constraint 'UQ_Employee_Email_Salary'. Cannot insert duplicate key in object 'dbo.Employee'. The duplicate key value is (a@example.com, 90000).";
        const out = RedactConstraintValues(msg);
        expect(out).toContain('UQ_Employee_Email_Salary');
        expect(out).toContain(`The duplicate key value is ${REDACTED_CONSTRAINT_VALUES}`);
        expect(out).not.toContain('90000');
        expect(out).not.toContain('a@example.com');
    });

    it('removes the SQL Server unique index value list, including values with parentheses', () => {
        const msg = "Cannot insert duplicate key row in object 'dbo.Employee' with unique index 'IX_Employee_Code'. The duplicate key value is (A (1), secret).";
        const out = RedactConstraintValues(msg);
        expect(out).toContain('IX_Employee_Code');
        expect(out).not.toContain('secret');
        expect(out).not.toContain('A (1)');
    });

    it('removes the SQL Server truncated value', () => {
        const msg = "String or binary data would be truncated in table 'db.dbo.Employee', column 'Notes'. Truncated value: 'confidential'.";
        const out = RedactConstraintValues(msg);
        expect(out).toContain("column 'Notes'");
        expect(out).not.toContain('confidential');
    });

    it('removes PostgreSQL duplicate-key values and keeps the column names', () => {
        const msg = 'duplicate key value violates unique constraint "uq_employee_email_salary"\nKey ("Email", "Salary")=(a@example.com, 90000) already exists.';
        const out = RedactConstraintValues(msg);
        expect(out).toContain('uq_employee_email_salary');
        expect(out).toContain(`Key ("Email", "Salary")=${REDACTED_CONSTRAINT_VALUES} already exists.`);
        expect(out).not.toContain('90000');
    });

    it('removes PostgreSQL foreign-key detail values', () => {
        const msg = 'insert or update on table "employee" violates foreign key constraint "fk_dept"\nKey ("DepartmentID")=(42) is not present in table "department".';
        const out = RedactConstraintValues(msg);
        expect(out).toContain('fk_dept');
        expect(out).not.toContain('(42)');
    });

    it('removes the PostgreSQL failing row of a check constraint', () => {
        const msg = 'new row for relation "employee" violates check constraint "ck_salary"\nFailing row contains (1, a@example.com, 90000).';
        const out = RedactConstraintValues(msg);
        expect(out).toContain('ck_salary');
        expect(out).toContain(`Failing row contains ${REDACTED_CONSTRAINT_VALUES}`);
        expect(out).not.toContain('90000');
    });

    it('leaves a SQL Server check-constraint message, which carries no values, unchanged', () => {
        const msg = 'The INSERT statement conflicted with the CHECK constraint "CK_Salary". The conflict occurred in database "db", table "dbo.Employee", column \'Salary\'.';
        expect(RedactConstraintValues(msg)).toBe(msg);
    });

    it('leaves an empty message alone', () => {
        expect(RedactConstraintValues('')).toBe('');
    });

    it('removes a value that contains a line break, and everything after it', () => {
        const msg = "Cannot insert duplicate key row in object 'dbo.Employee' with unique index 'IX_Employee_Note'. The duplicate key value is (a@example.com, line one\nsecret line two).\nThe statement has been terminated.";
        const out = RedactConstraintValues(msg);
        expect(out).toContain('IX_Employee_Note');
        expect(out).toContain(`The duplicate key value is ${REDACTED_CONSTRAINT_VALUES}`);
        expect(out).not.toContain('line one');
        expect(out).not.toContain('secret line two');
    });

    it('removes a truncated value that contains a line break', () => {
        const msg = "String or binary data would be truncated in table 'db.dbo.Employee', column 'Notes'. Truncated value: 'first\nconfidential'.";
        const out = RedactConstraintValues(msg);
        expect(out).toContain("column 'Notes'");
        expect(out).not.toContain('first');
        expect(out).not.toContain('confidential');
    });

    it('removes PostgreSQL key values of an expression index', () => {
        const msg = 'duplicate key value violates unique constraint "uq_employee_email"\nKey (lower("Email"::text))=(a@example.com) already exists.';
        const out = RedactConstraintValues(msg);
        expect(out).toContain('Key (lower("Email"::text))=' + REDACTED_CONSTRAINT_VALUES + ' already exists.');
        expect(out).not.toContain('a@example.com');
    });

    it('withholds a PostgreSQL key value list that has no recognised ending', () => {
        const msg = 'conflicting key value violates exclusion constraint "ex_booking"\nKey (room, during)=(12, secret) conflicts with existing key (room, during)=(12, other).';
        const out = RedactConstraintValues(msg);
        expect(out).toContain('ex_booking');
        expect(out).not.toContain('secret');
        expect(out).not.toContain('other');
    });

    it('handles a long run of repeated labels without a closing character', () => {
        for (const msg of ['The duplicate key value is ('.repeat(20000), 'Key (a)=(1) '.repeat(20000), 'Key (Key ('.repeat(20000)]) {
            const started = Date.now();
            RedactConstraintValues(msg);
            expect(Date.now() - started).toBeLessThan(1000);
        }
        expect(RedactConstraintValues('Key (Key ('.repeat(20000))).toBe('Key (Key ('.repeat(20000));
    });
});

function employees(enableFieldLevelSecurity = true): EntityInfo {
    const field = (name: string, i: number, staffRead: 'Allow' | 'Deny') => ({
        ID: `F-${name}`, EntityID: 'E-Emp', Sequence: i, Name: name, Entity: 'Employees', Type: 'nvarchar',
        IsPrimaryKey: name === 'ID',
        EntityFieldPermissions: [
            { ID: `P-${name}-hr`, EntityFieldID: `F-${name}`, RoleID: HR_ROLE, ReadAccess: 'Allow', UpdateAccess: 'Allow', CreateAccess: 'Allow' },
            { ID: `P-${name}-staff`, EntityFieldID: `F-${name}`, RoleID: STAFF_ROLE, ReadAccess: staffRead, UpdateAccess: 'No Access', CreateAccess: 'No Access' },
        ],
    });
    return new EntityInfo({
        ID: 'E-Emp', Name: 'Employees', SchemaName: 'dbo', BaseTable: 'Employee', BaseView: 'vwEmployees',
        EnableFieldLevelSecurity: enableFieldLevelSecurity, Permissions: [],
        Fields: [field('ID', 1, 'Allow'), field('Email', 2, 'Allow'), field('Salary', 3, 'Deny')],
    });
}

function user(roleID: string): UserInfo {
    const u = new UserInfo();
    u.ID = `U-${roleID}`;
    u.Name = 'Test User';
    u.IsActive = true;
    (u as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: u.ID, RoleID: roleID, Role: 'R' })];
    return u;
}

describe('StripExecutedSQL', () => {
    it('cuts the message at the Query line', () => {
        expect(StripExecutedSQL('Error executing SQL\n    Error: boom\n    Query: SELECT 1\n    Parameters: None')).toBe('Error executing SQL\n    Error: boom');
    });

    it('cuts the SQL a provider puts inline after a save that returned no rows', () => {
        expect(StripExecutedSQL("SQL Error: Error updating record, no MATCHING rows found within the database: EXEC spUpdate @Salary=90000")).toBe(
            'SQL Error: Error updating record, no MATCHING rows found within the database:',
        );
        expect(StripExecutedSQL("SQL Error: Error creating new record, no rows returned from SQL: EXEC spCreate @Salary=90000")).toBe(
            'SQL Error: Error creating new record, no rows returned from SQL:',
        );
    });

    it('leaves a message without SQL unchanged', () => {
        expect(StripExecutedSQL('boom')).toBe('boom');
    });
});

describe('ContainsExecutedSQL', () => {
    it('recognizes the provider wrapper and the inline save lead-ins', () => {
        expect(ContainsExecutedSQL('Error executing SQL\n    Error: boom\n    Query: SELECT 1')).toBe(true);
        expect(ContainsExecutedSQL('SQL Error: Error creating new record, no rows returned from SQL: EXEC spCreate')).toBe(true);
    });

    it('does not flag other text, even a line that starts with Query:', () => {
        expect(ContainsExecutedSQL('Agent failed\nQuery: what were sales last week?')).toBe(false);
        expect(ContainsExecutedSQL('')).toBe(false);
    });
});

describe('UnwrapSQLExecutionError', () => {
    it("removes the provider's wrapper and keeps the database's message", () => {
        expect(UnwrapSQLExecutionError('Error executing SQL\n    Error: boom\n    Preceding errors: a | b')).toBe('boom\n    Preceding errors: a | b');
    });

    it('leaves a message without the wrapper unchanged', () => {
        expect(UnwrapSQLExecutionError('Error executing SQL went sideways')).toBe('Error executing SQL went sideways');
        expect(UnwrapSQLExecutionError('boom')).toBe('boom');
        expect(UnwrapSQLExecutionError('')).toBe('');
    });
});

describe('SaveErrorMessageForUser', () => {
    const msg = "Violation of UNIQUE KEY constraint 'UQ_x'. The duplicate key value is (a@example.com, 90000).";

    it('redacts for a caller denied a column of the entity', () => {
        expect(SaveErrorMessageForUser(msg, employees(), user(STAFF_ROLE))).not.toContain('90000');
    });

    it('keeps the full message for a caller with no denials', () => {
        expect(SaveErrorMessageForUser(msg, employees(), user(HR_ROLE))).toBe(msg);
    });

    it('keeps the full message when field-level security is off for the entity', () => {
        expect(SaveErrorMessageForUser(msg, employees(false), user(STAFF_ROLE))).toBe(msg);
    });

    it('drops the executed SQL, which can carry stored values, for a caller denied a column', () => {
        const withSQL = `Error executing SQL\n    Error: ${msg}\n    Query: EXEC spUpdate @FullRecordJSON=N'{"Salary":90000}'\n    Parameters: None`;
        const out = SaveErrorMessageForUser(withSQL, employees(), user(STAFF_ROLE));
        expect(out).toContain('UQ_x');
        expect(out).not.toContain('Query:');
        expect(out).not.toContain('90000');
    });

    it('drops the executed SQL and its wrapper for a caller with no denials too', () => {
        const withSQL = `Error executing SQL\n    Error: ${msg}\n    Query: EXEC spUpdate @FullRecordJSON=N'{"Salary":90000}'\n    Parameters: None`;
        const out = SaveErrorMessageForUser(withSQL, employees(), user(HR_ROLE));
        expect(out).toBe(msg);
    });

    it('drops the executed SQL when field-level security is off for the entity', () => {
        const withSQL = `Error executing SQL\n    Error: ${msg}\n    Query: DECLARE @Email_1 NVARCHAR(MAX) = N'a@example.com'\n    Parameters: None`;
        const out = SaveErrorMessageForUser(withSQL, employees(false), user(STAFF_ROLE));
        expect(out).toBe(msg);
        expect(out).not.toContain('DECLARE');
    });

    it('keeps a transaction group lead-in but not the SQL behind it', () => {
        const withSQL = `Transaction rolled back due to operation failure: Error executing SQL\n    Error: boom\n    Query: EXEC spDelete\n    Parameters: None`;
        expect(SaveErrorMessageForUser(withSQL, employees(false), undefined)).toBe('Transaction rolled back due to operation failure: boom');
    });

    it('redacts when there is no user to check against', () => {
        expect(SaveErrorMessageForUser(msg, employees(), undefined)).not.toContain('90000');
    });
});
