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
/** Default base-62 collision-avoidance suffix length appended to concurrent `OrderKey` inserts. */
export const DEFAULT_ORDER_KEY_JITTER_LENGTH = 4; // 62^3 * 61 (~14.5M) distinct keys per concurrent slot
/** Maximum allowed random suffix length for `OrderKeyGenerationOptions.RandomSuffixLength`. */
const MAX_ORDER_KEY_JITTER_LENGTH = 8; // Upper bound keeping fractional keys compact inside 512 KiB Yjs state

/** Options controlling collision-avoidance suffixes when generating a single `OrderKey`. */
export interface OrderKeyGenerationOptions {
  /**
   * Optional per-client or per-actor token (e.g., Yjs `doc.clientID` or user ID) hashed into
   * a deterministic 4-character base-62 suffix so distinct clients inserting concurrently at the
   * same boundary never generate identical `OrderKey`s.
   */
  ClientToken?: string | number;
  /**
   * Number of random base-62 characters (`1..8`) appended to prevent concurrent insert collisions
   * when `ClientToken` is not provided (defaults to {@link DEFAULT_ORDER_KEY_JITTER_LENGTH}).
   */
  RandomSuffixLength?: number;
  /**
   * Set `true` to suppress collision-avoidance suffixes and return the bare deterministic
   * midpoint key (used internally by {@link GenerateOrderKeySequence}).
   */
  Deterministic?: boolean;
}

/**
 * Outcome returned by {@link RebalanceOrderKeysForInsert}, containing the new item's strictly
 * ordered `OrderKey` and any minimal key updates needed when two existing neighbors shared an
 * identical `OrderKey`.
 */
export interface OrderKeyInsertResolution {
  /** Strictly ordered `OrderKey` for the newly inserted or moved item. */
  OrderKey: string;
  /**
   * Minimal map of `{ [itemId]: updatedOrderKey }` rebalancing only the equal-key neighbor cluster
   * when `before === after`; empty when neighbors were already strictly ordered.
   */
  RebalancedKeys: Record<string, string>;
}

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
  for (let i = 0; i < before.length; i++) {
    const digit = digitAt(before, i, 0);
    if (digit < ORDER_KEY_RADIX - 1) {
      const nextDigit = Math.floor((digit + ORDER_KEY_RADIX) / 2);
      if (nextDigit > digit) {
        return before.slice(0, i) + MEDIA_ORDER_KEY_ALPHABET[nextDigit];
      }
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

function generateDeterministicKeyBetween(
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

function fnv1aHash32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function deriveClientTokenSuffix(clientToken: string | number): string {
  const token = String(clientToken);
  const h1 = fnv1aHash32(token, 2166136261);
  const h2 = fnv1aHash32(`${token}::salt`, 2166136261 ^ 0x9e3779b9);
  const c0 = MEDIA_ORDER_KEY_ALPHABET[h1 % ORDER_KEY_RADIX];
  const c1 = MEDIA_ORDER_KEY_ALPHABET[Math.floor(h1 / ORDER_KEY_RADIX) % ORDER_KEY_RADIX];
  const c2 = MEDIA_ORDER_KEY_ALPHABET[h2 % ORDER_KEY_RADIX];
  // Last digit strictly in [1..61] so generated key never ends with minimum digit '0'
  const c3 = MEDIA_ORDER_KEY_ALPHABET[1 + (Math.floor(h2 / ORDER_KEY_RADIX) % (ORDER_KEY_RADIX - 1))];
  return `${c0}${c1}${c2}${c3}`;
}

function generateRandomJitterSuffix(length: number): string {
  const safeLen = Math.max(1, Math.min(Math.floor(length), MAX_ORDER_KEY_JITTER_LENGTH));
  const bytes = new Uint8Array(safeLen);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < safeLen; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < safeLen; i++) {
    const isLast = i === safeLen - 1;
    const idx = isLast
      ? 1 + (bytes[i] % (ORDER_KEY_RADIX - 1))
      : bytes[i] % ORDER_KEY_RADIX;
    suffix += MEDIA_ORDER_KEY_ALPHABET[idx];
  }
  return suffix;
}

function buildCollisionAvoidanceSuffix(options?: OrderKeyGenerationOptions): string {
  if (options?.Deterministic === true) {
    return '';
  }
  if (options?.ClientToken !== undefined && options.ClientToken !== null) {
    return deriveClientTokenSuffix(options.ClientToken);
  }
  const len = options?.RandomSuffixLength ?? DEFAULT_ORDER_KEY_JITTER_LENGTH;
  return generateRandomJitterSuffix(len);
}

/**
 * Generates a fractional lexicographic `OrderKey` strictly between `before` and `after`.
 *
 * - Both omitted/null: returns a key anchored at base-62 midpoint (`'V'`).
 * - Only `after` provided: returns a key strictly `< after`.
 * - Only `before` provided: returns a key strictly `> before`.
 * - Both provided: returns a key strictly satisfying `before < key < after`.
 *
 * By default appends a collision-avoiding base-62 suffix (derived from `options.ClientToken` or
 * random 4-char jitter) so two CRDT clients concurrently inserting at the same position produce
 * distinct keys that can later be inserted between without throwing. Pass `{ Deterministic: true }`
 * when reproducible midpoint keys are needed. If two existing adjacent items already share an
 * identical `OrderKey`, use {@link RebalanceOrderKeysForInsert} to minimally rebalance the cluster.
 */
export function GenerateOrderKeyBetween(
  before?: string | null,
  after?: string | null,
  options?: OrderKeyGenerationOptions,
): string {
  const baseKey = generateDeterministicKeyBetween(before, after);
  const suffix = buildCollisionAvoidanceSuffix(options);
  return `${baseKey}${suffix}`;
}

/**
 * Generates `count` strictly ascending deterministic `OrderKey` values evenly distributed between
 * optional `before` and `after` bounds using balanced binary subdivision to keep key lengths compact.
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
  const key = generateDeterministicKeyBetween(low, high);
  out[mid] = key;
  fillBalancedKeys(out, start, mid - 1, low, key);
  fillBalancedKeys(out, mid + 1, end, key, high);
}

/**
 * Resolves an insertion `OrderKey` at `insertIndex` inside `sortedItems` without throwing even
 * when two adjacent items share an identical `OrderKey` (e.g., from legacy deterministic inserts).
 *
 * When `before < after` (or inserting at either end), generates a single fresh key with an empty
 * `RebalancedKeys` map. When `before === after`, minimally rebalances only the equal-key neighbor
 * run between its nearest distinct outer bounds so the new item lands strictly between them.
 */
export function RebalanceOrderKeysForInsert<T extends { OrderKey: string }>(
  sortedItems: ReadonlyArray<T>,
  idSelector: (item: T) => string,
  insertIndex: number,
  options?: OrderKeyGenerationOptions,
): OrderKeyInsertResolution {
  const idx = Math.max(0, Math.min(Math.floor(insertIndex), sortedItems.length));
  const before = idx > 0 ? sortedItems[idx - 1].OrderKey : null;
  const after = idx < sortedItems.length ? sortedItems[idx].OrderKey : null;

  if (!before || !after || CompareOrderKeys(before, after) < 0) {
    return {
      OrderKey: GenerateOrderKeyBetween(before, after, options),
      RebalancedKeys: {},
    };
  }

  let clusterStart = idx - 1;
  while (clusterStart > 0 && CompareOrderKeys(sortedItems[clusterStart - 1].OrderKey, before) === 0) {
    clusterStart--;
  }
  let clusterEnd = idx;
  while (
    clusterEnd + 1 < sortedItems.length &&
    CompareOrderKeys(sortedItems[clusterEnd + 1].OrderKey, before) === 0
  ) {
    clusterEnd++;
  }

  const outerBefore = clusterStart > 0 ? sortedItems[clusterStart - 1].OrderKey : null;
  const outerAfter = clusterEnd + 1 < sortedItems.length ? sortedItems[clusterEnd + 1].OrderKey : null;
  const clusterCount = clusterEnd - clusterStart + 1;
  const freshKeys = GenerateOrderKeySequence(clusterCount + 1, outerBefore, outerAfter);
  const insertSlot = idx - clusterStart;

  const rebalancedKeys: Record<string, string> = {};
  for (let offset = 0; offset < clusterCount; offset++) {
    const item = sortedItems[clusterStart + offset];
    const keySlot = offset < insertSlot ? offset : offset + 1;
    rebalancedKeys[idSelector(item)] = freshKeys[keySlot];
  }

  return {
    OrderKey: freshKeys[insertSlot],
    RebalancedKeys: rebalancedKeys,
  };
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
