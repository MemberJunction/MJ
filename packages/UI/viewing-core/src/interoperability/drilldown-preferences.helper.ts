/**
 * User-scoped drilldown preference persistence backed strictly by `UserInfoEngine.Instance`
 * (zero `localStorage` / `sessionStorage`).
 */

import { LogError } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';

/** `UserInfoEngine` key controlling whether Draft/Pending queries appear in drilldown pickers. */
export const INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY = 'MJ.Drilldown.IncludeNonApprovedQueries';

/**
 * Returns whether the current user has opted in to displaying Draft/Pending queries in
 * drilldown pickers. Defaults to `false` (Approved queries only).
 */
export function GetIncludeNonApprovedDrilldownQueries(): boolean {
  try {
    const engine = UserInfoEngine.Instance;
    return engine?.GetSetting(INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Persists the user's "Include Draft/Pending Queries" drilldown preference via
 * `UserInfoEngine.Instance` (never `localStorage`).
 */
export async function SetIncludeNonApprovedDrilldownQueries(include: boolean): Promise<boolean> {
  try {
    const engine = UserInfoEngine.Instance;
    if (!engine) {
      return false;
    }
    const result = await engine.SetSetting(
      INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY,
      include ? 'true' : 'false',
    );
    return Boolean(result);
  } catch (err: unknown) {
    LogError('Failed to persist drilldown query approval preference', undefined, err);
    return false;
  }
}
