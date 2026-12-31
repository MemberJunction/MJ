/**
 * @fileoverview Focused verification suite for the Mobile Unified Inbox, Calendar & Scheduling
 * parity upgrade:
 *   1. L0 `CalendarWindowCache` integration (instant hits, adjacent prefetch, mutation/refresh
 *      invalidation, unmount & user-switch cache clearing).
 *   2. `UserInfoEngine.Instance` (`INBOX_USER_SETTINGS_KEY`) lossless preference round-trip
 *      (`UnreadOnly`, `HasAttachmentsOnly`, `Density`, `ActiveView`, `CalendarViewMode`,
 *      `HiddenCalendarSourceIDs`, `SchedulingOpen`) with zero `AsyncStorage`/`localStorage`.
 *   3. Unified 3-way `Inbox | Calendar | Scheduling` switcher (zero redundant stacked strips),
 *      attachments filter & compact density toggles.
 *   4. Crisp single-line rendering for 30-min / short calendar events (zero vertical clipping)
 *      plus Agenda / Day / Week / Month views.
 *   5. 100% live Mobile Scheduling (`Inbox.GetUnifiedAvailability` + `MJ: Scheduling Event Types`
 *      Copy/Share booking links) and honest empty states (zero mock fixtures).
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type React from 'react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    Metadata,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
    ComputeFetchWindowForMode,
    FormatCalendarDateKey,
    type CalendarEventModel,
    type CalendarSourceSummary,
} from '@memberjunction/calendar-core';
import {
    INBOX_USER_SETTINGS_KEY,
    ParseInboxUserSettings,
    SerializeInboxUserSettings,
} from '@memberjunction/inbox-core';
import { MobileCalendarStore } from '@/calendar/calendar-store';
import {
    IsShortCalendarEventBlock,
    MobileCalendarScreen,
} from '@/calendar/MobileCalendarScreen';
import { MOBILE_CALENDAR_REMOTE_OPS } from '@/data/services/mobile-calendar';
import {
    DEFAULT_MOBILE_CALENDAR_VIEW_MODE,
    ExtractMobileInboxCalendarPrefs,
    FlushMobileInboxUserSettings,
    LoadMobileInboxUserSettings,
    MergeMobileInboxCalendarPrefs,
    QueueMobileInboxUserSettingsPatch,
    ResetMobileInboxUserSettingsWriter,
    SaveMobileInboxUserSettingsPatch,
} from '@/data/services/mobile-inbox-user-settings';
import {
    BuildBookingLinkUrl,
    MJ_SCHEDULING_EVENT_TYPES_ENTITY,
    MOBILE_SCHEDULING_REMOTE_OPS,
    ResolvePublicBookingBaseUrl,
} from '@/data/services/mobile-scheduling';
import { Env } from '@/config/env';
import { SetAppearance } from '@/data/preferences';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import type { InboxThreadItem } from '@/inbox/inbox-triage-state';
import { MobileSchedulingScreen } from '@/scheduling/MobileSchedulingScreen';
import { MobileSchedulingStore } from '@/scheduling/scheduling-store';
import { ThemeProvider } from '@/theme/ThemeContext';

interface TestRendererNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererNode;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/inbox',
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: {} } },
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ visible, children }: { visible?: boolean; children?: React.ReactNode }) =>
        visible ? createElement('View', { testID: 'mock-lock-aware-modal' }, children) : null,
}));

const FIXED_NOW = new Date('2026-10-14T09:15:00-05:00');
const FIXED_DATE_KEY = FormatCalendarDateKey(FIXED_NOW);

const SAMPLE_SOURCES: readonly CalendarSourceSummary[] = [
    {
        SourceID: 'src-primary',
        AccountID: 'acct-1',
        CalendarID: 'primary',
        DisplayName: 'Work Calendar',
        AccountEmail: 'alex@example.org',
        ProviderDriver: 'OutlookGraph',
        ProviderName: 'Outlook',
        ColorSlot: 'brand',
        Visible: true,
        CanEdit: true,
        IsPrimary: true,
        BlocksAvailability: true,
        HealthStatus: 'Healthy',
        Capabilities: {
            SupportsCalendarRead: true,
            SupportsCalendarWrite: true,
            SupportsFreeBusy: true,
            SupportsFindMeetingTimes: true,
            SupportsRSVP: true,
            SupportsRecurrence: true,
            SupportsOnlineMeetingCreation: true,
            OnlineMeetingProvider: 'teams',
            SupportsMultipleCalendars: true,
            SupportsRoomResources: true,
            SupportsIncrementalSync: true,
        },
    },
];

function buildEvent(overrides: Partial<CalendarEventModel> & { ID: string; ExternalEventID: string; Subject: string; StartIso: string; EndIso: string }): CalendarEventModel {
    return {
        SourceID: 'src-primary',
        AccountID: 'acct-1',
        CalendarID: 'primary',
        IsAllDay: false,
        Location: 'Conference Room A',
        IsOrganizer: true,
        Attendees: [],
        IsCancelled: false,
        ShowAs: 'busy',
        ResponseStatus: 'Accepted',
        ColorSlot: 'brand',
        ProviderLabel: 'Outlook',
        ...overrides,
    };
}

function collectText(node: TestRendererNode | string): string {
    if (typeof node === 'string') return node;
    return (node.children ?? []).map(collectText).join(' ');
}

function withTheme(el: React.ReactElement): React.ReactElement {
    return createElement(ThemeProvider, null, el);
}

describe('Mobile CalendarWindowCache integration', () => {
    const remoteOpSpy = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: 'aaaa1111-1111-4111-8111-111111111111',
                Name: 'Alex Morgan',
                Email: 'alex@example.org',
            } as UserInfo,
            EntityByName: () => null,
            Entities: [],
            RouteOperation: (name: string, payload: Record<string, unknown>) =>
                remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        SetAppearance('light');
    });

    afterEach(() => {
        MobileCalendarStore.Instance.Reset();
    });

    it('serves repeated & prefetched week windows instantaneously from CalendarWindowCache and invalidates on mutation/refresh/unmount/user-switch', async () => {
        const week1 = ComputeFetchWindowForMode('week', '2026-10-14');
        const week2 = ComputeFetchWindowForMode('week', '2026-10-21');
        const evtWeek1 = buildEvent({
            ID: 'acct-1::primary::evt-w1',
            ExternalEventID: 'evt-w1',
            Subject: 'Week 1 Planning',
            StartIso: '2026-10-14T15:00:00.000Z',
            EndIso: '2026-10-14T15:30:00.000Z',
        });
        const evtWeek2 = buildEvent({
            ID: 'acct-1::primary::evt-w2',
            ExternalEventID: 'evt-w2',
            Subject: 'Week 2 Architecture Review',
            StartIso: '2026-10-21T15:00:00.000Z',
            EndIso: '2026-10-21T16:00:00.000Z',
        });

        let listEventsCallCount = 0;
        remoteOpSpy.mockImplementation(async (opName: string, payload: Record<string, unknown>) => {
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.ListSources) {
                return { Success: true, Output: { Success: true, Sources: SAMPLE_SOURCES } };
            }
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.ListEvents) {
                listEventsCallCount++;
                const startMs = Date.parse(String(payload['WindowStartIso'] ?? ''));
                const events =
                    Math.abs(startMs - week2.StartMs) < 86_400_000 ? [evtWeek2] : [evtWeek1];
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Events: events,
                        Sources: SAMPLE_SOURCES,
                        IncompleteSources: [],
                    },
                };
            }
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.CreateEvent) {
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Event: buildEvent({
                            ID: 'acct-1::primary::evt-new',
                            ExternalEventID: 'evt-new',
                            Subject: String(payload['Subject'] ?? 'New'),
                            StartIso: String(payload['StartIso']),
                            EndIso: String(payload['EndIso']),
                        }),
                    },
                };
            }
            return { Success: true, Output: { Success: true } };
        });

        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({ ViewMode: 'week', Sources: SAMPLE_SOURCES });

        // 1. First load fetches from server and stores window in CalendarWindowCache
        await store.LoadWindow(week1.StartIso, week1.EndIso);
        expect(listEventsCallCount).toBe(1);
        expect(store.GetWindowCacheStats().WindowCount).toBeGreaterThanOrEqual(1);

        // 2. Re-loading the exact same week hits CalendarWindowCache with ZERO extra network calls
        await store.LoadWindow(week1.StartIso, week1.EndIso);
        expect(listEventsCallCount).toBe(1);

        // 3. Silent adjacent prefetch warms week2; navigating to week2 is then instant (0 new calls!)
        await store.PrefetchAdjacentForCurrentWindow();
        const callsAfterPrefetch = listEventsCallCount;
        expect(callsAfterPrefetch).toBeGreaterThan(1);

        await store.LoadWindow(week2.StartIso, week2.EndIso);
        expect(listEventsCallCount).toBe(callsAfterPrefetch);
        expect(store.GetSnapshot().Events.some((e) => e.Subject === 'Week 2 Architecture Review')).toBe(true);

        // 4. Mutation inside week1 invalidates cached week1 -> next load hits server
        await store.CreateEvent({
            SourceID: 'src-primary',
            AccountID: 'acct-1',
            CalendarID: 'primary',
            Subject: 'Ad-hoc Sync',
            StartIso: '2026-10-14T17:00:00.000Z',
            EndIso: '2026-10-14T17:30:00.000Z',
            TimeZone: 'UTC',
            IsAllDay: false,
        });
        await store.LoadWindow(week1.StartIso, week1.EndIso);
        expect(listEventsCallCount).toBe(callsAfterPrefetch + 1);

        // 5. Explicit Refresh() bypasses cache and refreshes from server
        const beforeRefresh = listEventsCallCount;
        await store.Refresh();
        expect(listEventsCallCount).toBeGreaterThan(beforeRefresh);

        // 6. Unmount clears in-memory cache (`ClearWindowCache`)
        expect(store.GetWindowCacheStats().WindowCount).toBeGreaterThan(0);
        store.ClearWindowCache();
        expect(store.GetWindowCacheStats().WindowCount).toBe(0);

        // 7. User-switch (`Reset`) clears cache and bumps generation
        await store.LoadWindow(week1.StartIso, week1.EndIso);
        expect(store.GetWindowCacheStats().WindowCount).toBeGreaterThan(0);
        const genBefore = store.GetWindowCacheStats().Generation;
        store.Reset();
        expect(store.GetWindowCacheStats().WindowCount).toBe(0);
        expect(store.GetWindowCacheStats().Generation).toBeGreaterThan(genBefore);
    });
});

describe('UserInfoEngine Inbox & Calendar preferences round-trip', () => {
    const settingsBag = new Map<string, string>();
    const testUser = {
        ID: 'bbbb2222-2222-4222-8222-222222222222',
        Name: 'Jordan Lee',
        Email: 'jordan@example.org',
    } as UserInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        settingsBag.clear();
        ResetMobileInboxUserSettingsWriter();
        const mockProvider = {
            CurrentUser: testUser,
            EntityByName: () => null,
            Entities: [],
        } as unknown as IMetadataProvider;
        Metadata.Provider = mockProvider;

        vi.spyOn(UserInfoEngine.Instance, 'LoadedForUserId', 'get').mockReturnValue(testUser.ID);
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
            settingsBag.get(key),
        );
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(
            async (key: string, value: string) => {
                settingsBag.set(key, value);
                return true;
            },
        );
        vi.spyOn(UserInfoEngine.Instance, 'Config').mockResolvedValue(undefined);

        MobileInboxStore.Instance.Reset();
        MobileCalendarStore.Instance.Reset();
    });

    afterEach(() => {
        ResetMobileInboxUserSettingsWriter();
        vi.restoreAllMocks();
        MobileInboxStore.Instance.Reset();
        MobileCalendarStore.Instance.Reset();
    });

    it('round-trips UnreadOnly, HasAttachmentsOnly, Density, ActiveView, CalendarViewMode, HiddenCalendarSourceIDs via UserInfoEngine while preserving web Explorer fields', async () => {
        // Seed existing Web Explorer settings so we verify lossless merge!
        const webSeed = ParseInboxUserSettings(null);
        webSeed.Layout.RailWidthPx = 280;
        webSeed.Triage.SteeringInstructions = 'Prioritize executive escalations.';
        webSeed.Sending.UndoSendDelaySeconds = 12;
        settingsBag.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(webSeed));

        const saved = await SaveMobileInboxUserSettingsPatch({
            UnreadOnly: true,
            HasAttachmentsOnly: true,
            Density: 'compact',
            ActiveView: 'calendar',
            CalendarViewMode: 'month',
            HiddenCalendarSourceIDs: ['src-personal'],
            SchedulingOpen: false,
        });
        expect(saved).not.toBeNull();

        const loaded = await LoadMobileInboxUserSettings();
        const extracted = ExtractMobileInboxCalendarPrefs(loaded);
        expect(extracted).toEqual({
            UnreadOnly: true,
            HasAttachmentsOnly: true,
            Density: 'compact',
            ActiveView: 'calendar',
            CalendarViewMode: 'month',
            HiddenCalendarSourceIDs: ['src-personal'],
            SchedulingOpen: false,
        });

        // Web Explorer settings MUST remain untouched!
        expect(loaded.Layout.RailWidthPx).toBe(280);
        expect(loaded.Triage.SteeringInstructions).toBe('Prioritize executive escalations.');
        expect(loaded.Sending.UndoSendDelaySeconds).toBe(12);

        // Verify store hydration restores both MobileInboxStore and MobileCalendarStore
        await MobileInboxStore.Instance.HydrateUserSettings();
        await MobileCalendarStore.Instance.HydrateUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().UnreadOnly).toBe(true);
        expect(MobileInboxStore.Instance.GetSnapshot().HasAttachmentsOnly).toBe(true);
        expect(MobileInboxStore.Instance.GetSnapshot().Density).toBe('compact');
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('calendar');
        expect(MobileCalendarStore.Instance.GetSnapshot().ViewMode).toBe('month');
        expect(MobileCalendarStore.Instance.GetSnapshot().HiddenSourceIDs).toEqual(['src-personal']);
    });

    it('static guard: mobile-inbox-user-settings.ts NEVER touches AsyncStorage or localStorage', () => {
        const source = readFileSync(
            resolve(process.cwd(), 'src/data/services/mobile-inbox-user-settings.ts'),
            'utf8',
        );
        expect(source).not.toMatch(/AsyncStorage\./);
        expect(source).not.toMatch(/localStorage\./);
        expect(source).toContain('INBOX_USER_SETTINGS_KEY');
        expect(source).toContain('UserInfoEngine');
    });

    it('MergeMobileInboxCalendarPrefs handles SchedulingOpen cleanly alongside ActiveView', () => {
        const base = ParseInboxUserSettings(null);
        const merged = MergeMobileInboxCalendarPrefs(base, {
            ActiveView: 'inbox',
            SchedulingOpen: true,
            CalendarViewMode: 'week',
        });
        expect(merged.Stream.ActiveView).toBe('inbox');
        expect(merged.Calendar.SchedulingOpen).toBe(true);
        expect(merged.Calendar.ViewMode).toBe('week');
        expect(merged.Layout.CalendarViewMode).toBe('week');
    });

    it('N1: tapping Inbox on Mobile preserves desktop ActiveView folder keys (sent, archive) instead of overwriting them', async () => {
        const seed = ParseInboxUserSettings(null);
        seed.Stream.ActiveView = 'sent';
        seed.Calendar.SchedulingOpen = false;
        settingsBag.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(seed));

        const debouncedSpy = vi
            .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
            .mockImplementation((key: string, value: string) => {
                settingsBag.set(key, value);
            });

        await MobileInboxStore.Instance.HydrateUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('sent');

        // Tapping Inbox while desktop ActiveView is 'sent' must be a no-op (must NOT overwrite with 'inbox')
        MobileInboxStore.Instance.SetSurfaceMode('inbox');
        await FlushMobileInboxUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('sent');
        expect(debouncedSpy).not.toHaveBeenCalled();

        // Switching to Scheduling and back to Inbox preserves 'sent'
        MobileInboxStore.Instance.SetSurfaceMode('scheduling');
        await FlushMobileInboxUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('sent');
        expect(MobileInboxStore.Instance.GetSnapshot().SchedulingOpen).toBe(true);

        MobileInboxStore.Instance.SetSurfaceMode('inbox');
        await FlushMobileInboxUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('sent');
        expect(MobileInboxStore.Instance.GetSnapshot().SchedulingOpen).toBe(false);
        expect(ParseInboxUserSettings(settingsBag.get(INBOX_USER_SETTINGS_KEY)).Stream.ActiveView).toBe('sent');

        // Switching to Calendar and back to Inbox restores 'sent'
        MobileInboxStore.Instance.SetSurfaceMode('calendar');
        await FlushMobileInboxUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('calendar');

        MobileInboxStore.Instance.SetSurfaceMode('inbox');
        await FlushMobileInboxUserSettings();
        expect(MobileInboxStore.Instance.GetSnapshot().ActiveView).toBe('sent');
        expect(ParseInboxUserSettings(settingsBag.get(INBOX_USER_SETTINGS_KEY)).Stream.ActiveView).toBe('sent');
    });

    it('N2: coalesces rapid toggles through single-writer SetSettingDebounced and serializes concurrent SaveMobileInboxUserSettingsPatch calls', async () => {
        const debouncedSpy = vi
            .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
            .mockImplementation((key: string, value: string) => {
                settingsBag.set(key, value);
            });

        // Rapid synchronous burst of 3 UI toggles must coalesce into ONE SetSettingDebounced write!
        const p1 = QueueMobileInboxUserSettingsPatch({ UnreadOnly: true });
        const p2 = QueueMobileInboxUserSettingsPatch({ HasAttachmentsOnly: true });
        const p3 = QueueMobileInboxUserSettingsPatch({ Density: 'compact' });
        await Promise.all([p1, p2, p3]);

        expect(debouncedSpy).toHaveBeenCalledTimes(1);
        const coalesced = ParseInboxUserSettings(settingsBag.get(INBOX_USER_SETTINGS_KEY));
        expect(coalesced.Stream.UnreadOnly).toBe(true);
        expect(coalesced.Stream.HasAttachmentsOnly).toBe(true);
        expect(coalesced.Layout.Density).toBe('compact');

        // Concurrent immediate saves must execute strictly sequentially (max 1 in-flight SetSetting)
        let inFlight = 0;
        let maxInFlight = 0;
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(
            async (key: string, value: string) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 10));
                settingsBag.set(key, value);
                inFlight -= 1;
                return true;
            },
        );

        await Promise.all([
            SaveMobileInboxUserSettingsPatch({ CalendarViewMode: 'month' }),
            SaveMobileInboxUserSettingsPatch({ HiddenCalendarSourceIDs: ['src-a'] }),
        ]);
        expect(maxInFlight).toBe(1);
        const finalSettings = ParseInboxUserSettings(settingsBag.get(INBOX_USER_SETTINGS_KEY));
        expect(finalSettings.Calendar.ViewMode).toBe('month');
        expect(finalSettings.Calendar.HiddenCalendarSourceIDs).toEqual(['src-a']);
    });

    it('N3: guards in-flight background HydrateUserSettings so user edits made while loading are never overwritten', async () => {
        const staleServer = ParseInboxUserSettings(null);
        staleServer.Layout.Density = 'comfortable';
        staleServer.Stream.UnreadOnly = true;
        staleServer.Stream.HasAttachmentsOnly = false;
        staleServer.Calendar.ViewMode = 'day';
        staleServer.Layout.CalendarViewMode = 'day';
        staleServer.Calendar.HiddenCalendarSourceIDs = [];
        settingsBag.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(staleServer));

        let releaseConfig!: () => void;
        const configGate = new Promise<void>((resolve) => {
            releaseConfig = resolve;
        });
        vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        const slowProvider = {
            CurrentUser: testUser,
            ProviderType: 'Network',
            EntityByName: () => null,
            Entities: [],
            RunViews: vi.fn(),
        } as unknown as IMetadataProvider;
        Metadata.Provider = slowProvider;
        vi.spyOn(UserInfoEngine.Instance, 'Config').mockImplementation(() => configGate);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

        const calHydrate = MobileCalendarStore.Instance.HydrateUserSettings(slowProvider, testUser);
        const inboxHydrate = MobileInboxStore.Instance.HydrateUserSettings(slowProvider, testUser);

        // User changes preferences while background hydration is still in flight
        MobileCalendarStore.Instance.SetViewMode('month');
        MobileCalendarStore.Instance.ToggleSourceVisibility('src-user-hidden');
        MobileInboxStore.Instance.SetDensity('compact');
        MobileInboxStore.Instance.SetHasAttachmentsOnly(true);
        MobileInboxStore.Instance.SetFilter('outlook');

        releaseConfig();
        await Promise.all([calHydrate, inboxHydrate]);

        // Stale server values MUST NOT overwrite any choice the user just made
        expect(MobileCalendarStore.Instance.GetSnapshot().ViewMode).toBe('month');
        expect(MobileCalendarStore.Instance.GetSnapshot().HiddenSourceIDs).toEqual([
            'src-user-hidden',
        ]);
        expect(MobileInboxStore.Instance.GetSnapshot().Density).toBe('compact');
        expect(MobileInboxStore.Instance.GetSnapshot().HasAttachmentsOnly).toBe(true);
        expect(MobileInboxStore.Instance.GetSnapshot().State.ActiveFilter).toBe('outlook');
        expect(MobileInboxStore.Instance.GetSnapshot().UnreadOnly).toBe(false);
    });

    it('N4: unifies default calendar view mode to week across Extract, Merge, store, and L0 ParseInboxUserSettings', () => {
        expect(DEFAULT_MOBILE_CALENDAR_VIEW_MODE).toBe('week');
        const empty = ParseInboxUserSettings(null);
        expect(empty.Layout.CalendarViewMode).toBe('week');
        expect(empty.Calendar.ViewMode).toBe('week');
        const stripped = {
            ...empty,
            Layout: { ...empty.Layout, CalendarViewMode: undefined as unknown as 'week' },
            Calendar: { ...empty.Calendar, ViewMode: undefined as unknown as 'week' },
        };
        expect(ExtractMobileInboxCalendarPrefs(stripped).CalendarViewMode).toBe('week');
        expect(MergeMobileInboxCalendarPrefs(stripped, {}).Calendar.ViewMode).toBe('week');
        expect(MobileCalendarStore.Instance.GetSnapshot().ViewMode).toBe('week');
    });
});

describe('30-minute single-line event rendering & 3-way Inbox | Calendar | Scheduling switcher', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        MobileSchedulingStore.Instance.Reset();
        SetAppearance('light');
    });

    it('renders 30-min short events on one crisp horizontal line and 60-min events multi-line across Day, Week & Month views', async () => {
        expect(IsShortCalendarEventBlock(15)).toBe(true);
        expect(IsShortCalendarEventBlock(30)).toBe(true);
        expect(IsShortCalendarEventBlock(35)).toBe(true);
        expect(IsShortCalendarEventBlock(45)).toBe(false);
        expect(IsShortCalendarEventBlock(60)).toBe(false);

        const short30 = buildEvent({
            ID: 'acct-1::primary::evt-short-30',
            ExternalEventID: 'evt-short-30',
            Subject: 'Quick Standup',
            StartIso: '2026-10-14T15:00:00.000Z',
            EndIso: '2026-10-14T15:30:00.000Z',
        });
        const long60 = buildEvent({
            ID: 'acct-1::primary::evt-long-60',
            ExternalEventID: 'evt-long-60',
            Subject: 'Quarterly Architecture Review',
            StartIso: '2026-10-14T16:00:00.000Z',
            EndIso: '2026-10-14T17:00:00.000Z',
        });

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileCalendarScreen, {
                        InitialSources: SAMPLE_SOURCES,
                        InitialEvents: [short30, long60],
                        InitialViewMode: 'day',
                        InitialAnchorDateKey: FIXED_DATE_KEY,
                        FixedNow: FIXED_NOW,
                    }),
                ),
            );
        });

        // 30-min event uses crisp single-line layout (no vertical clipping!)
        const shortNode = renderer.root.findByProps({ testID: 'calendar-day-event-evt-short-30' });
        expect(shortNode.props['accessibilityHint']).toBe('single-line-compact');
        expect(
            renderer.root.findByProps({ testID: 'calendar-day-event-inline-evt-short-30' }),
        ).toBeTruthy();

        // 60-min event uses standard multi-line layout
        const longNode = renderer.root.findByProps({ testID: 'calendar-day-event-evt-long-60' });
        expect(longNode.props['accessibilityHint']).toBe('multi-line-standard');
        expect(
            renderer.root.findAllByProps({ testID: 'calendar-day-event-inline-evt-long-60' }),
        ).toHaveLength(0);

        // Week view & Month view render cleanly
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'calendar-mode-week' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'calendar-week-view' })).toBeTruthy();

        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'calendar-mode-month' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'calendar-month-view' })).toBeTruthy();

        renderer.unmount();
    });

    it('exposes a single clean 3-way Inbox | Calendar | Scheduling switcher plus Attachments & Compact density toggles', async () => {
        const threads: InboxThreadItem[] = [
            {
                ThreadKey: 't-with-att',
                Subject: 'Design Spec Attached',
                Preview: 'Please review the attached PDF.',
                SenderName: 'Taylor Brooks',
                Channel: 'outlook',
                ReceivedLabel: '9:00 AM',
                IsUnread: true,
                IsShared: false,
                IsExternal: false,
                LinkedEntities: [],
                Attachments: [
                    {
                        ID: 'att-1',
                        FileName: 'Spec.pdf',
                        MimeType: 'application/pdf',
                        SizeLabel: '420 KB',
                    },
                ],
            },
            {
                ThreadKey: 't-plain',
                Subject: 'Quick Check-in',
                Preview: 'No files attached here.',
                SenderName: 'Sam Patel',
                Channel: 'teams',
                ReceivedLabel: '8:30 AM',
                IsUnread: false,
                IsShared: false,
                IsExternal: false,
                LinkedEntities: [],
            },
        ];

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileInboxScreen, {
                        InitialThreads: threads,
                        CalendarSources: SAMPLE_SOURCES,
                        CalendarEvents: [],
                        CalendarFixedNow: FIXED_NOW,
                    }),
                ),
            );
        });

        // Single clean 3-way switcher with ZERO redundant header Calendar pill
        expect(renderer.root.findByProps({ testID: 'inbox-surface-switcher' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'inbox-surface-tab-inbox' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'inbox-surface-tab-calendar' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'inbox-surface-tab-scheduling' })).toBeTruthy();
        expect(renderer.root.findAllByProps({ testID: 'inbox-header-calendar-btn' })).toHaveLength(0);

        // Attachments toggle filters down to the 1 thread with attachments
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-filter-attachments' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findAllByProps({ testID: 'inbox-thread-t-with-att' })).toHaveLength(1);
        expect(renderer.root.findAllByProps({ testID: 'inbox-thread-t-plain' })).toHaveLength(0);

        // Compact density toggle updates thread row density
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-density-toggle' }).props['onPress'] as () => void)();
        });
        expect(
            renderer.root.findByProps({ testID: 'inbox-thread-t-with-att' }).props['accessibilityHint'],
        ).toBe('density-compact');

        // Switching to Scheduling renders MobileSchedulingScreen under the same single switcher
        MobileSchedulingStore.Instance.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Loading: false,
            Accounts: [],
            RecommendedSlots: [],
            EventTypes: [],
        });
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-surface-tab-scheduling' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'mobile-inbox-scheduling-mode' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'mobile-scheduling-screen' })).toBeTruthy();

        renderer.unmount();
    });
});

describe('Real live Mobile Scheduling & honest empty states', () => {
    const remoteOpSpy = vi.fn();
    const runViewSpy = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: 'cccc3333-3333-4333-8333-333333333333',
                Name: 'Riley Chen',
                Email: 'riley@example.org',
            } as UserInfo,
            EntityByName: (name: string) =>
                name === MJ_SCHEDULING_EVENT_TYPES_ENTITY ? { Name: name } : null,
            Entities: [{ Name: MJ_SCHEDULING_EVENT_TYPES_ENTITY }],
            RouteOperation: (name: string, payload: Record<string, unknown>) =>
                remoteOpSpy(name, payload),
            RunView: (params: Record<string, unknown>) => runViewSpy(params),
        } as unknown as IMetadataProvider & IRemoteOperationProvider & IRunViewProvider;
        Metadata.Provider = mockProvider;
        MobileSchedulingStore.Instance.Reset();
        SetAppearance('light');
    });

    afterEach(() => {
        MobileSchedulingStore.Instance.Reset();
    });

    it('B1: ResolvePublicBookingBaseUrl requires explicit EXPO_PUBLIC_MJ_API_BASE_URL (never derives from graphqlUrl) and hides Copy/Share when absent', async () => {
        // Without explicit EXPO_PUBLIC_MJ_API_BASE_URL, base URL is empty even though Env.graphqlUrl is populated
        expect(Env.graphqlUrl).toContain('/graphql');
        expect(ResolvePublicBookingBaseUrl()).toBe('');
        expect(BuildBookingLinkUrl('riley-chen', 'intro-30')).toEqual({
            BookingPath: '/book/riley-chen/intro-30',
            BookingUrl: null,
        });
        // With explicit MJAPI base URL including MJAPI_BASE_PATH, full URL preserves the base path
        expect(BuildBookingLinkUrl('riley-chen', 'intro-30', 'https://app.example.org/api/')).toEqual({
            BookingPath: '/book/riley-chen/intro-30',
            BookingUrl: 'https://app.example.org/api/book/riley-chen/intro-30',
        });

        remoteOpSpy.mockResolvedValue({
            Success: true,
            Output: {
                Success: true,
                DateIso: FIXED_DATE_KEY,
                TimeZone: 'America/Chicago',
                Accounts: [],
                BusyBlocks: [],
                RecommendedSlots: [],
            },
        });
        runViewSpy.mockResolvedValue({
            Success: true,
            Results: [
                {
                    ID: 'et-1',
                    Name: 'Intro Discovery Call',
                    Description: '30-minute walkthrough.',
                    ProfileSlug: 'riley-chen',
                    EventSlug: 'intro-30',
                    HostMode: 'OneOnOne',
                    DefaultDurationMinutes: 30,
                    LocationMode: 'AutoConference',
                    Status: 'Published',
                },
            ],
        });

        await MobileSchedulingStore.Instance.Refresh();
        expect(MobileSchedulingStore.Instance.GetSnapshot().EventTypes[0]?.BookingUrl).toBeNull();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(createElement(MobileSchedulingScreen, { FixedNow: FIXED_NOW })),
            );
        });

        // Copy Link and Share buttons MUST be hidden when public booking base URL is absent
        expect(
            renderer.root.findAllByProps({ testID: 'scheduling-copy-link-intro-30' }),
        ).toHaveLength(0);
        expect(
            renderer.root.findAllByProps({ testID: 'scheduling-share-link-intro-30' }),
        ).toHaveLength(0);
        expect(
            renderer.root.findByProps({ testID: 'scheduling-link-unconfigured-intro-30' }),
        ).toBeTruthy();

        renderer.unmount();
    });

    it('hydrates live unified availability + published booking links, copies/shares links when EXPO_PUBLIC_MJ_API_BASE_URL is configured, and catches failed clipboard writes cleanly', async () => {
        const mutableEnv = Env as { MjApiBaseUrl: string };
        const prevBaseUrl = mutableEnv.MjApiBaseUrl;
        mutableEnv.MjApiBaseUrl = 'https://booking.example.org/mjapi/';
        try {
            remoteOpSpy.mockResolvedValue({
                Success: true,
                Output: {
                    Success: true,
                    DateIso: FIXED_DATE_KEY,
                    TimeZone: 'America/Chicago',
                    Accounts: [
                        {
                            ID: 'avail-1',
                            ProviderKey: 'MSGraph',
                            AccountIdentifier: 'riley@example.org',
                            CalendarID: 'primary',
                            DisplayName: 'Work Outlook',
                            IncludeInFreeBusy: true,
                            AvailabilityScope: 'Both',
                            ConflictCheckOnly: false,
                            IsDefaultWriteTarget: true,
                            HealthStatus: 'Healthy',
                            LastSyncedAtIso: '2026-10-14T14:00:00.000Z',
                        },
                    ],
                    BusyBlocks: [],
                    RecommendedSlots: [
                        {
                            StartIso: '2026-10-14T15:00:00.000Z',
                            EndIso: '2026-10-14T15:30:00.000Z',
                            DurationMinutes: 30,
                            Score: 95,
                            Label: '10:00 AM – 10:30 AM',
                            Note: 'Best morning opening',
                        },
                    ],
                },
            });

            runViewSpy.mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'et-1',
                        Name: 'Intro Discovery Call',
                        Description: '30-minute walkthrough and scoping.',
                        ProfileSlug: 'riley-chen',
                        EventSlug: 'intro-30',
                        HostMode: 'OneOnOne',
                        DefaultDurationMinutes: 30,
                        LocationMode: 'AutoConference',
                        Status: 'Published',
                    },
                ],
            });

            await MobileSchedulingStore.Instance.Refresh();
            expect(remoteOpSpy).toHaveBeenCalledWith(
                MOBILE_SCHEDULING_REMOTE_OPS.GetUnifiedAvailability,
                expect.objectContaining({ DurationMinutes: 30, Perspective: 'Owner' }),
            );

            const onCopy = vi.fn();
            const onShare = vi.fn();
            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(
                    withTheme(
                        createElement(MobileSchedulingScreen, {
                            FixedNow: FIXED_NOW,
                            OnCopyLink: onCopy,
                            OnShareLink: onShare,
                        }),
                    ),
                );
            });

            expect(
                renderer.root.findByProps({ testID: 'scheduling-event-type-intro-30' }),
            ).toBeTruthy();
            expect(renderer.root.findByProps({ testID: 'scheduling-account-avail-1' })).toBeTruthy();
            expect(renderer.root.findByProps({ testID: 'scheduling-slot-0' })).toBeTruthy();

            const expectedUrl = 'https://booking.example.org/mjapi/book/riley-chen/intro-30';
            expect(BuildBookingLinkUrl('riley-chen', 'intro-30').BookingUrl).toBe(expectedUrl);

            await TestRenderer.act(async () => {
                await (
                    renderer.root.findByProps({ testID: 'scheduling-copy-link-intro-30' }).props[
                        'onPress'
                    ] as () => Promise<void>
                )();
            });
            expect(onCopy).toHaveBeenCalledWith(expectedUrl, 'Intro Discovery Call');

            await TestRenderer.act(async () => {
                await (
                    renderer.root.findByProps({ testID: 'scheduling-share-link-intro-30' }).props[
                        'onPress'
                    ] as () => Promise<void>
                )();
            });
            expect(onShare).toHaveBeenCalledTimes(1);

            renderer.unmount();

            // Verify failed clipboard writes are caught cleanly without setting 'Copied'
            const failingCopy = vi.fn().mockRejectedValue(new Error('Clipboard denied'));
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(
                    withTheme(
                        createElement(MobileSchedulingScreen, {
                            FixedNow: FIXED_NOW,
                            OnCopyLink: failingCopy,
                        }),
                    ),
                );
            });
            await TestRenderer.act(async () => {
                await (
                    renderer.root.findByProps({ testID: 'scheduling-copy-link-intro-30' }).props[
                        'onPress'
                    ] as () => Promise<void>
                )();
            });
            expect(failingCopy).toHaveBeenCalledTimes(1);
            expect(
                collectText(renderer.root.findByProps({ testID: 'scheduling-copy-link-intro-30' })),
            ).toContain('Copy Link');
            renderer.unmount();
        } finally {
            mutableEnv.MjApiBaseUrl = prevBaseUrl;
        }
    });

    it('computes scheduling DateIso dynamically across midnight instead of freezing at store creation', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-10-14T23:55:00Z'));
            MobileSchedulingStore.Instance.Reset();
            expect(MobileSchedulingStore.Instance.GetSnapshot().DateIso).toBe(
                FormatCalendarDateKey(new Date('2026-10-14T23:55:00Z')),
            );

            // Advance clock across midnight into the next day without recreating the singleton
            vi.setSystemTime(new Date('2026-10-16T12:00:00Z'));
            const nextDayKey = FormatCalendarDateKey(new Date('2026-10-16T12:00:00Z'));
            expect(MobileSchedulingStore.Instance.GetSnapshot().DateIso).toBe(nextDayKey);

            remoteOpSpy.mockResolvedValue({
                Success: true,
                Output: {
                    Success: true,
                    DateIso: nextDayKey,
                    TimeZone: 'UTC',
                    Accounts: [],
                    BusyBlocks: [],
                    RecommendedSlots: [],
                },
            });
            runViewSpy.mockResolvedValue({ Success: true, Results: [] });

            await MobileSchedulingStore.Instance.Refresh();
            expect(remoteOpSpy).toHaveBeenCalledWith(
                MOBILE_SCHEDULING_REMOTE_OPS.GetUnifiedAvailability,
                expect.objectContaining({ DateIso: nextDayKey }),
            );
        } finally {
            vi.useRealTimers();
        }
    });

    it('renders honest real empty states when no booking links or connected calendars exist (ZERO mock fixtures)', async () => {
        remoteOpSpy.mockResolvedValue({
            Success: true,
            Output: {
                Success: true,
                DateIso: FIXED_DATE_KEY,
                TimeZone: 'UTC',
                Accounts: [],
                BusyBlocks: [],
                RecommendedSlots: [],
            },
        });
        runViewSpy.mockResolvedValue({
            Success: true,
            Results: [],
        });

        await MobileSchedulingStore.Instance.Refresh();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(createElement(MobileSchedulingScreen, { FixedNow: FIXED_NOW })),
            );
        });

        expect(renderer.root.findByProps({ testID: 'scheduling-links-empty-state' })).toBeTruthy();
        expect(
            renderer.root.findByProps({ testID: 'scheduling-availability-empty-state' }),
        ).toBeTruthy();
        const text = collectText(renderer.root);
        expect(text).toContain('No booking links yet');
        expect(text).toContain('No connected calendars');
        expect(text).not.toContain('Demo Preview');

        renderer.unmount();
    });
});
