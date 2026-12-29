/**
 * Pure L0 fractional lexicographic `OrderKey` generator and comparator for collaborative
 * Media collections (`BeatsById`, `LineMetaById`, `IterationsById`, `AudioTracksById`).
 *
 * Uses ASCII-ordered base-62 digits (`0-9A-Za-z`) so standard code-point comparison matches
 * lexicographic order identically across all locales and JS runtimes without `Y.Array` whole-list
 * replacement.
 */

/** ASCII-sorted base-62 digit alphabet for fractional lexicographic `OrderKey` values. */
export const MEDIA_ORDER_KEY_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Cardinality of {@link MEDIA_ORDER_KEY_ALPHABET} (62 ASCII-ordered characters). */
const ORDER_KEY_RADIX = 62; // Base-62 radix matching MEDIA_ORDER_KEY_ALPHABET length
/** Midpoint digit index in base-62 (`'V'`), used for initial and unbounded midpoint generation. */
const ORDER_KEY_MIDPOINT_INDEX = 31; // Half of ORDER_KEY_RADIX (floor(62 / 2))

const CHAR_TO_INDEX: ReadonlyMap<string, number> = new Map(
  Array.from(MEDIA_ORDER_KEY_ALPHABET).map((ch, idx) => [ch, idx]),
);

/**
 * Deterministic code-point comparator for fractional `OrderKey` strings (locale-independent).
 */
export function CompareOrderKeys(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/**
 * Returns `true` when `key` is a non-empty string composed exclusively of base-62 characters
 * from {@link MEDIA_ORDER_KEY_ALPHABET} and does not end with the minimum digit `'0'`.
 */
export function IsValidOrderKey(key: string | null | undefined): boolean {
  if (typeof key !== 'string' || key.length === 0) {
    return false;
  }
  if (key.endsWith('0')) {
    return false;
  }
  for (let i = 0; i < key.length; i++) {
    if (!CHAR_TO_INDEX.has(key[i])) {
      return false;
    }
  }
  return true;
}

function assertValidBound(label: string, value: string): void {
  if (!IsValidOrderKey(value)) {
    throw new Error(`Invalid OrderKey bound for ${label}: "${value}"`);
  }
}

function digitAt(value: string, index: number, defaultDigit: number): number {
  if (index >= value.length) {
    return defaultDigit;
  }
  return CHAR_TO_INDEX.get(value[index]) ?? defaultDigit;
}

function generateKeyBefore(after: string): string {
  assertValidBound('after', after);
  let i = 0;
  while (i < after.length && after[i] === '0') {
    i++;
  }
  if (i >= after.length) {
    throw new Error(`Cannot generate an OrderKey before minimum bound "${after}"`);
  }
  const digit = digitAt(after, i, 0);
  const prefix = after.slice(0, i);
  if (digit > 1) {
    return prefix + MEDIA_ORDER_KEY_ALPHABET[Math.floor(digit / 2)];
  }
  return prefix + '0' + MEDIA_ORDER_KEY_ALPHABET[ORDER_KEY_MIDPOINT_INDEX];
}

function generateKeyAfter(before: string): string {
  assertValidBound('before', before);
  const lastIdx = before.length - 1;
  const lastDigit = digitAt(before, lastIdx, 0);
  if (lastDigit < ORDER_KEY_RADIX - 1) {
    const nextDigit = Math.floor((lastDigit + ORDER_KEY_RADIX) / 2);
    if (nextDigit > lastDigit) {
      return before.slice(0, lastIdx) + MEDIA_ORDER_KEY_ALPHABET[nextDigit];
    }
  }
  return before + MEDIA_ORDER_KEY_ALPHABET[ORDER_KEY_MIDPOINT_INDEX];
}

function generateKeyStrictlyBetween(before: string, after: string): string {
  assertValidBound('before', before);
  assertValidBound('after', after);
  if (CompareOrderKeys(before, after) >= 0) {
    throw new Error(`OrderKey bounds must satisfy before < after (got "${before}" >= "${after}")`);
  }

  let prefix = '';
  let upperBounded = true;
  let index = 0;

  while (true) {
    const low = digitAt(before, index, 0);
    const high = upperBounded ? digitAt(after, index, ORDER_KEY_RADIX) : ORDER_KEY_RADIX;

    if (low === high) {
      prefix += MEDIA_ORDER_KEY_ALPHABET[low];
      index++;
      continue;
    }

    if (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (mid > 0) {
        return prefix + MEDIA_ORDER_KEY_ALPHABET[mid];
      }
    }

    // Gap is 1 (e.g., 'a' vs 'b', or 'a' vs 'a1'): emit low digit, release upper bound if we branched < high
    prefix += MEDIA_ORDER_KEY_ALPHABET[low];
    upperBounded = false;
    index++;
  }
}

/**
 * Generates a fractional lexicographic `OrderKey` strictly between `before` and `after`.
 *
 * - Both omitted/null: returns the base-62 midpoint (`'V'`).
 * - Only `after` provided: returns a key strictly `< after`.
 * - Only `before` provided: returns a key strictly `> before`.
 * - Both provided: returns a key strictly satisfying `before < key < after`.
 */
export function GenerateOrderKeyBetween(
  before?: string | null,
  after?: string | null,
): string {
  const hasBefore = typeof before === 'string' && before.length > 0;
  const hasAfter = typeof after === 'string' && after.length > 0;

  if (!hasBefore && !hasAfter) {
    return MEDIA_ORDER_KEY_ALPHABET[ORDER_KEY_MIDPOINT_INDEX];
  }
  if (!hasBefore && hasAfter) {
    return generateKeyBefore(after);
  }
  if (hasBefore && !hasAfter) {
    return generateKeyAfter(before);
  }
  return generateKeyStrictlyBetween(before as string, after as string);
}

/**
 * Generates `count` strictly ascending `OrderKey` values evenly distributed between optional
 * `before` and `after` bounds using balanced binary subdivision to keep key lengths compact.
 */
export function GenerateOrderKeySequence(
  count: number,
  before?: string | null,
  after?: string | null,
): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`OrderKey sequence count must be a non-negative integer (got ${count})`);
  }
  if (count === 0) {
    return [];
  }
  const results = new Array<string>(count);
  fillBalancedKeys(results, 0, count - 1, before ?? null, after ?? null);
  return results;
}

function fillBalancedKeys(
  out: string[],
  start: number,
  end: number,
  low: string | null,
  high: string | null,
): void {
  if (start > end) {
    return;
  }
  const mid = Math.floor((start + end) / 2);
  const key = GenerateOrderKeyBetween(low, high);
  out[mid] = key;
  fillBalancedKeys(out, start, mid - 1, low, key);
  fillBalancedKeys(out, mid + 1, end, key, high);
}

/**
 * Returns a new array sorted deterministically by `OrderKey` (using `tieBreaker` when two
 * concurrent CRDT insertions generated identical keys).
 */
export function SortByOrderKey<T extends { OrderKey: string }>(
  items: ReadonlyArray<T>,
  tieBreaker?: (a: T, b: T) => number,
): T[] {
  return [...items].sort((a, b) => {
    const orderCmp = CompareOrderKeys(a.OrderKey, b.OrderKey);
    if (orderCmp !== 0) {
      return orderCmp;
    }
    return tieBreaker ? tieBreaker(a, b) : 0;
  });
}
