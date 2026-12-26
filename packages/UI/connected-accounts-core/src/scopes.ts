/**
 * Pure L0 OAuth scope projection, toggle, and diff helpers.
 *
 * Contract with MemberJunction backend (`ParseBindingAllowedScopesStrict`):
 * - `AllowedScopes === null` means ALL account scopes are permitted.
 *   In the UI, all available scope checkboxes project as visibly checked (`All N scopes`).
 * - Unchecking a single scope smoothly transitions from `null` to an explicit custom
 *   allowlist of the remaining `N - 1` scopes (`Custom (N-1 of N)`).
 * - Re-checking the final unchecked scope normalizes back to `null` (`All N scopes`).
 * - `UnselectAllScopes()` sets `[]` (explicit empty allowlist — `No scopes (0 of N)`),
 *   which the backend preserves fail-closed separately from `null`.
 */

import type { ConnectedAccountScopeItem, ScopeSelectionSummary } from './types.js';

/** Normalizes a scope token for case-insensitive comparison. */
function normalizeScopeToken(scope: string): string {
  return scope.trim().toLowerCase();
}

/** Builds a lowercase -> canonical scope map from the available catalog. */
function buildAvailableScopeLookup(
  availableScopes: readonly ConnectedAccountScopeItem[],
): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const item of availableScopes) {
    const clean = item.Scope.trim();
    if (clean) {
      lookup.set(clean.toLowerCase(), clean);
    }
  }
  return lookup;
}

/**
 * Projects `allowedScopes` onto the list of checked scope codes for UI checkboxes.
 * When `allowedScopes === null`, EVERY available scope is returned as checked.
 */
export function ProjectVisibleScopes(
  allowedScopes: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): string[] {
  if (allowedScopes === null) {
    return availableScopes.map((item) => item.Scope.trim()).filter((s) => s.length > 0);
  }
  const availableLookup = buildAvailableScopeLookup(availableScopes);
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
 * - Checking the last unchecked available scope normalizes back to `null` ("All scopes").
 */
export function ToggleScopeSelection(
  currentAllowed: readonly string[] | null,
  scopeCode: string,
  availableScopes: readonly ConnectedAccountScopeItem[],
): string[] | null {
  const targetKey = normalizeScopeToken(scopeCode);
  if (!targetKey) {
    return currentAllowed === null ? null : [...currentAllowed];
  }

  const availableCanonical = availableScopes
    .map((item) => item.Scope.trim())
    .filter((s) => s.length > 0);
  const availableLookup = buildAvailableScopeLookup(availableScopes);
  const canonicalTarget = availableLookup.get(targetKey) ?? scopeCode.trim();

  const currentProjected = ProjectVisibleScopes(currentAllowed, availableScopes);
  const nextKeys = new Set(currentProjected.map(normalizeScopeToken));

  if (nextKeys.has(targetKey)) {
    nextKeys.delete(targetKey);
  } else {
    nextKeys.add(targetKey);
  }

  // If every available scope is checked (and there is at least one), collapse cleanly to `null` ("All scopes").
  if (
    availableCanonical.length > 0 &&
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

/** Computes the UI summary pill (`All N scopes` / `Custom (k of N)` / `No scopes (0 of N)`). */
export function SummarizeScopeSelection(
  allowedScopes: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): ScopeSelectionSummary {
  const total = availableScopes.length;
  if (total === 0) {
    return {
      Mode: allowedScopes !== null && allowedScopes.length === 0 ? 'none' : 'all',
      SelectedCount: 0,
      TotalCount: 0,
      BadgeText: allowedScopes !== null && allowedScopes.length === 0 ? 'No scopes' : 'All scopes',
    };
  }

  if (allowedScopes === null) {
    return {
      Mode: 'all',
      SelectedCount: total,
      TotalCount: total,
      BadgeText: `All ${total} ${total === 1 ? 'scope' : 'scopes'}`,
    };
  }

  const allowedKeys = new Set(allowedScopes.map(normalizeScopeToken));
  let selectedCount = 0;
  for (const item of availableScopes) {
    if (allowedKeys.has(normalizeScopeToken(item.Scope))) {
      selectedCount += 1;
    }
  }

  if (selectedCount === total) {
    return {
      Mode: 'all',
      SelectedCount: total,
      TotalCount: total,
      BadgeText: `All ${total} ${total === 1 ? 'scope' : 'scopes'}`,
    };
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
 * Returns `0` when both allowlists project identically onto `availableScopes`.
 */
export function CountScopeDelta(
  previousAllowed: readonly string[] | null,
  nextAllowed: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): number {
  const prevEffective = canonicalizeForComparison(previousAllowed, availableScopes);
  const nextEffective = canonicalizeForComparison(nextAllowed, availableScopes);

  if (prevEffective === null && nextEffective === null) {
    return 0;
  }

  const prevSet = new Set(
    ProjectVisibleScopes(prevEffective, availableScopes).map(normalizeScopeToken),
  );
  const nextSet = new Set(
    ProjectVisibleScopes(nextEffective, availableScopes).map(normalizeScopeToken),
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

  if (delta === 0 && (prevEffective === null) !== (nextEffective === null)) {
    return 1;
  }
  return delta;
}

/** Returns `true` when two allowlists represent the same effective permissions. */
export function AreScopeAllowlistsEqual(
  a: readonly string[] | null,
  b: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): boolean {
  return CountScopeDelta(a, b, availableScopes) === 0;
}

function canonicalizeForComparison(
  allowed: readonly string[] | null,
  availableScopes: readonly ConnectedAccountScopeItem[],
): readonly string[] | null {
  if (allowed === null) {
    return null;
  }
  if (availableScopes.length === 0) {
    return allowed;
  }
  const allowedKeys = new Set(allowed.map(normalizeScopeToken));
  const coversAll = availableScopes.every((item) => allowedKeys.has(normalizeScopeToken(item.Scope)));
  if (coversAll && allowedKeys.size === availableScopes.length) {
    return null;
  }
  return allowed;
}
