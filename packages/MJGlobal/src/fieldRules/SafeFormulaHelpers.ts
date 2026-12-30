/**
 * @fileoverview Pure, deterministic, null-safe helper functions exposed inside
 * {@link SafeTransformAstEvaluator} formulas (zero `eval`, zero `new Function`, zero `NewExpression`).
 *
 * Covers ergonomic date arithmetic, null/conditional logic, numeric rounding/clamping, and
 * bounded string manipulation so both humans and AI-generated field rules can express common
 * business transformations safely on client and server identically.
 */

type SafeHelperFn = (...args: unknown[]) => unknown;

const MS_PER_DAY = 86_400_000; // Standard UTC calendar day duration in milliseconds (24 * 60 * 60 * 1000)
const MAX_HELPER_STRING_LENGTH = 100_000; // Caps string helper output to prevent unbounded memory growth in formulas
const MAX_ROUND_DECIMALS = 10; // Caps decimal precision for ROUND() to avoid floating-point exponent overflow
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface ParsedDateInput {
    readonly DateObj: Date;
    readonly DateOnly: boolean;
}

function parseDateValue(raw: unknown): ParsedDateInput | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime()) ? null : { DateObj: new Date(raw.getTime()), DateOnly: false };
    }
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return null;
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? null : { DateObj: d, DateOnly: false };
    }
    const str = String(raw).trim();
    if (!str) return null;
    if (ISO_DATE_ONLY_PATTERN.test(str)) {
        const d = new Date(`${str}T00:00:00.000Z`);
        return Number.isNaN(d.getTime()) ? null : { DateObj: d, DateOnly: true };
    }
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : { DateObj: d, DateOnly: false };
}

function formatDateResult(date: Date, dateOnly: boolean): string {
    const iso = date.toISOString();
    return dateOnly ? iso.slice(0, 10) : iso;
}

function toFiniteNumber(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : null;
}

function clampStringResult(value: string): string {
    if (value.length > MAX_HELPER_STRING_LENGTH) {
        throw new RangeError(`Formula string helper result exceeds maximum length (${MAX_HELPER_STRING_LENGTH})`);
    }
    return value;
}

function todayIso(): string {
    return new Date().toISOString().slice(0, 10);
}

function nowIso(): string {
    return new Date().toISOString();
}

function parseToDateString(raw: unknown): string | null {
    const parsed = parseDateValue(raw);
    if (!parsed) return null;
    return formatDateResult(parsed.DateObj, true);
}

function addDays(rawDate: unknown, rawDays: unknown): string | null {
    const parsed = parseDateValue(rawDate);
    const days = toFiniteNumber(rawDays);
    if (!parsed || days === null) return null;
    const next = new Date(parsed.DateObj.getTime() + Math.trunc(days) * MS_PER_DAY);
    if (Number.isNaN(next.getTime())) return null;
    return formatDateResult(next, parsed.DateOnly);
}

function addMonths(rawDate: unknown, rawMonths: unknown): string | null {
    const parsed = parseDateValue(rawDate);
    const months = toFiniteNumber(rawMonths);
    if (!parsed || months === null) return null;
    const d = parsed.DateObj;
    const targetDay = d.getUTCDate();
    const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + Math.trunc(months);
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = ((totalMonths % 12) + 12) % 12;
    const lastDayOfMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(targetDay, lastDayOfMonth);
    const next = new Date(Date.UTC(
        targetYear,
        targetMonth,
        clampedDay,
        d.getUTCHours(),
        d.getUTCMinutes(),
        d.getUTCSeconds(),
        d.getUTCMilliseconds(),
    ));
    return Number.isNaN(next.getTime()) ? null : formatDateResult(next, parsed.DateOnly);
}

function addYears(rawDate: unknown, rawYears: unknown): string | null {
    const years = toFiniteNumber(rawYears);
    if (years === null) return null;
    return addMonths(rawDate, Math.trunc(years) * 12);
}

function diffDays(rawA: unknown, rawB: unknown): number | null {
    const parsedA = parseDateValue(rawA);
    const parsedB = parseDateValue(rawB);
    if (!parsedA || !parsedB) return null;
    return Math.trunc((parsedA.DateObj.getTime() - parsedB.DateObj.getTime()) / MS_PER_DAY);
}

function coalesce(...args: unknown[]): unknown {
    for (const arg of args) {
        if (arg !== null && arg !== undefined) {
            return arg;
        }
    }
    return null;
}

function conditionalIf(condition: unknown, thenVal: unknown, elseVal?: unknown): unknown {
    return condition ? thenVal : (elseVal ?? null);
}

function isEmptyValue(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return value.trim().length === 0;
    if (Array.isArray(value)) return value.length === 0;
    return false;
}

function roundNumber(raw: unknown, rawDecimals?: unknown): number | null {
    const n = toFiniteNumber(raw);
    if (n === null) return null;
    const decimals = rawDecimals === undefined ? 0 : toFiniteNumber(rawDecimals);
    if (decimals === null) return null;
    const clamped = Math.max(0, Math.min(MAX_ROUND_DECIMALS, Math.trunc(decimals)));
    const factor = 10 ** clamped;
    return Math.round((n + Number.EPSILON) * factor) / factor;
}

function absNumber(raw: unknown): number | null {
    const n = toFiniteNumber(raw);
    return n === null ? null : Math.abs(n);
}

function floorNumber(raw: unknown): number | null {
    const n = toFiniteNumber(raw);
    return n === null ? null : Math.floor(n);
}

function ceilNumber(raw: unknown): number | null {
    const n = toFiniteNumber(raw);
    return n === null ? null : Math.ceil(n);
}

function minNumbers(...args: unknown[]): number | null {
    const nums = args.map(toFiniteNumber).filter((v): v is number => v !== null);
    return nums.length === 0 ? null : Math.min(...nums);
}

function maxNumbers(...args: unknown[]): number | null {
    const nums = args.map(toFiniteNumber).filter((v): v is number => v !== null);
    return nums.length === 0 ? null : Math.max(...nums);
}

function clampNumber(raw: unknown, rawMin: unknown, rawMax: unknown): number | null {
    const n = toFiniteNumber(raw);
    const lo = toFiniteNumber(rawMin);
    const hi = toFiniteNumber(rawMax);
    if (n === null || lo === null || hi === null) return null;
    return Math.min(hi, Math.max(lo, n));
}

function upperString(raw: unknown): string {
    return raw === null || raw === undefined ? '' : clampStringResult(String(raw).toUpperCase());
}

function lowerString(raw: unknown): string {
    return raw === null || raw === undefined ? '' : clampStringResult(String(raw).toLowerCase());
}

function trimString(raw: unknown): string {
    return raw === null || raw === undefined ? '' : clampStringResult(String(raw).trim());
}

function concatStrings(...args: unknown[]): string {
    const parts: string[] = [];
    let totalLen = 0;
    for (const arg of args) {
        if (arg !== null && arg !== undefined) {
            const piece = String(arg);
            totalLen += piece.length;
            if (totalLen > MAX_HELPER_STRING_LENGTH) {
                throw new RangeError(`Formula string helper result exceeds maximum length (${MAX_HELPER_STRING_LENGTH})`);
            }
            parts.push(piece);
        }
    }
    return parts.join('');
}

function replaceString(rawSource: unknown, rawSearch: unknown, rawReplacement: unknown): string {
    if (rawSource === null || rawSource === undefined) return '';
    const source = String(rawSource);
    const search = rawSearch === null || rawSearch === undefined ? '' : String(rawSearch);
    if (search.length === 0) return clampStringResult(source);
    const replacement = rawReplacement === null || rawReplacement === undefined ? '' : String(rawReplacement);

    // Pre-flight size check before allocation so REPLACE cannot amplify memory past MAX_HELPER_STRING_LENGTH
    let occurrences = 0;
    let pos = 0;
    while (true) {
        const found = source.indexOf(search, pos);
        if (found === -1) break;
        occurrences++;
        pos = found + search.length;
    }
    const projectedLen = source.length + occurrences * (replacement.length - search.length);
    if (projectedLen > MAX_HELPER_STRING_LENGTH) {
        throw new RangeError(`Formula string helper result exceeds maximum length (${MAX_HELPER_STRING_LENGTH})`);
    }
    return source.split(search).join(replacement);
}

function leftString(raw: unknown, rawCount: unknown): string {
    if (raw === null || raw === undefined) return '';
    const count = toFiniteNumber(rawCount);
    if (count === null || count <= 0) return '';
    return clampStringResult(String(raw).slice(0, Math.trunc(count)));
}

function rightString(raw: unknown, rawCount: unknown): string {
    if (raw === null || raw === undefined) return '';
    const count = toFiniteNumber(rawCount);
    if (count === null || count <= 0) return '';
    const str = String(raw);
    return clampStringResult(str.slice(Math.max(0, str.length - Math.trunc(count))));
}

function lengthOfValue(raw: unknown): number {
    if (raw === null || raw === undefined) return 0;
    if (Array.isArray(raw)) return raw.length;
    return String(raw).length;
}

/**
 * Pure, AST-safe formula helper callables registered in {@link SafeTransformAstEvaluator}.
 */
export const SAFE_FORMULA_HELPERS: ReadonlyMap<string, SafeHelperFn> = new Map<string, SafeHelperFn>([
    ['TODAY', todayIso],
    ['NOW', nowIso],
    ['DATE', parseToDateString],
    ['ADD_DAYS', addDays],
    ['ADD_MONTHS', addMonths],
    ['ADD_YEARS', addYears],
    ['DIFF_DAYS', diffDays],
    ['COALESCE', coalesce],
    ['IF', conditionalIf],
    ['IS_EMPTY', isEmptyValue],
    ['ROUND', roundNumber],
    ['ABS', absNumber],
    ['FLOOR', floorNumber],
    ['CEIL', ceilNumber],
    ['MIN', minNumbers],
    ['MAX', maxNumbers],
    ['CLAMP', clampNumber],
    ['UPPER', upperString],
    ['LOWER', lowerString],
    ['TRIM', trimString],
    ['CONCAT', concatStrings],
    ['REPLACE', replaceString],
    ['LEFT', leftString],
    ['RIGHT', rightString],
    ['LEN', lengthOfValue],
]);

/**
 * The helpers that can hand back one of their own arguments unchanged, and which arguments. Every other
 * helper builds a new string, number or boolean. Add a helper here if it can return what it was given.
 */
export const PASS_THROUGH_FORMULA_HELPERS: ReadonlyMap<string, <T>(args: readonly T[]) => readonly T[]> = new Map([
    ['COALESCE', args => args],
    ['IF', args => args.slice(1, 3)],
]);

/** Ordered list of all AST-safe formula helper function names for UI chips & AI prompts. */
export const SAFE_FORMULA_HELPER_NAMES: readonly string[] = Array.from(SAFE_FORMULA_HELPERS.keys());
