/**
 * Shared whole-token field-name classification helpers for semantic role,
 * currency/percent/integer formatting, date-role inference, and date-grain detection.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

const MONEY_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'amount', 'price', 'cost', 'revenue', 'budget', 'salary', 'balance',
  'fee', 'fees', 'dues', 'spend', 'payment', 'charge', 'sales', 'subtotal',
  'profit', 'income', 'expense', 'expenses', 'invoice', 'tuition',
  'rebate', 'refund', 'discount',
]);

const NON_MONEY_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'count', 'number', 'num', 'no', 'id', 'ids', 'key',
  'year', 'years', 'fiscalyear', 'month', 'months', 'quarter', 'quarters',
  'week', 'weeks', 'day', 'days', 'hour', 'hours', 'minute', 'minutes',
  'second', 'seconds', 'duration',
  'rank', 'score', 'rating', 'index', 'tier', 'level', 'grade',
  'sequence', 'seq', 'order', 'version', 'code', 'zip', 'postal', 'port', 'extension', 'ext',
  'enrollments', 'enrollment', 'students', 'members', 'registrations', 'orders',
  'items', 'users', 'records', 'rows', 'entries', 'attendees', 'participants',
  'qty', 'quantity', 'units', 'seats', 'credits', 'points',
  'age', 'size', 'length', 'width', 'height', 'depth',
]);

/** Modifiers that turn a trailing `total` into a monetary total (e.g. `OrderTotal`, `GrandTotal`, `LineTotal`). */
const MONEY_TOTAL_PREFIX_TOKENS: ReadonlySet<string> = new Set([
  'order', 'grand', 'line', 'invoice', 'cart', 'net', 'gross', 'sub', 'tax', 'billing', 'payment', 'balance', 'due',
]);

/** Modifiers that identify a `*Rate` field as a unit price / billing rate rather than a percentage. */
const NON_PERCENT_RATE_MODIFIERS: ReadonlySet<string> = new Set([
  'hourly', 'daily', 'weekly', 'monthly', 'annual', 'yearly',
  'billing', 'bill', 'pay', 'wage', 'labor', 'labour', 'exchange', 'fx',
  'shipping', 'freight', 'flat', 'base', 'standard', 'overtime', 'unit', 'room', 'night', 'nightly',
]);

const PERCENT_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'percent', 'percentage', 'pct', 'ratio', 'margin',
]);

const NON_GROUPED_INTEGER_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'year', 'fiscalyear', 'zip', 'zipcode', 'postal', 'postalcode',
  'port', 'code', 'id', 'number', 'num', 'version', 'sequence', 'seq', 'extension', 'ext',
]);

/** Whole tokens indicating a start-date semantic role. */
export const START_DATE_TOKENS: ReadonlySet<string> = new Set([
  'start', 'started', 'starts', 'begin', 'began', 'begins', 'created', 'opened', 'effective', 'from',
]);

/** Whole tokens indicating an end-date semantic role. */
export const END_DATE_TOKENS: ReadonlySet<string> = new Set([
  'end', 'ended', 'ends', 'due', 'finish', 'finished', 'completed', 'closed', 'expires', 'expiry', 'expiration', 'until', 'to',
]);

/** Splits camelCase, PascalCase, snake_case, kebab-case, digit boundaries, or spaces into lowercase whole tokens. */
export function TokenizeFieldName(fieldName: string): string[] {
  if (!fieldName) return [];
  return fieldName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** Strips trailing numeric-year/index suffixes (e.g. `Revenue2024` -> `['revenue']`, `Zip5` -> `['zip']`). */
function stripTrailingDigits(tokens: readonly string[]): string[] {
  let end = tokens.length;
  while (end > 1 && /^[0-9]+$/.test(tokens[end - 1]!)) {
    end--;
  }
  return tokens.slice(0, end);
}

/** Options guiding {@link IsPercentFieldName}. */
export interface PercentFieldNameOptions {
  /** Maximum absolute numeric sample observed in the column (distinguishes fractional rates like 0.08 from HourlyRate=45). */
  SampleMaxAbs?: number;
}

/**
 * Returns `true` when `fieldName` represents a monetary column based on whole-token head-noun rules.
 * Handles `OrderTotal`, `GrandTotal`, `LineTotal`, bare `Total`, `AnnualDues`, `Revenue2024`,
 * and `PricePerHour`/`CostPerUnit`/`RevenuePerStudent`, while rejecting counts, durations, years,
 * grades, tiers, and generic `Total*` counters (e.g. `TotalEnrollments`, `TotalCount`, `TotalHours`).
 */
export function IsCurrencyFieldName(fieldName: string): boolean {
  const rawTokens = TokenizeFieldName(fieldName);
  const tokens = stripTrailingDigits(rawTokens);
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  // Per-unit monetary expressions like `PricePerHour`, `CostPerUnit`, `RevenuePerStudent`
  const perIndex = tokens.indexOf('per');
  if (perIndex > 0 && MONEY_HEAD_TOKENS.has(tokens[perIndex - 1]!)) {
    return true;
  }
  if (NON_MONEY_HEAD_TOKENS.has(head)) return false;
  if (PERCENT_HEAD_TOKENS.has(head) || head === 'rate') return false;
  if (MONEY_HEAD_TOKENS.has(head)) return true;
  if (head === 'total') {
    if (tokens.length === 1) return true;
    const prefix = tokens.slice(0, -1);
    return prefix.some((t) => MONEY_HEAD_TOKENS.has(t) || MONEY_TOTAL_PREFIX_TOKENS.has(t));
  }
  return false;
}

/**
 * Returns `true` when `fieldName` represents a percentage or ratio column based on whole tokens.
 * Prevents substring false positives like `DurationWeeks` (`ratio` inside `duration`),
 * `RegistrationCount`, `StrategyCount`, or unit billing rates like `HourlyRate`.
 */
export function IsPercentFieldName(fieldName: string, options?: PercentFieldNameOptions): boolean {
  const tokens = stripTrailingDigits(TokenizeFieldName(fieldName));
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  if (NON_MONEY_HEAD_TOKENS.has(head)) return false;
  if (tokens.includes('duration')) return false;
  if (PERCENT_HEAD_TOKENS.has(head)) return true;
  if (tokens.includes('percent') || tokens.includes('percentage') || tokens.includes('pct')) {
    return true;
  }
  if (head === 'rate') {
    const prefix = tokens.slice(0, -1);
    if (prefix.some((t) => NON_PERCENT_RATE_MODIFIERS.has(t) || MONEY_HEAD_TOKENS.has(t))) {
      return false;
    }
    if (options?.SampleMaxAbs !== undefined) {
      return options.SampleMaxAbs <= 100;
    }
    // Without samples, treat non-billing `*Rate` fields (e.g. `CompletionRate`, `TaxRate`, `WinRate`) as percentages
    return tokens.length >= 2;
  }
  return false;
}

/**
 * Returns `true` when an integer column represents an identifier, year, postal code, port,
 * or sequence number that should render without thousands separators (e.g. `2025`, not `2,025`).
 */
export function IsNonGroupedIntegerFieldName(fieldName: string): boolean {
  const tokens = stripTrailingDigits(TokenizeFieldName(fieldName));
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  if (NON_GROUPED_INTEGER_HEAD_TOKENS.has(head)) return true;
  return tokens.includes('zip') || tokens.includes('postal') || tokens.includes('year') || tokens.includes('port');
}

/**
 * Infers a column-wide percent storage scale (`'fraction'` for 0..1 ratios vs `'whole'` for 0..100 percentages)
 * from observed numeric values so values on either side of 1 inside the same column never flip scales.
 */
export function InferPercentScaleFromSamples(values: readonly unknown[]): 'fraction' | 'whole' {
  let maxAbs = 0;
  let hasNumeric = false;
  for (const raw of values) {
    if (raw === null || raw === undefined || raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    hasNumeric = true;
    const abs = Math.abs(num);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (!hasNumeric) return 'whole';
  return maxAbs <= 1 ? 'fraction' : 'whole';
}

/** Returns the maximum finite absolute numeric value observed in `values`, or `undefined` if none are numeric. */
export function ComputeSampleMaxAbs(values: readonly unknown[]): number | undefined {
  let maxAbs = 0;
  let hasNumeric = false;
  for (const raw of values) {
    if (raw === null || raw === undefined || raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    hasNumeric = true;
    const abs = Math.abs(num);
    if (abs > maxAbs) maxAbs = abs;
  }
  return hasNumeric ? maxAbs : undefined;
}
