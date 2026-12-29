/**
 * A failed save is logged on the server. A duplicate key is logged as one short line, without the
 * save batch the driver's error carries: a caller that expects duplicates (insert, then load the
 * existing row) wrote that whole batch to the log on every attempt (#7316).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const logged = vi.hoisted(() => [] as unknown[]);

vi.mock('../generic/logging', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../generic/logging')>();
    return { ...actual, LogError: (message: unknown) => { logged.push(message); } };
});

import { DatabaseProviderBase } from '../generic/databaseProviderBase';
import type { BaseEntity } from '../generic/baseEntity';

/** The members under test. A bare prototype object is enough: neither touches provider state. */
interface SaveFailureLogInternals {
    logSaveFailure(error: unknown, entity: BaseEntity): void;
    UniqueKeyViolationConstraint(error: unknown): string | null;
}

abstract class DuplicateAwareProvider extends DatabaseProviderBase {
    protected override UniqueKeyViolationConstraint(error: unknown): string | null {
        return (error as { duplicateOf?: string }).duplicateOf ?? null;
    }
}

const SAVE_BATCH = 'DECLARE @ResultTable TABLE (...); INSERT INTO [__mj].[RecordGeoCode] ... -- thousands of characters';
const entity = (isSaved: boolean): BaseEntity =>
    ({ IsSaved: isSaved, EntityInfo: { Name: 'MJ: Record Geo Codes' } }) as unknown as BaseEntity;
const driverError = (duplicateOf?: string): Error =>
    Object.assign(new Error(`Error executing SQL\n    Error: Violation of UNIQUE KEY constraint\n    Query: ${SAVE_BATCH}`), { duplicateOf });

const provider = (cls: abstract new () => DatabaseProviderBase): SaveFailureLogInternals =>
    Object.create(cls.prototype) as SaveFailureLogInternals;

beforeEach(() => {
    logged.length = 0;
});

describe('DatabaseProviderBase.logSaveFailure', () => {
    it('logs a duplicate key as one line naming the entity and constraint, without the save batch', () => {
        provider(DuplicateAwareProvider).logSaveFailure(driverError('UQ_RecordGeoCode_EntityRecordLocation'), entity(false));

        expect(logged).toHaveLength(1);
        expect(logged[0]).toBe(
            "Create of a 'MJ: Record Geo Codes' record failed: duplicate key (constraint UQ_RecordGeoCode_EntityRecordLocation). " +
            "The save SQL is left out of this line; the caller's result has the error."
        );
        expect(String(logged[0])).not.toContain('INSERT INTO');
    });

    it('says so when the driver did not name the constraint, and says Update for a saved record', () => {
        provider(DuplicateAwareProvider).logSaveFailure(driverError(''), entity(true));

        expect(String(logged[0])).toMatch(/^Update of a 'MJ: Record Geo Codes' record failed: duplicate key \(constraint not named\)/);
    });

    it('logs any other failure in full, the error object itself', () => {
        const error = driverError(undefined);
        provider(DuplicateAwareProvider).logSaveFailure(error, entity(false));

        expect(logged).toEqual([error]);
    });

    it('logs every failure in full when the provider does not recognise duplicates (the base default)', () => {
        abstract class PlainProvider extends DatabaseProviderBase {}
        const error = driverError('UQ_x');
        expect(provider(PlainProvider).UniqueKeyViolationConstraint(error)).toBeNull();

        provider(PlainProvider).logSaveFailure(error, entity(false));

        expect(logged).toEqual([error]);
    });
});
