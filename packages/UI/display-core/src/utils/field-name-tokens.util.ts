/**
 * Shared whole-token field-name classification helpers for semantic role,
 * currency/percent/integer formatting, date-role inference, and date-grain detection.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

const MONEY_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'amount', 'price', 'cost', 'revenue', 'budget', 'salary', 'balance',
  'fee', 'fees', 'spend', 'payment', 'charge', 'sales', 'subtotal',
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

const PERCENT_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'percent', 'percentage', 'pct', 'ratio', 'margin',
]);

const NON_GROUPED_INTEGER_HEAD_TOKENS: ReadonlySet<string> = new Set([
  'year', 'fiscalyear', 'zip', 'zipcode', 'postal', 'postalcode',
  'port', 'code', 'id', 'number', 'num', 'version', 'sequence', 'seq', 'extension', 'ext',
]);

/** Whole tokens indicating a start-date semantic role. */
export const START_DATE_TOKENS: ReadonlySet<string> = new Set([
  'start', 'begin', 'created', 'opened', 'effective', 'from',
]);

/** Whole tokens indicating an end-date semantic role. */
export const END_DATE_TOKENS: ReadonlySet<string> = new Set([
  'end', 'due', 'finish', 'finished', 'completed', 'closed', 'expires', 'expiry', 'expiration', 'until',
]);

/** Splits a camelCase, PascalCase, snake_case, kebab-case, or space-delimited field name into lowercase whole tokens. */
export function TokenizeFieldName(fieldName: string): string[] {
  if (!fieldName) return [];
  return fieldName
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** Options guiding {@link IsPercentFieldName}. */
export interface PercentFieldNameOptions {
  /** Maximum absolute numeric sample observed in the column (distinguishes fractional rates like 0.08 from HourlyRate=45). */
  SampleMaxAbs?: number;
}

/**
 * Returns `true` when `fieldName` represents a monetary column based on whole-token head-noun rules.
 * Rejects counts, durations, years, grades, tiers, and generic `Total*` counters (e.g. `TotalEnrollments`, `TotalCount`, `TotalHours`).
 */
export function IsCurrencyFieldName(fieldName: string): boolean {
  const tokens = TokenizeFieldName(fieldName);
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  if (NON_MONEY_HEAD_TOKENS.has(head)) return false;
  if (PERCENT_HEAD_TOKENS.has(head) || head === 'rate') return false;
  if (MONEY_HEAD_TOKENS.has(head)) return true;
  if (head === 'total' && tokens.length >= 2) {
    return tokens.slice(0, -1).some((t) => MONEY_HEAD_TOKENS.has(t));
  }
  return false;
}

/**
 * Returns `true` when `fieldName` represents a percentage or ratio column based on whole tokens.
 * Prevents substring false positives like `DurationWeeks` (`ratio` inside `duration`), `RegistrationCount`, `StrategyCount`, or `HourlyRate`.
 */
export function IsPercentFieldName(fieldName: string, options?: PercentFieldNameOptions): boolean {
  const tokens = TokenizeFieldName(fieldName);
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  if (NON_MONEY_HEAD_TOKENS.has(head)) return false;
  if (tokens.includes('duration')) return false;
  if (PERCENT_HEAD_TOKENS.has(head)) return true;
  if (tokens.includes('percent') || tokens.includes('percentage') || tokens.includes('pct')) {
    return true;
  }
  if (head === 'rate') {
    return options?.SampleMaxAbs !== undefined && options.SampleMaxAbs <= 1;
  }
  return false;
}

/**
 * Returns `true` when an integer field should be rendered without thousands grouping commas
 * (e.g., `CourseYear` -> `2025`, `ZipCode` -> `90210`, `Port` -> `8080`, `CustomerID` -> `12345`).
 */
export function IsNonGroupedIntegerFieldName(fieldName: string): boolean {
  const tokens = TokenizeFieldName(fieldName);
  if (tokens.length === 0) return false;
  const head = tokens[tokens.length - 1]!;
  return NON_GROUPED_INTEGER_HEAD_TOKENS.has(head);
}

/**
 * Infers a column-wide percent scale (`'fraction'` for `0..1`, `'whole'` for `0..100`)
 * from numeric sample values so values on either side of `1` in the same column never flip scale.
 */
export function InferPercentScaleFromSamples(values: readonly unknown[]): 'fraction' | 'whole' {
  let maxAbs = 0;
  let seen = 0;
  for (const val of values) {
    if (val === null || val === undefined || val === '') continue;
    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num)) continue;
    seen++;
    const abs = Math.abs(num);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (seen === 0) return 'whole';
  return maxAbs <= 1 ? 'fraction' : 'whole';
}

/** Computes the maximum finite absolute numeric value across `values`, or `undefined` if none are numeric. */
export function ComputeSampleMaxAbs(values: readonly unknown[]): number | undefined {
  let maxAbs = 0;
  let seen = 0;
  for (const val of values) {
    if (val === null || val === undefined || val === '') continue;
    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num)) continue;
    seen++;
    const abs = Math.abs(num);
    if (abs > maxAbs) maxAbs = abs;
  }
  return seen > 0 ? maxAbs : undefined;
}
