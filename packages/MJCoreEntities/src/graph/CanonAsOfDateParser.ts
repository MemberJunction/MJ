/**
 * @fileoverview Deterministic, zero-LLM time-intent parser producing `AsOfDate` inputs
 * compatible with {@link EffectiveDateFilter} (`MJ: Graph Concepts` `EffectiveFrom` / `EffectiveTo`,
 * Decision D16 / MJ #6998).
 *
 * Shared by Betty, Skip, and any MJ agent host so natural-language time references
 * (`"in 2024"`, `"last year"`, `"FY25"`, `"starting in 2027"`, `"as of Jan 1, 2027"`,
 * `"Q3 2025"`, `"Q1 of 2025"`, `"FY22–FY26"`, `"Q1-Q2 2025"`, `"Jan-Mar 2025"`) parse
 * deterministically with configurable fiscal years, false-positive guards on non-date numbers
 * (`"ASTM D2024"`, `"$2025"`, `"2000 members"`, SKUs, UUIDs, invalid dates like `"2025-02-29"`),
 * and multi-date comparison detection (`MultipleDatesDetected` + `AllPeriods`).
 *
 * Contract with `EffectiveDateFilter.ts` (Finding 247):
 * - Explicit calendar dates and anchored periods return canonical `'YYYY-MM-DD'` strings so
 *   `EffectiveDateFilter` preserves full-UTC-day overlap semantics (`IsDateOnly: true`).
 * - Default fallbacks (no time reference, or multi-date comparison) and `'end-clamped'`
 *   in-progress periods return the exact `Now` `Date` instant.
 *
 * @module @memberjunction/core-entities
 */

/** Maximum question length scanned for time intent (matches `CanonQuestionTerms` 2,000-char bound). */
const MAX_ASOF_QUESTION_LENGTH = 2_000;
/** Minimum plausible Gregorian policy year accepted by the parser (rejects arbitrary low numbers). */
const MIN_POLICY_YEAR = 1950;
/** Maximum plausible Gregorian policy year accepted by the parser (rejects arbitrary high numbers). */
const MAX_POLICY_YEAR = 2100;
/** Two-digit fiscal-year century pivot (`00..69` -> `2000..2069`, `70..99` -> `1970..1999`). */
const FY_TWO_DIGIT_CENTURY_PIVOT = 70;
/** Base century offset for two-digit fiscal years below {@link FY_TWO_DIGIT_CENTURY_PIVOT}. */
const CENTURY_2000 = 2000;
/** Base century offset for two-digit fiscal years at or above {@link FY_TWO_DIGIT_CENTURY_PIVOT}. */
const CENTURY_1900 = 1900;
/** Maximum individual periods expanded from a hyphenated range (e.g., `FY22–FY26`) to avoid unbounded arrays. */
const MAX_EXPANDED_RANGE_PERIODS = 25;
/** Number of calendar months in one year. */
const MONTHS_PER_YEAR = 12;
/** Number of calendar months in one fiscal/calendar quarter. */
const MONTHS_PER_QUARTER = 3;
/** Default fiscal year starting calendar month (`1` = January). */
const DEFAULT_FISCAL_YEAR_START_MONTH = 1;
/** Milliseconds in one UTC calendar day (used for relative `yesterday` / `tomorrow` offsets). */
const MS_PER_UTC_DAY = 86_400_000;
/** Character lookback window for propagating multi-year comparison/list context (e.g., `"Compare 2024 dues vs 2025"`). */
const YEAR_LIST_LOOKBACK_CHARS = 36;
/** Final UTC hour of an inclusive calendar day. */
const END_OF_DAY_HOURS = 23;
/** Final UTC minute of an inclusive calendar day. */
const END_OF_DAY_MINUTES = 59;
/** Final UTC second of an inclusive calendar day. */
const END_OF_DAY_SECONDS = 59;
/** Final UTC millisecond of an inclusive calendar day. */
const END_OF_DAY_MS = 999;

/** Granularity of a parsed time expression. */
export type CanonAsOfDateGranularity = 'day' | 'month' | 'quarter' | 'year' | 'fiscal_year';

/**
 * Anchoring strategy used when converting a coarse period (`month`, `quarter`, `year`, `fiscal_year`)
 * into a single `AsOfDate` timestamp:
 * - `'end-clamped'` (default): period end date (`'YYYY-MM-DD'`), clamped to `Now` when `Now` falls inside the period.
 * - `'end'`: period end date (`'YYYY-MM-DD'`).
 * - `'start'`: period start date (`'YYYY-MM-DD'`).
 * - `'midpoint'`: UTC midpoint calendar date (`'YYYY-MM-DD'`).
 */
export type CanonAsOfDateRangeAnchor = 'end-clamped' | 'end' | 'start' | 'midpoint';

/** Options governing {@link ParseCanonAsOfDate}. */
export interface CanonAsOfDateParseOptions {
    /** Reference "today" timestamp (defaults to `new Date()`; pass explicitly in unit tests). */
    readonly Now?: Date;
    /**
     * Calendar month (`1` = January .. `12` = December) on which the organization's fiscal year begins.
     * Defaults to `1` (calendar year). Uses standard US naming where `FY25` is the fiscal year
     * ENDING in calendar year 2025 (e.g., with `7`, `FY25` spans `2024-07-01`..`2025-06-30`).
     */
    readonly FiscalYearStartMonth?: number;
    /** Coarse-period anchor strategy (defaults to `'end-clamped'`). */
    readonly RangeAnchor?: CanonAsOfDateRangeAnchor;
}

/** One parsed time period extracted from a natural-language question. */
export interface ParsedCanonTimePeriod {
    /** Exact substring matched in the question. */
    readonly MatchedText: string;
    /** Granularity of this period. */
    readonly Granularity: CanonAsOfDateGranularity;
    /** Inclusive UTC start of the period. */
    readonly PeriodStart: Date;
    /** Inclusive UTC end of the period. */
    readonly PeriodEnd: Date;
    /** Anchored `AsOfDate` (`'YYYY-MM-DD'` or `Now` `Date` when `'end-clamped'` clamps an active period). */
    readonly AsOfDate: Date | string;
}

/** Result returned by {@link ParseCanonAsOfDate}. */
export interface ParsedCanonAsOfDateResult {
    /** Ready to pass directly to `CanonContextResolverParams.AsOfDate` / `EffectiveDateFilter`. */
    readonly AsOfDate: Date | string;
    /** `'explicit'` when a single unambiguous time period was parsed; `'default'` otherwise. */
    readonly Source: 'explicit' | 'default';
    /** Exact substring matched when `Source === 'explicit'`. */
    readonly MatchedText?: string;
    /** Granularity of the matched expression when `Source === 'explicit'`. */
    readonly Granularity?: CanonAsOfDateGranularity;
    /** Inclusive UTC start when `Source === 'explicit'`. */
    readonly PeriodStart?: Date;
    /** Inclusive UTC end when `Source === 'explicit'`. */
    readonly PeriodEnd?: Date;
    /** `true` when 2+ distinct periods or a multi-period range (`"FY22–FY26"`, `"2024 vs 2026"`) were found. */
    readonly MultipleDatesDetected: boolean;
    /** All distinct parsed periods in document order (populated for both single-period and multi-date queries). */
    readonly AllPeriods: readonly ParsedCanonTimePeriod[];
    /** `true` when the resolved `AsOfDate` falls before the start of `Now`'s UTC day. */
    readonly IsHistorical: boolean;
    /** `true` when the resolved `AsOfDate` falls after the end of `Now`'s UTC day. */
    readonly IsFuture: boolean;
}

interface RawPeriodMatch {
    readonly StartIndex: number;
    readonly EndIndex: number;
    readonly Priority: number;
    readonly Periods: readonly RawPeriodBounds[];
}

interface RawPeriodBounds {
    readonly MatchedText: string;
    readonly Granularity: CanonAsOfDateGranularity;
    readonly PeriodStart: Date;
    readonly PeriodEnd: Date;
}

interface BlockedSpan {
    readonly StartIndex: number;
    readonly EndIndex: number;
}

const YEAR_PATTERN_PART = '(?:19\\d{2}|20\\d{2}|2100)';
const MONTH_PATTERN_PART =
    '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
};

const YEAR_PREFIX_WORDS = new Set([
    'in', 'en', 'for', 'during', 'from', 'until', 'through', 'thru', 'by',
    'effective', 'cy', 'year', 'of',
]);

/** Open-ended / post-cutoff prepositions whose trailing year must fail safe to `default` (not clamp to that year). */
const OPEN_ENDED_YEAR_PREFIXES = new Set(['since', 'after']);

const YEAR_TWO_WORD_PREFIXES = new Set([
    'as of', 'starting in', 'effective in', 'calendar year', 'beginning in', 'ending in',
]);

const YEAR_FOLLOW_DOMAIN_WORDS = new Set([
    'dues', 'policy', 'policies', 'rule', 'rules', 'schedule', 'budget', 'rate', 'rates', 'fee', 'fees',
    'handbook', 'bylaws', 'edition', 'report', 'retention', 'results', 'numbers', 'data', 'revenue',
    'membership', 'exam', 'exams', 'standards', 'standard', 'guidelines', 'guideline', 'plan', 'tax',
    'fiscal', 'conference', 'convention', 'renewal', 'renewals', 'pricing', 'tuition',
]);

const YEAR_FALSE_POSITIVE_PREFIXES = new Set([
    'astm', 'iso', 'ansi', 'ieee', 'din', 'section', 'sec', 'rule', 'article', 'art',
    'clause', 'item', 'error', 'err', 'code', 'id', 'port', 'no', 'num', 'number', 'ts', 'd', 'sku',
]);

/** Case-sensitive standard prefixes (e.g. European standard `EN 2024`, preserving French/Spanish lowercase `en 2024`). */
const CASE_SENSITIVE_FALSE_POSITIVE_PREFIXES = new Set(['EN']);

const YEAR_FALSE_POSITIVE_FOLLOWERS = new Set([
    'members', 'member', 'records', 'record', 'users', 'user', 'items', 'item', 'rows', 'row',
    'people', 'persons', 'dollars', 'usd', 'bytes', 'kb', 'mb', 'gb', 'ms', 'px', 'feet', 'ft',
    'miles', 'tons', 'lbs', 'units', 'hours', 'minutes', 'seconds', 'days', 'percent',
]);

const CONTINUATION_CONNECTORS = new Set(['and', 'or', 'vs', 'versus']);

function resolveFiscalStartMonth(raw: number | undefined): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MONTHS_PER_YEAR) {
        return DEFAULT_FISCAL_YEAR_START_MONTH;
    }
    return raw;
}

function isAsciiAlphaNum(ch: string | undefined): boolean {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

/** Rejects date/year matches embedded inside hyphenated SKUs or UUIDs (`ABC-2025-01-01`, `12345678-2025-01-01-...`). */
function isEmbeddedInCodeToken(text: string, startIdx: number, endIdx: number): boolean {
    if (startIdx >= 2 && text[startIdx - 1] === '-' && isAsciiAlphaNum(text[startIdx - 2])) {
        return true;
    }
    if (endIdx + 1 < text.length && text[endIdx] === '-' && isAsciiAlphaNum(text[endIdx + 1])) {
        return true;
    }
    return false;
}

function overlapsAnySpan(startIdx: number, endIdx: number, spans: readonly BlockedSpan[]): boolean {
    return spans.some((s) => startIdx < s.EndIndex && endIdx > s.StartIndex);
}

function buildValidUtcDate(year: number, month: number, day: number, endOfDay: boolean): Date | null {
    if (year < MIN_POLICY_YEAR || year > MAX_POLICY_YEAR || month < 1 || month > MONTHS_PER_YEAR || day < 1 || day > 31) {
        return null;
    }
    const d = endOfDay
        ? new Date(Date.UTC(year, month - 1, day, END_OF_DAY_HOURS, END_OF_DAY_MINUTES, END_OF_DAY_SECONDS, END_OF_DAY_MS))
        : new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (Number.isNaN(d.getTime()) || d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
        return null;
    }
    return d;
}

function formatUtcDateOnly(date: Date): string {
    const y = String(date.getUTCFullYear()).padStart(4, '0');
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function monthBounds(year: number, month: number): { readonly Start: Date; readonly End: Date } | null {
    const start = buildValidUtcDate(year, month, 1, false);
    if (!start) return null;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const end = buildValidUtcDate(year, month, lastDay, true);
    return end ? { Start: start, End: end } : null;
}

function calendarYearBounds(year: number): { readonly Start: Date; readonly End: Date } | null {
    const start = buildValidUtcDate(year, 1, 1, false);
    const end = buildValidUtcDate(year, 12, 31, true);
    return start && end ? { Start: start, End: end } : null;
}

function fiscalYearBounds(fyEndYear: number, fyStartMonth: number): { readonly Start: Date; readonly End: Date } | null {
    if (fyStartMonth === 1) return calendarYearBounds(fyEndYear);
    const startYear = fyEndYear - 1;
    const endMonth = fyStartMonth - 1;
    const start = buildValidUtcDate(startYear, fyStartMonth, 1, false);
    const endMonthLastDay = new Date(Date.UTC(fyEndYear, endMonth, 0)).getUTCDate();
    const end = buildValidUtcDate(fyEndYear, endMonth, endMonthLastDay, true);
    return start && end ? { Start: start, End: end } : null;
}

function quarterBounds(year: number, quarter: number, fyStartMonth: number, isFiscal: boolean): { readonly Start: Date; readonly End: Date } | null {
    if (quarter < 1 || quarter > 4) return null;
    const baseMonthZero = (isFiscal ? fyStartMonth : 1) - 1;
    const baseYear = isFiscal && fyStartMonth > 1 ? year - 1 : year;
    const startTotalMonths = baseYear * MONTHS_PER_YEAR + baseMonthZero + (quarter - 1) * MONTHS_PER_QUARTER;
    const endTotalMonths = startTotalMonths + MONTHS_PER_QUARTER - 1;
    const startYear = Math.floor(startTotalMonths / MONTHS_PER_YEAR);
    const startMonth = (startTotalMonths % MONTHS_PER_YEAR) + 1;
    const endYear = Math.floor(endTotalMonths / MONTHS_PER_YEAR);
    const endMonth = (endTotalMonths % MONTHS_PER_YEAR) + 1;
    const start = buildValidUtcDate(startYear, startMonth, 1, false);
    const endLastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
    const end = buildValidUtcDate(endYear, endMonth, endLastDay, true);
    return start && end ? { Start: start, End: end } : null;
}

function expandTwoDigitFyYear(raw: string): number {
    const parsed = Number(raw);
    if (raw.length === 4) return parsed;
    return parsed < FY_TWO_DIGIT_CENTURY_PIVOT ? CENTURY_2000 + parsed : CENTURY_1900 + parsed;
}

function currentFiscalYearForDate(now: Date, fyStartMonth: number): number {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth() + 1;
    if (fyStartMonth === 1) return y;
    return m >= fyStartMonth ? y + 1 : y;
}

function relativeQuarterBounds(now: Date, offset: number, fyStartMonth: number): { readonly Start: Date; readonly End: Date } | null {
    const totalMonths = now.getUTCFullYear() * MONTHS_PER_YEAR + now.getUTCMonth();
    const shifted = totalMonths - (fyStartMonth - 1);
    const curQuarterIndex = Math.floor(shifted / MONTHS_PER_QUARTER);
    const targetQuarterIndex = curQuarterIndex + offset;
    const startTotalMonths = targetQuarterIndex * MONTHS_PER_QUARTER + (fyStartMonth - 1);
    const endTotalMonths = startTotalMonths + MONTHS_PER_QUARTER - 1;
    const startYear = Math.floor(startTotalMonths / MONTHS_PER_YEAR);
    const startMonth = ((startTotalMonths % MONTHS_PER_YEAR) + MONTHS_PER_YEAR) % MONTHS_PER_YEAR + 1;
    const endYear = Math.floor(endTotalMonths / MONTHS_PER_YEAR);
    const endMonth = ((endTotalMonths % MONTHS_PER_YEAR) + MONTHS_PER_YEAR) % MONTHS_PER_YEAR + 1;
    const start = buildValidUtcDate(startYear, startMonth, 1, false);
    const endLastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
    const end = buildValidUtcDate(endYear, endMonth, endLastDay, true);
    return start && end ? { Start: start, End: end } : null;
}

function anchorPeriod(bounds: RawPeriodBounds, now: Date, rangeAnchor: CanonAsOfDateRangeAnchor): ParsedCanonTimePeriod {
    let asOf: Date | string;
    if (bounds.Granularity === 'day') {
        asOf = formatUtcDateOnly(bounds.PeriodStart);
    } else if (rangeAnchor === 'start') {
        asOf = formatUtcDateOnly(bounds.PeriodStart);
    } else if (rangeAnchor === 'end') {
        asOf = formatUtcDateOnly(bounds.PeriodEnd);
    } else if (rangeAnchor === 'midpoint') {
        const midMs = Math.floor((bounds.PeriodStart.getTime() + bounds.PeriodEnd.getTime()) / 2);
        asOf = formatUtcDateOnly(new Date(midMs));
    } else {
        // 'end-clamped': if Now lies inside the period, anchor to Now so "this year"/"in 2026" means today.
        const nowMs = now.getTime();
        asOf =
            nowMs >= bounds.PeriodStart.getTime() && nowMs <= bounds.PeriodEnd.getTime()
                ? new Date(nowMs)
                : formatUtcDateOnly(bounds.PeriodEnd);
    }
    return {
        MatchedText: bounds.MatchedText,
        Granularity: bounds.Granularity,
        PeriodStart: bounds.PeriodStart,
        PeriodEnd: bounds.PeriodEnd,
        AsOfDate: asOf,
    };
}

function tokenizePrecedingWords(prefix: string): string[] {
    const trimmed = prefix.trimEnd();
    if (!trimmed) return [];
    const lastChar = trimmed[trimmed.length - 1];
    if (lastChar === '$' || lastChar === '#') return [lastChar];
    return trimmed
        .toLowerCase()
        .split(/[^a-z0-9#$]+/)
        .filter((t) => t.length > 0)
        .slice(-2);
}

function firstFollowingWord(suffix: string): string {
    const trimmed = suffix.trimStart();
    if (!trimmed) return '';
    return trimmed.toLowerCase().split(/[^a-z0-9]+/)[0] ?? '';
}

function isFalsePositiveYearPrefix(text: string, matchIndex: number): boolean {
    const immediateBefore = matchIndex > 0 ? text[matchIndex - 1] : '';
    if (immediateBefore === '$' || immediateBefore === '#' || /[A-Za-z]/.test(immediateBefore)) {
        return true;
    }
    const prefixSlice = text.slice(Math.max(0, matchIndex - 24), matchIndex);
    const rawTrimmed = prefixSlice.trimEnd();
    if (rawTrimmed) {
        const rawTokens = rawTrimmed.split(/[^A-Za-z0-9#$]+/).filter((t) => t.length > 0);
        const rawPrev1 = rawTokens[rawTokens.length - 1] ?? '';
        if (CASE_SENSITIVE_FALSE_POSITIVE_PREFIXES.has(rawPrev1)) {
            return true;
        }
    }
    const prevTokens = tokenizePrecedingWords(prefixSlice);
    const prev1 = prevTokens[prevTokens.length - 1] ?? '';
    return YEAR_FALSE_POSITIVE_PREFIXES.has(prev1);
}

function collectRangeMatches(text: string, fyStartMonth: number, blockedSpans: BlockedSpan[]): RawPeriodMatch[] {
    const matches: RawPeriodMatch[] = [];
    let m: RegExpExecArray | null;

    // 1. Fiscal-year ranges: "FY22–FY26", "FY 2022 - FY 2026", "FY22-26", "FY22 to FY26" (including inverted)
    const fyRangeRe = /\bFY ?(\d{2}|\d{4}) ?(?:-|–|—|to) ?(?:FY ?)?(\d{2}|\d{4})\b/gi;
    while ((m = fyRangeRe.exec(text)) !== null) {
        const y1 = expandTwoDigitFyYear(m[1]);
        const y2 = expandTwoDigitFyYear(m[2]);
        if (y1 >= MIN_POLICY_YEAR && y1 <= MAX_POLICY_YEAR && y2 >= MIN_POLICY_YEAR && y2 <= MAX_POLICY_YEAR && y1 !== y2) {
            const years =
                y2 > y1 && y2 - y1 + 1 <= MAX_EXPANDED_RANGE_PERIODS
                    ? Array.from({ length: y2 - y1 + 1 }, (_, i) => y1 + i)
                    : [y1, y2];
            const periods: RawPeriodBounds[] = [];
            for (const fy of years) {
                const b = fiscalYearBounds(fy, fyStartMonth);
                if (b) periods.push({ MatchedText: `FY${fy}`, Granularity: 'fiscal_year', PeriodStart: b.Start, PeriodEnd: b.End });
            }
            if (periods.length >= 2) {
                matches.push({ StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 1, Periods: periods });
            }
        }
    }

    // 2. Quarter ranges: "Q1-Q2 2025", "Q1–Q4 FY26", "Q1 to Q3 of 2025"
    const qRangeRe = new RegExp(
        `\\bQ([1-4]) ?(?:-|–|—|to) ?Q([1-4]) (?:of )?(?:FY ?(\\d{2}|\\d{4})|(${YEAR_PATTERN_PART}))\\b`,
        'gi',
    );
    while ((m = qRangeRe.exec(text)) !== null) {
        const q1 = Number(m[1]);
        const q2 = Number(m[2]);
        const isFiscal = Boolean(m[3]);
        const yr = m[3] ? expandTwoDigitFyYear(m[3]) : Number(m[4]);
        if (yr >= MIN_POLICY_YEAR && yr <= MAX_POLICY_YEAR && q1 !== q2) {
            const qs = q2 > q1 ? Array.from({ length: q2 - q1 + 1 }, (_, i) => q1 + i) : [q1, q2];
            const periods: RawPeriodBounds[] = [];
            for (const q of qs) {
                const b = quarterBounds(yr, q, isFiscal ? fyStartMonth : 1, isFiscal);
                if (b) {
                    const label = isFiscal ? `Q${q} FY${yr}` : `Q${q} ${yr}`;
                    periods.push({ MatchedText: label, Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End });
                }
            }
            if (periods.length >= 2) {
                matches.push({ StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 1, Periods: periods });
            }
        }
    }

    // 3. Month ranges: "Jan-Mar 2025", "January to March 2025"
    const monRangeRe = new RegExp(
        `\\b(${MONTH_PATTERN_PART})\\.? ?(?:-|–|—|to) ?(${MONTH_PATTERN_PART})\\.? (${YEAR_PATTERN_PART})\\b`,
        'gi',
    );
    while ((m = monRangeRe.exec(text)) !== null) {
        const m1 = MONTH_NAME_TO_NUMBER[m[1].toLowerCase()];
        const m2 = MONTH_NAME_TO_NUMBER[m[2].toLowerCase()];
        const yr = Number(m[3]);
        if (m1 && m2 && m1 !== m2 && yr >= MIN_POLICY_YEAR && yr <= MAX_POLICY_YEAR) {
            const mons = m2 > m1 ? Array.from({ length: m2 - m1 + 1 }, (_, i) => m1 + i) : [m1, m2];
            const periods: RawPeriodBounds[] = [];
            for (const mon of mons) {
                const b = monthBounds(yr, mon);
                if (b) periods.push({ MatchedText: `${yr}-${String(mon).padStart(2, '0')}`, Granularity: 'month', PeriodStart: b.Start, PeriodEnd: b.End });
            }
            if (periods.length >= 2) {
                matches.push({ StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 1, Periods: periods });
            }
        }
    }

    // 4. Calendar-year ranges: "2022–2025", "2022-2025", "2022 to 2025", and inverted "2026-2022"
    const yrRangeRe = new RegExp(`\\b(${YEAR_PATTERN_PART}) ?(?:-|–|—|to) ?(${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = yrRangeRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx) || isFalsePositiveYearPrefix(text, startIdx)) {
            blockedSpans.push({ StartIndex: startIdx, EndIndex: endIdx });
            continue;
        }
        const y1 = Number(m[1]);
        const y2 = Number(m[2]);
        if (y1 >= MIN_POLICY_YEAR && y1 <= MAX_POLICY_YEAR && y2 >= MIN_POLICY_YEAR && y2 <= MAX_POLICY_YEAR && y1 !== y2) {
            const years =
                y2 > y1 && y2 - y1 + 1 <= MAX_EXPANDED_RANGE_PERIODS
                    ? Array.from({ length: y2 - y1 + 1 }, (_, i) => y1 + i)
                    : [y1, y2];
            const periods: RawPeriodBounds[] = [];
            for (const yr of years) {
                const b = calendarYearBounds(yr);
                if (b) periods.push({ MatchedText: String(yr), Granularity: 'year', PeriodStart: b.Start, PeriodEnd: b.End });
            }
            if (periods.length >= 2) {
                matches.push({ StartIndex: startIdx, EndIndex: endIdx, Priority: 2, Periods: periods });
            }
        }
    }

    // 5. Short consecutive 2-digit year span: "2024-25", "2024–25" (suffix > 12 avoids ISO YYYY-MM collision like "2010-12" / "2005-06")
    const shortYrRangeRe = new RegExp(`\\b(${YEAR_PATTERN_PART})(?:-|–|—)(\\d{2})\\b(?!-\\d{2}\\b)`, 'g');
    while ((m = shortYrRangeRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx) || isFalsePositiveYearPrefix(text, startIdx)) {
            continue;
        }
        const y1 = Number(m[1]);
        const suffix = Number(m[2]);
        const century = Math.floor(y1 / 100) * 100;
        const y2 = century + suffix <= y1 ? century + 100 + suffix : century + suffix;
        if (suffix > MONTHS_PER_YEAR && y1 >= MIN_POLICY_YEAR && y2 <= MAX_POLICY_YEAR && y2 === y1 + 1) {
            const b1 = calendarYearBounds(y1);
            const b2 = calendarYearBounds(y2);
            if (b1 && b2) {
                matches.push({
                    StartIndex: startIdx,
                    EndIndex: endIdx,
                    Priority: 2,
                    Periods: [
                        { MatchedText: String(y1), Granularity: 'year', PeriodStart: b1.Start, PeriodEnd: b1.End },
                        { MatchedText: String(y2), Granularity: 'year', PeriodStart: b2.Start, PeriodEnd: b2.End },
                    ],
                });
            }
        }
    }

    // 6. Explicit year comparisons: "2024 vs 2025", "between/in/for/from/compare 2024 and/or 2025"
    const yrCompareRe = new RegExp(`\\b(${YEAR_PATTERN_PART}) (?:vs\\.?|versus) (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = yrCompareRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx) || isFalsePositiveYearPrefix(text, startIdx)) continue;
        const y1 = Number(m[1]);
        const y2 = Number(m[2]);
        const b1 = y1 >= MIN_POLICY_YEAR && y1 <= MAX_POLICY_YEAR ? calendarYearBounds(y1) : null;
        const b2 = y2 >= MIN_POLICY_YEAR && y2 <= MAX_POLICY_YEAR ? calendarYearBounds(y2) : null;
        if (b1 && b2 && y1 !== y2) {
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 2,
                Periods: [
                    { MatchedText: String(y1), Granularity: 'year', PeriodStart: b1.Start, PeriodEnd: b1.End },
                    { MatchedText: String(y2), Granularity: 'year', PeriodStart: b2.Start, PeriodEnd: b2.End },
                ],
            });
        }
    }

    const yrBetweenRe = new RegExp(`\\b(?:between|in|for|from|compare|comparing) (${YEAR_PATTERN_PART}) (?:and|or) (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = yrBetweenRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx)) continue;
        const y1 = Number(m[1]);
        const y2 = Number(m[2]);
        const b1 = y1 >= MIN_POLICY_YEAR && y1 <= MAX_POLICY_YEAR ? calendarYearBounds(y1) : null;
        const b2 = y2 >= MIN_POLICY_YEAR && y2 <= MAX_POLICY_YEAR ? calendarYearBounds(y2) : null;
        if (b1 && b2 && y1 !== y2) {
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 2,
                Periods: [
                    { MatchedText: String(y1), Granularity: 'year', PeriodStart: b1.Start, PeriodEnd: b1.End },
                    { MatchedText: String(y2), Granularity: 'year', PeriodStart: b2.Start, PeriodEnd: b2.End },
                ],
            });
        }
    }

    return matches;
}

function collectExactDateMatches(text: string, blockedSpans: BlockedSpan[]): RawPeriodMatch[] {
    const matches: RawPeriodMatch[] = [];
    let m: RegExpExecArray | null;

    // ISO date: YYYY-MM-DD (invalid calendar dates like 2025-02-29 and SKU/UUID embeds are blocked from year fallback)
    const isoRe = new RegExp(`\\b(${YEAR_PATTERN_PART})-(\\d{2})-(\\d{2})\\b`, 'g');
    while ((m = isoRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx)) {
            blockedSpans.push({ StartIndex: startIdx, EndIndex: endIdx });
            continue;
        }
        const start = buildValidUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), false);
        const end = buildValidUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), true);
        if (start && end) {
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 3,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        } else {
            blockedSpans.push({ StartIndex: startIdx, EndIndex: endIdx });
        }
    }

    // Slash ISO date: YYYY/MM/DD
    const isoSlashRe = new RegExp(`\\b(${YEAR_PATTERN_PART})\\/(\\d{1,2})\\/(\\d{1,2})\\b`, 'g');
    while ((m = isoSlashRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        const start = buildValidUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), false);
        const end = buildValidUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), true);
        if (start && end) {
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 3,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        } else {
            blockedSpans.push({ StartIndex: startIdx, EndIndex: endIdx });
        }
    }

    // Named date (MDY): "Jan 1, 2027" / "March 15 2025" / "Oct. 3, 2024"
    const namedMdyRe = new RegExp(`\\b(${MONTH_PATTERN_PART})\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = namedMdyRe.exec(text)) !== null) {
        const mon = MONTH_NAME_TO_NUMBER[m[1].toLowerCase()];
        const start = mon ? buildValidUtcDate(Number(m[3]), mon, Number(m[2]), false) : null;
        const end = mon ? buildValidUtcDate(Number(m[3]), mon, Number(m[2]), true) : null;
        if (start && end) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 3,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        } else {
            blockedSpans.push({ StartIndex: m.index, EndIndex: m.index + m[0].length });
        }
    }

    // Named date (DMY): "15 March 2025" / "1 Jan 2027"
    const namedDmyRe = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (${MONTH_PATTERN_PART})\\.?,? (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = namedDmyRe.exec(text)) !== null) {
        const mon = MONTH_NAME_TO_NUMBER[m[2].toLowerCase()];
        const start = mon ? buildValidUtcDate(Number(m[3]), mon, Number(m[1]), false) : null;
        const end = mon ? buildValidUtcDate(Number(m[3]), mon, Number(m[1]), true) : null;
        if (start && end) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 3,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        } else {
            blockedSpans.push({ StartIndex: m.index, EndIndex: m.index + m[0].length });
        }
    }

    // US slash date: MM/DD/YYYY
    const slashRe = new RegExp(`\\b(\\d{1,2})\\/(\\d{1,2})\\/(${YEAR_PATTERN_PART})\\b`, 'g');
    while ((m = slashRe.exec(text)) !== null) {
        const start = buildValidUtcDate(Number(m[3]), Number(m[1]), Number(m[2]), false);
        const end = buildValidUtcDate(Number(m[3]), Number(m[1]), Number(m[2]), true);
        if (start && end) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 3,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        } else {
            blockedSpans.push({ StartIndex: m.index, EndIndex: m.index + m[0].length });
        }
    }

    return matches;
}

function collectMonthQuarterFyMatches(text: string, now: Date, fyStartMonth: number): RawPeriodMatch[] {
    const matches: RawPeriodMatch[] = [];
    let m: RegExpExecArray | null;

    // ISO Year-Month: "2025-06", "2010-12" (excludes YYYY-MM-DD and SKU/UUID/standard-code tokens)
    const isoMonthRe = new RegExp(`\\b(${YEAR_PATTERN_PART})-(0[1-9]|1[0-2])\\b(?!-\\d{2}\\b)`, 'g');
    while ((m = isoMonthRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        if (isEmbeddedInCodeToken(text, startIdx, endIdx) || isFalsePositiveYearPrefix(text, startIdx)) {
            continue;
        }
        const b = monthBounds(Number(m[1]), Number(m[2]));
        if (b) {
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 4,
                Periods: [{ MatchedText: m[0], Granularity: 'month', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Month + Year: "March 2025", "Oct. 2024", "Jan 2027"
    const monthYrRe = new RegExp(`\\b(${MONTH_PATTERN_PART})\\.? (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = monthYrRe.exec(text)) !== null) {
        const mon = MONTH_NAME_TO_NUMBER[m[1].toLowerCase()];
        const b = mon ? monthBounds(Number(m[2]), mon) : null;
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 4,
                Periods: [{ MatchedText: m[0], Granularity: 'month', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Quarter + FY: "Q1 FY26", "Q1 of FY26", "FY26 Q1"
    const qFyRe = /\bQ([1-4]) (?:of )?FY ?(\d{2}|\d{4})\b/gi;
    while ((m = qFyRe.exec(text)) !== null) {
        const b = quarterBounds(expandTwoDigitFyYear(m[2]), Number(m[1]), fyStartMonth, true);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 4,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }
    const fyQRe = /\bFY ?(\d{2}|\d{4}) Q([1-4])\b/gi;
    while ((m = fyQRe.exec(text)) !== null) {
        const b = quarterBounds(expandTwoDigitFyYear(m[1]), Number(m[2]), fyStartMonth, true);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 4,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Quarter + Calendar Year: "Q3 2025", "Q1 of 2025", "2025 Q3"
    const qYrRe = new RegExp(`\\bQ([1-4]) (?:of )?(${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = qYrRe.exec(text)) !== null) {
        const b = quarterBounds(Number(m[2]), Number(m[1]), 1, false);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 5,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }
    const yrQRe = new RegExp(`\\b(${YEAR_PATTERN_PART}) Q([1-4])\\b`, 'gi');
    while ((m = yrQRe.exec(text)) !== null) {
        const b = quarterBounds(Number(m[1]), Number(m[2]), 1, false);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 5,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Standalone Fiscal Year: "FY25", "FY 2025", "FY2026"
    const fyRe = /\bFY ?(\d{2}|\d{4})\b/gi;
    while ((m = fyRe.exec(text)) !== null) {
        const b = fiscalYearBounds(expandTwoDigitFyYear(m[1]), fyStartMonth);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'fiscal_year', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Relative fiscal year, quarter, month, and day phrases
    const relFyRe = /\b(last|prior|previous|this|current|next) fiscal year\b/gi;
    while ((m = relFyRe.exec(text)) !== null) {
        const curFy = currentFiscalYearForDate(now, fyStartMonth);
        const dir = m[1].toLowerCase();
        const targetFy = dir === 'next' ? curFy + 1 : dir === 'this' || dir === 'current' ? curFy : curFy - 1;
        const b = fiscalYearBounds(targetFy, fyStartMonth);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'fiscal_year', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Relative fiscal quarter uses fyStartMonth; unqualified relative quarter uses calendar quarters (matching Q3 2025 vs Q3 FY25).
    const relFiscalQRe = /\b(last|prior|previous|this|current|next) fiscal quarter\b/gi;
    while ((m = relFiscalQRe.exec(text)) !== null) {
        const dir = m[1].toLowerCase();
        const offset = dir === 'next' ? 1 : dir === 'this' || dir === 'current' ? 0 : -1;
        const b = relativeQuarterBounds(now, offset, fyStartMonth);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 5,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    const relCalQRe = /\b(last|prior|previous|this|current|next) quarter\b/gi;
    while ((m = relCalQRe.exec(text)) !== null) {
        const dir = m[1].toLowerCase();
        const offset = dir === 'next' ? 1 : dir === 'this' || dir === 'current' ? 0 : -1;
        const b = relativeQuarterBounds(now, offset, 1);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'quarter', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    const relMonRe = /\b(last|prior|previous|this|current|next) month\b/gi;
    while ((m = relMonRe.exec(text)) !== null) {
        const dir = m[1].toLowerCase();
        const offset = dir === 'next' ? 1 : dir === 'this' || dir === 'current' ? 0 : -1;
        const total = now.getUTCFullYear() * MONTHS_PER_YEAR + now.getUTCMonth() + offset;
        const yr = Math.floor(total / MONTHS_PER_YEAR);
        const mon = ((total % MONTHS_PER_YEAR) + MONTHS_PER_YEAR) % MONTHS_PER_YEAR + 1;
        const b = monthBounds(yr, mon);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'month', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    const relDayRe = /\b(yesterday|today|tomorrow)\b/gi;
    while ((m = relDayRe.exec(text)) !== null) {
        const word = m[1].toLowerCase();
        const offset = word === 'yesterday' ? -1 : word === 'tomorrow' ? 1 : 0;
        const shifted = new Date(now.getTime() + offset * MS_PER_UTC_DAY);
        const start = buildValidUtcDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate(), false);
        const end = buildValidUtcDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate(), true);
        if (start && end) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'day', PeriodStart: start, PeriodEnd: end }],
            });
        }
    }

    return matches;
}

function collectGuardedYearMatches(text: string, now: Date, blockedSpans: readonly BlockedSpan[]): RawPeriodMatch[] {
    const matches: RawPeriodMatch[] = [];
    const acceptedYearEndIndices: number[] = [];
    let m: RegExpExecArray | null;

    // Pre-cutoff phrases ("before 2024", "prior to 2024") anchor to the end of the preceding year (2023-12-31).
    const beforeYearRe = new RegExp(`\\b(?:before|prior to) (${YEAR_PATTERN_PART})\\b`, 'gi');
    while ((m = beforeYearRe.exec(text)) !== null) {
        const yearStart = m.index + m[0].length - m[1].length;
        const yearEnd = m.index + m[0].length;
        const targetYear = Number(m[1]) - 1;
        if (targetYear < MIN_POLICY_YEAR || targetYear > MAX_POLICY_YEAR) continue;
        if (overlapsAnySpan(yearStart, yearEnd, blockedSpans) || isEmbeddedInCodeToken(text, yearStart, yearEnd)) continue;
        const b = calendarYearBounds(targetYear);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: yearEnd, Priority: 6,
                Periods: [{ MatchedText: m[0], Granularity: 'year', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Context-guarded 4-digit calendar year (with continuation propagation for lists/comparisons like "for 2024, 2025, and 2026" or "Compare 2024 dues vs 2025")
    const yrRe = new RegExp(`\\b(${YEAR_PATTERN_PART})\\b`, 'g');
    while ((m = yrRe.exec(text)) !== null) {
        const startIdx = m.index;
        const endIdx = m.index + m[0].length;
        const year = Number(m[1]);
        if (year < MIN_POLICY_YEAR || year > MAX_POLICY_YEAR) continue;
        if (overlapsAnySpan(startIdx, endIdx, blockedSpans) || isEmbeddedInCodeToken(text, startIdx, endIdx)) continue;
        if (isFalsePositiveYearPrefix(text, startIdx)) continue;

        const prefixSlice = text.slice(Math.max(0, startIdx - 24), startIdx);
        const suffixSlice = text.slice(endIdx, Math.min(text.length, endIdx + 24));
        const prevTokens = tokenizePrecedingWords(prefixSlice);
        const prev1 = prevTokens[prevTokens.length - 1] ?? '';
        const prev2 = prevTokens.length === 2 ? `${prevTokens[0]} ${prevTokens[1]}` : '';
        const next1 = firstFollowingWord(suffixSlice);

        // Open-ended post-cutoff prefixes ("since 2024", "after 2024") fail safe to default even before domain nouns.
        if (OPEN_ENDED_YEAR_PREFIXES.has(prev1) || YEAR_FALSE_POSITIVE_FOLLOWERS.has(next1)) continue;

        const hasPriorAcceptedYearNearby = acceptedYearEndIndices.some(
            (prevEnd) => startIdx - prevEnd > 0 && startIdx - prevEnd <= YEAR_LIST_LOOKBACK_CHARS,
        );
        const trimmedPrefix = prefixSlice.trimEnd();
        const followsListOrComparison =
            hasPriorAcceptedYearNearby &&
            (CONTINUATION_CONNECTORS.has(prev1) || trimmedPrefix.endsWith(','));

        const hasDateContext =
            YEAR_PREFIX_WORDS.has(prev1) ||
            YEAR_TWO_WORD_PREFIXES.has(prev2) ||
            YEAR_FOLLOW_DOMAIN_WORDS.has(next1) ||
            followsListOrComparison;
        if (!hasDateContext) continue;

        const b = calendarYearBounds(year);
        if (b) {
            acceptedYearEndIndices.push(endIdx);
            matches.push({
                StartIndex: startIdx, EndIndex: endIdx, Priority: 7,
                Periods: [{ MatchedText: m[0], Granularity: 'year', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    // Relative year phrases
    const relYrRe = /\b(last|prior|previous|this|current|next) year\b/gi;
    while ((m = relYrRe.exec(text)) !== null) {
        const curY = now.getUTCFullYear();
        const dir = m[1].toLowerCase();
        const targetY = dir === 'next' ? curY + 1 : dir === 'this' || dir === 'current' ? curY : curY - 1;
        const b = calendarYearBounds(targetY);
        if (b) {
            matches.push({
                StartIndex: m.index, EndIndex: m.index + m[0].length, Priority: 7,
                Periods: [{ MatchedText: m[0], Granularity: 'year', PeriodStart: b.Start, PeriodEnd: b.End }],
            });
        }
    }

    return matches;
}

function selectNonOverlappingMatches(candidates: readonly RawPeriodMatch[]): RawPeriodMatch[] {
    const sorted = [...candidates].sort(
        (a, b) => a.Priority - b.Priority || (b.EndIndex - b.StartIndex) - (a.EndIndex - a.StartIndex) || a.StartIndex - b.StartIndex,
    );
    const accepted: RawPeriodMatch[] = [];
    for (const cand of sorted) {
        const overlaps = accepted.some((acc) => cand.StartIndex < acc.EndIndex && cand.EndIndex > acc.StartIndex);
        if (!overlaps) accepted.push(cand);
    }
    accepted.sort((a, b) => a.StartIndex - b.StartIndex);
    return accepted;
}

function deduplicatePeriods(periods: readonly ParsedCanonTimePeriod[]): ParsedCanonTimePeriod[] {
    const deduped: ParsedCanonTimePeriod[] = [];
    const seen = new Set<string>();
    for (const p of periods) {
        const key = `${p.Granularity}|${p.PeriodStart.getTime()}|${p.PeriodEnd.getTime()}`;
        if (!seen.has(key)) {
            seen.add(key);
            deduped.push(p);
        }
    }
    return deduped;
}

function classifyRelativeToNowDay(asOf: Date | string, now: Date): { readonly IsHistorical: boolean; readonly IsFuture: boolean } {
    const startOfNowDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
    const endOfNowDay = Date.UTC(
        now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(),
        END_OF_DAY_HOURS, END_OF_DAY_MINUTES, END_OF_DAY_SECONDS, END_OF_DAY_MS,
    );
    if (typeof asOf === 'string') {
        const parts = asOf.split('-').map(Number);
        const targetStart = Date.UTC(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
        const targetEnd = Date.UTC(
            parts[0], parts[1] - 1, parts[2],
            END_OF_DAY_HOURS, END_OF_DAY_MINUTES, END_OF_DAY_SECONDS, END_OF_DAY_MS,
        );
        return { IsHistorical: targetEnd < startOfNowDay, IsFuture: targetStart > endOfNowDay };
    }
    const ms = asOf.getTime();
    return { IsHistorical: ms < startOfNowDay, IsFuture: ms > endOfNowDay };
}

/**
 * Deterministically parses explicit time intent from a natural-language question into an
 * `AsOfDate` compatible with {@link EffectiveDateFilter} (`'YYYY-MM-DD'` or `Date`).
 *
 * - Single unambiguous time reference -> `Source: 'explicit'`, `MultipleDatesDetected: false`.
 * - Multi-date comparisons or hyphenated ranges (`"FY22–FY26"`, `"2024 vs 2026"`, `"Q1-Q2 2025"`, `"Jan-Mar 2025"`) ->
 *   `Source: 'default'` (`AsOfDate = Now`), `MultipleDatesDetected: true`, `AllPeriods` populated.
 * - No valid time reference -> `Source: 'default'` (`AsOfDate = Now`), `AllPeriods: []`.
 */
export function ParseCanonAsOfDate(
    question: string | null | undefined,
    options?: CanonAsOfDateParseOptions,
): ParsedCanonAsOfDateResult {
    const now = options?.Now && !Number.isNaN(options.Now.getTime()) ? new Date(options.Now.getTime()) : new Date();
    const fyStartMonth = resolveFiscalStartMonth(options?.FiscalYearStartMonth);
    const rangeAnchor: CanonAsOfDateRangeAnchor = options?.RangeAnchor ?? 'end-clamped';

    if (!question || !question.trim()) {
        return {
            AsOfDate: now, Source: 'default', MultipleDatesDetected: false,
            AllPeriods: [], IsHistorical: false, IsFuture: false,
        };
    }

    const normalized = question.slice(0, MAX_ASOF_QUESTION_LENGTH).split(/\s+/).join(' ');
    const blockedSpans: BlockedSpan[] = [];
    const rangeMatches = collectRangeMatches(normalized, fyStartMonth, blockedSpans);
    const exactMatches = collectExactDateMatches(normalized, blockedSpans);
    const mqFyMatches = collectMonthQuarterFyMatches(normalized, now, fyStartMonth);
    const yearMatches = collectGuardedYearMatches(normalized, now, blockedSpans);

    const selected = selectNonOverlappingMatches([...rangeMatches, ...exactMatches, ...mqFyMatches, ...yearMatches]);
    const rawPeriods: RawPeriodBounds[] = [];
    for (const match of selected) rawPeriods.push(...match.Periods);
    const allPeriods = deduplicatePeriods(rawPeriods.map((p) => anchorPeriod(p, now, rangeAnchor)));

    if (allPeriods.length === 0) {
        return {
            AsOfDate: now, Source: 'default', MultipleDatesDetected: false,
            AllPeriods: [], IsHistorical: false, IsFuture: false,
        };
    }
    if (allPeriods.length > 1) {
        return {
            AsOfDate: now, Source: 'default', MultipleDatesDetected: true,
            AllPeriods: allPeriods, IsHistorical: false, IsFuture: false,
        };
    }

    const single = allPeriods[0];
    const rel = classifyRelativeToNowDay(single.AsOfDate, now);
    return {
        AsOfDate: single.AsOfDate,
        Source: 'explicit',
        MatchedText: single.MatchedText,
        Granularity: single.Granularity,
        PeriodStart: single.PeriodStart,
        PeriodEnd: single.PeriodEnd,
        MultipleDatesDetected: false,
        AllPeriods: allPeriods,
        IsHistorical: rel.IsHistorical,
        IsFuture: rel.IsFuture,
    };
}
