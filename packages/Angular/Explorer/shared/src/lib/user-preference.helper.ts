import { UserInfoEngine } from '@memberjunction/core-entities';

/** Default debounce delay (ms) for coalescing high-frequency layout/resize writes into one user setting save. */
export const DEFAULT_USER_PREF_DEBOUNCE_MS = 400;

interface PendingSettingWrite {
  timer: ReturnType<typeof setTimeout>;
  serializedValue: string;
}

const pendingWrites = new Map<string, PendingSettingWrite>();

export type UserSettingScalar = string | number | boolean | null;
export type UserSettingValue = UserSettingScalar | UserSettingObject | UserSettingValue[];
export interface UserSettingObject {
  [key: string]: UserSettingValue | undefined;
}

/**
 * Reads a JSON-encoded user preference via {@link UserInfoEngine.Instance}.
 *
 * Returns `defaultValue` when no value is persisted, JSON parsing fails, or the
 * optional `normalize` callback throws. Never reads `localStorage` or `sessionStorage`.
 */
export function ReadUserJsonSetting<T>(
  key: string,
  defaultValue: T,
  normalize?: (raw: UserSettingObject) => T
): T {
  try {
    const raw = UserInfoEngine.Instance.GetSetting(key);
    if (!raw || typeof raw !== 'string') {
      return defaultValue;
    }

    const parsed = JSON.parse(raw) as UserSettingValue;
    if (normalize) {
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return defaultValue;
      }
      return normalize(parsed);
    }
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof defaultValue === 'object' &&
      defaultValue !== null &&
      !Array.isArray(defaultValue)
    ) {
      return { ...defaultValue, ...parsed };
    }
    return parsed as T;
  } catch {
    return defaultValue;
  }
}

function canPersistUserSettings(): boolean {
  try {
    const engine = UserInfoEngine.Instance;
    if (engine.SetSetting !== UserInfoEngine.prototype.SetSetting) {
      return true;
    }
    return Boolean(engine.ProviderToUse?.CurrentUser?.ID);
  } catch {
    return false;
  }
}

/**
 * Immediately persists a JSON-encoded user preference via {@link UserInfoEngine.Instance}.
 *
 * Also clears any pending debounced write for `key` so an earlier timer cannot overwrite
 * a newer explicit save.
 */
export async function WriteUserJsonSetting<T>(key: string, value: T): Promise<boolean> {
  CancelPendingUserJsonSetting(key);
  if (!canPersistUserSettings()) {
    return false;
  }
  return UserInfoEngine.Instance.SetSetting(key, JSON.stringify(value));
}

/**
 * Schedules a debounced JSON preference write through {@link UserInfoEngine.Instance}.
 *
 * Coalesces rapid calls (for example, split-pane drag or keyboard resize events) by `key`
 * so the database only receives the final settled state.
 */
export function WriteUserJsonSettingDebounced<T>(
  key: string,
  value: T,
  delayMs: number = DEFAULT_USER_PREF_DEBOUNCE_MS
): void {
  if (!canPersistUserSettings()) {
    return;
  }
  const serializedValue = JSON.stringify(value);
  const existing = pendingWrites.get(key);
  if (existing) {
    clearTimeout(existing.timer);
  }

  const timer = setTimeout(() => {
    pendingWrites.delete(key);
    if (!canPersistUserSettings()) {
      return;
    }
    void UserInfoEngine.Instance.SetSetting(key, serializedValue).catch((err: Error) => {
      console.warn(`Failed to save user setting '${key}':`, err);
    });
  }, Math.max(0, delayMs));

  pendingWrites.set(key, { timer, serializedValue });
}

/**
 * Flushes one or all pending debounced preference writes immediately.
 * Call from component teardown (`ngOnDestroy`) to guarantee unsaved layout tweaks are persisted.
 */
export async function FlushPendingUserJsonSetting(key?: string): Promise<void> {
  const keysToFlush = key !== undefined ? (pendingWrites.has(key) ? [key] : []) : Array.from(pendingWrites.keys());
  const writes: Promise<boolean>[] = [];

  for (const k of keysToFlush) {
    const entry = pendingWrites.get(k);
    if (!entry) {
      continue;
    }
    clearTimeout(entry.timer);
    pendingWrites.delete(k);
    if (canPersistUserSettings()) {
      writes.push(UserInfoEngine.Instance.SetSetting(k, entry.serializedValue));
    }
  }

  await Promise.all(writes);
}

/**
 * Cancels one or all pending debounced preference writes without saving them.
 */
export function CancelPendingUserJsonSetting(key?: string): void {
  if (key !== undefined) {
    const entry = pendingWrites.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      pendingWrites.delete(key);
    }
    return;
  }

  for (const entry of pendingWrites.values()) {
    clearTimeout(entry.timer);
  }
  pendingWrites.clear();
}
