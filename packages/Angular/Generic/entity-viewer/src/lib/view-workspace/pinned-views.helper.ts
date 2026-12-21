import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

/**
 * Shared `MJ: User Settings` key storing the user's favorited / pinned saved view IDs across
 * `<mj-view-workspace>`, Data Explorer's Command Studio rail, and the Views Library.
 */
export const WORKSPACE_FAVORITE_VIEWS_SETTING_KEY = 'DataExplorer.PinnedViews.v1';

/**
 * Reads the current user's favorited / pinned saved view IDs from `UserInfoEngine.Instance`
 * as a case-insensitive {@link UUIDSet}.
 */
export function ReadFavoriteViewIdsFromUserSettings(): UUIDSet {
  const result = new UUIDSet();
  try {
    const raw = UserInfoEngine.Instance.GetSetting(WORKSPACE_FAVORITE_VIEWS_SETTING_KEY);
    if (!raw) {
      return result;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim().length > 0) {
          result.Add(item.trim());
        }
      }
    }
  } catch {
    // Graceful fallback when settings are unreadable or malformed
  }
  return result;
}

/**
 * Persists the current user's favorited / pinned saved view IDs via `UserInfoEngine.Instance.SetSetting`.
 */
export async function SaveFavoriteViewIdsToUserSettings(ids: UUIDSet): Promise<boolean> {
  try {
    const serialized = JSON.stringify(Array.from(ids));
    return await UserInfoEngine.Instance.SetSetting(WORKSPACE_FAVORITE_VIEWS_SETTING_KEY, serialized);
  } catch {
    return false;
  }
}
