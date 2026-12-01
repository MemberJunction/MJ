/**
 * Effective-date parsing, inclusive window evaluation, and formatting helpers for
 * `MJ: Graph Concepts` (`EffectiveFrom` / `EffectiveTo`, Decision D16 / MJ #6998).
 *
 * Ruling (D16): An expired concept stays `Status = 'Approved'` (never auto-deprecated).
 * The engine and resolvers answer as of today (`new Date()`) unless given an explicit `AsOfDate`.
 */

/** Accepted input shape for an effective-date bound or `AsOfDate` query timestamp. */
export type EffectiveDateInput = Date | string | null | undefined;

/** Result of parsing an `AsOfDate` parameter. */
export interface ParsedAsOfDate {
    Valid: boolean;
    Date: Date;
}

const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_PREFIX_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ]/;
const END_OF_DAY_HOURS = 23; // Final UTC hour of an inclusive calendar day
const END_OF_DAY_MINUTES = 59; // Final UTC minute of an inclusive calendar day
const END_OF_DAY_SECONDS = 59; // Final UTC second of an inclusive calendar day
const END_OF_DAY_MS = 999; // Final UTC millisecond of an inclusive calendar day

interface ParsedDateInternal {
    Valid: boolean;
    Date: Date;
    IsDateOnly: boolean;
}

/**
 * Validate that `(year, month, day)` is a real Gregorian calendar date (e.g. rejects `'2024-02-30'`).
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
    const isoPrefixMatch = ISO_DATETIME_PREFIX_PATTERN.exec(trimmed);
    if (isoPrefixMatch) {
        const year = Number(isoPrefixMatch[1]);
        const month = Number(isoPrefixMatch[2]);
        const day = Number(isoPrefixMatch[3]);
        if (!buildUtcCalendarDate(year, month, day, false)) {
            return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
        }
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        return { Valid: false, Date: new Date(NaN), IsDateOnly: false };
    }
    return { Valid: true, Date: parsed, IsDateOnly: false };
}

/**
 * Parse an optional `AsOfDate` input deterministically:
 * - `undefined` / `null` → `{ Valid: true, Date: new Date() }` (current instant, per D16).
 * - Date-only `'YYYY-MM-DD'` → UTC midnight for that calendar day (rejects invalid calendar dates like `'2024-02-30'`).
 * - ISO datetime strings or valid `Date` instances → exact instant.
 * - Invalid strings, blank strings, or `NaN` `Date` → `{ Valid: false, Date: new Date(NaN) }`.
 */
export function ParseAsOfDate(input?: EffectiveDateInput): ParsedAsOfDate {
    if (input === undefined || input === null) {
        return { Valid: true, Date: new Date() };
    }
    const parsed = parseDateValue(input);
    return { Valid: parsed.Valid, Date: parsed.Date };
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
 * Evaluate whether a concept with inclusive bounds `[effectiveFrom, effectiveTo]` is effective
 * as of `asOfDate` (defaults to `new Date()` when omitted or `null`):
 * - Invalid `asOfDate` fails closed (`false`), even when both bounds are unbounded.
 * - Both bounds `null`/`undefined` → `true` (100% backwards compatibility).
 * - `null`/`undefined` on either bound means unbounded on that side.
 * - Date-only `'YYYY-MM-DD'` `asOfDate` matches inclusively against the full UTC calendar day
 *   so `'2024-06-15'`, `'2024-01-01'`, and `'2024-12-31'` all fall inside `2024-01-01..2024-12-31`.
 * - Date-only `'YYYY-MM-DD'` `effectiveTo` is treated as inclusive through `23:59:59.999Z` of that day.
 */
export function IsConceptEffectiveAsOf(
    effectiveFrom: EffectiveDateInput,
    effectiveTo: EffectiveDateInput,
    asOfDate?: EffectiveDateInput,
): boolean {
    const parsedAsOf: ParsedDateInternal =
        asOfDate === undefined || asOfDate === null
            ? { Valid: true, Date: new Date(), IsDateOnly: false }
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
            return false;
        }
        fromMs = parsedFrom.Date.getTime();
    }

    let toMs: number | null = null;
    if (effectiveTo != null) {
        const parsedTo = parseDateValue(effectiveTo);
        if (!parsedTo.Valid) {
            return false;
        }
        if (parsedTo.IsDateOnly) {
            const endOfDay = buildUtcCalendarDate(
                parsedTo.Date.getUTCFullYear(),
                parsedTo.Date.getUTCMonth() + 1,
                parsedTo.Date.getUTCDate(),
                true,
            );
            toMs = endOfDay ? endOfDay.getTime() : parsedTo.Date.getTime();
        } else {
            toMs = parsedTo.Date.getTime();
        }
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

/**
 * Format a concise ISO date range for prompts and Canon documents:
 * - Both bounds: `Effective 2024-01-01 to 2024-12-31`
 * - Start only:  `Effective from 2025-01-01`
 * - End only:    `Effective until 2024-12-31`
 * - Neither:     `null`
 */
export function FormatEffectiveWindow(
    effectiveFrom: EffectiveDateInput,
    effectiveTo: EffectiveDateInput,
): string | null {
    const fromDate = CoerceEffectiveDate(effectiveFrom);
    const toDate = CoerceEffectiveDate(effectiveTo);
    const fromIso = fromDate ? fromDate.toISOString().slice(0, 10) : null;
    const toIso = toDate ? toDate.toISOString().slice(0, 10) : null;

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
