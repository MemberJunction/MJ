/**
 * What a caller sees of a failed save or delete: the database's message, without the SQL the
 * provider ran.
 */
import { describe, it, expect } from 'vitest';
import { ContainsExecutedSQL, SaveErrorMessageForUser, StripExecutedSQL, UnwrapSQLExecutionError } from '../generic/constraintErrorRedaction';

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

    it('drops the executed SQL and its wrapper, keeping the database message', () => {
        const withSQL = `Error executing SQL\n    Error: ${msg}\n    Query: EXEC spUpdate @FullRecordJSON=N'{"Salary":90000}'\n    Parameters: None`;
        expect(SaveErrorMessageForUser(withSQL)).toBe(msg);
    });

    it('drops the SQL a save error carries inline', () => {
        expect(SaveErrorMessageForUser("SQL Error: Error creating new record, no rows returned from SQL: DECLARE @Email NVARCHAR(MAX) = N'a@example.com'")).toBe(
            'SQL Error: Error creating new record, no rows returned from SQL:',
        );
    });

    it('keeps a transaction group lead-in but not the SQL behind it', () => {
        const withSQL = `Transaction rolled back due to operation failure: Error executing SQL\n    Error: boom\n    Query: EXEC spDelete\n    Parameters: None`;
        expect(SaveErrorMessageForUser(withSQL)).toBe('Transaction rolled back due to operation failure: boom');
    });

    it('leaves a message without SQL unchanged', () => {
        expect(SaveErrorMessageForUser(msg)).toBe(msg);
    });
});
