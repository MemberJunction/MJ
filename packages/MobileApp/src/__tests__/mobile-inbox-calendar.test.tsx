/**
 * @fileoverview Comprehensive Mobile Unified Inbox + User Calendars test suite
 * verifying Functional, Security/Multi-Tenant Isolation, Performance, and Light/Dark Token
 * compliance across `@memberjunction/inbox-core/calendar` + `@memberjunction/mobile-app`.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type React from 'react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestRendererInstanceNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererInstanceNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererInstanceNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererInstanceNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererInstanceNode;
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

const remoteOpSpy = vi.fn();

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



import { Metadata, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import {
    BuildAgendaDayGroups,
    CreateIcfCalendarFixtureEvents,
    CreateIcfCalendarFixtureSources,
    ComputeMyDaySummary,
    FormatCalendarDateKey,
    LayoutTimedEventsForDay,
    ValidateSafeMeetingJoinUrl,
    type CalendarConflictCheckResult,
    type CalendarEventModel,
    type CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';
import { ComputeMobileVisibleWeekDateKeys, MobileCalendarStore } from '@/calendar/calendar-store';
import {
    WEEK_TIMELINE_COLUMN_GAP_PX,
    WEEK_TIMELINE_LEFT_GUTTER_PX,
    WEEK_TIMELINE_RIGHT_GUTTER_PX,
} from '@/calendar/mobile-calendar-screen.styles';
import { MobileCalendarScreen } from '@/calendar/MobileCalendarScreen';
import { MobileCreateEventModal } from '@/calendar/MobileCreateEventModal';
import { SetAppearance } from '@/data/preferences';
import { MOBILE_CALENDAR_REMOTE_OPS } from '@/data/services/mobile-calendar';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { RefreshEnabledCompanionStores } from '@/host/companion-store-refresh';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    LoadMJCalendarMobilePlugin,
    MJ_CALENDAR_MODULE_KEY,
    MJ_CALENDAR_RESOURCE_DRIVER_CLASS,
} from '@/host/plugins/MJCalendarMobilePlugin';
import { MobileInboxStore } from '@/inbox/inbox-store';
import type { InboxMessageItem, InboxThreadItem } from '@/inbox/inbox-triage-state';
import { MobileConnectedRecordsSheet } from '@/inbox/MobileConnectedRecordsSheet';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { ThemeProvider } from '@/theme/ThemeContext';

const FIXED_NOW = new Date('2026-10-14T09:15:00-05:00');
const FIXED_DATE_KEY = FormatCalendarDateKey(FIXED_NOW);

function buildSampleInboxThreads(): InboxThreadItem[] {
    return [
        {
            ThreadKey: '11111111-aaaa-4aaa-8aaa-111111111111',
            Channel: 'outlook',
            SenderName: 'Claire Dubois',
            Subject: 'Cold Chain Audit — Geneva & Lyon Lots',
            Preview: 'Attached updated temperature telemetry and policy v4.2 for Q4 sign-off.',
            ReceivedLabel: '9:12 AM',
            IsUnread: true,
            IsShared: false,
            IsExternal: true,
            IsStarred: false,
            Priority: 'Urgent',
            LinkedEntities: [
                {
                    EntityName: 'ICF: Cheese Lots',
                    RecordID: 'lot-842',
                    Label: 'Lot #CH-842 (Comte Reserve)',
                    SemanticKind: 'entity',
                    SourcePath: 'MJ Core · ICF: Cheese Lots',
                    Rationale: 'Matched lot identifier CH-842 in subject & attachment filename.',
                    Confidence: 97,
                    MetadataRows: [
                        { Label: 'Origin', Value: 'Jura Affineur Co-op' },
                        { Label: 'Status', Value: 'Cold-Chain Review' },
                    ],
                },
                {
                    EntityName: 'ICF: Policies',
                    RecordID: 'pol-42',
                    Label: 'ColdChain_Policy_v4.2.pdf',
                    SemanticKind: 'document',
                    SourcePath: 'Dropbox · /ICF-Governance/ColdChain_Policy_v4.2.pdf',
                    Rationale: 'Referenced directly in message body.',
                    Confidence: 92,
                },
                {
                    EntityName: 'ICF: Commitments',
                    RecordID: 'cmt-09',
                    Label: 'Sign Q4 Audit Waiver by Fri',
                    SemanticKind: 'commitment',
                    Rationale: 'Follow-up deadline extracted from audit thread.',
                    Confidence: 88,
                },
            ],
            MeetingInvite: {
                MessageID: 'msg-1',
                AccountID: 'acct-icf-outlook',
                CalendarID: 'primary',
                ExternalEventID: 'evt-invite-1',
                Title: 'ICF Cold Chain Sign-Off Review',
                StartIso: '2026-10-14T15:00:00.000Z',
                EndIso: '2026-10-14T15:45:00.000Z',
                TimeBadgeLabel: '10:00 AM',
                Location: 'Geneva Room / Microsoft Teams',
                AttendeeCount: 6,
                JoinUrl: 'https://teams.microsoft.com/l/meetup-join/icf-cold-chain-42',
                JoinProviderLabel: 'Microsoft Teams',
                MyResponseStatus: 'None',
            },
            Attachments: [
                {
                    ID: 'att-1',
                    FileName: 'ColdChain_Telemetry_Q4.pdf',
                    MimeType: 'application/pdf',
                    SizeLabel: '1.4 MB',
                    PreviewSummary: 'Lot #CH-842 maintained 3.8C avg across Geneva -> Lyon transit.',
                },
            ],
        },
        {
            ThreadKey: '22222222-bbbb-4bbb-8bbb-222222222222',
            Channel: 'teams',
            SenderName: 'Dr. Amara Osei',
            Subject: 'Tasting Panel Rubric Calibration',
            Preview: 'Confirmed 6 judges for Thursday afternoon blind tasting.',
            ReceivedLabel: '8:40 AM',
            IsUnread: true,
            IsShared: true,
            IsExternal: false,
            Priority: 'Normal',
            LinkedEntities: [],
        },
        {
            ThreadKey: '33333333-cccc-4ccc-8ccc-333333333333',
            Channel: 'slack',
            SenderName: 'Henrik Lindqvist',
            Subject: '#icf-logistics Freight Customs Clearance',
            Preview: 'Zurich customs broker cleared shipment #MC-901.',
            ReceivedLabel: 'Yesterday',
            IsUnread: false,
            IsShared: true,
            IsExternal: false,
            Priority: 'Low',
            LinkedEntities: [],
        },
    ];
}

function buildIcfMessages(): Record<string, InboxMessageItem[]> {
    return {
        '11111111-aaaa-4aaa-8aaa-111111111111': [
            {
                ID: 'msg-1',
                ThreadID: '11111111-aaaa-4aaa-8aaa-111111111111',
                Direction: 'Inbound',
                MessageKind: 'Original',
                SourceChannelKind: 'outlook',
                SenderName: 'Claire Dubois',
                SenderAddress: 'claire.dubois@icf-cheese.example.org',
                Subject: 'Cold Chain Audit — Geneva & Lyon Lots',
                BodyText: 'Please review the cold chain telemetry for Lot #CH-842 ahead of our 10 AM meeting.',
                ReceivedAtIso: '2026-10-14T14:12:00.000Z',
                ReceivedLabel: '9:12 AM',
                IsRead: false,
                IsDraft: false,
                OutboxState: null,
            },
        ],
    };
}

function collectText(node: TestRendererInstanceNode | string): string {
    if (typeof node === 'string') return node;
    return (node.children ?? []).map(collectText).join(' ');
}

function withTheme(element: React.ReactElement): React.ReactElement {
    return createElement(ThemeProvider, null, element);
}

describe('Mobile Unified Calendar — Store, Security Isolation & Plugin', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Claire Dubois', Email: 'claire.dubois@icf-cheese.example.org' },
            EntityByName: () => null,
            Entities: [],
            RouteOperation: (name: string, payload: Record<string, unknown>, _contextUser?: unknown) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
        LoadMJCalendarMobilePlugin();
    });

    afterEach(() => {
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
    });

    it('forwards caller IANA TimeZone, discards stale window responses, and reloads pendingWindow after mutation', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);

        let resolveFirstList!: (val: unknown) => void;
        let listCalls = 0;

        remoteOpSpy.mockImplementation(async (opName: string, payload: Record<string, unknown>) => {
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.ListSources) {
                return { Success: true, Output: { Success: true, Sources: sources } };
            }
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.ListEvents) {
                listCalls++;
                expect(typeof payload['TimeZone']).toBe('string');
                expect((payload['TimeZone'] as string).length).toBeGreaterThan(0);
                if (listCalls === 1) {
                    return new Promise((resolve) => {
                        resolveFirstList = resolve;
                    });
                }
                return {
                    Success: true,
                    Output: { Success: true, Events: events, IncompleteSources: [] },
                };
            }
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.CreateEvent) {
                const created: CalendarEventModel = {
                    ...events[0]!,
                    ID: 'src-icf::evt-created-new',
                    ExternalEventID: 'evt-created-new',
                    Subject: String(payload['Subject'] ?? 'Created'),
                };
                return { Available: true, Success: true, Output: { Success: true, Event: created } };
            }
            return { Success: true, Output: { Success: true } };
        });

        const store = MobileCalendarStore.Instance;
        const firstLoad = store.LoadWindow('2026-10-01T00:00:00.000Z', '2026-10-20T00:00:00.000Z');
        // While firstLoad is in flight, mutate -> invalidates firstLoad and triggers pendingWindow reload
        const createRes = await store.CreateEvent({
            SourceID: sources[0]!.SourceID,
            AccountID: sources[0]!.AccountID,
            CalendarID: sources[0]!.CalendarID,
            Subject: 'ICF Quality Calibration',
            StartIso: '2026-10-14T16:00:00.000Z',
            EndIso: '2026-10-14T16:30:00.000Z',
            TimeZone: 'America/Chicago',
            IsAllDay: false,
        });
        expect(createRes.Success).toBe(true);

        // Resolve stale first load with bogus event — MUST be discarded!
        resolveFirstList({
            Success: true,
            Output: {
                Success: true,
                Events: [{ ...events[0]!, ID: 'stale-id', Subject: 'STALE_SHOULD_BE_DISCARDED' }],
                IncompleteSources: [],
            },
        });
        await firstLoad;

        const snap = store.GetSnapshot();
        expect(snap.Events.some((e) => e.Subject === 'STALE_SHOULD_BE_DISCARDED')).toBe(false);
        expect(listCalls).toBeGreaterThanOrEqual(2);
    });

    it('optimistically updates RSVP and rolls back cleanly with inline error on rejection', async () => {
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const target = events[0]!;
        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Events: events,
            MyDayEvents: events,
        });

        remoteOpSpy.mockResolvedValueOnce({
            Success: true,
            Output: { Success: false, ErrorMessage: 'Calendar write scope expired' },
        });

        const res = await store.RespondToEvent(target, 'Accept');
        expect(res.Success).toBe(false);
        const snap = store.GetSnapshot();
        const rolledBack = snap.Events.find((e) => e.ID === target.ID);
        expect(rolledBack?.ResponseStatus).toBe(target.ResponseStatus);
        expect(snap.RsvpErrorByEventID[target.ID]).toContain('scope expired');
    });

    it('multi-tenant security: Reset() cancels in-flight CreateEvent and LoadWindow so User A data never bleeds into User B', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        let resolveCreate!: (val: unknown) => void;

        remoteOpSpy.mockImplementation(async (opName: string) => {
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.CreateEvent) {
                return new Promise((resolve) => {
                    resolveCreate = resolve;
                });
            }
            return { Success: true, Output: { Success: true } };
        });

        const store = MobileCalendarStore.Instance;
        const inFlight = store.CreateEvent({
            SourceID: sources[0]!.SourceID,
            AccountID: sources[0]!.AccountID,
            CalendarID: sources[0]!.CalendarID,
            Subject: 'User A Confidential Board Review',
            StartIso: '2026-10-14T16:00:00.000Z',
            EndIso: '2026-10-14T17:00:00.000Z',
            TimeZone: 'UTC',
            IsAllDay: false,
        });

        // Sign out / switch user while mutation is in flight
        store.Reset();

        resolveCreate({
            Success: true,
            Output: { Success: true, Event: { ...events[0]!, ID: 'user-a-secret', Subject: 'User A Confidential Board Review' } },
        });
        await inFlight;

        expect(store.GetSnapshot().Events).toHaveLength(0);
    });

    it('preserves IsPrivate and IsEditableComplete=false on dossier load for private events', async () => {
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const privateEvt: CalendarEventModel = {
            ...events[0]!,
            ID: 'src-icf::priv-1',
            ExternalEventID: 'priv-1',
            IsPrivate: true,
            IsEditableComplete: false,
        };
        const store = MobileCalendarStore.Instance;
        remoteOpSpy.mockResolvedValueOnce({
            Success: true,
            Output: {
                Success: true,
                Dossier: {
                    Event: { ...privateEvt, IsPrivate: false, IsEditableComplete: true },
                    Capabilities: CreateIcfCalendarFixtureSources()[0]!.Capabilities,
                    CanEdit: true,
                    LinkedRecords: [],
                    RelatedThreads: [],
                    Conflicts: [],
                    UncheckedSources: [],
                },
            },
        });

        const dossier = await store.LoadDossier(privateEvt);
        expect(dossier?.Event.IsPrivate).toBe(true);
        expect(dossier?.Event.IsEditableComplete).toBe(false);
    });

    it('keeps MJCalendarMobilePlugin dormant by default, activates via BrandManifest, and resolves calendar/:eventKey deep link', async () => {
        const defaultEnabled = MobileModulePluginRegistry.Instance.ResolveEnabledPlugins(null);
        expect(defaultEnabled.some((p) => p.ModuleKey === MJ_CALENDAR_MODULE_KEY)).toBe(false);

        const optInEnabled = MobileModulePluginRegistry.Instance.ResolveEnabledPlugins([MJ_CALENDAR_MODULE_KEY]);
        expect(optInEnabled.some((p) => p.ModuleKey === MJ_CALENDAR_MODULE_KEY)).toBe(true);

        const matched = MobileModulePluginRegistry.Instance.MatchDeepLink(
            'memberjunction://calendar/evt-icf-42',
            [MJ_CALENDAR_MODULE_KEY],
        );
        expect(matched?.Resolution.Route).toBe('/plugin/calendar');
        expect(matched?.Resolution.DriverClass).toBe(MJ_CALENDAR_RESOURCE_DRIVER_CLASS);
        expect(matched?.Resolution.Params?.['id']).toBe('evt-icf-42');
        expect(matched?.Resolution.Params?.['eventKey']).toBe('evt-icf-42');

        const refreshSpy = vi.spyOn(MobileCalendarStore.Instance, 'Refresh').mockResolvedValueOnce();
        await RefreshEnabledCompanionStores([MJ_CALENDAR_MODULE_KEY]);
        expect(refreshSpy).toHaveBeenCalledTimes(1);
    });
});

describe('Mobile Unified Inbox — Swipe Trays, Today Strip, Invite RSVP & Connected Records Sheet', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
    });

    it('renders Today Strip, channel filter chips, search bar, swipe trays, Undo banner, and Zero-Agent-Coupling', async () => {
        const threads = buildSampleInboxThreads();
        const sources = CreateIcfCalendarFixtureSources();
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const onJoin = vi.fn();
        let renderer!: TestRendererInstance;

        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileInboxScreen, {
                        InitialThreads: threads,
                        InitialMessagesByThread: buildIcfMessages(),
                        CalendarSources: sources,
                        CalendarEvents: events,
                        CalendarFixedNow: FIXED_NOW,
                        OnJoinMeeting: onJoin,
                        AiExtensionEnabled: false,
                    }),
                ),
            );
        });

        // Zero-Agent-Coupling: 0px AI chrome when AiExtensionEnabled=false
        expect(renderer.root.findAllByProps({ testID: 'inbox-ai-extension-slot' })).toHaveLength(0);

        // Today Strip visible above inbox feed
        expect(renderer.root.findByProps({ testID: 'inbox-today-calendar-strip' })).toBeTruthy();

        // Filter by Outlook -> only Claire Dubois thread visible
        await TestRenderer.act(async () => {
            const outlookChip = renderer.root.findByProps({ testID: 'inbox-filter-outlook' });
            (outlookChip.props['onPress'] as () => void)();
        });
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[0]!.ThreadKey}` })).toHaveLength(1);
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[1]!.ThreadKey}` })).toHaveLength(0);

        // Reset filter to All, then search for "Rubric" -> only Teams thread visible
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-filter-all' }).props['onPress'] as () => void)();
            (renderer.root.findByProps({ testID: 'inbox-search-input' }).props['onChangeText'] as (t: string) => void)('Rubric');
        });
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[1]!.ThreadKey}` })).toHaveLength(1);
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[0]!.ThreadKey}` })).toHaveLength(0);

        // Clear search -> all 3 threads back
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-search-clear' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[0]!.ThreadKey}` })).toHaveLength(1);

        // Swipe toggle reveals Read/Snooze tray, tapping Archive opens Undo banner, Undo restores
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: `inbox-swipe-toggle-${threads[0]!.ThreadKey}` }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: `inbox-swipe-left-tray-${threads[0]!.ThreadKey}` })).toBeTruthy();

        // Trigger Snooze straight from the revealed swipe tray -> opens Undo banner, Undo restores!
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: `inbox-swipe-snooze-${threads[0]!.ThreadKey}` }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'inbox-undo-banner' })).toBeTruthy();

        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-undo-button' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findAllByProps({ testID: `inbox-thread-${threads[0]!.ThreadKey}` })).toHaveLength(1);

        // Switch to integrated Calendar mode via the single 3-way Inbox | Calendar | Scheduling switcher
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-surface-tab-calendar' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'mobile-inbox-calendar-mode' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'mobile-calendar-screen' })).toBeTruthy();

        renderer.unmount();
    });

    it('renders inline Meeting Invite RSVP + Conflict strip, Propose Time draft injection, Attachment modal, and Connected Records Sheet (Confirm Link leftmost)', async () => {
        const thread = buildSampleInboxThreads()[0]!;
        const onRespond = vi.fn();
        const onConfirm = vi.fn();
        const onOpen = vi.fn();
        const conflictCheck: CalendarConflictCheckResult = {
            CheckedAtIso: '2026-10-14T14:15:00.000Z',
            IsComplete: true,
            UncheckedSources: [],
            Conflicts: [
                {
                    SourceID: 'src-icf-outlook',
                    SourceLabel: 'Outlook — Claire',
                    StartIso: '2026-10-14T15:00:00.000Z',
                    EndIso: '2026-10-14T15:30:00.000Z',
                    Status: 'busy',
                    Subject: 'Export Compliance Sync',
                },
            ],
            TentativeWarnings: [],
            TimelineBlocks: [],
            SuggestedSlots: [
                {
                    StartIso: '2026-10-14T16:00:00.000Z',
                    EndIso: '2026-10-14T16:45:00.000Z',
                    DurationMinutes: 45,
                    Label: 'Wed Oct 14, 11:00 AM – 11:45 AM',
                    AllSourcesFree: true,
                },
            ],
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileInboxThreadDetail, {
                        Thread: thread,
                        InitialMessages: buildIcfMessages()[thread.ThreadKey],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                        OnSnooze: vi.fn(),
                        OnToggleStar: vi.fn(),
                        OnRespondToInvite: onRespond,
                        OnConfirmLinkedEntity: onConfirm,
                        OnOpenEntityRecord: onOpen,
                        InviteConflictCheck: conflictCheck,
                        InviteCheckedSourceCount: 2,
                    }),
                ),
            );
        });

        // Meeting Invite card + RSVP Accept leftmost
        expect(renderer.root.findByProps({ testID: 'thread-meeting-invite-card' })).toBeTruthy();
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'thread-invite-rsvp-accept' }).props['onPress'] as () => void)();
        });
        expect(onRespond).toHaveBeenCalledWith(thread.ThreadKey, 'Accept');

        // Propose New Time injects top free slot directly into reply composer
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'thread-invite-propose-btn' }).props['onPress'] as () => void)();
        });
        const replyInput = renderer.root.findByProps({ testID: 'inbox-reply-input' });
        expect(String(replyInput.props['value'])).toContain('11:00 AM');

        // Attachment card opens LockAwareModal preview
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'thread-attachment-att-1' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'thread-attachment-preview-modal' })).toBeTruthy();

        // Connected Records sheet: Primary Action Button (`Confirm Link`) is leftmost!
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-detail-connected-sheet-trigger' }).props['onPress'] as () => void)();
        });
        const sheet = renderer.root.findByProps({ testID: 'mobile-connected-records-sheet' });
        expect(sheet).toBeTruthy();
        const actionRow = renderer.root.findByProps({ testID: 'connected-sheet-actions' });
        const firstChild = actionRow.children[0] as TestRendererInstanceNode;
        expect(firstChild.props['testID']).toBe('connected-sheet-confirm-btn');

        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'connected-sheet-confirm-btn' }).props['onPress'] as () => void)();
        });
        expect(onConfirm).toHaveBeenCalledTimes(1);

        renderer.unmount();
    });

    it('security: blocks javascript:/data:/http: meeting join URLs across Calendar & Invite surfaces', async () => {
        expect(ValidateSafeMeetingJoinUrl('javascript:alert(1)')).toBeFalsy();
        expect(ValidateSafeMeetingJoinUrl('data:text/html,<script>alert(1)</script>')).toBeFalsy();
        expect(ValidateSafeMeetingJoinUrl('http://insecure.example.com/meet')).toBeFalsy();
        expect(ValidateSafeMeetingJoinUrl('https://teams.microsoft.com/l/meetup-join/safe')).toBe(
            'https://teams.microsoft.com/l/meetup-join/safe',
        );

        const sources = CreateIcfCalendarFixtureSources();
        const unsafeEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            StartIso: new Date(FIXED_NOW.getTime() + 10 * 60_000).toISOString(),
            EndIso: new Date(FIXED_NOW.getTime() + 40 * 60_000).toISOString(),
            OnlineMeetingUrl: 'javascript:alert(1)',
        };
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileCalendarScreen, {
                        InitialSources: sources,
                        InitialEvents: [unsafeEvent],
                        FixedNow: FIXED_NOW,
                    }),
                ),
            );
        });
        expect(renderer.root.findAllByProps({ testID: 'calendar-spotlight-join-btn' })).toHaveLength(0);
        renderer.unmount();
    });

    it('Create/Edit Calendar modal enforces Primary Button leftmost and lossless dirty flags on edits', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const existing = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!;
        const onSave = vi.fn().mockResolvedValue({ Success: true });

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileCreateEventModal, {
                        Visible: true,
                        Sources: sources,
                        ExistingEvents: [existing],
                        EventToEdit: existing,
                        DefaultDateKey: FIXED_DATE_KEY,
                        OnClose: vi.fn(),
                        OnSubmit: onSave,
                    }),
                ),
            );
        });

        // Primary Submit button MUST be leftmost in footer!
        const footer = renderer.root.findByProps({ testID: 'calendar-create-footer' });
        const firstBtn = footer.children[0] as TestRendererInstanceNode;
        expect(firstBtn.props['testID']).toBe('create-event-submit-btn');

        // Edit subject ONLY without touching Body or OnlineMeeting toggle
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'create-event-title-input' }).props['onChangeText'] as (t: string) => void)(
                'Updated ICF Tasting Board',
            );
        });
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'create-event-submit-btn' }).props['onPress'] as () => Promise<void>)();
        });

        expect(onSave).toHaveBeenCalledTimes(1);
        const draft = onSave.mock.calls[0]![0] as Record<string, unknown>;
        expect(draft['Subject']).toBe('Updated ICF Tasting Board');
        expect(draft['BodyChanged']).toBe(false);
        expect(draft['IsOnlineMeetingChanged']).toBe(false);
        expect(draft['Body']).toBeUndefined();
        expect(draft['IsOnlineMeeting']).toBeUndefined();

        renderer.unmount();
    });

    it('renders Calendar Agenda & Day views and Connected Records sheet cleanly in both Light and Dark mode with zero hardcoded hex colors', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const threads = buildSampleInboxThreads();

        for (const mode of ['light', 'dark'] as const) {
            SetAppearance(mode);
            let cal!: TestRendererInstance;
            let sheet!: TestRendererInstance;
            await TestRenderer.act(async () => {
                cal = TestRenderer.create(
                    withTheme(
                        createElement(MobileCalendarScreen, {
                            InitialSources: sources,
                            InitialEvents: events,
                            FixedNow: FIXED_NOW,
                        }),
                    ),
                );
                sheet = TestRenderer.create(
                    withTheme(
                        createElement(MobileConnectedRecordsSheet, {
                            Visible: true,
                            Links: threads[0]!.LinkedEntities,
                            OnClose: vi.fn(),
                            OnConfirmLink: vi.fn(),
                        }),
                    ),
                );
            });
            expect(cal.root.findByProps({ testID: 'calendar-week-view' })).toBeTruthy();
            await TestRenderer.act(async () => {
                (cal.root.findByProps({ testID: 'calendar-mode-agenda' }).props['onPress'] as () => void)();
            });
            expect(cal.root.findByProps({ testID: 'calendar-agenda-view' })).toBeTruthy();
            await TestRenderer.act(async () => {
                (cal.root.findByProps({ testID: 'calendar-mode-day' }).props['onPress'] as () => void)();
            });
            expect(cal.root.findByProps({ testID: 'calendar-day-view' })).toBeTruthy();
            expect(collectText(sheet.root)).toContain('Confirm Link');
            cal.unmount();
            sheet.unmount();
        }

        // Static guard: ZERO hardcoded hex color literals in all Inbox, Calendar & Scheduling UI files
        const filesToAudit = [
            'src/calendar/MobileCalendarScreen.tsx',
            'src/calendar/mobile-calendar-screen.styles.ts',
            'src/calendar/MobileCalendarEventSheet.tsx',
            'src/calendar/MobileCreateEventModal.tsx',
            'src/inbox/MobileInboxScreen.tsx',
            'src/inbox/mobile-inbox-screen.styles.ts',
            'src/inbox/MobileInboxSwipeRow.tsx',
            'src/inbox/MobileInboxTodayStrip.tsx',
            'src/inbox/MobileConnectedRecordsSheet.tsx',
            'src/inbox/MobileThreadInviteAndAttachments.tsx',
            'src/inbox/MobileInboxThreadDetail.tsx',
            'src/scheduling/MobileSchedulingScreen.tsx',
            'src/scheduling/mobile-scheduling-screen.styles.ts',
        ];
        const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
        for (const rel of filesToAudit) {
            const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
            const matches = content.match(hexRe) ?? [];
            expect(matches, `Hardcoded hex color found in ${rel}`).toEqual([]);
        }
    });

    it('performance: computes MyDay + 7-day Agenda + Day layout across 250 synthetic events in < 100ms', () => {
        const base = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!;
        const synthetic250: CalendarEventModel[] = Array.from({ length: 250 }, (_, idx) => {
            const dayOffset = idx % 7;
            const hour = 8 + (idx % 10);
            const start = new Date(FIXED_NOW.getTime() + dayOffset * 86_400_000);
            start.setHours(hour, (idx % 2) * 30, 0, 0);
            const end = new Date(start.getTime() + 45 * 60_000);
            return {
                ...base,
                ID: `perf-evt-${idx}`,
                ExternalEventID: `perf-evt-${idx}`,
                Subject: `ICF Perf Event ${idx}`,
                StartIso: start.toISOString(),
                EndIso: end.toISOString(),
                IsAllDay: idx % 15 === 0,
            };
        });

        const t0 = performance.now();
        const myDay = ComputeMyDaySummary(synthetic250, FIXED_DATE_KEY, FIXED_NOW);
        const agenda = BuildAgendaDayGroups(synthetic250, FIXED_DATE_KEY, 7, FIXED_DATE_KEY);
        const positioned = LayoutTimedEventsForDay(synthetic250, FIXED_DATE_KEY);
        const elapsedMs = performance.now() - t0;

        expect(myDay.TotalTodayCount).toBeGreaterThan(0);
        expect(agenda).toHaveLength(7);
        expect(positioned.length).toBeGreaterThan(0);
        expect(elapsedMs).toBeLessThan(100);
    });
});

describe('PR 3 Astra R1 Regression Proofs (C1, H1-H8, M1-M3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Claire Dubois',
                Email: 'claire.dubois@icf-cheese.example.org',
            },
            EntityByName: () => null,
            Entities: [{ ID: 'ent-lot-1', Name: 'ICF: Cheese Lots' }],
            RouteOperation: (name: string, payload: Record<string, unknown>) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
        LoadMJInboxMobilePlugin();
        LoadMJCalendarMobilePlugin();
    });

    it('C1: late RSVP (success & error) and late CancelEvent completing after Reset() never pollute the next session', async () => {
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const target = events[0]!;
        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({ Available: true, Loaded: true, Events: [target], MyDayEvents: [target] });

        let resolveRsvp!: (v: unknown) => void;
        let resolveCancel!: (v: unknown) => void;
        remoteOpSpy.mockImplementation((opName: string) => {
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.RespondToEvent) {
                return new Promise((r) => { resolveRsvp = r; });
            }
            if (opName === MOBILE_CALENDAR_REMOTE_OPS.CancelEvent) {
                return new Promise((r) => { resolveCancel = r; });
            }
            return Promise.resolve({ Success: true, Output: { Success: true } });
        });

        const rsvpP = store.RespondToEvent(target, 'Accept');
        const cancelP = store.CancelEvent(target);
        store.Reset();

        resolveRsvp({ Success: true, Output: { Success: true } });
        resolveCancel({ Success: true, Output: { Success: true } });
        await Promise.all([rsvpP, cancelP]);

        const snap = store.GetSnapshot();
        expect(snap.Events).toHaveLength(0);
        expect(snap.MyDayEvents).toHaveLength(0);
        expect(snap.PendingRsvpEventIDs).toHaveLength(0);
        expect(Object.keys(snap.RsvpErrorByEventID)).toHaveLength(0);
    });

    it('H7: RSVP completion & rollback preserve concurrent Subject updates and never resurrect cancelled events', async () => {
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const target = events[0]!;
        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({ Available: true, Loaded: true, Events: [target], MyDayEvents: [target] });

        let resolveRsvp!: (v: unknown) => void;
        remoteOpSpy.mockImplementationOnce(() => new Promise((r) => { resolveRsvp = r; }));

        const rsvpP = store.RespondToEvent(target, 'Accept');
        // Concurrent refresh updates Subject while RSVP is in flight!
        store.SetSnapshotForTesting({
            Events: [{ ...target, Subject: 'Updated By Concurrent Refresh', ResponseStatus: 'Accepted' }],
            MyDayEvents: [{ ...target, Subject: 'Updated By Concurrent Refresh', ResponseStatus: 'Accepted' }],
        });

        resolveRsvp({ Success: true, Output: { Success: false, ErrorMessage: 'Transient 503' } });
        await rsvpP;

        const afterRollback = store.GetSnapshot().Events.find((e) => e.ID === target.ID);
        expect(afterRollback?.Subject).toBe('Updated By Concurrent Refresh');
        expect(afterRollback?.ResponseStatus).toBe(target.ResponseStatus);
    });

    it('H1: RefreshEnabledCompanionStores bootstraps MobileCalendarStore whenever MJInbox is enabled (MJCalendar stays dormant)', async () => {
        const refreshSpy = vi.spyOn(MobileCalendarStore.Instance, 'Refresh').mockResolvedValueOnce();
        const inboxSpy = vi.spyOn(MobileInboxStore.Instance, 'Refresh').mockResolvedValueOnce();
        await RefreshEnabledCompanionStores(['MJInbox']);
        expect(inboxSpy).toHaveBeenCalledTimes(1);
        expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('H2: LoadUnifiedInboxThreadContextFromMJ hydrates live FLS-projected links, invite & attachments and wires live ops', async () => {
        const {
            LoadUnifiedInboxThreadContextFromMJ,
            MOBILE_INBOX_CONTEXT_OPS,
            RespondToUnifiedInboxInviteInMJ,
            SetUnifiedInboxThreadStarredInMJ,
            SubmitUnifiedInboxLinkFeedbackInMJ,
        } = await import('@/data/services/mobile-inbox-context');

        remoteOpSpy.mockImplementation(async (op: string) => {
            if (op === MOBILE_INBOX_CONTEXT_OPS.GetThread) {
                return {
                    Success: true,
                    Output: {
                        Found: true,
                        LinksJSON: JSON.stringify([
                            {
                                ID: 'link-1',
                                TargetEntityID: 'ent-lot-1',
                                TargetRecordID: 'lot-842',
                                TargetDisplayName: 'Lot #CH-842',
                                Confidence: 0.96,
                                State: 'Active',
                            },
                        ]),
                        MessagesJSON: JSON.stringify([
                            {
                                ID: 'msg-live-1',
                                AccountID: 'acct-1',
                                Subject: 'Cold Chain Review',
                                MetadataJSON: JSON.stringify({
                                    meetingInvite: {
                                        Title: 'Cold Chain Review',
                                        StartISO: '2026-10-14T15:00:00.000Z',
                                        EndISO: '2026-10-14T15:45:00.000Z',
                                        JoinUrl: 'https://teams.microsoft.com/l/meetup-join/live',
                                        JoinProvider: 'Teams',
                                        MyResponseStatus: 'None',
                                        Attendees: [],
                                    },
                                    attachments: [
                                        { id: 'att-live-1', name: 'Telemetry.pdf', contentType: 'application/pdf', size: 120000 },
                                    ],
                                }),
                            },
                        ]),
                    },
                };
            }
            return { Success: true, Output: { Success: true } };
        });

        const ctx = await LoadUnifiedInboxThreadContextFromMJ('thread-1');
        expect(ctx.Available).toBe(true);
        expect(ctx.LinkedEntities[0]?.LinkID).toBe('link-1');
        expect(ctx.LinkedEntities[0]?.EntityName).toBe('ICF: Cheese Lots');
        expect(ctx.MeetingInvite?.JoinUrl).toBe('https://teams.microsoft.com/l/meetup-join/live');
        expect(ctx.Attachments[0]?.FileName).toBe('Telemetry.pdf');

        await SetUnifiedInboxThreadStarredInMJ('thread-1', true);
        await SubmitUnifiedInboxLinkFeedbackInMJ('link-1', 'confirm');
        const rsvpRes = await RespondToUnifiedInboxInviteInMJ('msg-live-1', 'Accept');
        expect(rsvpRes.Success).toBe(true);
        expect(remoteOpSpy).toHaveBeenCalledWith(MOBILE_INBOX_CONTEXT_OPS.SetStarred, { ThreadID: 'thread-1', IsStarred: true });
        expect(remoteOpSpy).toHaveBeenCalledWith(MOBILE_INBOX_CONTEXT_OPS.SubmitLinkFeedback, { LinkID: 'link-1', Feedback: 'Confirm' });
        expect(remoteOpSpy).toHaveBeenCalledWith(MOBILE_INBOX_CONTEXT_OPS.RespondToMeetingInvite, { MessageID: 'msg-live-1', Response: 'Accept' });
    });

    it('H3: starring a thread in MobileInboxThreadDetail preserves unsent replyText', async () => {
        const thread = buildSampleInboxThreads()[0]!;
        let renderer!: TestRendererInstance;
        const renderWithThread = async (t: InboxThreadItem) => {
            const el = withTheme(
                createElement(MobileInboxThreadDetail, {
                    Thread: t,
                    InitialMessages: buildIcfMessages()[t.ThreadKey],
                    OnBack: vi.fn(),
                    OnToggleRead: vi.fn(),
                    OnArchive: vi.fn(),
                    OnToggleStar: vi.fn(),
                }),
            );
            await TestRenderer.act(async () => {
                if (!renderer) renderer = TestRenderer.create(el);
                else renderer = TestRenderer.create(el);
            });
        };

        await renderWithThread(thread);
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-reply-input' }).props['onChangeText'] as (v: string) => void)(
                'Keep my unsent reply safe',
            );
        });
        expect(renderer.root.findByProps({ testID: 'inbox-reply-input' }).props['value']).toBe('Keep my unsent reply safe');

        // Re-render SAME instance via update-style prop change by mounting a controlled wrapper
        renderer.unmount();
        let setStarred!: (s: boolean) => void;
        function Wrapper() {
            const [starred, _setStarred] = (localReq('react') as typeof import('react')).useState(false);
            setStarred = _setStarred;
            return withTheme(
                createElement(MobileInboxThreadDetail, {
                    Thread: { ...thread, IsStarred: starred },
                    InitialMessages: buildIcfMessages()[thread.ThreadKey],
                    OnBack: vi.fn(),
                    OnToggleRead: vi.fn(),
                    OnArchive: vi.fn(),
                    OnToggleStar: () => _setStarred((p) => !p),
                }),
            );
        }
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(Wrapper));
        });
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'inbox-reply-input' }).props['onChangeText'] as (v: string) => void)(
                'Unsent reply survives star toggle',
            );
        });
        await TestRenderer.act(async () => {
            setStarred(true);
        });
        expect(renderer.root.findByProps({ testID: 'inbox-reply-input' }).props['value']).toBe(
            'Unsent reply survives star toggle',
        );
        renderer.unmount();
    });

    it('H4 + H5: MobileCreateEventModal preserves unsaved draft across Sources refresh, preserves exact DST instants on subject-only edits, and rejects invalid/earlier end dates', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const dstEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            StartIso: '2026-11-01T07:30:00.000Z',
            EndIso: '2026-11-01T08:30:00.000Z',
            IsAllDay: false,
        };
        const onSave = vi.fn().mockResolvedValue({ Success: true });

        let setSourcesState!: (s: CalendarSourceSummary[]) => void;
        function ModalWrapper() {
            const [srcs, _setSrcs] = (localReq('react') as typeof import('react')).useState<CalendarSourceSummary[]>(sources);
            setSourcesState = _setSrcs;
            return withTheme(
                createElement(MobileCreateEventModal, {
                    Visible: true,
                    Sources: srcs,
                    ExistingEvents: [dstEvent],
                    EventToEdit: dstEvent,
                    DefaultDateKey: FIXED_DATE_KEY,
                    OnClose: vi.fn(),
                    OnSubmit: onSave,
                }),
            );
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ModalWrapper));
        });
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'create-event-title-input' }).props['onChangeText'] as (v: string) => void)(
                'Subject-only DST edit',
            );
        });
        // Background refresh supplies a brand-new Sources array reference -> MUST preserve unsaved title!
        await TestRenderer.act(async () => {
            setSourcesState(sources.map((s) => ({ ...s })));
        });
        expect(renderer.root.findByProps({ testID: 'create-event-title-input' }).props['value']).toBe('Subject-only DST edit');

        // Submit -> exact original DST timestamps preserved verbatim!
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'create-event-submit-btn' }).props['onPress'] as () => Promise<void>)();
        });
        expect(onSave).toHaveBeenCalledTimes(1);
        const submitted = onSave.mock.calls[0]![0] as { StartIso: string; EndIso: string };
        expect(submitted.StartIso).toBe('2026-11-01T07:30:00.000Z');
        expect(submitted.EndIso).toBe('2026-11-01T08:30:00.000Z');

        // Now set an earlier end date -> MUST reject with inline validation error instead of silently clamping!
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'create-event-end-date-input' }).props['onChangeText'] as (v: string) => void)(
                '2026-10-01',
            );
        });
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'create-event-submit-btn' }).props['onPress'] as () => Promise<void>)();
        });
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(renderer.root.findByProps({ testID: 'create-event-error' })).toBeTruthy();
        renderer.unmount();
    });

    it('H6 + H8 + M1 + M3: Calendar shows error state (never Clear schedule) on failure, resolves out-of-window deep link once without reopening, confirms cancel, and gates dossier by Event ID', async () => {
        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Loading: false,
            Error: 'Calendar API timeout',
            Events: [],
            MyDayEvents: [],
            Sources: [],
        });

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(withTheme(createElement(MobileCalendarScreen, { FixedNow: FIXED_NOW })));
        });
        expect(renderer.root.findByProps({ testID: 'calendar-error-state' })).toBeTruthy();
        expect(renderer.root.findAllByProps({ testID: 'calendar-empty-state' })).toHaveLength(0);
        renderer.unmount();

        // H6 out-of-window deep link resolves via Calendar.GetEventDossier and stays closed after dismiss!
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        const fixtureSources = CreateIcfCalendarFixtureSources();
        const editableSrc = fixtureSources.find((src) => src.CanEdit && src.Capabilities.SupportsCalendarWrite) ?? fixtureSources[0]!;
        const remoteEvt: CalendarEventModel = {
            ...events[0]!,
            ID: 'acct-1::primary::evt-far',
            SourceID: editableSrc.SourceID,
            AccountID: 'acct-1',
            CalendarID: 'primary',
            ExternalEventID: 'evt-far',
            IsOrganizer: true,
        };
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Loading: false,
            Error: null,
            Events: [],
            MyDayEvents: [],
            Sources: CreateIcfCalendarFixtureSources(),
        });
        remoteOpSpy.mockImplementation(async (op: string) => {
            if (op === MOBILE_CALENDAR_REMOTE_OPS.GetEventDossier) {
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Dossier: {
                            Event: remoteEvt,
                            Capabilities: CreateIcfCalendarFixtureSources()[0]!.Capabilities,
                            CanEdit: true,
                            LinkedRecords: [],
                            RelatedThreads: [],
                            Conflicts: [],
                            UncheckedSources: [],
                        },
                    },
                };
            }
            if (op === MOBILE_CALENDAR_REMOTE_OPS.CancelEvent) {
                return { Success: true, Output: { Success: false, ErrorMessage: 'Cannot cancel organizer event' } };
            }
            return { Success: true, Output: { Success: true, Events: [remoteEvt], IncompleteSources: [] } };
        });

        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                withTheme(
                    createElement(MobileCalendarScreen, {
                        FixedNow: FIXED_NOW,
                        InitialEventID: 'acct-1::primary::evt-far',
                    }),
                ),
            );
        });
        expect(renderer.root.findByProps({ testID: 'mobile-calendar-event-sheet' })).toBeTruthy();

        // M1: Cancel requires confirmation and displays error feedback when server rejects
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'calendar-sheet-cancel-btn' }).props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'calendar-sheet-cancel-confirm' })).toBeTruthy();
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'calendar-sheet-cancel-confirm-btn' }).props['onPress'] as () => Promise<void>)();
        });
        expect(renderer.root.findByProps({ testID: 'calendar-sheet-cancel-error' })).toBeTruthy();

        // Close sheet -> refresh events -> sheet MUST stay closed (one-shot deep link consumption!)
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'calendar-sheet-close-btn' }).props['onPress'] as () => void)();
        });
        await TestRenderer.act(async () => {
            store.SetSnapshotForTesting({ Events: [{ ...remoteEvt }] });
        });
        expect(renderer.root.findAllByProps({ testID: 'mobile-calendar-event-sheet' })).toHaveLength(0);
        renderer.unmount();
    });
});

describe('PR 3 Astra R2 Regression Proofs (H1-H9)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Claire Dubois',
                Email: 'claire.dubois@icf-cheese.example.org',
            },
            EntityByName: () => null,
            Entities: [{ ID: 'ent-lot-1', Name: 'ICF: Cheese Lots' }],
            RouteOperation: (name: string, payload: Record<string, unknown>) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
    });

    it('H1 + H2: integrated calendar (ShowHeader=false) renders New Event button, and cancelled invites hide Join & RSVP', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const events = CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY);
        let cal!: TestRendererInstance;
        await TestRenderer.act(async () => {
            cal = TestRenderer.create(
                withTheme(
                    createElement(MobileCalendarScreen, {
                        ShowHeader: false,
                        InitialSources: sources,
                        InitialEvents: events,
                        FixedNow: FIXED_NOW,
                    }),
                ),
            );
        });
        expect(cal.root.findByProps({ testID: 'calendar-new-event-btn' })).toBeTruthy();
        cal.unmount();

        const cancelledThread: InboxThreadItem = {
            ...buildSampleInboxThreads()[0]!,
            MeetingInvite: {
                ...buildSampleInboxThreads()[0]!.MeetingInvite!,
                IsCancelled: true,
                CanRespond: false,
            },
        };
        let detail!: TestRendererInstance;
        await TestRenderer.act(async () => {
            detail = TestRenderer.create(
                withTheme(
                    createElement(MobileInboxThreadDetail, {
                        Thread: cancelledThread,
                        InitialMessages: buildIcfMessages()[cancelledThread.ThreadKey],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                        OnRespondToInvite: vi.fn(),
                    }),
                ),
            );
        });
        expect(detail.root.findAllByProps({ testID: 'thread-invite-join-btn' })).toHaveLength(0);
        expect(detail.root.findAllByProps({ testID: 'thread-invite-rsvp-accept' })).toHaveLength(0);
        expect(collectText(detail.root)).toContain('Cancelled');
        detail.unmount();
    });

    it('H3 + H4: removed selected source refuses silent fallback to another account, and end-time-only DST edit preserves exact StartIso', async () => {
        const sources = CreateIcfCalendarFixtureSources();
        const dstEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            SourceID: sources[0]!.SourceID,
            StartIso: '2026-11-01T07:30:00.000Z',
            EndIso: '2026-11-01T08:30:00.000Z',
            IsAllDay: false,
        };
        const onSave = vi.fn().mockResolvedValue({ Success: true });

        let setSrcs!: (s: CalendarSourceSummary[]) => void;
        function Wrapper() {
            const [srcs, _setSrcs] = (localReq('react') as typeof import('react')).useState<CalendarSourceSummary[]>(sources);
            setSrcs = _setSrcs;
            return withTheme(
                createElement(MobileCreateEventModal, {
                    Visible: true,
                    Sources: srcs,
                    ExistingEvents: [dstEvent],
                    EventToEdit: dstEvent,
                    DefaultDateKey: FIXED_DATE_KEY,
                    OnClose: vi.fn(),
                    OnSubmit: onSave,
                }),
            );
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(Wrapper));
        });

        // H4: Edit ONLY end time -> StartIso MUST remain exact 07:30:00.000Z!
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'create-event-end-time-input' }).props['onChangeText'] as (v: string) => void)('09:00');
        });
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'create-event-submit-btn' }).props['onPress'] as () => Promise<void>)();
        });
        expect(onSave).toHaveBeenCalledTimes(1);
        expect((onSave.mock.calls[0]![0] as { StartIso: string }).StartIso).toBe('2026-11-01T07:30:00.000Z');

        // H3: Remove originally selected source[0] during refresh -> submit MUST fail instead of switching to source[1]!
        await TestRenderer.act(async () => {
            setSrcs(sources.slice(1));
        });
        await TestRenderer.act(async () => {
            await (renderer.root.findByProps({ testID: 'create-event-submit-btn' }).props['onPress'] as () => Promise<void>)();
        });
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(collectText(renderer.root.findByProps({ testID: 'create-event-error' }))).toContain('no longer available');
        renderer.unmount();
    });

    it('H6 + H7 + H8: mixed-case RSVP keys normalize cleanly, failed RSVP rolls back to authoritative status (never stale None or stuck Accepted), and Day view surfaces Error state', async () => {
        const mixedEvt: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            ID: 'Src-Mixed::Evt-ABC',
            ExternalEventID: 'Evt-ABC',
            ResponseStatus: 'None',
        };
        const store = MobileCalendarStore.Instance;
        store.SetSnapshotForTesting({ Available: true, Loaded: true, Events: [mixedEvt], MyDayEvents: [mixedEvt] });

        let resolveFirst!: (v: unknown) => void;
        remoteOpSpy.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));

        const p1 = store.RespondToEvent(mixedEvt, 'Accept');
        expect(store.GetSnapshot().PendingRsvpEventIDs).toContain('src-mixed::evt-abc');

        // Authoritative refresh reports Declined while RSVP is pending
        store.SetSnapshotForTesting({
            Events: [{ ...mixedEvt, ResponseStatus: 'Declined' }],
            MyDayEvents: [{ ...mixedEvt, ResponseStatus: 'Declined' }],
        });

        resolveFirst({ Success: true, Output: { Success: false, ErrorMessage: 'RSVP rejected' } });
        await p1;

        expect(store.GetSnapshot().Events[0]?.ResponseStatus).toBe('Declined');
        expect(store.GetSnapshot().RsvpErrorByEventID['src-mixed::evt-abc']).toBe('RSVP rejected');

        // H8: Day view renders error state instead of empty timeline when store.Error is set
        store.SetSnapshotForTesting({
            Loaded: true,
            Loading: false,
            Error: 'Graph 503',
            Events: [],
            ViewMode: 'day',
        });
        let cal!: TestRendererInstance;
        await TestRenderer.act(async () => {
            cal = TestRenderer.create(withTheme(createElement(MobileCalendarScreen, { FixedNow: FIXED_NOW })));
        });
        expect(cal.root.findByProps({ testID: 'calendar-error-state' })).toBeTruthy();
        expect(cal.root.findAllByProps({ testID: 'calendar-day-view' })).toHaveLength(0);
        cal.unmount();
    });

    it('H9: failed connected-record link feedback rolls back ONLY that link without discarding concurrent archive / PendingUndo', async () => {
        const threads = buildSampleInboxThreads();
        const linkWithId = { ...threads[0]!.LinkedEntities[0]!, LinkID: 'link-live-842' };
        const t0: InboxThreadItem = { ...threads[0]!, LinkedEntities: [linkWithId] };
        const inboxStore = MobileInboxStore.Instance;
        inboxStore.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            ActiveSource: 'inbox',
            State: {
                Threads: [t0, threads[1]!],
                ActiveFilter: 'all',
                SelectedThreadKey: null,
                PendingUndo: null,
                ArchivedThreadKeys: [],
                SnoozedThreadKeys: [],
                AiExtensionEnabled: false,
                LastError: null,
            },
        });

        let rejectLink!: (v: unknown) => void;
        remoteOpSpy.mockImplementationOnce(() => new Promise((r) => { rejectLink = r; }));

        const fbP = inboxStore.SubmitEntityLinkFeedback(t0.ThreadKey, linkWithId, 'dismiss');
        // Concurrent triage action archives threads[1] creating PendingUndo!
        inboxStore.ApplyTriage(threads[1]!.ThreadKey, 'archive', Date.now());
        expect(inboxStore.GetSnapshot().State.PendingUndo?.Thread.ThreadKey).toBe(threads[1]!.ThreadKey);

        rejectLink({ Success: true, Output: { Success: false, ErrorMessage: 'Link feedback denied' } });
        await fbP;

        const after = inboxStore.GetSnapshot().State;
        // Concurrent archive & PendingUndo MUST be preserved!
        expect(after.PendingUndo?.Thread.ThreadKey).toBe(threads[1]!.ThreadKey);
        expect(after.Threads.some((t) => t.ThreadKey === threads[1]!.ThreadKey)).toBe(false);
        // Only the failed link rolled back!
        const rolledBackLink = after.Threads[0]?.LinkedEntities[0];
        expect(rolledBackLink?.Dismissed).toBeUndefined();
    });
});

describe('PR 3 Astra R3 Exact Regression Proofs (host, link, rollback, window)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Claire Dubois',
                Email: 'claire.dubois@icf-cheese.example.org',
            },
            EntityByName: () => null,
            Entities: [],
            RouteOperation: (name: string, payload: Record<string, unknown>) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
    });

    it.each(['host', 'link', 'rollback', 'window'] as const)(
        'R3 regression — %s',
        async (scenario) => {
            const s = MobileCalendarStore.Instance;
            const sources = CreateIcfCalendarFixtureSources();
            const e: CalendarEventModel = {
                ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
                ExternalEventID: 'evt-icf-42',
                ResponseStatus: 'None',
            };
            const ok = (data: object) => ({
                Success: true,
                Output: { Success: true, ...data },
            });

            s.SetSnapshotForTesting({
                Available: true,
                Loaded: true,
                Sources: sources,
                AnchorDateKey: FIXED_DATE_KEY,
                Events: [e],
            });

            if (scenario === 'rollback') {
                remoteOpSpy
                    .mockResolvedValueOnce(
                        ok({
                            Dossier: {
                                Event: { ...e, ResponseStatus: 'Declined' },
                                Capabilities: sources[0]!.Capabilities,
                                CanEdit: true,
                                LinkedRecords: [],
                                RelatedThreads: [],
                                Conflicts: [],
                                UncheckedSources: [],
                            },
                        }),
                    )
                    .mockResolvedValueOnce(ok({ Success: false }));

                const dossier = await s.LoadDossier(e);
                await s.RespondToEvent(dossier!.Event, 'Accept');
                expect(s.GetSnapshot().ActiveDossier?.Event.ResponseStatus).toBe('Declined');
                expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Declined');
                return;
            }

            if (scenario === 'host') {
                s.SetSnapshotForTesting({ Events: [], MyDayEvents: [] });
            }
            if (scenario === 'window') {
                s.SetSnapshotForTesting({
                    AnchorDateKey: '2026-12-01',
                    Loading: true,
                    LoadedWindowStartIso: '2026-10-07T00:00:00Z',
                    LoadedWindowEndIso: '2026-11-04T00:00:00Z',
                });
            }
            if (scenario === 'link') {
                s.SetSnapshotForTesting({ Loaded: false, Loading: false, Events: [], MyDayEvents: [] });
                remoteOpSpy.mockResolvedValue(
                    ok({
                        Sources: sources,
                        Events: [e],
                        Dossier: {
                            Event: e,
                            Capabilities: sources[0]!.Capabilities,
                            CanEdit: true,
                            LinkedRecords: [],
                            RelatedThreads: [],
                            Conflicts: [],
                            UncheckedSources: [],
                        },
                        IncompleteSources: [],
                    }),
                );
            }

            const view =
                scenario === 'host'
                    ? withTheme(createElement(MobileInboxScreen, { ShowHeader: false, InitialThreads: [] }))
                    : withTheme(
                          createElement(MobileCalendarScreen, {
                              FixedNow: FIXED_NOW,
                              InitialEventID: scenario === 'link' ? e.ExternalEventID : null,
                          }),
                      );

            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(view);
            });

            const testID =
                scenario === 'host'
                    ? 'inbox-surface-tab-calendar'
                    : scenario === 'link'
                      ? 'mobile-calendar-event-sheet'
                      : 'calendar-loading-state';

            const count = renderer.root.findAllByProps({ testID }).length;
            await TestRenderer.act(async () => {
                renderer.unmount();
            });
            expect(count).toBeGreaterThan(0);
        },
    );
});

describe('PR 3 Astra R4 Final Regression Proofs (cached, retry, race)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Claire Dubois',
                Email: 'claire.dubois@icf-cheese.example.org',
            },
            EntityByName: () => null,
            Entities: [],
            RouteOperation: (name: string, payload: Record<string, unknown>) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
    });

    it.each(['cached', 'retry', 'race'] as const)(
        'R4 regression — %s',
        async (kind) => {
            const s = MobileCalendarStore.Instance;
            const sources = CreateIcfCalendarFixtureSources();
            const e: CalendarEventModel = {
                ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
                ExternalEventID: 'evt-icf-42',
                ResponseStatus: 'None',
            };
            const ok = (data: object) => ({
                Success: true,
                Output: { Success: true, ...data },
            });
            const fail = { Success: true, Output: { Success: false, ErrorMessage: 'Transient error' } };

            if (kind === 'race') {
                s.SetSnapshotForTesting({
                    Available: true,
                    Loaded: true,
                    Sources: sources,
                    AnchorDateKey: FIXED_DATE_KEY,
                    Events: [e],
                });
                let release!: () => void;
                remoteOpSpy
                    .mockImplementationOnce(
                        () =>
                            new Promise((resolve) => {
                                release = () => resolve(ok({ Events: [e], Sources: sources, IncompleteSources: [] }));
                            }),
                    )
                    .mockResolvedValueOnce(
                        ok({
                            Dossier: {
                                Event: { ...e, ResponseStatus: 'Declined' },
                                Capabilities: sources[0]!.Capabilities,
                                CanEdit: true,
                                LinkedRecords: [],
                                RelatedThreads: [],
                                Conflicts: [],
                                UncheckedSources: [],
                            },
                        }),
                    )
                    .mockResolvedValueOnce(fail);

                const pending = s.LoadWindow('2026-10-07T00:00:00Z', '2026-11-04T00:00:00Z');
                const d = await s.LoadDossier(e);
                release();
                await pending;
                await s.RespondToEvent(d!.Event, 'Accept');
                expect(s.GetSnapshot().ActiveDossier?.Event.ResponseStatus).toBe('Declined');
                expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Declined');
                return;
            }

            if (kind === 'cached') {
                s.SetSnapshotForTesting({
                    Available: true,
                    Loaded: true,
                    Loading: false,
                    Sources: sources,
                    Events: [],
                    MyDayEvents: [e],
                });
                remoteOpSpy.mockResolvedValue(
                    ok({
                        Dossier: {
                            Event: e,
                            Capabilities: sources[0]!.Capabilities,
                            CanEdit: true,
                            LinkedRecords: [],
                            RelatedThreads: [],
                            Conflicts: [],
                            UncheckedSources: [],
                        },
                    }),
                );
            } else {
                // retry: initial sources ok, initial list fails -> error stored -> Refresh() succeeds -> sheet opens!
                remoteOpSpy
                    .mockResolvedValueOnce(ok({ Sources: sources }))
                    .mockResolvedValueOnce(fail)
                    .mockResolvedValue(
                        ok({
                            Sources: sources,
                            Events: [e],
                            Dossier: {
                                Event: e,
                                Capabilities: sources[0]!.Capabilities,
                                CanEdit: true,
                                LinkedRecords: [],
                                RelatedThreads: [],
                                Conflicts: [],
                                UncheckedSources: [],
                            },
                            IncompleteSources: [],
                        }),
                    );
            }

            let r!: TestRendererInstance;
            await TestRenderer.act(async () => {
                r = TestRenderer.create(
                    withTheme(
                        createElement(MobileCalendarScreen, {
                            InitialEventID: e.ExternalEventID,
                            FixedNow: FIXED_NOW,
                        }),
                    ),
                );
            });
            if (kind === 'retry') {
                await TestRenderer.act(async () => {
                    await s.Refresh();
                });
            }
            const count = r.root.findAllByProps({ testID: 'mobile-calendar-event-sheet' }).length;
            await TestRenderer.act(async () => {
                r.unmount();
            });
            expect(count).toBeGreaterThan(0);
        },
    );
});

describe('PR 3 Astra R5 Final H7 Proofs (ResolveEventByKey & confirmed Accept vs LoadWindow)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mockProvider = {
            CurrentUser: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Claire Dubois',
                Email: 'claire.dubois@icf-cheese.example.org',
            },
            EntityByName: () => null,
            Entities: [],
            RouteOperation: (name: string, payload: Record<string, unknown>) => remoteOpSpy(name, payload),
        } as unknown as IMetadataProvider & IRemoteOperationProvider;
        Metadata.Provider = mockProvider;
        MobileCalendarStore.Instance.Reset();
        MobileInboxStore.Instance.Reset();
        SetAppearance('light');
    });

    it('preserves confirmed Accept across concurrent pre-write LoadWindow and subsequent failed Decline', async () => {
        const s = MobileCalendarStore.Instance;
        const event: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            ResponseStatus: 'None',
        };
        s.SetSnapshotForTesting({ Events: [event] });

        const ok = (data: object) => ({
            Success: true,
            Output: { Success: true, ...data },
        });
        let release!: () => void;
        remoteOpSpy
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        release = () => resolve(ok({}));
                    }),
            )
            .mockResolvedValueOnce(ok({ Events: [event], Sources: [], IncompleteSources: [] }))
            .mockResolvedValueOnce(ok({ Success: false, ErrorMessage: 'Decline rejected' }));

        const accepting = s.RespondToEvent(event, 'Accept');
        await s.LoadWindow('2026-10-07T00:00:00Z', '2026-11-04T00:00:00Z');
        // While Accept is in-flight, UI preserves optimistic Accepted instead of flickering back to None
        expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Accepted');

        release();
        await accepting;
        expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Accepted');

        await s.RespondToEvent(s.GetSnapshot().Events[0]!, 'Decline');
        expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Accepted');
    });

    it('syncs ActiveDossier when post-ResolveEventByKey LoadWindow delivers a fresher ResponseStatus', async () => {
        const s = MobileCalendarStore.Instance;
        const sources = CreateIcfCalendarFixtureSources();
        const baseEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            ResponseStatus: 'None',
        };
        const compositeKey = `${baseEvent.AccountID}::${baseEvent.CalendarID}::${baseEvent.ExternalEventID}`;
        const ok = (data: object) => ({
            Success: true,
            Output: { Success: true, ...data },
        });

        remoteOpSpy
            .mockResolvedValueOnce(
                ok({
                    Dossier: {
                        Event: { ...baseEvent, ResponseStatus: 'None' },
                        Capabilities: sources[0]!.Capabilities,
                        CanEdit: true,
                        LinkedRecords: [],
                        RelatedThreads: [],
                        Conflicts: [],
                        UncheckedSources: [],
                    },
                }),
            )
            .mockResolvedValueOnce(
                ok({
                    Events: [{ ...baseEvent, ResponseStatus: 'Declined' }],
                    Sources: sources,
                    IncompleteSources: [],
                }),
            );

        const resolved = await s.ResolveEventByKey(compositeKey);
        expect(resolved.Event?.ResponseStatus).toBe('None');
        // Allow triggered LoadWindow to settle
        await new Promise((resolve) => setTimeout(resolve, 10));

        const snap = s.GetSnapshot();
        expect(snap.Events[0]?.ResponseStatus).toBe('Declined');
        expect(snap.ActiveDossier?.Event.ResponseStatus).toBe('Declined');
    });

    it('ResolveEventByKey does not overwrite a fresher ResponseStatus already recorded by a newer LoadWindow', async () => {
        const s = MobileCalendarStore.Instance;
        const sources = CreateIcfCalendarFixtureSources();
        const baseEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            ResponseStatus: 'None',
        };
        const compositeKey = `${baseEvent.AccountID}::${baseEvent.CalendarID}::${baseEvent.ExternalEventID}`;
        const ok = (data: object) => ({
            Success: true,
            Output: { Success: true, ...data },
        });

        let releaseResolve!: () => void;
        remoteOpSpy
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        releaseResolve = () =>
                            resolve(
                                ok({
                                    Dossier: {
                                        Event: { ...baseEvent, ResponseStatus: 'None' },
                                        Capabilities: sources[0]!.Capabilities,
                                        CanEdit: true,
                                        LinkedRecords: [],
                                        RelatedThreads: [],
                                        Conflicts: [],
                                        UncheckedSources: [],
                                    },
                                }),
                            );
                    }),
            )
            .mockResolvedValueOnce(
                ok({
                    Events: [{ ...baseEvent, ResponseStatus: 'Declined' }],
                    Sources: sources,
                    IncompleteSources: [],
                }),
            )
            .mockResolvedValue(
                ok({
                    Events: [{ ...baseEvent, ResponseStatus: 'Declined' }],
                    Sources: sources,
                    IncompleteSources: [],
                }),
            );

        const resolving = s.ResolveEventByKey(compositeKey);
        await s.LoadWindow('2026-10-07T00:00:00Z', '2026-11-04T00:00:00Z');
        releaseResolve();
        const resolved = await resolving;

        expect(resolved.Event?.ResponseStatus).toBe('Declined');
        expect(s.GetSnapshot().ActiveDossier?.Event.ResponseStatus).toBe('Declined');
        expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('Declined');
    });

    it('reconciles confirmed rev-1 Accept into UI when rev-2 Decline fails first', async () => {
        const s = MobileCalendarStore.Instance;
        const sources = CreateIcfCalendarFixtureSources();
        const event: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(FIXED_DATE_KEY)[0]!,
            ResponseStatus: 'None',
        };
        s.SetSnapshotForTesting({
            Events: [event],
            MyDayEvents: [event],
            ActiveDossier: {
                Event: event,
                Capabilities: sources[0]!.Capabilities,
                CanEdit: true,
                LinkedRecords: [],
                RelatedThreads: [],
                Conflicts: [],
                UncheckedSources: [],
            },
        });

        const ok = (data: object) => ({
            Success: true,
            Output: { Success: true, ...data },
        });
        let finishAccept!: () => void;
        remoteOpSpy
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finishAccept = () => resolve(ok({}));
                    }),
            )
            .mockResolvedValueOnce(ok({ Success: false, ErrorMessage: 'Decline refused' }));

        const acceptPromise = s.RespondToEvent(event, 'Accept');
        const declineRes = await s.RespondToEvent(event, 'Decline');
        expect(declineRes.Success).toBe(false);
        expect(s.GetSnapshot().Events[0]?.ResponseStatus).toBe('None');

        finishAccept();
        const acceptRes = await acceptPromise;
        expect(acceptRes.Success).toBe(true);

        const snap = s.GetSnapshot();
        expect(snap.Events[0]?.ResponseStatus).toBe('Accepted');
        expect(snap.MyDayEvents[0]?.ResponseStatus).toBe('Accepted');
        expect(snap.ActiveDossier?.Event.ResponseStatus).toBe('Accepted');
    });

    it('Blocker 6: aligns weekend Week-mode headers, event columns, and data-loading window to the exact same date keys', async () => {
        const saturdayAnchor = '2027-01-02';
        const expectedKeys = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
        expect(ComputeMobileVisibleWeekDateKeys(saturdayAnchor)).toEqual(expectedKeys);
        expect(ComputeMobileVisibleWeekDateKeys('2027-01-03')).toEqual(expectedKeys);

        const sources = CreateIcfCalendarFixtureSources();
        const saturdayEvent: CalendarEventModel = {
            ...CreateIcfCalendarFixtureEvents(saturdayAnchor)[0]!,
            ID: 'evt-sat-aligned',
            ExternalEventID: 'ext-sat-aligned',
            Subject: 'Saturday Launch Review',
            StartIso: '2027-01-02T10:00:00',
            EndIso: '2027-01-02T11:00:00',
            IsAllDay: false,
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileCalendarScreen, {
                        InitialSources: sources,
                        InitialEvents: [saturdayEvent],
                        InitialAnchorDateKey: saturdayAnchor,
                        InitialViewMode: 'week',
                        FixedNow: new Date('2027-01-02T09:00:00'),
                    }),
                ),
            );
        });

        // Every displayed header pill AND every Week-mode column must share the exact same 5 date keys
        for (const key of expectedKeys) {
            expect(renderer.root.findByProps({ testID: `calendar-day-pill-${key}` })).toBeDefined();
            expect(renderer.root.findByProps({ testID: `calendar-week-col-${key}` })).toBeDefined();
        }
        // Saturday's event renders inside Saturday's own column (`calendar-week-col-2027-01-02`)
        const satCol = renderer.root.findByProps({ testID: 'calendar-week-col-2027-01-02' });
        expect(satCol.findByProps({ testID: 'calendar-week-event-ext-sat-aligned' })).toBeDefined();

        // P2 #8: Week-mode date header strip shares exact 52px left gutter, 6px right gutter, and 2px column gap with timeline event grid
        const leftGutter = renderer.root.findByProps({ testID: 'calendar-week-header-left-gutter' });
        const rightGutter = renderer.root.findByProps({ testID: 'calendar-week-header-right-gutter' });
        const headerCols = renderer.root.findByProps({ testID: 'calendar-week-header-columns' });
        expect((leftGutter.props['style'] as { width?: number })?.width).toBe(
            WEEK_TIMELINE_LEFT_GUTTER_PX,
        );
        expect((rightGutter.props['style'] as { width?: number })?.width).toBe(
            WEEK_TIMELINE_RIGHT_GUTTER_PX,
        );
        expect((headerCols.props['style'] as { gap?: number })?.gap).toBe(
            WEEK_TIMELINE_COLUMN_GAP_PX,
        );

        await TestRenderer.act(async () => {
            renderer.unmount();
        });

        // Store data-loading window for weekend Week mode must cover Dec 30 through Jan 3 inclusive
        const s = MobileCalendarStore.Instance;
        s.Reset();
        remoteOpSpy.mockReset();
        remoteOpSpy.mockResolvedValue({
            Success: true,
            Output: { Success: true, Events: [saturdayEvent], Sources: sources, IncompleteSources: [] },
        });
        s.SetSnapshotForTesting({
            AnchorDateKey: FIXED_DATE_KEY,
            ViewMode: 'week',
            Loaded: true,
            Sources: sources,
        });
        s.SetAnchorDateKey(saturdayAnchor);
        await new Promise((r) => setTimeout(r, 0));

        const listCall = remoteOpSpy.mock.calls.find(
            (c) => c[0] === MOBILE_CALENDAR_REMOTE_OPS.ListEvents,
        );
        expect(listCall).toBeDefined();
        const input = listCall![1] as { WindowStartIso: string; WindowEndIso: string };
        const startMs = Date.parse(input.WindowStartIso);
        const endMs = Date.parse(input.WindowEndIso);
        expect(startMs).toBeLessThanOrEqual(new Date(2026, 11, 30, 0, 0, 0, 0).getTime());
        expect(endMs).toBeGreaterThanOrEqual(new Date(2027, 0, 4, 0, 0, 0, 0).getTime());
    });
});
