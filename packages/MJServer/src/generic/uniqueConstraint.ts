/**
 * True when an error message reads as a unique-key / unique-constraint violation from SQL Server
 * (errors 2627 / 2601, `UQ_User_Email`, `UNIQUE KEY constraint`, `Cannot insert duplicate key`)
 * or PostgreSQL (SQLSTATE `23505`, `duplicate key`, `unique constraint`).
 *
 * When a `BaseEntity.Save()` catches a violation and returns `false` through a real database
 * provider, `LatestResult.ConstraintViolation` carries the typed classification (see
 * `IsUniqueViolation`); when the error is thrown or surfaced as driver/test text in
 * `LatestResult.CompleteMessage`, this helper matches the message directly.
 */
export function IsUniqueConstraintError(message: string): boolean {
    return /unique key|unique constraint|duplicate key|cannot insert duplicate|duplicate entry|uq_user_email|2627|2601|23505/i.test(
        message
    );
}

/**
 * True when an error message reads as the database aborting the statement to break a lock cycle:
 * SQL Server error 1205 ("... was deadlocked on lock resources ... chosen as the deadlock victim")
 * or PostgreSQL SQLSTATE `40P01` (`deadlock detected`). Matches on the phrases and the SQLSTATE,
 * never on the bare number 1205, which also appears in process IDs and row counts.
 *
 * Two concurrent inserts of the same unique key can end this way instead of with a unique-key
 * violation, so a caller that retries a lost insert race must treat both the same way.
 */
export function IsDeadlockError(message: string): boolean {
    return /deadlocked|deadlock victim|deadlock detected|40P01/i.test(message);
}

/**
 * True when a failed insert lost a race with a concurrent writer of the same row: a unique-key
 * violation ({@link IsUniqueConstraintError}) or a deadlock victim ({@link IsDeadlockError}).
 */
export function IsLostInsertRaceError(message: string): boolean {
    return IsUniqueConstraintError(message) || IsDeadlockError(message);
}
