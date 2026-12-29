import { describe, expect, it } from 'vitest';
import { IsDeadlockError, IsLostInsertRaceError, IsUniqueConstraintError } from '../generic/uniqueConstraint.js';

describe('IsUniqueConstraintError', () => {
    it('isUniqueConstraintError recognizes SQL Server and PostgreSQL unique violations', () => {
        // SQL Server 2627 & 2601 & UQ_User_Email
        expect(
            IsUniqueConstraintError(
                "Violation of UNIQUE KEY constraint 'UQ_User_Email'. Cannot insert duplicate key in object 'dbo.User'."
            )
        ).toBe(true);
        expect(
            IsUniqueConstraintError(
                "Cannot insert duplicate key row in object 'dbo.User' with unique index 'UQ_User_Email'."
            )
        ).toBe(true);
        expect(IsUniqueConstraintError('RequestError: Error 2627')).toBe(true);
        expect(IsUniqueConstraintError('RequestError: Error 2601')).toBe(true);
        expect(IsUniqueConstraintError('UQ_User_Email')).toBe(true);

        // PostgreSQL 23505 & duplicate key
        expect(
            IsUniqueConstraintError('duplicate key value violates unique constraint "UQ_User_Email"')
        ).toBe(true);
        expect(IsUniqueConstraintError('SQLSTATE 23505')).toBe(true);
        expect(IsUniqueConstraintError('duplicate key')).toBe(true);

        // Unrelated errors
        expect(IsUniqueConstraintError('')).toBe(false);
        expect(IsUniqueConstraintError('The INSERT statement conflicted with the FOREIGN KEY constraint "FK_x".')).toBe(
            false
        );
        expect(IsUniqueConstraintError('SQLSTATE 23503: insert or update violates foreign key constraint')).toBe(false);
        expect(IsUniqueConstraintError('Connection timeout expired')).toBe(false);
    });
});

describe('IsDeadlockError / IsLostInsertRaceError', () => {
    const sqlServerDeadlock =
        'Transaction (Process ID 71) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.';

    it('recognizes SQL Server 1205 and PostgreSQL 40P01 deadlocks', () => {
        expect(IsDeadlockError(sqlServerDeadlock)).toBe(true);
        expect(IsDeadlockError('deadlock detected')).toBe(true);
        expect(IsDeadlockError('SQLSTATE 40P01')).toBe(true);
    });

    it('does not match unrelated errors or a bare 1205', () => {
        expect(IsDeadlockError('')).toBe(false);
        expect(IsDeadlockError('Process ID 1205 timed out')).toBe(false);
        expect(IsDeadlockError("Violation of UNIQUE KEY constraint 'UQ_User_Email'.")).toBe(false);
        expect(IsDeadlockError('Connection timeout expired')).toBe(false);
    });

    it('a lost insert race is a unique violation or a deadlock, nothing else', () => {
        expect(IsLostInsertRaceError(sqlServerDeadlock)).toBe(true);
        expect(IsLostInsertRaceError("Violation of UNIQUE KEY constraint 'UQ_User_Email'.")).toBe(true);
        expect(IsLostInsertRaceError('The INSERT statement conflicted with the FOREIGN KEY constraint "FK_x".')).toBe(false);
    });
});
