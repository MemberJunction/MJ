import { describe, it, expect, beforeEach } from 'vitest';
import {
  CreateDefaultUserNotificationDeliveryPreferences,
  EvaluateQuietHoursAndPause,
  GENERIC_PRIVACY_BODY,
  GENERIC_PRIVACY_TITLE,
  NormalizeNotificationPrivacyMode,
  ParseUserNotificationDeliveryPreferences,
  ProjectNotificationForPrivacyMode,
  ResolveEffectivePrivacyMode,
  TITLE_ONLY_PRIVACY_BODY,
} from '../delivery-preferences';
import { NotificationPresenceTracker } from '../client-presence';

describe('delivery-preferences (Decisions A4 & quiet hours)', () => {
  describe('ResolveEffectivePrivacyMode', () => {
    it('defaults to Full when user, device, and org floor are unset', () => {
      expect(ResolveEffectivePrivacyMode(undefined, undefined, undefined)).toBe('Full');
    });

    it('lets per-device override tighten relative to user preference, and never relaxes a stricter global setting', () => {
      expect(ResolveEffectivePrivacyMode('Full', 'TitleOnly', 'Full')).toBe('TitleOnly');
      expect(ResolveEffectivePrivacyMode('Full', 'Generic', 'Full')).toBe('Generic');
      expect(ResolveEffectivePrivacyMode('TitleOnly', null, 'Full')).toBe('TitleOnly');
      // Device cannot relax user global setting
      expect(ResolveEffectivePrivacyMode('Generic', 'Full', 'Full')).toBe('Generic');
      expect(ResolveEffectivePrivacyMode('TitleOnly', 'Full', 'Full')).toBe('TitleOnly');
    });

    it('enforces org minimum privacy floor strictly (cannot be relaxed by user or device)', () => {
      expect(ResolveEffectivePrivacyMode('Full', 'Full', 'TitleOnly')).toBe('TitleOnly');
      expect(ResolveEffectivePrivacyMode('Full', 'TitleOnly', 'Generic')).toBe('Generic');
      expect(ResolveEffectivePrivacyMode('TitleOnly', 'Full', 'Generic')).toBe('Generic');
      // User or device can still tighten BEYOND the org floor
      expect(ResolveEffectivePrivacyMode('Generic', null, 'TitleOnly')).toBe('Generic');
      expect(ResolveEffectivePrivacyMode('Full', 'Generic', 'TitleOnly')).toBe('Generic');
    });
  });

  describe('ProjectNotificationForPrivacyMode', () => {
    it('preserves title and body under Full', () => {
      const projected = ProjectNotificationForPrivacyMode('Deal approved', 'ACME $500k closed', 'Full');
      expect(projected).toEqual({
        Title: 'Deal approved',
        Body: 'ACME $500k closed',
        PrivacyMode: 'Full',
      });
    });

    it('redacts body under TitleOnly', () => {
      const projected = ProjectNotificationForPrivacyMode('Deal approved', 'ACME $500k closed', 'TitleOnly');
      expect(projected).toEqual({
        Title: 'Deal approved',
        Body: TITLE_ONLY_PRIVACY_BODY,
        PrivacyMode: 'TitleOnly',
      });
    });

    it('redacts both title and body under Generic so zero PII leaves MJServer', () => {
      const projected = ProjectNotificationForPrivacyMode('Patient John Doe lab result', 'Sensitive PHI', 'Generic');
      expect(projected).toEqual({
        Title: GENERIC_PRIVACY_TITLE,
        Body: GENERIC_PRIVACY_BODY,
        PrivacyMode: 'Generic',
      });
    });
  });

  describe('ParseUserNotificationDeliveryPreferences', () => {
    it('returns canonical defaults for null, empty, or malformed JSON', () => {
      const defaults = CreateDefaultUserNotificationDeliveryPreferences();
      expect(ParseUserNotificationDeliveryPreferences(null)).toEqual(defaults);
      expect(ParseUserNotificationDeliveryPreferences('{bad json')).toEqual(defaults);
      expect(ParseUserNotificationDeliveryPreferences('[]')).toEqual(defaults);
    });

    it('parses valid settings and clamps invalid values safely', () => {
      const parsed = ParseUserNotificationDeliveryPreferences(
        JSON.stringify({
          QuietHours: {
            Enabled: true,
            StartLocalTime: '22:30',
            EndLocalTime: '06:45',
            Timezone: 'America/Chicago',
            DaysOfWeek: [0, 6, 99, -1],
            AllowHighPriorityBypass: true,
          },
          PausedUntilIso: '2027-01-01T12:00:00Z',
          PrivacyMode: 'title_only',
          SmartActiveDeviceSuppression: {
            Enabled: false,
            GraceWindowSeconds: 99999,
          },
          DesktopResident: {
            KeepRunningInBackground: false,
            LaunchAtLogin: true,
          },
        }),
      );
      expect(parsed.QuietHours).toEqual({
        Enabled: true,
        StartLocalTime: '22:30',
        EndLocalTime: '06:45',
        Timezone: 'America/Chicago',
        DaysOfWeek: [0, 6],
        AllowHighPriorityBypass: true,
      });
      expect(parsed.PausedUntilIso).toBe('2027-01-01T12:00:00.000Z');
      expect(parsed.PrivacyMode).toBe('TitleOnly');
      expect(parsed.SmartActiveDeviceSuppression).toEqual({
        Enabled: false,
        GraceWindowSeconds: 300,
      });
      expect(parsed.DesktopResident).toEqual({
        KeepRunningInBackground: false,
        LaunchAtLogin: true,
      });
    });

    it('falls back to UTC for invalid timezones and normalizes privacy aliases', () => {
      expect(NormalizeNotificationPrivacyMode('title-only')).toBe('TitleOnly');
      expect(NormalizeNotificationPrivacyMode('bogus', 'Generic')).toBe('Generic');
      const parsed = ParseUserNotificationDeliveryPreferences(
        JSON.stringify({ QuietHours: { Enabled: true, Timezone: 'Mars/Olympus' } }),
      );
      expect(parsed.QuietHours.Timezone).toBe('UTC');
    });
  });

  describe('EvaluateQuietHoursAndPause', () => {
    it('suppresses everything while PausedUntilIso is in the future (even High/NeedsAction)', () => {
      const prefs = CreateDefaultUserNotificationDeliveryPreferences();
      prefs.PausedUntilIso = '2027-01-01T15:00:00.000Z';
      const now = new Date('2027-01-01T14:30:00.000Z');
      expect(EvaluateQuietHoursAndPause(prefs, 'High', true, now)).toEqual({
        Suppressed: true,
        Reason: 'paused',
      });
      // Once elapsed, pause no longer suppresses
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, new Date('2027-01-01T15:00:01.000Z'))).toEqual({
        Suppressed: false,
        Reason: null,
      });
    });

    it('handles overnight quiet hours wrap across midnight in an IANA timezone', () => {
      const prefs = CreateDefaultUserNotificationDeliveryPreferences();
      prefs.QuietHours = {
        Enabled: true,
        StartLocalTime: '22:00',
        EndLocalTime: '07:00',
        Timezone: 'UTC',
        AllowHighPriorityBypass: false,
      };
      // 23:15 UTC -> inside quiet hours
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, new Date('2027-01-05T23:15:00Z'))).toEqual({
        Suppressed: true,
        Reason: 'quiet_hours',
      });
      // 06:30 UTC -> still inside overnight window
      expect(EvaluateQuietHoursAndPause(prefs, 'High', true, new Date('2027-01-06T06:30:00Z'))).toEqual({
        Suppressed: true,
        Reason: 'quiet_hours',
      });
      // 07:00 UTC -> end is exclusive, outside quiet hours
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, new Date('2027-01-06T07:00:00Z'))).toEqual({
        Suppressed: false,
        Reason: null,
      });
    });

    it('allows High or NeedsAction to bypass quiet hours when AllowHighPriorityBypass is true', () => {
      const prefs = CreateDefaultUserNotificationDeliveryPreferences();
      prefs.QuietHours = {
        Enabled: true,
        StartLocalTime: '22:00',
        EndLocalTime: '07:00',
        Timezone: 'UTC',
        AllowHighPriorityBypass: true,
      };
      const late = new Date('2027-01-05T23:30:00Z');
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, late).Suppressed).toBe(true);
      expect(EvaluateQuietHoursAndPause(prefs, 'High', false, late).Suppressed).toBe(false);
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', true, late).Suppressed).toBe(false);
    });

    it('respects DaysOfWeek including previous-day attribution after midnight', () => {
      const prefs = CreateDefaultUserNotificationDeliveryPreferences();
      // 2027-01-02 is Saturday (6), 2027-01-03 is Sunday (0), 2027-01-04 is Monday (1)
      prefs.QuietHours = {
        Enabled: true,
        StartLocalTime: '22:00',
        EndLocalTime: '07:00',
        Timezone: 'UTC',
        DaysOfWeek: [6], // Saturday night -> Sunday morning
        AllowHighPriorityBypass: false,
      };
      // Sunday 03:00 UTC belongs to Saturday's overnight window -> suppressed
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, new Date('2027-01-03T03:00:00Z')).Suppressed).toBe(true);
      // Monday 03:00 UTC belongs to Sunday's overnight window (not in DaysOfWeek) -> NOT suppressed
      expect(EvaluateQuietHoursAndPause(prefs, 'Normal', false, new Date('2027-01-04T03:00:00Z')).Suppressed).toBe(false);
    });
  });
});

describe('NotificationPresenceTracker (Decision A5)', () => {
  beforeEach(() => {
    NotificationPresenceTracker.Instance.ClearAll();
  });

  it('tracks desktop connectivity and focused desktop/browser activity within grace window', () => {
    const tracker = NotificationPresenceTracker.Instance;
    const t0 = 1_700_000_000_000;

    tracker.RecordActivity({
      UserID: 'USER-1',
      SessionID: 'desk-1',
      ClientKind: 'desktop',
      Focused: true,
      LastActivityAt: t0,
      NowMs: t0,
    });

    // Case-insensitive user match, within 60s grace window
    expect(tracker.HasConnectedClient('user-1', 'desktop', t0 + 10_000)).toBe(true);
    expect(tracker.HasActiveFocusedDesktopOrBrowser('user-1', 60, t0 + 59_000)).toBe(true);
    // Past 60s grace window -> still connected, no longer actively focused
    expect(tracker.HasConnectedClient('user-1', 'desktop', t0 + 61_000)).toBe(true);
    expect(tracker.HasActiveFocusedDesktopOrBrowser('user-1', 60, t0 + 61_000)).toBe(false);
    // Other users are isolated
    expect(tracker.HasConnectedClient('user-2', 'desktop', t0 + 10_000)).toBe(false);
  });

  it('treats mobile-only presence as neither desktop-connected nor active desktop/browser', () => {
    const tracker = NotificationPresenceTracker.Instance;
    const t0 = 1_700_000_000_000;
    tracker.RecordActivity({
      UserID: 'user-1',
      SessionID: 'mob-1',
      ClientKind: 'mobile',
      Focused: true,
      LastActivityAt: t0,
      NowMs: t0,
    });
    expect(tracker.GetSnapshotForUser('user-1', 60, t0 + 5_000)).toEqual({
      DesktopConnected: false,
      ActiveFocusedDesktopOrBrowser: false,
    });
  });

  it('expires stale sessions past TTL and supports explicit removal', () => {
    const tracker = NotificationPresenceTracker.Instance;
    tracker.SetSessionTtlMs(10_000);
    const t0 = 1_700_000_000_000;
    tracker.RecordActivity({
      UserID: 'user-1',
      SessionID: 'desk-1',
      ClientKind: 'desktop',
      Focused: false,
      NowMs: t0,
    });
    expect(tracker.HasConnectedClient('user-1', 'desktop', t0 + 5_000)).toBe(true);
    expect(tracker.HasConnectedClient('user-1', 'desktop', t0 + 15_000)).toBe(false);

    tracker.RecordActivity({
      UserID: 'user-1',
      SessionID: 'browser-1',
      ClientKind: 'browser',
      Focused: true,
      NowMs: t0 + 20_000,
    });
    tracker.RemoveSession('user-1', 'browser-1');
    expect(tracker.HasActiveFocusedDesktopOrBrowser('user-1', 60, t0 + 21_000)).toBe(false);
  });

  it('clamps future LastActivityAt timestamps to now so clients cannot spoof infinite focus', () => {
    const tracker = NotificationPresenceTracker.Instance;
    const t0 = 1_700_000_000_000;
    tracker.RecordActivity({
      UserID: 'user-1',
      SessionID: 'browser-spoof',
      ClientKind: 'browser',
      Focused: true,
      LastActivityAt: t0 + 300_000,
      NowMs: t0,
    });
    // Past the 60s grace window from t0 -> no longer actively focused despite spoofed future LastActivityAt
    expect(tracker.HasActiveFocusedDesktopOrBrowser('user-1', 60, t0 + 65_000)).toBe(false);
  });
});
