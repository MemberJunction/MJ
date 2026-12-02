/**
 * Effective-date parsing, inclusive window evaluation, and formatting helpers for
 * `MJ: Graph Concepts` (`EffectiveFrom` / `EffectiveTo`, Decision D16 / MJ #6998).
 *
 * Ruling (D16): An expired concept stays `Status = 'Approved'` (never auto-deprecated).
 * The engine and resolvers answer as of today (`new Date()`) unless given an explicit `AsOfDate`.
 */

import { LogError } from '@memberjunction/core';

/** Accepted input shape for an effective-date bound or `AsOfDate` query timestamp. */
export type EffectiveDateInput = Date | string | null | undefined;

/** Result of parsing an `AsOfDate` parameter. */
export interface ParsedAsOfDate {
    Valid: boolean;
    Date: Date;
    /** `true` when the input was a date-only ISO string (`'YYYY-MM-DD'`), representing the full UTC calendar day. */
    IsDateOnly: boolean;
}

const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_WITH_OFFSET_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/;
const END_OF_DAY_HOURS = 23; // Final UTC hour of an inclusive calendar day
const END_OF_DAY_MINUTES = 59; // Final UTC minute of an inclusive calendar day
const END_OF_DAY_SECONDS = 59; // Final UTC second of an inclusive calendar day
const END_OF_DAY_MS = 999; // Final UTC millisecond of an inclusive calendar day
const MAX_CLOCK_HOUR = 23; // Highest valid 24-hour clock hour
const MAX_CLOCK_MIN_SEC = 59; // Highest valid clock minute or second

interface ParsedDateInternal {
    Valid: boolean;
    Date: Date;
    IsDateOnly: boolean;
}

/**
 * Validate that `(year, month, day)` is a real Gregorian calendar date (e.g. rejects `'2024-02-30'`).
 *
 * Note (Finding 313): `Date.UTC(year, ...)` maps numeric years `0..99` to `1900..1999`, so the
 * `candidate.getUTCFullYear() !== year` check intentionally rejects years `0000–0099`.
 */
function buildUtcCalendarDate(year: number, month: number, day: number, endOfDay: boolean): Date | null {
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }
    const candidate = endOfDay
        ? new Date(Date.UTC(year, month - 1, day, END_OF_DAY_HOURS, END_OF_DAY_MINUTES, END_OF_DAY_SECONDS, END_OF_DAY_MS))
        : new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (
        Number.isNaN(candidate.getTime()) ||
        candidate.getUTCFullYear() !== year ||
        candidate.getUTCMonth() !== month - 1 ||
        candidate.getUTCDate() !== day
    ) {
        return null;
    }
    return candidate;
}

/**
 * Strict ISO-8601 parser (Finding 251):
 * - Accepts valid `Date` instances, date-only `'YYYY-MM-DD'`, or full ISO-8601 date+time WITH an
 *   explicit UTC/offset suffix (`Z` or `±HH:MM` / `±HHMM`).
 * - Rejects non-ISO inputs (`'1'`, `'June 15, 2024'`), impossible calendar dates (`'2024-02-30'`),
 *   and date+time strings without an explicit timezone offset (never falls back to `new Date(trimmed)`).
 */
function parseDateValue(input: EffectiveDateInput): ParsedDateInternal {
    if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) {
            return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
        }
        return { Valid: true, Date: new Date(input.getTime()), IsDateOnly: false };
    }
    if (typeof input !== 'string') {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    const trimmed = input.trim();
    if (trimmed.length === 0) {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    const dateOnlyMatch = ISO_DATE_ONLY_PATTERN.exec(trimmed);
    if (dateOnlyMatch) {
        const year = Number(dateOnlyMatch[1]);
        const month = Number(dateOnlyMatch[2]);
        const day = Number(dateOnlyMatch[3]);
        const utcDate = buildUtcCalendarDate(year, month, day, false);
        return utcDate
            ? { Valid: true, Date: utcDate, IsDateOnly: true }
            : { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    const isoDateTimeMatch = ISO_DATETIME_WITH_OFFSET_PATTERN.exec(trimmed);
    if (!isoDateTimeMatch) {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    const year = Number(isoDateTimeMatch[1]);
    const month = Number(isoDateTimeMatch[2]);
    const day = Number(isoDateTimeMatch[3]);
    const hour = Number(isoDateTimeMatch[4]);
    const minute = Number(isoDateTimeMatch[5]);
    const second = isoDateTimeMatch[6] !== undefined ? Number(isoDateTimeMatch[6]) : 0;
    const rawFrac = isoDateTimeMatch[7] ?? '';
    const rawOffset = isoDateTimeMatch[8];

    if (
        hour > MAX_CLOCK_HOUR ||
        minute > MAX_CLOCK_MIN_SEC ||
        second > MAX_CLOCK_MIN_SEC ||
        !buildUtcCalendarDate(year, month, day, false)
    ) {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    const normalizedOffset =
        rawOffset.toUpperCase() === 'Z'
            ? 'Z'
            : rawOffset.includes(':')
              ? rawOffset
              : `${rawOffset.slice(0, 3)}:${rawOffset.slice(3)}`;
    const fracPart = rawFrac.length > 0 ? `.${rawFrac.slice(0, 3).padEnd(3, '0')}` : '';
    const canonicalIso =
        `${isoDateTimeMatch[1]}-${isoDateTimeMatch[2]}-${isoDateTimeMatch[3]}` +
        `T${isoDateTimeMatch[4]}:${isoDateTimeMatch[5]}:${isoDateTimeMatch[6] ?? '00'}${fracPart}${normalizedOffset}`;
    const parsed = new Date(canonicalIso);
    if (Number.isNaN(parsed.getTime())) {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    return { Valid: true, Date: parsed, IsDateOnly: false };
}

/**
 * Resolve `AsOfDate` ONCE at an entry point (Finding 249):
 * - When `asOfDate` is omitted (`undefined` / `null`), captures a single `Date` instant (`now ?? new Date()`)
 *   so every row, principal, and hop within the request evaluates against the exact same instant.
 * - When `asOfDate` is provided, preserves date-only strings verbatim (e.g. `'2024-06-15'`) so
 *   full-UTC-day overlap semantics stay intact between action and engine (Finding 247).
 */
export function ResolveEffectiveAsOfDate(asOfDate?: EffectiveDateInput, now?: Date): Date | string {
    if (asOfDate === undefined || asOfDate === null) {
        return now ?? new Date();
    }
    return asOfDate;
}

/**
 * Parse an optional `AsOfDate` input deterministically (Finding 251):
 * - `undefined` / `null` → `{ Valid: true, Date: now ?? new Date(), IsDateOnly: false }` (current instant, per D16).
 * - Date-only `'YYYY-MM-DD'` → UTC midnight for that calendar day with `IsDateOnly: true` (rejects invalid calendar dates like `'2024-02-30'`).
 * - ISO-8601 datetime strings with explicit timezone offset (`Z` or `±HH:MM` / `±HHMM`) or valid `Date` instances → exact instant (`IsDateOnly: false`).
 * - Non-ISO strings, offset-less datetimes, blank strings, or `NaN` `Date` → `{ Valid: false, Date: new Date(NaN), IsDateOnly: false }`.
 */
export function ParseAsOfDate(input?: EffectiveDateInput, now?: Date): ParsedAsOfDate {
    if (input === undefined || input === null) {
        return { Valid: true, Date: now ?? new Date(), IsDateOnly: false };
    }
    const parsed = parseDateValue(input);
    return { Valid: parsed.Valid, Date: parsed.Date, IsDateOnly: parsed.IsDateOnly };
}

const LOGGED_INVALID_STORED_DATES = new Set<string>();
const MAX_LOGGED_INVALID_STORED_DATES = 1000; // Caps process memory while preventing repeated log spam (Finding 313)

function logInvalidStoredDateOnce(fieldName: 'EffectiveFrom' | 'EffectiveTo', rawValue: EffectiveDateInput): void {
    const key = `${fieldName}|${String(rawValue)}`;
    if (LOGGED_INVALID_STORED_DATES.has(key)) {
        return;
    }
    if (LOGGED_INVALID_STORED_DATES.size < MAX_LOGGED_INVALID_STORED_DATES) {
        LOGGED_INVALID_STORED_DATES.add(key);
    }
    LogError(
        `EffectiveDateFilter: stored ${fieldName} value '${String(rawValue)}' failed strict ISO-8601 parsing; failing closed.`,
    );
}

/**
 * Convert a raw `EffectiveFrom` or `EffectiveTo` value into a valid `Date` or `null`.
 */
export function CoerceEffectiveDate(value: EffectiveDateInput): Date | null {
    if (value === undefined || value === null) {
        return null;
    }
    const parsed = parseDateValue(value);
    return parsed.Valid ? parsed.Date : null;
}

/**
 * Evaluate whether a concept with inclusive instant bounds `[effectiveFrom, effectiveTo]` is effective
 * as of `asOfDate` (defaults to `now ?? new Date()` when omitted or `null`):
 * - Invalid `asOfDate` fails closed (`false`), even when both bounds are unbounded.
 * - Both bounds `null`/`undefined` → `true` (100% backwards compatibility).
 * - `null`/`undefined` on either bound means unbounded on that side.
 * - Stored `effectiveFrom` and `effectiveTo` are ALWAYS exact instants (inclusive at both ends),
 *   never widened to end-of-day (Finding 248).
 * - A date-only `'YYYY-MM-DD'` `asOfDate` represents that whole UTC day (`00:00:00.000Z..23:59:59.999Z`):
 *   the concept is in effect if its `[effectiveFrom, effectiveTo]` window overlaps the day at all.
 * - A full ISO timestamp (with offset) or `Date` `asOfDate` is a single instant.
 */
export function IsConceptEffectiveAsOf(
    effectiveFrom: EffectiveDateInput,
    effectiveTo: EffectiveDateInput,
    asOfDate?: EffectiveDateInput,
    now?: Date,
): boolean {
    const parsedAsOf: ParsedDateInternal =
        asOfDate === undefined || asOfDate === null
            ? { Valid: true, Date: now ?? new Date(), IsDateOnly: false }
            : parseDateValue(asOfDate);
    if (!parsedAsOf.Valid) {
        return false; // Fail closed on invalid AsOfDate
    }

    if (effectiveFrom == null && effectiveTo == null) {
        return true;
    }

    let fromMs: number | null = null;
    if (effectiveFrom != null) {
        const parsedFrom = parseDateValue(effectiveFrom);
        if (!parsedFrom.Valid) {
            logInvalidStoredDateOnce('EffectiveFrom', effectiveFrom);
            return false;
        }
        fromMs = parsedFrom.Date.getTime();
    }

    let toMs: number | null = null;
    if (effectiveTo != null) {
        const parsedTo = parseDateValue(effectiveTo);
        if (!parsedTo.Valid) {
            logInvalidStoredDateOnce('EffectiveTo', effectiveTo);
            return false;
        }
        toMs = parsedTo.Date.getTime();
    }

    if (fromMs !== null && toMs !== null && fromMs > toMs) {
        return false;
    }

    const asOfStartMs = parsedAsOf.Date.getTime();
    const asOfEndMs = parsedAsOf.IsDateOnly
        ? (buildUtcCalendarDate(
              parsedAsOf.Date.getUTCFullYear(),
              parsedAsOf.Date.getUTCMonth() + 1,
              parsedAsOf.Date.getUTCDate(),
              true,
          )?.getTime() ?? asOfStartMs)
        : asOfStartMs;

    if (fromMs !== null && asOfEndMs < fromMs) {
        return false;
    }
    if (toMs !== null && asOfStartMs > toMs) {
        return false;
    }
    return true;
}

function formatUtcInstant(date: Date): string {
    const iso = date.toISOString();
    return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

/**
 * Format an unambiguous UTC effective window for prompts and Canon documents (Finding 255):
 * - Both bounds: `Effective 2024-01-01T00:00:00Z to 2024-12-31T23:59:59.999Z`
 * - Start only:  `Effective from 2025-01-01T00:00:00Z`
 * - End only:    `Effective until 2024-12-31T23:59:59Z`
 * - Neither:     `null`
 */
export function FormatEffectiveWindow(
    effectiveFrom: EffectiveDateInput,
    effectiveTo: EffectiveDateInput,
): string | null {
    const fromDate = CoerceEffectiveDate(effectiveFrom);
    const toDate = CoerceEffectiveDate(effectiveTo);
    const fromIso = fromDate ? formatUtcInstant(fromDate) : null;
    const toIso = toDate ? formatUtcInstant(toDate) : null;

    if (fromIso && toIso) {
        return `Effective ${fromIso} to ${toIso}`;
    }
    if (fromIso) {
        return `Effective from ${fromIso}`;
    }
    if (toIso) {
        return `Effective until ${toIso}`;
    }
    return null;
}
