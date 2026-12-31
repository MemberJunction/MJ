import type { IMetadataProvider } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';

/** Canonical MJ: Dashboards ID for the Admin Overview dashboard record. */
export const ADMIN_OVERVIEW_DASHBOARD_ID = '7F453C7A-121C-4EF8-9E42-8DD9A69D9CCE';

interface DashboardNavItemLike {
  ResourceType?: string;
  RecordID?: string;
  AuthorizationName?: string;
}

/**
 * Returns the `MJ: Authorizations` name required to open `dashboardId`, or `null` when
 * the dashboard is not protected by a built-in or nav-item authorization gate.
 */
export function FindDashboardRequiredAuthorization(
  dashboardId: string | null | undefined,
  applications: ReadonlyArray<{ DefaultNavItems?: string | null }> | null | undefined,
): string | null {
  if (!dashboardId) {
    return null;
  }
  const normalizedTarget = NormalizeUUID(dashboardId);
  if (normalizedTarget === NormalizeUUID(ADMIN_OVERVIEW_DASHBOARD_ID)) {
    return 'Admin: Overview';
  }
  if (!applications) {
    return null;
  }
  for (const app of applications) {
    if (!app.DefaultNavItems) {
      continue;
    }
    let items: DashboardNavItemLike[] = [];
    try {
      const parsed: unknown = JSON.parse(app.DefaultNavItems);
      if (Array.isArray(parsed)) {
        items = parsed as DashboardNavItemLike[];
      }
    } catch {
      continue;
    }
    for (const item of items) {
      if (
        item.ResourceType === 'Dashboards' &&
        item.RecordID &&
        item.AuthorizationName &&
        NormalizeUUID(item.RecordID) === normalizedTarget
      ) {
        return item.AuthorizationName;
      }
    }
  }
  return null;
}

/**
 * Evaluates whether the current user is authorized to open the specified dashboard record.
 */
export function IsDashboardAuthorized(
  dashboardId: string | null | undefined,
  md: IMetadataProvider | null | undefined,
): boolean {
  const requiredAuth = FindDashboardRequiredAuthorization(dashboardId, md?.Applications);
  if (!requiredAuth) {
    return true;
  }
  return UserHasNavItemAuthorization(requiredAuth, md ?? undefined);
}
