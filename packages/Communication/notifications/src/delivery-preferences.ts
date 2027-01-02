import type { MJUserNotificationEntity, MJUserPushDeviceEntity } from '@memberjunction/core-entities';

/**
 * Versioned `MJ: User Settings` key storing per-user notification delivery ergonomics
 * (quiet hours, temporary snooze/pause, lock-screen privacy mode, smart suppression,
 * and DesktopApp resident settings). Synced cross-device via `UserInfoEngine`.
 */
export const USER_NOTIFICATION_DELIVERY_PREFS_SETTING_KEY = 'mj.notifications.deliveryPrefs.v1';

/**
 * Lock-screen and OS banner privacy mode derived directly from `MJUserPushDeviceEntity`.
 * Strictness order: `'Full' < 'TitleOnly' < 'Generic'`.
 */
export type NotificationPrivacyMode = NonNullable<MJUserPushDeviceEntity['NotificationPrivacyMode']>;

/** Semantic notification priority union derived directly from `MJUserNotificationEntity`. */
export type NotificationSemanticPriority = MJUserNotificationEntity['Priority'];

export interface UserNotificationQuietHours {
  Enabled: boolean;
  /** Local 24-hour start time (`HH:MM`), e.g. `"22:00"`. */
  StartLocalTime: string;
  /** Local 24-hour end time (`HH:MM`), e.g. `"07:00"`. */
  EndLocalTime: string;
  /** IANA timezone identifier, e.g. `"America/Chicago"`. Falls back to `"UTC"` if invalid. */
  Timezone: string;
  /** Optional days of week (`0` = Sunday .. `6` = Saturday). Omitted or empty means every day. */
  DaysOfWeek?: number[];
  /** When true, `High` priority or `NeedsAction` notifications bypass quiet hours. Defaults to `false`. */
  AllowHighPriorityBypass: boolean;
}

export interface UserNotificationSmartSuppressionConfig {
  /** Suppresses Mobile Push while the user is actively focused on Desktop or Browser (Decision A5). */
  Enabled: boolean;
  /** Grace window in seconds for active-focus detection and `High`/`NeedsAction` mobile deferral (default `60`). */
  GraceWindowSeconds: number;
}

export interface UserNotificationDesktopResidentConfig {
  /** Closing the main Electron window hides to macOS Menu Bar / Windows System Tray (Decision A3 default `true`). */
  KeepRunningInBackground: boolean;
  /** Launch DesktopApp hidden at OS login (Decision A3 default `false`). */
  LaunchAtLogin: boolean;
}

export interface UserNotificationDeliveryPreferences {
  QuietHours: UserNotificationQuietHours;
  /** ISO-8601 UTC timestamp until which disruptive OS/push alerts are paused, or `null`. */
  PausedUntilIso: string | null;
  /** Global per-user lock-screen / OS banner privacy mode (Decision A4 default `'Full'`). */
  PrivacyMode: NotificationPrivacyMode;
  SmartActiveDeviceSuppression: UserNotificationSmartSuppressionConfig;
  DesktopResident: UserNotificationDesktopResidentConfig;
}

export interface QuietHoursEvaluationResult {
  Suppressed: boolean;
  Reason: 'paused' | 'quiet_hours' | null;
}

export interface ProjectedNotificationText {
  Title: string;
  Body: string;
  PrivacyMode: NotificationPrivacyMode;
}

export const TITLE_ONLY_PRIVACY_BODY = 'Open MemberJunction to view details.';
export const GENERIC_PRIVACY_TITLE = 'MemberJunction';
export const GENERIC_PRIVACY_BODY = 'You have a new notification';

const PRIVACY_RANK: Record<NotificationPrivacyMode, number> = {
  Full: 0,
  TitleOnly: 1,
  Generic: 2,
};

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MIN_GRACE_WINDOW_SECONDS = 5; // Minimum 5s floor so focus/visibility races don't fire duplicate mobile push immediately
const MAX_GRACE_WINDOW_SECONDS = 300; // Upper bound of 5 minutes so urgent High/NeedsAction mobile alerts never stall indefinitely
const DEFAULT_GRACE_WINDOW_SECONDS = 60; // Decision A5: 60s active-focus window and High/NeedsAction mobile deferral grace period

export function CreateDefaultUserNotificationDeliveryPreferences(): UserNotificationDeliveryPreferences {
  return {
    QuietHours: {
      Enabled: false,
      StartLocalTime: '22:00',
      EndLocalTime: '07:00',
      Timezone: 'UTC',
      AllowHighPriorityBypass: false,
    },
    PausedUntilIso: null,
    PrivacyMode: 'Full',
    SmartActiveDeviceSuppression: {
      Enabled: true,
      GraceWindowSeconds: DEFAULT_GRACE_WINDOW_SECONDS,
    },
    DesktopResident: {
      KeepRunningInBackground: true,
      LaunchAtLogin: false,
    },
  };
}

/**
 * Normalizes a raw privacy mode value to a canonical `NotificationPrivacyMode`
 * (or returns `fallback` when missing/invalid).
 */
export function NormalizeNotificationPrivacyMode(
  raw: string | null | undefined,
  fallback: NotificationPrivacyMode = 'Full',
): NotificationPrivacyMode {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  switch (normalized) {
    case 'full':
      return 'Full';
    case 'titleonly':
    case 'title_only':
    case 'title-only':
      return 'TitleOnly';
    case 'generic':
      return 'Generic';
    default:
      return fallback;
  }
}

/**
 * Resolves the effective privacy mode for a delivery target (Decision A4):
 * - Strictly monotonic tightening across user global preference, optional per-device override,
 *   and admin org-wide minimum floor (`Full < TitleOnly < Generic`).
 * - Neither a device override nor a user preference can relax a stricter global or org floor.
 */
export function ResolveEffectivePrivacyMode(
  userMode: NotificationPrivacyMode | null | undefined,
  deviceMode: MJUserPushDeviceEntity['NotificationPrivacyMode'] | undefined,
  orgMinMode: NotificationPrivacyMode | null | undefined,
): NotificationPrivacyMode {
  const user = NormalizeNotificationPrivacyMode(userMode ?? 'Full', 'Full');
  const device = NormalizeNotificationPrivacyMode(deviceMode ?? 'Full', 'Full');
  const floor = NormalizeNotificationPrivacyMode(orgMinMode ?? 'Full', 'Full');
  const candidates: NotificationPrivacyMode[] = [user, device, floor];
  return candidates.reduce((strictest, next) =>
    PRIVACY_RANK[next] > PRIVACY_RANK[strictest] ? next : strictest,
  );
}

/**
 * Projects a notification's title and body for lock-screen / OS banner / third-party push relay delivery.
 * Under `'Generic'`, zero PII or record content leaves MJServer.
 */
export function ProjectNotificationForPrivacyMode(
  title: string,
  body: string,
  mode: NotificationPrivacyMode,
): ProjectedNotificationText {
  switch (mode) {
    case 'Generic':
      return {
        Title: GENERIC_PRIVACY_TITLE,
        Body: GENERIC_PRIVACY_BODY,
        PrivacyMode: 'Generic',
      };
    case 'TitleOnly':
      return {
        Title: title,
        Body: TITLE_ONLY_PRIVACY_BODY,
        PrivacyMode: 'TitleOnly',
      };
    case 'Full':
    default:
      return {
        Title: title,
        Body: body,
        PrivacyMode: 'Full',
      };
  }
}

/**
 * Tolerantly parses the JSON payload stored under `mj.notifications.deliveryPrefs.v1`.
 * Invalid or partial payloads fall back safely to canonical defaults.
 */
export function ParseUserNotificationDeliveryPreferences(
  raw: string | null | undefined,
): UserNotificationDeliveryPreferences {
  const defaults = CreateDefaultUserNotificationDeliveryPreferences();
  if (!raw || !raw.trim()) {
    return defaults;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaults;
    }
    const obj = parsed as Record<string, unknown>;
    return {
      QuietHours: parseQuietHours(obj['QuietHours'], defaults.QuietHours),
      PausedUntilIso: parsePausedUntil(obj['PausedUntilIso']),
      PrivacyMode: NormalizeNotificationPrivacyMode(
        typeof obj['PrivacyMode'] === 'string' ? obj['PrivacyMode'] : undefined,
        defaults.PrivacyMode,
      ),
      SmartActiveDeviceSuppression: parseSmartSuppression(
        obj['SmartActiveDeviceSuppression'],
        defaults.SmartActiveDeviceSuppression,
      ),
      DesktopResident: parseDesktopResident(obj['DesktopResident'], defaults.DesktopResident),
    };
  } catch {
    return defaults;
  }
}

/**
 * Evaluates whether disruptive OS / Mobile Push alerts should be suppressed due to an active
 * pause/snooze or quiet hours window. In-app notification persistence is unaffected.
 */
export function EvaluateQuietHoursAndPause(
  prefs: UserNotificationDeliveryPreferences,
  effectivePriority: NotificationSemanticPriority,
  needsAction: boolean,
  now: Date = new Date(),
): QuietHoursEvaluationResult {
  if (isPauseActive(prefs.PausedUntilIso, now)) {
    return { Suppressed: true, Reason: 'paused' };
  }

  const qh = prefs.QuietHours;
  if (!qh.Enabled) {
    return { Suppressed: false, Reason: null };
  }

  const isUrgent = effectivePriority === 'High' || needsAction;
  if (isUrgent && qh.AllowHighPriorityBypass) {
    return { Suppressed: false, Reason: null };
  }

  if (isInsideQuietHoursWindow(qh, now)) {
    return { Suppressed: true, Reason: 'quiet_hours' };
  }

  return { Suppressed: false, Reason: null };
}

function parseQuietHours(
  raw: unknown,
  fallback: UserNotificationQuietHours,
): UserNotificationQuietHours {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const qh = raw as Record<string, unknown>;
  const start = typeof qh['StartLocalTime'] === 'string' && TIME_PATTERN.test(qh['StartLocalTime'])
    ? qh['StartLocalTime']
    : fallback.StartLocalTime;
  const end = typeof qh['EndLocalTime'] === 'string' && TIME_PATTERN.test(qh['EndLocalTime'])
    ? qh['EndLocalTime']
    : fallback.EndLocalTime;
  const tz = typeof qh['Timezone'] === 'string' && isValidIanaTimezone(qh['Timezone'])
    ? qh['Timezone']
    : fallback.Timezone;
  const days = parseDaysOfWeek(qh['DaysOfWeek']);

  return {
    Enabled: qh['Enabled'] === true,
    StartLocalTime: start,
    EndLocalTime: end,
    Timezone: tz,
    ...(days !== undefined ? { DaysOfWeek: days } : {}),
    AllowHighPriorityBypass: qh['AllowHighPriorityBypass'] === true,
  };
}

function parseDaysOfWeek(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const valid = raw
    .filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6);
  return valid.length > 0 ? [...new Set(valid)].sort((a, b) => a - b) : undefined;
}

function parsePausedUntil(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const parsedMs = Date.parse(raw);
  return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;
}

function parseSmartSuppression(
  raw: unknown,
  fallback: UserNotificationSmartSuppressionConfig,
): UserNotificationSmartSuppressionConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const graceRaw = typeof obj['GraceWindowSeconds'] === 'number' && Number.isFinite(obj['GraceWindowSeconds'])
    ? Math.round(obj['GraceWindowSeconds'])
    : fallback.GraceWindowSeconds;
  const clampedGrace = Math.min(MAX_GRACE_WINDOW_SECONDS, Math.max(MIN_GRACE_WINDOW_SECONDS, graceRaw));
  return {
    Enabled: typeof obj['Enabled'] === 'boolean' ? obj['Enabled'] : fallback.Enabled,
    GraceWindowSeconds: clampedGrace,
  };
}

function parseDesktopResident(
  raw: unknown,
  fallback: UserNotificationDesktopResidentConfig,
): UserNotificationDesktopResidentConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  return {
    KeepRunningInBackground:
      typeof obj['KeepRunningInBackground'] === 'boolean'
        ? obj['KeepRunningInBackground']
        : fallback.KeepRunningInBackground,
    LaunchAtLogin:
      typeof obj['LaunchAtLogin'] === 'boolean' ? obj['LaunchAtLogin'] : fallback.LaunchAtLogin,
  };
}

function isPauseActive(pausedUntilIso: string | null, now: Date): boolean {
  if (!pausedUntilIso) {
    return false;
  }
  const untilMs = Date.parse(pausedUntilIso);
  return Number.isFinite(untilMs) && untilMs > now.getTime();
}

function isValidIanaTimezone(tz: string): boolean {
  if (!tz.trim()) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseTimeToMinutes(hhmm: string): number | null {
  const match = TIME_PATTERN.exec(hhmm);
  if (!match) {
    return null;
  }
  return Number.parseInt(match[1], 10) * 60 + Number.parseInt(match[2], 10);
}

function getLocalClock(now: Date, timezone: string): { DayOfWeek: number; MinutesSinceMidnight: number } {
  const safeTz = isValidIanaTimezone(timezone) ? timezone : 'UTC';
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(now);
  const weekdayPart = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const hourPart = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10);
  const minutePart = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);
  const normalizedHour = hourPart === 24 ? 0 : hourPart;

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    DayOfWeek: weekdayMap[weekdayPart] ?? 0,
    MinutesSinceMidnight: normalizedHour * 60 + minutePart,
  };
}

function isInsideQuietHoursWindow(qh: UserNotificationQuietHours, now: Date): boolean {
  const startMin = parseTimeToMinutes(qh.StartLocalTime);
  const endMin = parseTimeToMinutes(qh.EndLocalTime);
  if (startMin === null || endMin === null || startMin === endMin) {
    return false;
  }

  const clock = getLocalClock(now, qh.Timezone);
  const days = qh.DaysOfWeek && qh.DaysOfWeek.length > 0 ? new Set(qh.DaysOfWeek) : null;

  if (startMin < endMin) {
    // Same-day window (e.g. 13:00 -> 15:00)
    if (days && !days.has(clock.DayOfWeek)) {
      return false;
    }
    return clock.MinutesSinceMidnight >= startMin && clock.MinutesSinceMidnight < endMin;
  }

  // Overnight wrap window (e.g. 22:00 -> 07:00)
  if (clock.MinutesSinceMidnight >= startMin) {
    return !days || days.has(clock.DayOfWeek);
  }
  if (clock.MinutesSinceMidnight < endMin) {
    const previousDay = (clock.DayOfWeek + 6) % 7;
    return !days || days.has(previousDay);
  }
  return false;
}
