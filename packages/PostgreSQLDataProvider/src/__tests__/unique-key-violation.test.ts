/**
 * PostgreSQLDataProvider tells DatabaseProviderBase which save failures are duplicate keys, so a
 * duplicate is logged as one line rather than with the whole save batch (#7316).
 */
import { describe, it, expect } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider';

interface Internals {
    UniqueKeyViolationConstraint(error: unknown): string | null;
}

// A bare prototype object: the method reads only its argument.
const provider = Object.create(PostgreSQLDataProvider.prototype) as Internals;

/** A node-postgres DatabaseError: SQLSTATE in `code`, the constraint's name in `constraint`. */
const pgError = (code: string, constraint?: string): Error =>
    Object.assign(new Error('duplicate key value violates unique constraint'), { code, constraint });

describe('PostgreSQLDataProvider.UniqueKeyViolationConstraint', () => {
    it('names the constraint of a unique_violation (23505)', () => {
        expect(provider.UniqueKeyViolationConstraint(pgError('23505', 'UQ_RecordGeoCode_EntityRecordLocation')))
            .toBe('UQ_RecordGeoCode_EntityRecordLocation');
    });

    it('returns an empty name when the driver gives none', () => {
        expect(provider.UniqueKeyViolationConstraint(pgError('23505'))).toBe('');
    });

    it('returns null for any other error', () => {
        expect(provider.UniqueKeyViolationConstraint(pgError('23503', 'FK_x'))).toBeNull();
        expect(provider.UniqueKeyViolationConstraint(new Error('boom'))).toBeNull();
        expect(provider.UniqueKeyViolationConstraint(null)).toBeNull();
    });
});
