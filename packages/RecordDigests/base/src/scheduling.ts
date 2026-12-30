/**
 * @fileoverview Deterministic hash-based evenly-spread calendar slot assignment and explicit
 * civil `LastDay` period evaluation for Record Processes.
 * @module @memberjunction/record-digests-base
 */

import { ComputeSha256Hex } from './hashing.js';
import type {
    RecordProcessScheduleMode,
    RecordProcessSchedulePeriodInfo,
} from './types.js';

const UINT64_DIVISOR = 1n << 64n; // Exact 2^64 denominator for uniform unsigned 64-bit slot mapping
const DAYS_IN_WEEK = 7; // ISO calendar week length

/**
 * Computes the last civil day (28, 29, 30, or 31) of the given 1-based month, handling leap years.
 */
export function ComputeLastDayOfMonth(year: number, month1Based: number): number {
    return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

/**
 * Computes the total number of calendar days in a quarter (Q1: 90/91, Q2: 91, Q3: 92, Q4: 92).
 */
export function ComputeDaysInQuarter(year: number, quarter1Based: number): number {
    const startMonth = (quarter1Based - 1) * 3 + 1;
    return (
        ComputeLastDayOfMonth(year, startMonth) +
        ComputeLastDayOfMonth(year, startMonth + 1) +
        ComputeLastDayOfMonth(year, startMonth + 2)
    );
}

/**
 * Deterministically assigns a record to a 0-based slot in `[0, slotCount - 1]` using
 * `offset = (u * D) div 2^64` where `u` is the unsigned 64-bit prefix of SHA-256 over
 * `(seed, normalizedEntityID, normalizedRecordID)`.
 *
 * Invariant: list size, list ordering, and inserting/removing other list members NEVER shift
 * an existing record's assigned slot.
 */
export function ComputeSpreadSlot(
    seed: string,
    entityId: string,
    recordId: string,
    slotCount: number,
): number {
    if (!Number.isInteger(slotCount) || slotCount <= 0) {
        throw new Error(`slotCount must be a positive integer; received ${slotCount}`);
    }
    if (slotCount === 1) {
        return 0;
    }
    const normalizedInput = `${seed.trim()}|${entityId.trim().toLowerCase()}|${recordId.trim().toLowerCase()}`;
    const digestHex = ComputeSha256Hex(normalizedInput);
    const u64 = BigInt('0x' + digestHex.slice(0, 16));
    const offset = (u64 * BigInt(slotCount)) / UINT64_DIVISOR;
    return Number(offset);
}

/** Computes a histogram of record counts per slot for UI preview and operational verification. */
export function ComputeSpreadDistribution(
    seed: string,
    entityId: string,
    recordIds: readonly string[],
    slotCount: number,
): number[] {
    const buckets = new Array<number>(slotCount).fill(0);
    for (const recordId of recordIds) {
        const slot = ComputeSpreadSlot(seed, entityId, recordId, slotCount);
        buckets[slot] += 1;
    }
    return buckets;
}

/** Extracts civil year/month/day/weekday in an IANA timezone cleanly across DST transitions. */
function getCivilDateParts(referenceDate: Date, timezone: string): {
    year: number;
    month: number;
    day: number;
    dayOfWeek: number;
} {
    const tz = timezone.trim() || 'UTC';
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
    });
    const parts = formatter.formatToParts(referenceDate);
    const year = Number(parts.find((p) => p.type === 'year')?.value ?? referenceDate.getUTCFullYear());
    const month = Number(parts.find((p) => p.type === 'month')?.value ?? referenceDate.getUTCMonth() + 1);
    const day = Number(parts.find((p) => p.type === 'day')?.value ?? referenceDate.getUTCDate());
    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
    const weekdayMap: Record<string, number> = {
        Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6,
    };
    return { year, month, day, dayOfWeek: weekdayMap[weekdayStr] ?? 0 };
}

/**
 * Resolves the active calendar period key, slot index, slot count, and unique occurrence key
 * for a Record Process schedule mode in the configured timezone.
 */
export function ResolveSchedulePeriodInfo(
    scheduleMode: RecordProcessScheduleMode,
    referenceDate: Date,
    timezone: string = 'UTC',
): RecordProcessSchedulePeriodInfo {
    const { year, month, day, dayOfWeek } = getCivilDateParts(referenceDate, timezone);
    const daysInMonth = ComputeLastDayOfMonth(year, month);
    const isLastDay = day === daysInMonth;
    const monthStr = String(month).padStart(2, '0');
    const dayStr = String(day).padStart(2, '0');

    switch (scheduleMode) {
        case 'LastDay': {
            const periodKey = `${year}-${monthStr}`;
            return {
                PeriodKey: periodKey,
                SlotIndex: 0,
                SlotCount: 1,
                OccurrenceKey: `LastDay:${periodKey}`,
                IsLastDayOfMonth: isLastDay,
                LocalYear: year,
                LocalMonth: month,
                LocalDay: day,
            };
        }
        case 'Evenly Spread Weekly': {
            const monday = new Date(Date.UTC(year, month - 1, day - dayOfWeek));
            const weekKey = `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
            return {
                PeriodKey: `W:${weekKey}`,
                SlotIndex: dayOfWeek,
                SlotCount: DAYS_IN_WEEK,
                OccurrenceKey: `Weekly:${weekKey}:slot:${dayOfWeek}`,
                IsLastDayOfMonth: isLastDay,
                LocalYear: year,
                LocalMonth: month,
                LocalDay: day,
            };
        }
        case 'Evenly Spread Monthly': {
            const periodKey = `${year}-${monthStr}`;
            const slotIndex = day - 1;
            return {
                PeriodKey: periodKey,
                SlotIndex: slotIndex,
                SlotCount: daysInMonth,
                OccurrenceKey: `Monthly:${periodKey}:slot:${slotIndex}`,
                IsLastDayOfMonth: isLastDay,
                LocalYear: year,
                LocalMonth: month,
                LocalDay: day,
            };
        }
        case 'Evenly Spread Quarterly': {
            const quarter = Math.floor((month - 1) / 3) + 1;
            const startMonth = (quarter - 1) * 3 + 1;
            let dayOffset = day - 1;
            for (let m = startMonth; m < month; m++) {
                dayOffset += ComputeLastDayOfMonth(year, m);
            }
            const slotCount = ComputeDaysInQuarter(year, quarter);
            const periodKey = `${year}-Q${quarter}`;
            return {
                PeriodKey: periodKey,
                SlotIndex: dayOffset,
                SlotCount: slotCount,
                OccurrenceKey: `Quarterly:${periodKey}:slot:${dayOffset}`,
                IsLastDayOfMonth: isLastDay,
                LocalYear: year,
                LocalMonth: month,
                LocalDay: day,
            };
        }
        case 'Cron':
        default: {
            const hh = String(referenceDate.getUTCHours()).padStart(2, '0');
            const mm = String(referenceDate.getUTCMinutes()).padStart(2, '0');
            const periodKey = `${year}-${monthStr}-${dayStr}`;
            return {
                PeriodKey: periodKey,
                SlotIndex: 0,
                SlotCount: 1,
                OccurrenceKey: `Cron:${periodKey}T${hh}:${mm}Z`,
                IsLastDayOfMonth: isLastDay,
                LocalYear: year,
                LocalMonth: month,
                LocalDay: day,
            };
        }
    }
}
