import { UUIDsEqual } from '@memberjunction/global';

/** The minimum an application needs for Home to find it: its ID and its name. */
export interface HomeAppIdentity {
  ID: string;
  Name: string;
}

/**
 * Finds the application a Home pin or a dashboard panel names.
 *
 * Pins store the app two ways, and seeded pins do not always agree on casing: a pin can carry
 * `ApplicationID`, `ApplicationName: 'Chat'` and `Configuration.appName: 'chat'` at once. So an ID is
 * tried first (exact, case-insensitive UUID), then the name, trimmed and compared case-insensitively.
 * A stale ID (an app re-created in another environment) still falls through to the name.
 */
export function FindHomeApp<T extends HomeAppIdentity>(
  apps: readonly T[],
  appName?: string | null,
  appId?: string | null,
): T | undefined {
  const id = appId?.trim();
  if (id) {
    const byId = apps.find(a => UUIDsEqual(a.ID, id));
    if (byId) return byId;
  }
  const name = appName?.trim().toLowerCase();
  if (!name) return undefined;
  return apps.find(a => a.Name.trim().toLowerCase() === name);
}
