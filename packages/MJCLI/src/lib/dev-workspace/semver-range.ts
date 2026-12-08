/**
 * Just enough semver-range evaluation for `mj dev workspace` pin checks — pure, no dependencies.
 *
 * The pin derivation has to answer one question: "does this exact version satisfy that declared
 * specifier?" — for the specifiers members' importers declare (`^8.0.0`, `~4.17.1`, `8.0.1`,
 * `>=1.2 <2`, `1.x || 2.x`). Pulling in the `semver` package for one predicate would add a
 * dependency (and an install) to the CLI, so this covers the npm range grammar's ordinary forms and
 * says so — returning `null` — for anything it does not recognise (protocols such as `workspace:` or
 * `npm:`, tags, prerelease versions), so a caller can tell "violates" from "cannot judge".
 *
 * @module lib/dev-workspace/semver-range
 */

/** A version triple. */
type Triple = [number, number, number];

/** A half-open interval `[Min, Max)`; `Max` null = unbounded. `Exact` marks a single version. */
interface Interval {
  Min: Triple;
  Max: Triple | null;
  /** Inclusive upper bound (from `<=` on a full version). */
  MaxInclusive?: boolean;
}

const FULL_VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL_VERSION = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/;
const COMPARATOR = /^(>=|<=|>|<|=|\^|~>?)?\s*(.+)$/;

function compareTriples(a: Triple, b: Triple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** A partial version: the fixed parts, how many there are (0–3). Null when not a version. */
function parsePartial(text: string): { Parts: number[]; Fixed: number } | null {
  const full = FULL_VERSION.exec(text);
  if (full !== null) {
    // A prerelease bound is outside what this module judges.
    if (text.includes('-')) return null;
    return { Parts: [Number(full[1]), Number(full[2]), Number(full[3])], Fixed: 3 };
  }
  const partial = PARTIAL_VERSION.exec(text);
  if (partial === null) return null;
  const parts: number[] = [];
  for (const piece of [partial[1], partial[2], partial[3]]) {
    if (piece === undefined || /^[xX*]$/.test(piece)) break;
    parts.push(Number(piece));
  }
  return { Parts: parts, Fixed: parts.length };
}

/** The smallest version a partial names (`1.2` -> `1.2.0`). */
function floorOf(parts: number[]): Triple {
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** The first version past every version a partial names (`1.2` -> `1.3.0`, `1` -> `2.0.0`). */
function ceilingOf(parts: number[], fixed: number): Triple | null {
  if (fixed === 0) return null;
  if (fixed === 1) return [parts[0] + 1, 0, 0];
  if (fixed === 2) return [parts[0], parts[1] + 1, 0];
  return [parts[0], parts[1], parts[2] + 1];
}

/** `^` — locks the left-most non-zero part. */
function caretInterval(parts: number[], fixed: number): Interval {
  const min = floorOf(parts);
  if (parts[0] > 0 || fixed === 1) return { Min: min, Max: [parts[0] + 1, 0, 0] };
  if ((parts[1] ?? 0) > 0 || fixed === 2) return { Min: min, Max: [0, (parts[1] ?? 0) + 1, 0] };
  return { Min: min, Max: [0, 0, (parts[2] ?? 0) + 1] };
}

/** `~` — locks the minor when one is given, the major otherwise. */
function tildeInterval(parts: number[], fixed: number): Interval {
  const min = floorOf(parts);
  return fixed <= 1 ? { Min: min, Max: [parts[0] + 1, 0, 0] } : { Min: min, Max: [parts[0], parts[1] + 1, 0] };
}

/** One comparator as an interval, or null when it is not one this module reads. */
function comparatorInterval(token: string): Interval | null {
  const match = COMPARATOR.exec(token.trim());
  if (match === null) return null;
  const operator = match[1] ?? '';
  const partial = parsePartial(match[2].trim());
  if (partial === null) return null;
  const { Parts: parts, Fixed: fixed } = partial;
  const ceiling = ceilingOf(parts, fixed);
  switch (operator) {
    case '^':
      return fixed === 0 ? { Min: [0, 0, 0], Max: null } : caretInterval(parts, fixed);
    case '~':
    case '~>':
      return fixed === 0 ? { Min: [0, 0, 0], Max: null } : tildeInterval(parts, fixed);
    case '>=':
      return { Min: floorOf(parts), Max: null };
    case '>':
      return ceiling === null ? { Min: [Number.MAX_SAFE_INTEGER, 0, 0], Max: null } : { Min: ceiling, Max: null };
    case '<':
      return { Min: [0, 0, 0], Max: floorOf(parts) };
    case '<=':
      return fixed === 3 ? { Min: [0, 0, 0], Max: floorOf(parts), MaxInclusive: true } : { Min: [0, 0, 0], Max: ceiling };
    default:
      // `=`, or a bare (partial) version: exactly that version / everything it names.
      return fixed === 3 ? { Min: floorOf(parts), Max: floorOf(parts), MaxInclusive: true } : { Min: floorOf(parts), Max: ceiling };
  }
}

function inInterval(version: Triple, interval: Interval): boolean {
  if (compareTriples(version, interval.Min) < 0) return false;
  if (interval.Max === null) return true;
  const vsMax = compareTriples(version, interval.Max);
  return interval.MaxInclusive === true ? vsMax <= 0 : vsMax < 0;
}

/** One `||` alternative: a hyphen range or space-separated comparators (all must hold). Null = unreadable. */
function satisfiesAlternative(version: Triple, alternative: string): boolean | null {
  const trimmed = alternative.trim();
  if (trimmed === '' || trimmed === '*' || /^[xX]$/.test(trimmed)) return true;
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen !== null) {
    const low = comparatorInterval(`>=${hyphen[1]}`);
    const high = comparatorInterval(`<=${hyphen[2]}`);
    if (low === null || high === null) return null;
    return inInterval(version, low) && inInterval(version, high);
  }
  // `>= 1.2.0` with a space after the operator is legal; glue operators to their version first.
  const tokens = trimmed.replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, '$1').split(/\s+/);
  let all = true;
  for (const token of tokens) {
    const interval = comparatorInterval(token);
    if (interval === null) return null;
    if (!inInterval(version, interval)) all = false;
  }
  return all;
}

/**
 * Whether an exact release version satisfies a declared specifier.
 *
 * @returns true / false when the specifier is an ordinary npm range; null when it is something this
 *          module does not judge (a protocol, a dist-tag, a prerelease version or bound)
 */
export function SatisfiesSpecifier(version: string, specifier: string): boolean | null {
  const exact = FULL_VERSION.exec(version);
  if (exact === null || version.includes('-')) return null;
  const triple: Triple = [Number(exact[1]), Number(exact[2]), Number(exact[3])];
  let anyUnreadable = false;
  for (const alternative of specifier.split('||')) {
    const verdict = satisfiesAlternative(triple, alternative);
    if (verdict === true) return true;
    if (verdict === null) anyUnreadable = true;
  }
  return anyUnreadable ? null : false;
}
