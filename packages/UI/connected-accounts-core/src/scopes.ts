/**
 * Pure L0 OAuth scope validation, projection, toggle, and diff helpers.
 *
 * Strict contract parity with MemberJunction backend (`ParseBindingAllowedScopesStrict`):
 * - `AllowedScopes === null` means ALL account scopes are permitted.
 *   In the UI, all available scope checkboxes project as visibly checked (`All N scopes`).
 * - Unchecking a single scope transitions from `null` to an explicit custom allowlist
 *   of the remaining `N - 1` scopes (`Custom (N-1 of N)`).
 * - Checking the final checkbox only collapses back to `null` when explicitly allowed
 *   (e.g., reverting an uncommitted uncheck from a `null` baseline); an explicit persisted
 *   allowlist is never silently widened to wildcard `null` unless the user clicks `Select all`.
 * - `UnselectAllScopes()` sets `[]` (explicit empty allowlist — `No scopes (0 of N)`),
 *   which the backend preserves fail-closed separately from `null`.
 * - Corrupt persisted `AllowedScopesJSON` is flagged via `Valid: false` / `HasInvalidScopes: true`
 *   and NEVER widened to `null` ("all scopes").
 */

import type { ConnectedAccountScopeItem, ScopeSelectionSummary } from './types.js';

/** Matches backend `ParseBindingAllowedScopesStrict` maximum explicit scope array size. */
export const MAX_BINDING_SCOPES = 100; // Matches backend MAX_BINDING_SCOPES limit in connectedAccountAccess.ts
/** Matches backend `ParseBindingAllowedScopesStrict` maximum single OAuth scope token length. */
export const MAX_SCOPE_TOKEN_LENGTH = 255; // Matches backend MAX_SCOPE_TOKEN_LENGTH limit in connectedAccountAccess.ts

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'toLocaleString',
  'isPrototypeOf',
  'propertyIsEnumerable',
]);

/** Normalizes a scope token for case-insensitive comparison. */
function normalizeScopeToken(scope: string): string {
  return scope.trim().toLowerCase();
}

/** Validates a single scope token against strict backend rules. */
function isValidScopeToken(token: string): boolean {
  if (
    !token ||
    token.length > MAX_SCOPE_TOKEN_LENGTH ||
    token === '*' ||
    /[\s,*]/.test(token) ||
    FORBIDDEN_PROTOTYPE_KEYS.has(token)
  ) {
    return false;
  }
  return true;
}

/**
 * Validates an in-memory `AllowedScopes` value against strict backend rules before persistence.
 * `null` (all scopes) and `[]` (explicit fail-closed zero scopes) are both valid.
 */
export function ValidateAllowedScopes(
  scopes: readonly string[] | null,
): { Valid: boolean; ErrorMessage?: string } {
  if (scopes === null) {
    return { Valid: true };
  }
  if (scopes.length > MAX_BINDING_SCOPES) {
    return {
      Valid: false,
      ErrorMessage: `Allowed scopes cannot exceed ${MAX_BINDING_SCOPES} entries.`,
    };
  }
  for (const raw of scopes) {
    if (typeof raw !== 'string') {
      return { Valid: false, ErrorMessage: 'Allowed scopes must contain only string tokens.' };
    }
    const trimmed = raw.trim();
    if (!isValidScopeToken(trimmed)) {
      return {
        Valid: false,
        ErrorMessage: `Invalid OAuth scope token "${trimmed.slice(0, 40)}".`,
      };
    }
  }
  return { Valid: true };
}

/**
 * Parses a raw `AllowedScopesJSON` string with exact parity to backend `ParseBindingAllowedScopesStrict`:
 * - `null` / blank -> `{ Valid: true, Scopes: null }` (all scopes permitted)
 * - `'[]'` -> `{ Valid: true, Scopes: [] }` (explicit zero scopes permitted)
 * - Corrupt JSON, non-array, >100 entries, wildcards (`*`), whitespace/commas, prototype keys,
 *   oversized tokens, or non-strings -> `{ Valid: false, Scopes: null }` (backend denies fail-closed).
 */
export function ParseStrictBindingAllowedScopes(
  raw: string | null | undefined,
): { Valid: boolean; Scopes: string[] | null } {
  if (!raw || !raw.trim()) {
    return { Valid: true, Scopes: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { Valid: false, Scopes: null };
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_BINDING_SCOPES) {
    return { Valid: false, Scopes: null };
  }
  const cleaned: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') {
      return { Valid: false, Scopes: null };
    }
    const trimmed = item.trim();
    if (!isValidScopeToken(trimmed)) {
      return { Valid: false, Scopes: null };
    }
    cleaned.push(trimmed);
  }
  return { Valid: true, Scopes: cleaned };
}

/** Builds a lowercase -> canonical scope map from the available catalog (deduplicated). */
function buildAvailableScopeLookup(
  availableScopes: readonly ConnectedAccountScopeItem[],
): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const item of availableScopes) {
    const clean = item.Scope.trim();
    if (clean && !lookup.has(clean.toLowerCase())) {
      lookup.set(clean.toLowerCase(), clean);
    }
  }
  return lookup;
}

/** Returns deduplicated canonical catalog scopes plus any extra out-of-catalog scopes present in `allowedScopes`. */
export function BuildDisplayScopeCatalog(
  allowedScopes: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): ConnectedAccountScopeItem[] {
  const result: ConnectedAccountScopeItem[] = [];
  const seen = new Set<string>();
  for (const item of availableScopes) {
    const clean = item.Scope.trim();
    if (!clean) {
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push({ Scope: clean, Label: item.Label, Description: item.Description ?? null });
  }
  if (allowedScopes !== null) {
    for (const raw of allowedScopes) {
      const clean = raw.trim();
      if (!clean) {
        continue;
      }
      const key = clean.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      result.push({
        Scope: clean,
        Label: `${clean} (custom)`,
        Description: 'Scope currently stored on this binding outside the provider catalog.',
      });
    }
  }
  return result;
}

/**
 * Projects `allowedScopes` onto the list of checked scope codes for UI checkboxes.
 * When `allowedScopes === null`, EVERY deduplicated available scope is returned as checked.
 */
export function ProjectVisibleScopes(
  allowedScopes: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): string[] {
  const availableLookup = buildAvailableScopeLookup(availableScopes);
  if (allowedScopes === null) {
    return Array.from(availableLookup.values());
  }
  const seen = new Set<string>();
  const projected: string[] = [];

  for (const raw of allowedScopes) {
    const clean = raw.trim();
    if (!clean) {
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    projected.push(availableLookup.get(key) ?? clean);
  }
  return projected;
}

/** Returns `true` when `scopeCode` should render as checked for `allowedScopes`. */
export function IsScopeChecked(
  allowedScopes: readonly string[] | null,
  scopeCode: string,
): boolean {
  if (allowedScopes === null) {
    return true;
  }
  const target = normalizeScopeToken(scopeCode);
  return allowedScopes.some((s) => normalizeScopeToken(s) === target);
}

/**
 * Toggles a single scope checkbox against `currentAllowed`.
 * - Unchecking from `null` projects all available scopes minus the toggled one.
 * - Checking the last unchecked available scope ONLY collapses back to `null` when
 *   `allowCollapseToAll` is `true` (so an explicit allowlist is never silently widened to wildcard `null`).
 */
export function ToggleScopeSelection(
  currentAllowed: readonly string[] | null,
  scopeCode: string,
  availableScopes: readonly ConnectedAccountScopeItem[],
  allowCollapseToAll = false,
): string[] | null {
  const targetKey = normalizeScopeToken(scopeCode);
  if (!targetKey) {
    return currentAllowed === null ? null : [...currentAllowed];
  }

  const availableLookup = buildAvailableScopeLookup(availableScopes);
  const availableCanonical = Array.from(availableLookup.values());
  const canonicalTarget = availableLookup.get(targetKey) ?? scopeCode.trim();

  const currentProjected = ProjectVisibleScopes(currentAllowed, availableScopes);
  const nextKeys = new Set(currentProjected.map(normalizeScopeToken));

  if (nextKeys.has(targetKey)) {
    nextKeys.delete(targetKey);
  } else {
    nextKeys.add(targetKey);
  }

  // Only collapse back to `null` when caller explicitly allows it (baseline was already `null`)
  // and no extra out-of-catalog scopes are present.
  if (
    allowCollapseToAll &&
    availableCanonical.length > 0 &&
    nextKeys.size === availableCanonical.length &&
    availableCanonical.every((s) => nextKeys.has(s.toLowerCase()))
  ) {
    return null;
  }

  const ordered: string[] = [];
  const emitted = new Set<string>();
  for (const canonical of availableCanonical) {
    const key = canonical.toLowerCase();
    if (nextKeys.has(key) && !emitted.has(key)) {
      emitted.add(key);
      ordered.push(canonical);
    }
  }
  for (const existing of currentProjected) {
    const key = existing.toLowerCase();
    if (nextKeys.has(key) && !emitted.has(key)) {
      emitted.add(key);
      ordered.push(existing);
    }
  }
  if (nextKeys.has(targetKey) && !emitted.has(targetKey)) {
    ordered.push(canonicalTarget);
  }
  return ordered;
}

/** Selects all scopes by normalizing to `null` ("All account scopes permitted"). */
export function SelectAllScopes(): null {
  return null;
}

/** Unselects all scopes by setting an explicit fail-closed empty allowlist `[]`. */
export function UnselectAllScopes(): string[] {
  return [];
}

/** Computes the UI summary pill (`All N scopes` / `Custom (k of N)` / `No scopes (0 of N)` / `Invalid scopes`). */
export function SummarizeScopeSelection(
  allowedScopes: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
  hasInvalidScopes = false,
): ScopeSelectionSummary {
  const displayCatalog = BuildDisplayScopeCatalog(
    hasInvalidScopes ? null : allowedScopes,
    availableScopes,
  );
  const total = displayCatalog.length;

  if (hasInvalidScopes) {
    return {
      Mode: 'invalid',
      SelectedCount: 0,
      TotalCount: total,
      BadgeText: 'Invalid scopes (denied)',
    };
  }

  if (total === 0) {
    if (allowedScopes === null) {
      return { Mode: 'all', SelectedCount: 0, TotalCount: 0, BadgeText: 'All scopes' };
    }
    return { Mode: 'none', SelectedCount: 0, TotalCount: 0, BadgeText: 'No scopes (denied)' };
  }

  if (allowedScopes === null) {
    return {
      Mode: 'all',
      SelectedCount: total,
      TotalCount: total,
      BadgeText: `All ${total} ${total === 1 ? 'scope' : 'scopes'}`,
    };
  }

  const allowedKeys = new Set(allowedScopes.map(normalizeScopeToken).filter((k) => k.length > 0));
  let selectedCount = 0;
  for (const item of displayCatalog) {
    if (allowedKeys.has(normalizeScopeToken(item.Scope))) {
      selectedCount += 1;
    }
  }

  if (selectedCount === 0) {
    return {
      Mode: 'none',
      SelectedCount: 0,
      TotalCount: total,
      BadgeText: `No scopes (0 of ${total})`,
    };
  }
  return {
    Mode: 'custom',
    SelectedCount: selectedCount,
    TotalCount: total,
    BadgeText: `Custom (${selectedCount} of ${total})`,
  };
}

/**
 * Computes the symmetric-difference delta count between two scope allowlists.
 * Strictly distinguishes wildcard `null` ("all scopes") from an explicit array `string[]`
 * so switching between explicit-all and wildcard-all is never silently treated as a no-op.
 */
export function CountScopeDelta(
  previousAllowed: readonly string[] | null,
  nextAllowed: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): number {
  if (previousAllowed === null && nextAllowed === null) {
    return 0;
  }

  const prevSet = new Set(
    ProjectVisibleScopes(previousAllowed, availableScopes).map(normalizeScopeToken),
  );
  const nextSet = new Set(
    ProjectVisibleScopes(nextAllowed, availableScopes).map(normalizeScopeToken),
  );

  let delta = 0;
  for (const s of prevSet) {
    if (!nextSet.has(s)) {
      delta += 1;
    }
  }
  for (const s of nextSet) {
    if (!prevSet.has(s)) {
      delta += 1;
    }
  }

  if (delta === 0 && (previousAllowed === null) !== (nextAllowed === null)) {
    return 1;
  }
  return delta;
}

/** Returns `true` when two allowlists represent the exact same effective permissions. */
export function AreScopeAllowlistsEqual(
  a: readonly string[] | null,
  b: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): boolean {
  return CountScopeDelta(a, b, availableScopes) === 0;
}
