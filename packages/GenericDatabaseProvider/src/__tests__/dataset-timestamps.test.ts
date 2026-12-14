import { describe, expect, it } from 'vitest';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

// The scan is independent of SQL dialect and requires no database connection.
abstract class DatasetClock extends GenericDatabaseProvider {
    public static Latest(rows: Record<string, Date | string | null>[], item: Record<string, Date | string> = {}): Date {
        return this.prototype.computeLatestUpdateDate(rows, 'Stamp', item);
    }
}

describe('dataset timestamps on cache hits and misses', () => {
    it('keeps the same milliseconds for native dates and Redis ISO text on frozen rows', () => {
        const driver = Object.freeze(new Date('2026-03-11T17:18:20.994Z'));
        const rows = [Object.freeze({ Stamp: driver })];
        expect(DatasetClock.Latest(rows).toISOString()).toBe(driver.toISOString());
        expect(DatasetClock.Latest(rows)).toEqual(DatasetClock.Latest([{ Stamp: driver.toISOString() }]));
        const text = { Stamp: '2026-03-11T17:18:20.432Z' };
        expect(DatasetClock.Latest([...rows, text]).toISOString()).toBe(driver.toISOString());
        expect(DatasetClock.Latest([text, ...rows]).toISOString()).toBe(driver.toISOString());
        driver.setTime(Date.parse('2026-03-11T17:18:21.730Z'));
        expect(DatasetClock.Latest(rows).toISOString()).toBe('2026-03-11T17:18:21.730Z');
    });

    it('keeps the previous floor, invalid date behavior and custom conversions', () => {
        const invalid = { DatasetUpdatedAt: 'invalid', DatasetItemUpdatedAt: '2026-11-01' };
        expect(DatasetClock.Latest([{ Stamp: new Date(NaN) }, { Stamp: null }], invalid)).toEqual(new Date(1900, 1, 1));
        const adapted = Object.assign(new Date(0), { toString: () => '2026-04-12T07:55:03.514Z' });
        const custom = Object.defineProperty(new Date(0), Symbol.toPrimitive, { value: () => '2026-05-01' });
        for (const date of [new Date(-1), new Date(0), new Date('9999-12-31T23:59:59.745Z')]) {
            expect(DatasetClock.Latest([{ Stamp: date }])).toEqual(date);
        }
        for (const date of [adapted, custom]) {
            const parsed = new Date(String(date));
            expect(DatasetClock.Latest([{ Stamp: date }])).toEqual(parsed > new Date(1900, 1, 1) ? parsed : new Date(1900, 1, 1));
        }
    });
});
