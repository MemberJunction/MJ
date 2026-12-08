/**
 * SQLServerDataProvider tells DatabaseProviderBase which save failures are duplicate keys, so a
 * duplicate is logged as one line rather than with the whole save batch (#7316).
 */
import { describe, it, expect } from 'vitest';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

interface Internals {
    UniqueKeyViolationConstraint(error: unknown): string | null;
}

// A bare prototype object: the method reads only its argument.
const provider = Object.create(SQLServerDataProvider.prototype) as Internals;

/** An mssql RequestError after executeSQLCore rewrote its message: `number` survives. */
const requestError = (number: number, driverMessage: string): Error =>
    Object.assign(new Error(`Error executing SQL\n    Error: ${driverMessage}\n    Query: INSERT INTO t ... 'x'`), { number });

describe('SQLServerDataProvider.UniqueKeyViolationConstraint', () => {
    it('names the constraint of a UNIQUE KEY / PRIMARY KEY violation (2627)', () => {
        const error = requestError(2627,
            "Violation of UNIQUE KEY constraint 'UQ_RecordGeoCode_EntityRecordLocation'. Cannot insert duplicate key in object '__mj.RecordGeoCode'. The duplicate key value is (a, b).");
        expect(provider.UniqueKeyViolationConstraint(error)).toBe('UQ_RecordGeoCode_EntityRecordLocation');
    });

    it('names the index of a unique index violation (2601)', () => {
        const error = requestError(2601,
            "Cannot insert duplicate key row in object '__mj.RecordGeoCode' with unique index 'IX_RecordGeoCode_Key'. The duplicate key value is (a).");
        expect(provider.UniqueKeyViolationConstraint(error)).toBe('IX_RecordGeoCode_Key');
    });

    it('returns an empty name for a duplicate whose message names nothing', () => {
        expect(provider.UniqueKeyViolationConstraint(requestError(2627, 'duplicate'))).toBe('');
    });

    it('never reads a name out of the echoed query, which can hold record values', () => {
        // A localized server message with no English "constraint '...'"; the rewritten message
        // still echoes the save SQL, whose literals match the pattern.
        const error = Object.assign(
            new Error("Error executing SQL\n    Error: Verletzung der UNIQUE KEY-Einschränkung\n    Query: UPDATE t SET Note = 'see constraint 'secret-value''"),
            { number: 2627 },
        );
        expect(provider.UniqueKeyViolationConstraint(error)).toBe('');
    });

    it('returns null for any other error: foreign key, permission, a plain Error, nothing', () => {
        expect(provider.UniqueKeyViolationConstraint(requestError(547, "conflicted with the FOREIGN KEY constraint 'FK_x'"))).toBeNull();
        expect(provider.UniqueKeyViolationConstraint(requestError(229, 'The SELECT permission was denied'))).toBeNull();
        expect(provider.UniqueKeyViolationConstraint(new Error("Violation of UNIQUE KEY constraint 'UQ_x'"))).toBeNull();
        expect(provider.UniqueKeyViolationConstraint(null)).toBeNull();
    });
});
