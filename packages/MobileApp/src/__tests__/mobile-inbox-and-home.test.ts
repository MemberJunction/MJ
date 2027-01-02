import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppState, type AppStateStatus } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    usePathname: () => '/',
}));

import type { IMetadataProvider, IRunViewProvider, UserInfo } from '@memberjunction/core';
import {
    ApplyOptimisticApprovalDecision,
    CanUserDecideAgentRequest,
    CountPendingApprovals,
    HasStructuredResponseSchema,
    IsAgentRequestExpired,
    IsEligiblePendingApprovalRow,
    MJ_APPROVALS_ENTITY_NAME,
    MapAgentRequestToApprovalItem,
    RollbackApprovalDecision,
    SupportsOneTapApprovalDecision,
    type MobileApprovalItem,
} from '@/components/home/approvals-state';
import { MobileApprovalsStore } from '@/components/home/approvals-store';
import { ResolveDesktopExplorerUrl } from '@/components/home/desktop-handoff';
import {
    BuildHomeKpiPulseItems,
    FormatKpiMetricValue,
    MAX_HOME_KPI_PULSE_CARDS,
} from '@/components/home/kpi-pulse-model';
import {
    BuildPendingApprovalsExtraFilter,
    LoadPendingApprovalsFromMJ,
    SubmitApprovalDecisionToMJ,
} from '@/data/services/approvals';
import {
    BuildInboxExtraFilter,
    CommitInboxTriageActionToMJ,
    LoadInboxThreadByIdFromMJ,
    LoadInboxThreadsFromMJ,
    MJ_USER_SETTINGS_ENTITY_NAME,
    MOBILE_INBOX_TRIAGE_SETTING_KEY,
    MapFeedNotificationToInboxThread,
    ParseInboxTriageMap,
    PruneExpiredInboxTriageEntries,
    type InboxTriageMap,
    type UserNotificationInboxRow,
} from '@/data/services/inbox';
import { RefreshEnabledCompanionStores } from '@/host/companion-store-refresh';
import { LoadMJApprovalsMobilePlugin } from '@/host/plugins/MJApprovalsMobilePlugin';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import {
    MobileInboxStore,
    SubscribeInboxBackgroundFlush,
} from '@/inbox/inbox-store';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxFilterCounts,
    ComputeInboxUnreadCount,
    CreateInitialInboxState,
    FilterInboxThreads,
    GetUndoRemainingSeconds,
    INBOX_UNDO_WINDOW_MS,
    SetInboxFilter,
    ShouldRenderInboxAiChrome,
    UndoInboxAction,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';

/** Test-only fixture threads (production ships zero hardcoded sample inbox rows). */
const TEST_INBOX_THREADS: readonly InboxThreadItem[] = [
    {
        ThreadKey: 'notif-sponsor-1',
        Subject: 'Q3 Platinum Sponsor Renewal Package',
        Preview: 'Updated booth allocation and invoice terms attached for review.',
        SenderName: 'Elena Vance',
        Channel: 'email',
        ReceivedLabel: '6m',
        IsUnread: true,
        IsShared: true,
        IsExternal: true,
        LinkedEntities: [
            { EntityName: 'MJ: Tasks', RecordID: 'task-101', Label: 'Tasks · task-101' },
        ],
    },
    {
        ThreadKey: 'notif-ops-2',
        Subject: '#ops-triage: Registration webhook latency',
        Preview: 'Spikes resolved after retry policy rollout; awaiting sign-off.',
        SenderName: 'Marcus Chen',
        Channel: 'slack',
        ReceivedLabel: '18m',
        IsUnread: true,
        IsShared: true,
        IsExternal: false,
        LinkedEntities: [
            { EntityName: 'MJ: Tasks', RecordID: 'task-409', Label: 'Tasks · task-409' },
        ],
    },
    {
        ThreadKey: 'notif-board-3',
        Subject: 'Board Deck Final Check',
        Preview: 'Finance KPI slide looks clean; ready for Thursday morning.',
        SenderName: 'Priya Patel',
        Channel: 'teams',
        ReceivedLabel: '1h',
        IsUnread: false,
        IsShared: true,
        IsExternal: false,
        LinkedEntities: [],
    },
    {
        ThreadKey: 'notif-member-4',
        Subject: 'CE credit transcript request',
        Preview: 'Hi team, could you confirm my 2026 conference credits?',
        SenderName: 'Dr. Hannah Brooks',
        Channel: 'sms',
        ReceivedLabel: '2h',
        IsUnread: true,
        IsShared: false,
        IsExternal: true,
        LinkedEntities: [],
    },
];

/** Test-only approval fixtures (production loads real 'MJ: AI Agent Requests' records). */
const TEST_PENDING_APPROVALS: readonly MobileApprovalItem[] = [
    {
        ID: 'req-av-001',
        Title: 'Keynote AV Production Contract',
        Requester: 'Operations Agent',
        Summary: 'Stage lighting & livestream uplink for Annual Summit',
        AmountLabel: 'High',
        EntityName: MJ_APPROVALS_ENTITY_NAME,
        Status: 'pending',
    },
    {
        ID: 'req-grant-002',
        Title: 'Chapter Scholarship Disbursement',
        Requester: 'Membership Agent',
        Summary: 'Q3 continuing-education micro-grants (6 recipients)',
        EntityName: MJ_APPROVALS_ENTITY_NAME,
        Status: 'pending',
    },
];

beforeEach(() => {
    MobileInboxStore.Instance.Reset();
    MobileApprovalsStore.Instance.Reset();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('Mobile Unified Inbox triage state, shared store persistence, 10s Undo & Zero-Agent-Coupling (F-3)', () => {
    it('ships zero hardcoded sample messages in default initial state', () => {
        const emptyDefault = CreateInitialInboxState();
        expect(emptyDefault.Threads).toEqual([]);
        expect(MobileInboxStore.Instance.GetUnreadCount()).toBe(0);
    });

    it('filters threads across All, Unread, Shared, and External chips with accurate counts', () => {
        const counts = ComputeInboxFilterCounts(TEST_INBOX_THREADS);
        expect(counts.all).toBe(4);
        expect(counts.unread).toBe(3);
        expect(counts.shared).toBe(3);
        expect(counts.external).toBe(2);
        expect(ComputeInboxUnreadCount(TEST_INBOX_THREADS)).toBe(3);

        expect(FilterInboxThreads(TEST_INBOX_THREADS, 'all')).toHaveLength(4);
        expect(FilterInboxThreads(TEST_INBOX_THREADS, 'unread').every((t) => t.IsUnread)).toBe(true);
        expect(FilterInboxThreads(TEST_INBOX_THREADS, 'shared').every((t) => t.IsShared)).toBe(true);
        expect(FilterInboxThreads(TEST_INBOX_THREADS, 'external').every((t) => t.IsExternal)).toBe(true);

        const state = CreateInitialInboxState({ Threads: TEST_INBOX_THREADS });
        expect(SetInboxFilter(state, 'external').ActiveFilter).toBe('external');
    });

    it('supports 1-tap Archive & Snooze with a 10-second Undo window and clean expiry commit', () => {
        expect(INBOX_UNDO_WINDOW_MS).toBe(10_000);
        const start = CreateInitialInboxState({ Threads: TEST_INBOX_THREADS });
        const t0 = 1_700_000_000_000;

        // Archive second thread -> removed from list & undo armed for 10s
        const archived = ApplyInboxTriageAction(start, 'notif-ops-2', 'archive', t0);
        expect(archived.Threads.map((t) => t.ThreadKey)).not.toContain('notif-ops-2');
        expect(archived.ArchivedThreadKeys).toEqual(['notif-ops-2']);
        expect(archived.PendingUndo?.Kind).toBe('archive');
        expect(GetUndoRemainingSeconds(archived.PendingUndo, t0 + 3_500)).toBe(7);

        // Undo within 10s restores thread at exact original index
        const restored = UndoInboxAction(archived, t0 + 4_000);
        expect(restored.Threads[1]?.ThreadKey).toBe('notif-ops-2');
        expect(restored.ArchivedThreadKeys).toEqual([]);
        expect(restored.PendingUndo).toBeNull();

        // Snooze + expired undo (>10s) does NOT restore thread
        const snoozed = ApplyInboxTriageAction(restored, 'notif-member-4', 'snooze', t0);
        expect(snoozed.SnoozedThreadKeys).toEqual(['notif-member-4']);
        expect(GetUndoRemainingSeconds(snoozed.PendingUndo, t0 + 10_001)).toBe(0);
        const expiredUndo = UndoInboxAction(snoozed, t0 + 10_001);
        expect(expiredUndo.Threads.map((t) => t.ThreadKey)).not.toContain('notif-member-4');
        expect(expiredUndo.PendingUndo).toBeNull();

        // Explicit commit clears banner
        const committed = CommitPendingInboxUndo(snoozed);
        expect(committed.PendingUndo).toBeNull();
    });

    it('synchronizes unread count across shared MobileInboxStore, persists after 10s undo expiry, and rolls back on save failure', async () => {
        vi.useFakeTimers();
        const store = MobileInboxStore.Instance;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });
        expect(store.GetUnreadCount()).toBe(3);

        const commitSpy = vi.fn(async () => undefined);
        store.SetCommitHandler(commitSpy);

        // Archive unread thread -> shared unread count drops immediately to 2
        store.ApplyTriage('notif-sponsor-1', 'archive');
        expect(store.GetUnreadCount()).toBe(2);
        expect(commitSpy).not.toHaveBeenCalled();

        // Advance past 10s undo window -> commit handler persists archive!
        await vi.advanceTimersByTimeAsync(INBOX_UNDO_WINDOW_MS + 50);
        expect(commitSpy).toHaveBeenCalledWith('notif-sponsor-1', 'archive');
        expect(store.GetSnapshot().State.PendingUndo).toBeNull();
        expect(store.GetUnreadCount()).toBe(2);

        // Failure on persistence rolls thread back cleanly with error feedback
        store.SetCommitHandler(async () => {
            throw new Error('Save rejected by server');
        });
        store.ApplyTriage('notif-ops-2', 'snooze');
        expect(store.GetUnreadCount()).toBe(1);
        const ok = await store.CommitPendingNow();
        expect(ok).toBe(false);
        expect(store.GetUnreadCount()).toBe(2);
        expect(store.GetSnapshot().State.Threads.some((t) => t.ThreadKey === 'notif-ops-2')).toBe(true);
        expect(store.GetSnapshot().State.LastError).toBe('Save rejected by server');
    });

    it('commits instead of discarding when UndoPending is called after ExpiresAtMs before an overdue timer fires (Cycle 3 F-1)', async () => {
        vi.useFakeTimers();
        const store = MobileInboxStore.Instance;
        const t0 = 1_700_000_000_000;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });

        const commitSpy = vi.fn(async () => undefined);
        store.SetCommitHandler(commitSpy);

        // 1. Timely Undo within the 10s window restores the thread and cancels the commit timer
        store.ApplyTriage('notif-sponsor-1', 'archive', t0);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).not.toContain('notif-sponsor-1');
        store.UndoPending(t0 + INBOX_UNDO_WINDOW_MS);
        expect(store.GetSnapshot().State.Threads[0]?.ThreadKey).toBe('notif-sponsor-1');
        expect(store.GetSnapshot().State.PendingUndo).toBeNull();
        await vi.advanceTimersByTimeAsync(INBOX_UNDO_WINDOW_MS + 100);
        expect(commitSpy).not.toHaveBeenCalled();

        // 2. Late Undo tap (nowMs > ExpiresAtMs) arriving before an overdue setTimeout callback
        // MUST commit the expired Archive/Snooze immediately rather than dropping it unsaved.
        store.ApplyTriage('notif-ops-2', 'snooze', t0);
        expect(store.GetSnapshot().State.PendingUndo?.ExpiresAtMs).toBe(t0 + INBOX_UNDO_WINDOW_MS);
        expect(commitSpy).not.toHaveBeenCalled();

        // Simulate busy JS thread: clock passed ExpiresAtMs while commit timer has not fired yet
        store.UndoPending(t0 + INBOX_UNDO_WINDOW_MS + 1);
        const flushedOk = await store.FlushPendingCommit();
        expect(flushedOk).toBe(true);
        expect(commitSpy).toHaveBeenCalledTimes(1);
        expect(commitSpy).toHaveBeenCalledWith('notif-ops-2', 'snooze');
        expect(store.GetSnapshot().State.PendingUndo).toBeNull();
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).not.toContain('notif-ops-2');

        // Advancing timers past the original timeout must NOT double-commit
        await vi.advanceTimersByTimeAsync(INBOX_UNDO_WINDOW_MS + 100);
        expect(commitSpy).toHaveBeenCalledTimes(1);

        // 3. If that late-Undo commit fails on the server, the thread rolls back cleanly with LastError
        store.SetCommitHandler(async () => {
            throw new Error('Late commit rejected');
        });
        store.ApplyTriage('notif-member-4', 'archive', t0);
        store.UndoPending(t0 + INBOX_UNDO_WINDOW_MS + 250);
        const failedFlushOk = await store.FlushPendingCommit();
        expect(failedFlushOk).toBe(false);
        expect(store.GetSnapshot().State.Threads.some((t) => t.ThreadKey === 'notif-member-4')).toBe(true);
        expect(store.GetSnapshot().State.LastError).toBe('Late commit rejected');
    });

    it('persists Archive/Snooze triage state in MJ: User Settings without rewriting ResourceConfiguration (Cycle 4 F-1)', async () => {
        const predictiveKey =
            '{"Entity":"MJ: ML Models","RecordID":"11111111-1111-4111-8111-111111111111","Kind":"drift-exceeded","Day":"2026-12-25"}';
        const notifId = 'A1B2C3D4-E5F6-4789-ABCD-EF1234567890';
        const fakeNotification = {
            ID: notifId,
            ResourceConfiguration: predictiveKey,
            Unread: true,
            ReadAt: null as Date | null,
            LatestResult: { CompleteMessage: 'Notification permission denied' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        let savedSettingValue = '';
        const fakeSetting = {
            UserID: '',
            Setting: '',
            Value: '',
            LatestResult: { CompleteMessage: 'Settings permission denied' },
            NewRecord: vi.fn(),
            Save: vi.fn(async () => {
                savedSettingValue = fakeSetting.Value;
                return true;
            }),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-77' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    return {
                        Success: true,
                        Results: savedSettingValue ? [fakeSetting] : [],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    return fakeSetting;
                }
                return fakeNotification;
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        await CommitInboxTriageActionToMJ(notifId, 'archive', fakeProvider);
        expect(fakeNotification.Load).toHaveBeenCalledWith(notifId);
        expect(fakeNotification.Save).toHaveBeenCalledOnce();
        expect(fakeNotification.Unread).toBe(false);
        expect(fakeNotification.ReadAt).toBeInstanceOf(Date);
        // Critical F-1 invariant: ResourceConfiguration is NEVER modified (exact-match dedupe stays intact!)
        expect(fakeNotification.ResourceConfiguration).toBe(predictiveKey);

        // Triage state lives in MJ: User Settings under mobile.inbox.triageState keyed by normalized UUID
        expect(fakeSetting.NewRecord).toHaveBeenCalledOnce();
        expect(fakeSetting.UserID).toBe('user-77');
        expect(fakeSetting.Setting).toBe(MOBILE_INBOX_TRIAGE_SETTING_KEY);
        expect(fakeSetting.Save).toHaveBeenCalledOnce();
        const triageMap = ParseInboxTriageMap(savedSettingValue);
        expect(triageMap[notifId.toLowerCase()]?.State).toBe('archived');
        expect(typeof triageMap[notifId.toLowerCase()]?.ArchivedAt).toBe('string');

        // MapFeedNotificationToInboxThread maps unified server Inbox.ListFeed items cleanly
        expect(
            MapFeedNotificationToInboxThread({
                Kind: 'notification',
                ID: notifId,
                SortTimestamp: new Date().toISOString(),
                IsUnread: false,
                NeedsAction: false,
                Bucket: 'fyi',
                Priority: 'Normal',
                Title: 'Automatic publish withheld',
                Snippet: 'Drift threshold exceeded',
                SourceAppName: 'Predictive Studio',
                IconClass: 'fa-solid fa-bell',
                AccentColor: null,
                CardDriverClass: null,
                ActionCompletedAt: null,
                Notification: {
                    ID: notifId,
                    UserID: 'user-77',
                    Title: 'Automatic publish withheld',
                    Message: 'Drift threshold exceeded',
                    Unread: false,
                    ReadAt: null,
                    CreatedAt: new Date().toISOString(),
                    UpdatedAt: null,
                    Priority: 'Normal',
                    EffectivePriority: 'Normal',
                    NeedsAction: false,
                    ActionCompletedAt: null,
                    NotificationTypeID: null,
                    NotificationTypeName: 'Alert',
                    NotificationTypeIcon: null,
                    NotificationTypeColor: null,
                    CardDriverClass: null,
                    ResourceTypeID: null,
                    ResourceTypeName: null,
                    ResourceRecordID: null,
                    ResourceConfiguration: fakeNotification.ResourceConfiguration,
                    SourceApplicationID: null,
                    SourceApplicationName: 'Predictive Studio',
                    SourceAgentID: null,
                    SourceAgentName: null,
                    SourceConversationDetailID: null,
                    SourceInboxMessageID: null,
                },
            }).ThreadKey,
        ).toBe(notifId);

        // Save() returning false on MJ: User Settings throws with LatestResult.CompleteMessage
        fakeSetting.Save.mockResolvedValueOnce(false);
        await expect(
            CommitInboxTriageActionToMJ(notifId, 'snooze', fakeProvider),
        ).rejects.toThrow('Settings permission denied');

        // Save() returning false on MJ: User Notifications (archive) throws before writing settings
        fakeNotification.Unread = true;
        fakeNotification.ReadAt = null;
        fakeNotification.Save.mockResolvedValueOnce(false);
        const settingSavesBefore = fakeSetting.Save.mock.calls.length;
        await expect(
            CommitInboxTriageActionToMJ(notifId, 'archive', fakeProvider),
        ).rejects.toThrow('Notification permission denied');
        expect(fakeSetting.Save.mock.calls.length).toBe(settingSavesBefore);
    });

    it('preserves Unread, ReadAt, and ResourceConfiguration on snooze so a snoozed unread thread returns as IsUnread: true after snoozedUntil (F-4, Cycle 4 F-1)', async () => {
        const t0 = Date.parse('2026-12-25T10:00:00.000Z');
        const originalConfig = '{"channel":"email","Entity":"MJ: ML Models","RecordID":"m-1","Kind":"drift","Day":"2026-12-25"}';
        const snoozeEntity = {
            ResourceConfiguration: originalConfig,
            Unread: true,
            ReadAt: null as Date | null,
            LatestResult: { CompleteMessage: '' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const fakeSetting = {
            UserID: '',
            Setting: '',
            Value: '',
            LatestResult: { CompleteMessage: '' },
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-88' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
            GetEntityObject: vi.fn(async (entityName: string) =>
                entityName === MJ_USER_SETTINGS_ENTITY_NAME ? fakeSetting : snoozeEntity,
            ),
        } as unknown as IMetadataProvider & IRunViewProvider;

        await CommitInboxTriageActionToMJ('notif-snooze-1', 'snooze', fakeProvider, undefined, t0);
        // Snooze must NOT modify or save MJ: User Notifications at all
        expect(snoozeEntity.Save).not.toHaveBeenCalled();
        expect(snoozeEntity.Unread).toBe(true);
        expect(snoozeEntity.ReadAt).toBeNull();
        expect(snoozeEntity.ResourceConfiguration).toBe(originalConfig);

        // Snooze entry is persisted to MJ: User Settings
        expect(fakeSetting.Save).toHaveBeenCalledOnce();
        const triageMap = ParseInboxTriageMap(fakeSetting.Value);
        expect(triageMap['notif-snooze-1']?.State).toBe('snoozed');
        const snoozedUntilMs = Date.parse(String(triageMap['notif-snooze-1']?.SnoozedUntil));
        expect(Number.isFinite(snoozedUntilMs)).toBe(true);

        const row: UserNotificationInboxRow = {
            ID: 'notif-snooze-1',
            Title: 'Follow up with sponsor',
            Message: 'Check revised booth contract',
            Unread: snoozeEntity.Unread,
            ReadAt: snoozeEntity.ReadAt,
            ResourceConfiguration: snoozeEntity.ResourceConfiguration,
        };

        const reloadProvider = {
            CurrentUser: { ID: 'user-88' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string }) =>
                params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Success: true, Results: [{ ID: 'set-1', Value: fakeSetting.Value }] }
                    : { Success: true, Results: [row] },
            ),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // Hidden while snooze window is active
        expect(
            await LoadInboxThreadByIdFromMJ('notif-snooze-1', reloadProvider, undefined, snoozedUntilMs - 1_000),
        ).toEqual({ Status: 'snoozed' });

        // Returns as unread once snoozedUntil passes
        const resurfaced = await LoadInboxThreadByIdFromMJ(
            'notif-snooze-1',
            reloadProvider,
            undefined,
            snoozedUntilMs + 1_000,
        );
        expect(resurfaced.Status).toBe('found');
        if (resurfaced.Status === 'found') {
            expect(resurfaced.Thread.ThreadKey).toBe('notif-snooze-1');
            expect(resurfaced.Thread.IsUnread).toBe(true);
        }

        // Expired snoozes are pruned cleanly
        expect(PruneExpiredInboxTriageEntries(triageMap, snoozedUntilMs + 1_000)).toEqual({});
    });

    it('serializes concurrent Archive/Snooze commits to MJ: User Settings so neither overwrites the other and supports UUID SQL exclusion + deep-link lookup (Cycle 4 F-1)', async () => {
        const t0 = Date.parse('2026-12-25T10:00:00.000Z');
        const idA = '11111111-1111-4111-8111-111111111111';
        const idB = '22222222-2222-4222-8222-222222222222';
        const expiredId = '33333333-3333-4333-8333-333333333333';

        let storedSettingJson = JSON.stringify({
            [expiredId]: { State: 'snoozed', SnoozedUntil: '2026-12-25T09:00:00.000Z' },
        });
        let releaseFirstSave!: () => void;
        let saveCount = 0;

        const makeSettingEntity = (initialValue: string) => ({
            ID: 'setting-row-1',
            UserID: 'user-55',
            Setting: MOBILE_INBOX_TRIAGE_SETTING_KEY,
            Value: initialValue,
            LatestResult: { CompleteMessage: '' },
            NewRecord: vi.fn(),
            Save: vi.fn(async function (this: { Value: string }) {
                saveCount += 1;
                if (saveCount === 1) {
                    await new Promise<void>((resolve) => {
                        releaseFirstSave = resolve;
                    });
                }
                storedSettingJson = this.Value;
                return true;
            }),
        });

        const makeNotifEntity = (id: string) => ({
            ID: id,
            ResourceConfiguration: `{"Entity":"MJ: ML Models","RecordID":"${id}","Kind":"withheld","Day":"2026-12-25"}`,
            Unread: true,
            ReadAt: null as Date | null,
            LatestResult: { CompleteMessage: '' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        });

        const notifEntities = new Map([
            [idA, makeNotifEntity(idA)],
            [idB, makeNotifEntity(idB)],
        ]);

        const capturedNotifFilters: string[] = [];
        const provider = {
            CurrentUser: { ID: 'user-55' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    return makeSettingEntity('');
                }
                // Return a delegating entity whose Load picks the right fixture
                const wrapper = {
                    ResourceConfiguration: '',
                    Unread: true,
                    ReadAt: null as Date | null,
                    LatestResult: { CompleteMessage: '' },
                    Load: vi.fn(async (id: string) => {
                        const target = notifEntities.get(id);
                        if (!target) return false;
                        wrapper.ResourceConfiguration = target.ResourceConfiguration;
                        wrapper.Unread = target.Unread;
                        wrapper.ReadAt = target.ReadAt;
                        return true;
                    }),
                    Save: vi.fn(async () => true),
                };
                return wrapper;
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    if (params.ResultType === 'entity_object') {
                        return { Success: true, Results: [makeSettingEntity(storedSettingJson)] };
                    }
                    return {
                        Success: true,
                        Results: [{ ID: 'setting-row-1', Value: storedSettingJson }],
                    };
                }
                if (params.ExtraFilter) {
                    capturedNotifFilters.push(params.ExtraFilter);
                }
                if (params.ExtraFilter?.includes(`ID='${idA}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: idA.toUpperCase(),
                                UserID: 'user-55',
                                Title: 'Archived Item',
                                Message: 'Done',
                                Unread: false,
                                ResourceConfiguration: notifEntities.get(idA)?.ResourceConfiguration,
                            },
                        ],
                    };
                }
                if (params.ExtraFilter?.includes(`ID='${idB}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: idB.toUpperCase(),
                                UserID: 'user-55',
                                Title: 'Snoozed Item',
                                Message: 'Later',
                                Unread: true,
                                ResourceConfiguration: notifEntities.get(idB)?.ResourceConfiguration,
                            },
                        ],
                    };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: idA.toUpperCase(),
                            UserID: 'user-55',
                            Title: 'Archived Item',
                            Message: 'Done',
                            Unread: false,
                            ResourceConfiguration: notifEntities.get(idA)?.ResourceConfiguration,
                        },
                        {
                            ID: idB.toUpperCase(),
                            UserID: 'user-55',
                            Title: 'Snoozed Item',
                            Message: 'Later',
                            Unread: true,
                            ResourceConfiguration: notifEntities.get(idB)?.ResourceConfiguration,
                        },
                        {
                            ID: expiredId.toUpperCase(),
                            UserID: 'user-55',
                            Title: 'Expired Snooze Item',
                            Message: 'Resurfaced',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"in-app"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // Fire both commits concurrently for the same user
        const commitA = CommitInboxTriageActionToMJ(idA, 'archive', provider, undefined, t0);
        const commitB = CommitInboxTriageActionToMJ(idB, 'snooze', provider, undefined, t0);
        for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
        }
        releaseFirstSave();
        await Promise.all([commitA, commitB]);

        // Both entries survive in MJ: User Settings and expired snooze was pruned!
        const finalMap = ParseInboxTriageMap(storedSettingJson);
        expect(finalMap[idA]?.State).toBe('archived');
        expect(finalMap[idB]?.State).toBe('snoozed');
        expect(finalMap[expiredId]).toBeUndefined();

        // LoadInboxThreadsFromMJ excludes both valid UUIDs in SQL NOT IN and returns only the resurfaced item
        const loaded = await LoadInboxThreadsFromMJ(provider, undefined, t0 + 1_000);
        expect(loaded.Available).toBe(true);
        expect(loaded.Threads.map((t) => t.ThreadKey)).toEqual([expiredId.toUpperCase()]);
        expect(capturedNotifFilters[0]).toContain('ID NOT IN (');
        expect(capturedNotifFilters[0]).toContain(idA);
        expect(capturedNotifFilters[0]).toContain(idB);

        // LoadInboxThreadByIdFromMJ reports archived / snoozed from MJ: User Settings with untouched ResourceConfiguration
        expect(await LoadInboxThreadByIdFromMJ(idA, provider, undefined, t0 + 1_000)).toEqual({
            Status: 'archived',
        });
        expect(await LoadInboxThreadByIdFromMJ(idB, provider, undefined, t0 + 1_000)).toEqual({
            Status: 'snoozed',
        });

        // BuildInboxExtraFilter emits ID NOT IN only for valid UUIDs (never non-UUID keys that would fail SQL cast)
        const filterWithMixed = BuildInboxExtraFilter('user-55', [idA, 'not-a-uuid', idB]);
        expect(filterWithMixed).toContain(`ID NOT IN ('${idA}','${idB}')`);
        expect(filterWithMixed).not.toContain('not-a-uuid');
    });

    it('refreshes a Loaded inbox on warm deep link for absent threadKey, loads by ID beyond 50 rows, and reports missing/archived items (F-2)', async () => {
        const store = MobileInboxStore.Instance;

        // Seed store as already Loaded (simulating warm app after initial sign-in)
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: [TEST_INBOX_THREADS[0]!] }),
        });
        expect(store.GetUnreadCount()).toBe(1);

        // Case 1: New notification arrived after sign-in -> warm deep link triggers Refresh()
        const newlyArrivedProvider = {
            CurrentUser: { ID: 'user-7' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: 'notif-new-warm',
                        UserID: 'user-7',
                        Title: 'Urgent Board Addendum',
                        Message: 'Please review before 4pm',
                        Unread: true,
                        ResourceConfiguration: '{"channel":"email"}',
                    },
                    {
                        ID: 'notif-sponsor-1',
                        UserID: 'user-7',
                        Title: 'Q3 Platinum Sponsor Renewal Package',
                        Message: 'Updated booth allocation',
                        Unread: true,
                        ResourceConfiguration: '{"channel":"email"}',
                    },
                ],
            })),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const warmResult = await store.EnsureThreadVisible('notif-new-warm', newlyArrivedProvider);
        expect(warmResult).toBe('found');
        expect(store.GetSnapshot().State.SelectedThreadKey).toBe('notif-new-warm');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toContain('notif-new-warm');
        expect(store.GetUnreadCount()).toBe(2);
        expect(store.GetSnapshot().MissingThreadNotice).toBeNull();

        // Case 2: Thread exists beyond the 50-row window -> Refresh misses it, LoadInboxThreadByIdFromMJ recovers it
        store.SetFilter('external'); // Active filter would hide non-external item
        const beyondWindowProvider = {
            CurrentUser: { ID: 'user-7' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes("ID='notif-old-75'")) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'notif-old-75',
                                UserID: 'user-7',
                                Title: 'Older Annual Filing',
                                Message: 'Row #75 beyond initial window',
                                Unread: true,
                                ResourceConfiguration: '{"channel":"in-app"}',
                            },
                        ],
                    };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'notif-sponsor-1',
                            UserID: 'user-7',
                            Title: 'Q3 Platinum Sponsor Renewal Package',
                            Message: 'Updated booth allocation',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"email"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const beyondResult = await store.EnsureThreadVisible('notif-old-75', beyondWindowProvider);
        expect(beyondResult).toBe('found');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toContain('notif-old-75');
        expect(store.GetSnapshot().State.ActiveFilter).toBe('all');
        expect(store.GetSnapshot().MissingThreadNotice).toBeNull();

        // Case 3: Thread was archived -> shows clear "no longer in your inbox" notice
        const archivedProvider = {
            CurrentUser: { ID: 'user-7' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes("ID='notif-archived-9'")) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'notif-archived-9',
                                UserID: 'user-7',
                                Title: 'Old Archived Thread',
                                Message: 'Done',
                                Unread: false,
                                ResourceConfiguration: '{"triageState":"archived"}',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const archivedResult = await store.EnsureThreadVisible('notif-archived-9', archivedProvider);
        expect(archivedResult).toBe('archived');
        expect(store.GetSnapshot().MissingThreadNotice?.Reason).toBe('archived');
        expect(store.GetSnapshot().MissingThreadNotice?.Message).toContain('no longer in your inbox');

        // Direct unit check on LoadInboxThreadByIdFromMJ for missing row
        const missingProvider = {
            CurrentUser: { ID: 'user-7' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as IMetadataProvider & IRunViewProvider;
        expect(await LoadInboxThreadByIdFromMJ('notif-deleted-1', missingProvider)).toEqual({
            Status: 'not_found',
        });
    });

    it('refreshes enabled Inbox and Approvals stores when app returns from background to foreground (F-2)', async () => {
        LoadMJInboxMobilePlugin();
        LoadMJApprovalsMobilePlugin();
        LoadReferenceEventsMobilePlugin();

        const inboxRefreshSpy = vi
            .spyOn(MobileInboxStore.Instance, 'Refresh')
            .mockResolvedValue(undefined);
        const approvalsRefreshSpy = vi
            .spyOn(MobileApprovalsStore.Instance, 'Refresh')
            .mockResolvedValue(undefined);

        try {
            const appStateListeners: Array<(status: AppStateStatus) => void> = [];
            vi.mocked(AppState.addEventListener).mockImplementationOnce(((_type: string, cb: (s: AppStateStatus) => void) => {
                appStateListeners.push(cb);
                return { remove: vi.fn() };
            }) as typeof AppState.addEventListener);

            const unsubscribe = SubscribeInboxBackgroundFlush({
                OnForeground: () => {
                    void RefreshEnabledCompanionStores(null);
                },
            });

            // Background -> Active triggers foreground refresh of both Inbox and Approvals
            appStateListeners[0]?.('background');
            expect(inboxRefreshSpy).not.toHaveBeenCalled();
            expect(approvalsRefreshSpy).not.toHaveBeenCalled();

            appStateListeners[0]?.('active');
            await Promise.resolve();
            expect(inboxRefreshSpy).toHaveBeenCalledTimes(1);
            expect(approvalsRefreshSpy).toHaveBeenCalledTimes(1);

            // When only BizAppsEvents is enabled, neither Inbox nor Approvals refreshes
            inboxRefreshSpy.mockClear();
            approvalsRefreshSpy.mockClear();
            await RefreshEnabledCompanionStores([BIZAPPS_EVENTS_MODULE_KEY]);
            expect(inboxRefreshSpy).not.toHaveBeenCalled();
            expect(approvalsRefreshSpy).not.toHaveBeenCalled();

            unsubscribe();
        } finally {
            inboxRefreshSpy.mockRestore();
            approvalsRefreshSpy.mockRestore();
        }
    });

    it('flushes pending 10s Undo archive/snooze on Refresh, sign-out FlushPendingCommit, and AppState background (F-5)', async () => {
        const store = MobileInboxStore.Instance;
        const callOrder: string[] = [];
        const commitSpy = vi.fn(async (key: string, kind: 'archive' | 'snooze' | 'delete') => {
            callOrder.push(`commit:${key}:${kind}`);
        });
        store.SetCommitHandler(commitSpy);
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });

        // 1. Pull-to-refresh inside the 10-second undo window commits BEFORE querying MJ
        store.ApplyTriage('notif-sponsor-1', 'archive');
        expect(store.GetSnapshot().State.PendingUndo?.Thread.ThreadKey).toBe('notif-sponsor-1');

        const mockProvider = {
            CurrentUser: { ID: 'user-1' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async () => {
                callOrder.push('reload');
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'notif-ops-2',
                            Title: '#ops-triage: Registration webhook latency',
                            Message: 'Still pending',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"slack"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        await store.Refresh(mockProvider);
        expect(callOrder).toEqual(['commit:notif-sponsor-1:archive', 'reload']);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual(['notif-ops-2']);
        expect(store.GetSnapshot().State.PendingUndo).toBeNull();

        // 2. Sign-out flush persists pending snooze while credentials are still valid before Reset()
        commitSpy.mockClear();
        store.ApplyTriage('notif-ops-2', 'snooze');
        await store.FlushPendingCommit();
        store.Reset();
        expect(commitSpy).toHaveBeenCalledWith('notif-ops-2', 'snooze');

        // 3. AppState background transition flushes pending archive immediately
        const appStateListeners: Array<(status: AppStateStatus) => void> = [];
        vi.mocked(AppState.addEventListener).mockImplementationOnce(((_type: string, cb: (s: AppStateStatus) => void) => {
            appStateListeners.push(cb);
            return { remove: vi.fn() };
        }) as typeof AppState.addEventListener);

        const bgCommitSpy = vi.fn(async () => undefined);
        store.SetCommitHandler(bgCommitSpy);
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });
        const unsubscribe = SubscribeInboxBackgroundFlush();
        store.ApplyTriage('notif-member-4', 'archive');
        appStateListeners[0]?.('background');
        await Promise.resolve();
        expect(bgCommitSpy).toHaveBeenCalledWith('notif-member-4', 'archive');
        unsubscribe();
    });

    it('FlushPendingCommit waits for both an earlier in-flight commit (A) and the current pending commit (B) (Cycle 4 F-3)', async () => {
        const store = MobileInboxStore.Instance;
        let resolveA!: () => void;
        let rejectA!: (err: Error) => void;
        const settled: string[] = [];

        store.SetCommitHandler(async (threadKey, kind) => {
            if (threadKey === 'notif-sponsor-1') {
                await new Promise<void>((resolve, reject) => {
                    resolveA = resolve;
                    rejectA = reject;
                });
            }
            settled.push(`${threadKey}:${kind}`);
        });
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });

        // 1. Archive A (arms pending undo for A), then Snooze B (starts in-flight commit for A, arms pending undo for B)
        store.ApplyTriage('notif-sponsor-1', 'archive');
        store.ApplyTriage('notif-ops-2', 'snooze');

        // 2. Call FlushPendingCommit while A's commit is still deferred and B is pending
        let flushDone = false;
        let flushResult: boolean | undefined;
        const flushPromise = store.FlushPendingCommit().then((ok) => {
            flushDone = true;
            flushResult = ok;
            return ok;
        });

        // B's commit resolves immediately, but FlushPendingCommit MUST still wait for A!
        for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
        }
        expect(settled).toEqual(['notif-ops-2:snooze']);
        expect(flushDone).toBe(false);

        // 3. Now resolve A -> FlushPendingCommit completes with true
        resolveA();
        await flushPromise;
        expect(flushDone).toBe(true);
        expect(flushResult).toBe(true);
        expect(settled).toEqual(['notif-ops-2:snooze', 'notif-sponsor-1:archive']);

        // 4. Repeat when earlier in-flight commit A fails while B succeeds: FlushPendingCommit waits for A,
        // rolls A back with its error message, and reports false.
        settled.length = 0;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });
        store.ApplyTriage('notif-sponsor-1', 'archive');
        store.ApplyTriage('notif-ops-2', 'snooze');

        let failureFlushDone = false;
        const failureFlushPromise = store.FlushPendingCommit().then((ok) => {
            failureFlushDone = true;
            return ok;
        });
        for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
        }
        expect(failureFlushDone).toBe(false);

        rejectA(new Error('Network timeout saving A'));
        const okAfterFail = await failureFlushPromise;
        expect(failureFlushDone).toBe(true);
        expect(okAfterFail).toBe(false);
        expect(store.GetSnapshot().State.Threads.some((t) => t.ThreadKey === 'notif-sponsor-1')).toBe(true);
        expect(store.GetSnapshot().State.LastError).toContain('Network timeout saving A');
    });

    it('excludes archived rows in SQL ExtraFilter and paginates past an entire page of archived/snoozed rows (F-6)', async () => {
        const nowMs = Date.parse('2026-12-25T10:00:00.000Z');
        const extraFilter = BuildInboxExtraFilter('user-42');
        expect(extraFilter).toContain("UserID='user-42'");
        expect(extraFilter).toContain('NOT LIKE');
        expect(extraFilter).toContain('"triageState":"archived"');

        // Simulate 50 archived/snoozed rows on page 1 (StartRow=0) and 3 older unread rows on page 2 (StartRow=50)
        const page1Rows: UserNotificationInboxRow[] = Array.from({ length: 50 }, (_, idx) => ({
            ID: `archived-${idx}`,
            UserID: 'user-42',
            Title: `Archived ${idx}`,
            Message: 'Already triaged',
            Unread: false,
            ResourceConfiguration: JSON.stringify(
                idx % 2 === 0
                    ? { triageState: 'archived' }
                    : { triageState: 'snoozed', snoozedUntil: '2026-12-25T15:00:00.000Z' },
            ),
        }));
        const page2Rows: UserNotificationInboxRow[] = [
            {
                ID: 'older-unread-1',
                UserID: 'user-42',
                Title: 'Older Unread Item 1',
                Message: 'Still needs triage',
                Unread: true,
                ResourceConfiguration: '{"channel":"email"}',
            },
            {
                ID: 'older-unread-2',
                UserID: 'user-42',
                Title: 'Older Unread Item 2',
                Message: 'Still needs triage',
                Unread: true,
                ResourceConfiguration: '{"channel":"slack"}',
            },
        ];

        const runViewCalls: Array<{ StartRow?: number; MaxRows?: number; ExtraFilter?: string }> = [];
        const paginatedProvider = {
            CurrentUser: { ID: 'user-42' },
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            RunView: vi.fn(async (params: { StartRow?: number; MaxRows?: number; ExtraFilter?: string }) => {
                runViewCalls.push(params);
                const start = params.StartRow ?? 0;
                return {
                    Success: true,
                    Results: start === 0 ? page1Rows : page2Rows,
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const loaded = await LoadInboxThreadsFromMJ(paginatedProvider, undefined, nowMs);
        expect(loaded.Available).toBe(true);
        expect(loaded.Error).toBeNull();
        expect(runViewCalls.map((c) => c.StartRow)).toEqual([0, 50]);
        expect(loaded.Threads.map((t) => t.ThreadKey)).toEqual(['older-unread-1', 'older-unread-2']);
        expect(ComputeInboxUnreadCount(loaded.Threads)).toBe(2);
    });

    it('returns an empty list without running an unscoped query when CurrentUser ID is missing (F-6)', async () => {
        const runViewSpy = vi.fn();
        const providerNoUser = {
            CurrentUser: null,
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' ? { Name: name } : undefined,
            ),
            RunView: runViewSpy,
        } as unknown as IMetadataProvider & IRunViewProvider;

        const loaded = await LoadInboxThreadsFromMJ(providerNoUser);
        expect(loaded).toEqual({ Available: true, Threads: [], Error: null });
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('enforces Zero-Agent-Coupling: 0px AI chrome when no optional agent extension is enabled', () => {
        const defaultState = CreateInitialInboxState();
        expect(defaultState.AiExtensionEnabled).toBe(false);
        expect(ShouldRenderInboxAiChrome(defaultState)).toBe(false);

        const optedIn = CreateInitialInboxState({ AiExtensionEnabled: true });
        expect(ShouldRenderInboxAiChrome(optedIn)).toBe(true);

        const screenSrc = readFileSync(resolve(__dirname, '../inbox/MobileInboxScreen.tsx'), 'utf8');
        expect(screenSrc).toContain('ShouldRenderInboxAiChrome(state)');
        expect(screenSrc).toContain('AiExtensionEnabled = false');
    });
});

describe('Mobile Home KPI pulse strip, 1-Tap Approvals persistence, Module Gating & Continue on Desktop (F-2, F-10, F-12)', () => {
    it('builds 2-4 compact KPI pulse cards and omits Inbox/Approvals when those modules are disabled', () => {
        const fullItems = BuildHomeKpiPulseItems({
            UnreadInboxCount: 12,
            PendingApprovalsCount: 2,
            ActiveConversationsCount: 1_240,
            AvailableAppsCount: 5,
            IncludeInbox: true,
            IncludeApprovals: true,
        });
        expect(fullItems.length).toBeGreaterThanOrEqual(2);
        expect(fullItems.length).toBeLessThanOrEqual(MAX_HOME_KPI_PULSE_CARDS);
        expect(fullItems.map((i) => i.ID)).toEqual(['kpi-inbox', 'kpi-approvals', 'kpi-chats', 'kpi-apps']);
        expect(fullItems[1]?.Route).toBe('/explorer/entity/MJ%3A%20AI%20Agent%20Requests');
        expect(FormatKpiMetricValue(1_240)).toContain('1');

        // When enabledModules=['BizAppsEvents'], Inbox & Approvals KPIs are omitted cleanly
        const eventsModeItems = BuildHomeKpiPulseItems({
            UnreadInboxCount: 0,
            PendingApprovalsCount: 0,
            ActiveConversationsCount: 4,
            AvailableAppsCount: 2,
            IncludeInbox: false,
            IncludeApprovals: false,
        });
        expect(eventsModeItems.map((i) => i.ID)).toEqual(['kpi-chats', 'kpi-apps']);
    });

    it('persists Approve/Reject decisions via BaseEntity.Save() on MJ: AI Agent Requests, checks boolean result, and refuses when no data source exists', async () => {
        expect(CountPendingApprovals(TEST_PENDING_APPROVALS)).toBe(2);

        const approved = ApplyOptimisticApprovalDecision(TEST_PENDING_APPROVALS, 'req-av-001', 'approved');
        expect(CountPendingApprovals(approved)).toBe(1);
        expect(approved[0]?.Status).toBe('approved');
        const rolledBack = RollbackApprovalDecision(approved, 'req-av-001', 'Network error');
        expect(CountPendingApprovals(rolledBack)).toBe(2);
        expect(rolledBack[0]?.Status).toBe('pending');

        // Refuses to mark Approved when no data source / persistence handler is available
        const store = MobileApprovalsStore.Instance;
        store.SetSnapshotForTesting({
            Available: false,
            Loaded: true,
            Items: TEST_PENDING_APPROVALS,
        });
        const refused = await store.SubmitDecision('req-av-001', 'approved');
        expect(refused).toBe(false);
        expect(store.GetPendingCount()).toBe(2);
        expect(store.GetSnapshot().Items[0]?.Status).toBe('pending');
        expect(store.GetSnapshot().Items[0]?.FeedbackMessage).toContain('no connected approval data source');

        // Real BaseEntity.Save() check on MJ: AI Agent Requests
        const fakeEntity = {
            Status: 'Requested' as string,
            RequestType: 'Approval' as string | null,
            RequestForUserID: 'user-99' as string | null,
            ResponseSchema: null as string | null,
            ExpiresAt: null as Date | string | null,
            Response: null as string | null,
            RespondedAt: null as Date | null,
            ResponseSource: null as string | null,
            ResponseByUserID: null as string | null,
            LatestResult: { CompleteMessage: 'Validation failed on request' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-99', Type: 'User' },
            EntityByName: vi.fn((name: string) =>
                name === MJ_APPROVALS_ENTITY_NAME ? { Name: name } : undefined,
            ),
            GetEntityObject: vi.fn(async () => fakeEntity),
        } as unknown as IMetadataProvider;

        await SubmitApprovalDecisionToMJ('req-av-001', 'approved', fakeProvider);
        expect(fakeEntity.Status).toBe('Approved');
        expect(fakeEntity.ResponseByUserID).toBe('user-99');
        expect(fakeEntity.Save).toHaveBeenCalledOnce();

        // Save() returning false throws with CompleteMessage and rolls back store state
        fakeEntity.Status = 'Requested';
        fakeEntity.Save.mockResolvedValueOnce(false);
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Items: TEST_PENDING_APPROVALS,
        });
        const failed = await store.SubmitDecision('req-av-001', 'rejected', (id, d) =>
            SubmitApprovalDecisionToMJ(id, d, fakeProvider),
        );
        expect(failed).toBe(false);
        expect(store.GetPendingCount()).toBe(2);
        expect(store.GetSnapshot().Items[0]?.Status).toBe('pending');
        expect(store.GetSnapshot().Items[0]?.FeedbackMessage).toBe('Validation failed on request');

        // Row mapper maps MJ: AI Agent Requests cleanly
        const mapped = MapAgentRequestToApprovalItem({
            ID: 'req-1',
            Agent: 'Finance Agent',
            Request: 'Approve Vendor Invoice\nTotal $2,400 due Friday',
            Status: 'Requested',
            RequestType: 'Approval',
            Priority: 80,
        });
        expect(mapped.Title).toBe('Approve Vendor Invoice');
        expect(mapped.AmountLabel).toBe('Critical');
        expect(mapped.EntityName).toBe('MJ: AI Agent Requests');
        expect(mapped.SupportsOneTap).toBe(true);
    });

    it('preserves an approved/rejected item when an overlapping deferred Refresh() resolves with stale Requested status (Cycle 2 F-4)', async () => {
        const store = MobileApprovalsStore.Instance;
        store.Reset();

        const user = { ID: 'user-1', Type: 'User' } as UserInfo;
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            Items: [
                {
                    ID: 'req-race-1',
                    Title: 'Approve Summit Catering Deposit',
                    Requester: 'Finance Agent',
                    Summary: '$1,500 catering hold',
                    RequestType: 'Approval',
                    SupportsOneTap: true,
                    EntityName: MJ_APPROVALS_ENTITY_NAME,
                    Status: 'pending',
                },
            ],
        });

        let resolveDeferredRunView!: (value: { Success: boolean; Results: unknown[] }) => void;
        const staleRefreshProvider = {
            CurrentUser: user,
            EntityByName: vi.fn((name: string) =>
                name === MJ_APPROVALS_ENTITY_NAME ? { Name: name } : undefined,
            ),
            RunView: vi.fn(
                () =>
                    new Promise<{ Success: boolean; Results: unknown[] }>((resolve) => {
                        resolveDeferredRunView = resolve;
                    }),
            ),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // 1. Foreground refresh starts (reads DB before the user's decision commits)
        const refreshPromise = store.Refresh(staleRefreshProvider, user);

        // 2. Before Refresh() resolves, user taps Approve and it succeeds
        const decided = await store.SubmitDecision('req-race-1', 'approved', async () => undefined);
        expect(decided).toBe(true);
        expect(store.GetSnapshot().Items[0]?.Status).toBe('approved');
        expect(store.GetPendingCount()).toBe(0);

        // 3. Now the stale Refresh() resolves with req-race-1 still 'Requested' plus a new item req-race-2
        resolveDeferredRunView({
            Success: true,
            Results: [
                {
                    ID: 'req-race-1',
                    Agent: 'Finance Agent',
                    Request: 'Approve Summit Catering Deposit',
                    Status: 'Requested',
                    RequestType: 'Approval',
                    RequestForUserID: 'user-1',
                    ExpiresAt: null,
                    ResponseSchema: null,
                },
                {
                    ID: 'req-race-2',
                    Agent: 'Ops Agent',
                    Request: 'Approve Venue Badge Printer',
                    Status: 'Requested',
                    RequestType: 'Approval',
                    RequestForUserID: 'user-1',
                    ExpiresAt: null,
                    ResponseSchema: null,
                },
            ],
        });
        await refreshPromise;

        // req-race-1 MUST stay 'approved' (never reverted to 'pending' with live buttons!) while req-race-2 loads
        const snap = store.GetSnapshot();
        expect(snap.Loading).toBe(false);
        expect(snap.Items.find((i) => i.ID === 'req-race-1')?.Status).toBe('approved');
        expect(snap.Items.find((i) => i.ID === 'req-race-1')?.FeedbackMessage).toBe('Approved');
        expect(snap.Items.find((i) => i.ID === 'req-race-2')?.Status).toBe('pending');
        expect(store.GetPendingCount()).toBe(1);

        // 4. Subsequent refresh after DB commit stops returning req-race-1 -> prunes cleanly
        const cleanProvider = {
            CurrentUser: user,
            EntityByName: vi.fn((name: string) =>
                name === MJ_APPROVALS_ENTITY_NAME ? { Name: name } : undefined,
            ),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: 'req-race-2',
                        Agent: 'Ops Agent',
                        Request: 'Approve Venue Badge Printer',
                        Status: 'Requested',
                        RequestType: 'Approval',
                        RequestForUserID: 'user-1',
                        ExpiresAt: null,
                        ResponseSchema: null,
                    },
                ],
            })),
        } as unknown as IMetadataProvider & IRunViewProvider;

        await store.Refresh(cleanProvider, user);
        expect(store.GetSnapshot().Items.map((i) => i.ID)).toEqual(['req-race-2']);
        expect(store.GetPendingCount()).toBe(1);
    });

    it('excludes Information, expired, and unauthorized unassigned rows, routes Choice/Custom/ResponseSchema to detail, and re-validates on SubmitApprovalDecisionToMJ (F-1)', async () => {
        const nowMs = Date.parse('2026-12-25T10:00:00.000Z');
        const regularUser = { ID: 'user-1', Type: 'User' } as UserInfo;
        const ownerUser = { ID: 'owner-1', Type: 'Owner' } as UserInfo;

        // ExtraFilter matches Chief of Staff scope + expiration + ownership
        const userFilter = BuildPendingApprovalsExtraFilter('user-1', false, nowMs);
        expect(userFilter).toContain("Status='Requested'");
        expect(userFilter).toContain("RequestForUserID='user-1'");
        expect(userFilter).not.toContain('RequestForUserID IS NULL');
        expect(userFilter).toContain("(RequestType IS NULL OR RequestType <> 'Information')");
        expect(userFilter).toContain('ExpiresAt IS NULL OR ExpiresAt >');

        const ownerFilter = BuildPendingApprovalsExtraFilter('owner-1', true, nowMs);
        expect(ownerFilter).toContain("(RequestForUserID='owner-1' OR RequestForUserID IS NULL)");

        // Pure helper assertions
        expect(IsAgentRequestExpired('2026-12-25T09:59:59.000Z', nowMs)).toBe(true);
        expect(IsAgentRequestExpired('2026-12-25T10:05:00.000Z', nowMs)).toBe(false);
        expect(CanUserDecideAgentRequest(null, regularUser)).toBe(false);
        expect(CanUserDecideAgentRequest(null, ownerUser)).toBe(true);
        expect(CanUserDecideAgentRequest('user-2', regularUser)).toBe(false);
        expect(CanUserDecideAgentRequest('USER-1', regularUser)).toBe(true);
        expect(HasStructuredResponseSchema('{"questions":[{"id":"q1"}]}')).toBe(true);
        expect(HasStructuredResponseSchema('not-json')).toBe(true);
        expect(HasStructuredResponseSchema('')).toBe(false);

        expect(SupportsOneTapApprovalDecision({ RequestType: 'Approval', ResponseSchema: null })).toBe(true);
        expect(SupportsOneTapApprovalDecision({ RequestType: 'Information', ResponseSchema: null })).toBe(false);
        expect(SupportsOneTapApprovalDecision({ RequestType: 'Choice', ResponseSchema: null })).toBe(false);
        expect(SupportsOneTapApprovalDecision({ RequestType: 'Custom', ResponseSchema: null })).toBe(false);
        expect(
            SupportsOneTapApprovalDecision({
                RequestType: 'Approval',
                ResponseSchema: '{"questions":[{"id":"reason","label":"Reason"}]}',
            }),
        ).toBe(false);

        // LoadPendingApprovalsFromMJ filters Information, expired, and unassigned rows and flags Choice/Custom/ResponseSchema as detail-only
        const serverRows = [
            {
                ID: 'req-info',
                Agent: 'Sage',
                Request: 'Which quarter should I use?',
                Status: 'Requested' as const,
                RequestType: 'Information',
                RequestForUserID: 'user-1',
                ExpiresAt: null,
                ResponseSchema: null,
            },
            {
                ID: 'req-expired',
                Agent: 'Ops Agent',
                Request: 'Approve expired deploy',
                Status: 'Requested' as const,
                RequestType: 'Approval',
                RequestForUserID: 'user-1',
                ExpiresAt: '2026-12-25T08:00:00.000Z',
                ResponseSchema: null,
            },
            {
                ID: 'req-unassigned',
                Agent: 'Ops Agent',
                Request: 'Unassigned system approval',
                Status: 'Requested' as const,
                RequestType: 'Approval',
                RequestForUserID: null,
                ExpiresAt: null,
                ResponseSchema: null,
            },
            {
                ID: 'req-choice',
                Agent: 'Research Agent',
                Request: 'Pick target region',
                Status: 'Requested' as const,
                RequestType: 'Choice',
                RequestForUserID: 'user-1',
                ExpiresAt: '2026-12-26T00:00:00.000Z',
                ResponseSchema: '{"questions":[{"id":"region","type":{"type":"radio","options":[]}}]}',
            },
            {
                ID: 'req-schema-approval',
                Agent: 'Finance Agent',
                Request: 'Approve with cost center code',
                Status: 'Requested' as const,
                RequestType: 'Approval',
                RequestForUserID: 'user-1',
                ExpiresAt: null,
                ResponseSchema: '{"questions":[{"id":"costCenter","required":true}]}',
            },
            {
                ID: 'req-bare-approval',
                Agent: 'Finance Agent',
                Request: 'Approve $500 travel stipend',
                Status: 'Requested' as const,
                RequestType: 'Approval',
                RequestForUserID: 'user-1',
                ExpiresAt: '2026-12-26T00:00:00.000Z',
                ResponseSchema: null,
            },
        ];

        let capturedFields: string[] | undefined;
        let capturedFilter: string | undefined;
        const mockProvider = {
            CurrentUser: regularUser,
            EntityByName: vi.fn((name: string) =>
                name === MJ_APPROVALS_ENTITY_NAME ? { Name: name } : undefined,
            ),
            RunView: vi.fn(async (params: { Fields?: string[]; ExtraFilter?: string }) => {
                capturedFields = params.Fields;
                capturedFilter = params.ExtraFilter;
                return { Success: true, Results: serverRows };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const loaded = await LoadPendingApprovalsFromMJ(mockProvider, regularUser, nowMs);
        expect(loaded.Available).toBe(true);
        expect(capturedFields).toEqual(
            expect.arrayContaining(['RequestType', 'RequestForUserID', 'ResponseSchema', 'ExpiresAt']),
        );
        expect(capturedFilter).toContain("RequestType <> 'Information'");

        // Information, expired, and unassigned rows MUST be excluded for regularUser
        expect(loaded.Items.map((i) => ({ ID: i.ID, SupportsOneTap: i.SupportsOneTap }))).toEqual([
            { ID: 'req-choice', SupportsOneTap: false },
            { ID: 'req-schema-approval', SupportsOneTap: false },
            { ID: 'req-bare-approval', SupportsOneTap: true },
        ]);

        // Unassigned row IS eligible when checked for an Owner user
        expect(IsEligiblePendingApprovalRow(serverRows[2]!, ownerUser, nowMs)).toBe(true);
        expect(IsEligiblePendingApprovalRow(serverRows[0]!, ownerUser, nowMs)).toBe(false);

        // SubmitApprovalDecisionToMJ re-checks Status, ExpiresAt, ownership, RequestType, and ResponseSchema after Load
        const makeEntityProvider = (overrides: Record<string, unknown>, user: UserInfo = regularUser) => {
            const entity = {
                Status: 'Requested',
                RequestType: 'Approval',
                RequestForUserID: 'user-1',
                ResponseSchema: null,
                ExpiresAt: null,
                Response: null,
                RespondedAt: null,
                ResponseSource: null,
                ResponseByUserID: null,
                LatestResult: { CompleteMessage: '' },
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
                ...overrides,
            };
            const provider = {
                CurrentUser: user,
                EntityByName: vi.fn(() => ({ Name: MJ_APPROVALS_ENTITY_NAME })),
                GetEntityObject: vi.fn(async () => entity),
            } as unknown as IMetadataProvider;
            return { entity, provider };
        };

        // Information request refused without calling Save()
        const infoCase = makeEntityProvider({ RequestType: 'Information' });
        await expect(
            SubmitApprovalDecisionToMJ('req-info', 'approved', infoCase.provider, regularUser, nowMs),
        ).rejects.toThrow(/Information requests/i);
        expect(infoCase.entity.Save).not.toHaveBeenCalled();

        // Choice request refused without calling Save()
        const choiceCase = makeEntityProvider({ RequestType: 'Choice' });
        await expect(
            SubmitApprovalDecisionToMJ('req-choice', 'approved', choiceCase.provider, regularUser, nowMs),
        ).rejects.toThrow(/structured input/i);
        expect(choiceCase.entity.Save).not.toHaveBeenCalled();

        // Expired request refused without calling Save()
        const expiredCase = makeEntityProvider({ ExpiresAt: '2026-12-25T09:00:00.000Z' });
        await expect(
            SubmitApprovalDecisionToMJ('req-exp', 'approved', expiredCase.provider, regularUser, nowMs),
        ).rejects.toThrow(/expired/i);
        expect(expiredCase.entity.Save).not.toHaveBeenCalled();

        // Already-responded request refused without calling Save()
        const resolvedCase = makeEntityProvider({ Status: 'Approved' });
        await expect(
            SubmitApprovalDecisionToMJ('req-done', 'rejected', resolvedCase.provider, regularUser, nowMs),
        ).rejects.toThrow(/already approved/i);
        expect(resolvedCase.entity.Save).not.toHaveBeenCalled();

        // Unassigned request refused for non-Owner without calling Save()
        const unassignedCase = makeEntityProvider({ RequestForUserID: null });
        await expect(
            SubmitApprovalDecisionToMJ('req-unassigned', 'approved', unassignedCase.provider, regularUser, nowMs),
        ).rejects.toThrow(/not authorized/i);
        expect(unassignedCase.entity.Save).not.toHaveBeenCalled();
    });

    it('resolves Continue on Desktop Explorer URLs safely and never leaks Brand A Explorer after Tier 1 switch to Workspace B (F-12)', () => {
        // Default stamped server matches -> uses stamped BrandExplorerUrl
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'https://explorer.acme-assoc.org/',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveServerUrl: 'https://api.acme-assoc.org/graphql',
                HasSwitchedServer: false,
                DeepLinkPath: '/app/DataExplorer',
            }),
        ).toBe('https://explorer.acme-assoc.org/app/DataExplorer');

        // Tier 1 switched to Workspace B with NO WorkspaceExplorerUrl -> returns null (hides banner!)
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'https://explorer.acme-assoc.org/',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveServerUrl: 'https://api.workspace-b.org/graphql',
                HasSwitchedServer: true,
            }),
        ).toBeNull();

        // Even if HasSwitchedServer wasn't passed, mismatched server URL blocks stamped ExplorerUrl
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'https://explorer.acme-assoc.org/',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveServerUrl: 'https://api.workspace-b.org/graphql',
            }),
        ).toBeNull();

        // Tier 1 switched to Workspace B WITH WorkspaceExplorerUrl -> opens Workspace B Explorer
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'https://explorer.acme-assoc.org/',
                WorkspaceExplorerUrl: 'https://explorer.workspace-b.org/',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveServerUrl: 'https://api.workspace-b.org/graphql',
                HasSwitchedServer: true,
            }),
        ).toBe('https://explorer.workspace-b.org');

        // Never falls back blindly to MJAPI root URL when no Explorer URL exists
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: '',
                ActiveServerUrl: 'https://api.acme-assoc.org/graphql',
            }),
        ).toBeNull();

        // Rejects unsafe schemes
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'javascript:alert(1)',
                WorkspaceExplorerUrl: 'http://untrusted.remote.example',
            }),
        ).toBeNull();
    });

    it('surfaces triage-settings RunView failures instead of re-showing archived/snoozed items (F-1)', async () => {
        const provider = {
            CurrentUser: { ID: '11111111-1111-4111-8111-111111111111' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    return {
                        Success: false,
                        Results: [],
                        ErrorMessage: 'User Settings transient read error',
                    };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: '22222222-2222-4222-8222-222222222222',
                            UserID: '11111111-1111-4111-8111-111111111111',
                            Title: 'Previously archived item',
                            Message: 'Should not reappear on settings read failure',
                            Unread: false,
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const listResult = await LoadInboxThreadsFromMJ(provider);
        expect(listResult.Available).toBe(false);
        expect(listResult.Threads).toEqual([]);
        expect(listResult.Error).toContain('User Settings transient read error');

        const byIdResult = await LoadInboxThreadByIdFromMJ(
            '22222222-2222-4222-8222-222222222222',
            provider,
        );
        expect(byIdResult).toEqual({
            Status: 'unavailable',
            Error: 'User Settings transient read error',
        });
    });

    it('keeps a just-archived thread X excluded when Refresh overlaps Archive(X) followed by Archive(Y) (F-2)', async () => {
        const store = MobileInboxStore.Instance;
        let releaseRefresh!: () => void;
        let releaseCommitX!: () => void;

        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({ Threads: TEST_INBOX_THREADS }),
        });

        store.SetCommitHandler(async (threadKey) => {
            if (threadKey === 'notif-sponsor-1') {
                await new Promise<void>((resolve) => {
                    releaseCommitX = resolve;
                });
            }
        });

        const staleRefreshProvider = {
            CurrentUser: { ID: '11111111-1111-4111-8111-111111111111' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' ? { Name: name } : undefined,
            ),
            RunView: vi.fn(async () => {
                await new Promise<void>((resolve) => {
                    releaseRefresh = resolve;
                });
                return {
                    Success: true,
                    Results: TEST_INBOX_THREADS.map((t) => ({
                        ID: t.ThreadKey,
                        UserID: '11111111-1111-4111-8111-111111111111',
                        Title: t.Subject,
                        Message: t.Preview,
                        Unread: t.IsUnread,
                    })),
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // 1. Start a Refresh (blocks waiting for server rows)
        const refreshPromise = store.Refresh(staleRefreshProvider);
        await Promise.resolve();
        await Promise.resolve();

        // 2. While Refresh is loading, user archives X then archives Y -> X enters in-flight commit, Y is PendingUndo
        store.ApplyTriage('notif-sponsor-1', 'archive');
        store.ApplyTriage('notif-ops-2', 'archive');

        // 3. Even if X's commit settles BEFORE the stale Refresh finishes, X must STAY excluded!
        releaseCommitX();
        await Promise.resolve();
        await Promise.resolve();

        releaseRefresh();
        await refreshPromise;

        const visibleKeys = store.GetSnapshot().State.Threads.map((t) => t.ThreadKey);
        expect(visibleKeys).not.toContain('notif-sponsor-1');
        expect(visibleKeys).not.toContain('notif-ops-2');
        expect(visibleKeys).toEqual(['notif-board-3', 'notif-member-4']);
    });

    it('keeps archived items hidden after 90-day pruning and past 500 archived items across commit-then-load and deep-link lookups (Cycle 2 F-1)', async () => {
        const userId = '11111111-1111-4111-8111-111111111111';
        const oldId = '00000000-0000-4000-8000-000000000001';
        const newId = '00000000-0000-4000-8000-000000000002';
        const oldUnreadId = '00000000-0000-4000-8000-000000000003';
        const tJan2 = Date.parse('2026-01-02T12:00:00.000Z');
        const tApr21 = Date.parse('2026-04-21T12:00:00.000Z'); // 109 days later (> 90-day cutoff)

        // 1. BuildInboxExtraFilter excludes read rows older than 90 days while keeping unread rows
        const sqlFilter = BuildInboxExtraFilter(userId, [newId], tApr21);
        expect(sqlFilter).toContain("(Unread = 1 OR __mj_CreatedAt >= '2026-01-21T12:00:00.000Z')");
        expect(sqlFilter).toContain(`ID NOT IN ('${newId}')`);

        // 2. End-to-end commit-then-load: archive OLD on 2026-01-02, then archive NEW on 2026-04-21
        interface StoredNotification {
            ID: string;
            UserID: string;
            Title: string;
            Message: string;
            Unread: boolean;
            ReadAt: Date | null;
            ResourceConfiguration: string | null;
            __mj_CreatedAt: string;
        }
        const notifications = new Map<string, StoredNotification>([
            [
                oldId,
                {
                    ID: oldId,
                    UserID: userId,
                    Title: 'Old January alert',
                    Message: 'Archived in January',
                    Unread: true,
                    ReadAt: null,
                    ResourceConfiguration: null,
                    __mj_CreatedAt: '2026-01-02T10:00:00.000Z',
                },
            ],
            [
                newId,
                {
                    ID: newId,
                    UserID: userId,
                    Title: 'Fresh April alert',
                    Message: 'Archived in April',
                    Unread: true,
                    ReadAt: null,
                    ResourceConfiguration: null,
                    __mj_CreatedAt: '2026-04-21T10:00:00.000Z',
                },
            ],
            [
                oldUnreadId,
                {
                    ID: oldUnreadId,
                    UserID: userId,
                    Title: 'Old still-unread alert',
                    Message: 'Never triaged or read',
                    Unread: true,
                    ReadAt: null,
                    ResourceConfiguration: null,
                    __mj_CreatedAt: '2026-01-02T09:00:00.000Z',
                },
            ],
        ]);
        let storedSettingValue = '';

        const makeProvider = () => {
            const makeSettingEntity = (initialValue: string) => ({
                ID: 'setting-f1',
                UserID: userId,
                Setting: MOBILE_INBOX_TRIAGE_SETTING_KEY,
                Value: initialValue,
                LatestResult: { CompleteMessage: '' },
                NewRecord: vi.fn(),
                Save: vi.fn(async function (this: { Value: string }) {
                    storedSettingValue = this.Value;
                    return true;
                }),
            });

            return {
                CurrentUser: { ID: userId },
                EntityByName: vi.fn((name: string) =>
                    name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                        ? { Name: name }
                        : undefined,
                ),
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                        return makeSettingEntity('');
                    }
                    let loadedKey = '';
                    const wrapper = {
                        ID: '',
                        Unread: true,
                        ReadAt: null as Date | null,
                        ResourceConfiguration: null as string | null,
                        __mj_CreatedAt: '' as string,
                        LatestResult: { CompleteMessage: '' },
                        Load: vi.fn(async (id: string) => {
                            const row = notifications.get(id.toLowerCase());
                            if (!row) return false;
                            loadedKey = row.ID;
                            wrapper.ID = row.ID;
                            wrapper.Unread = row.Unread;
                            wrapper.ReadAt = row.ReadAt;
                            wrapper.ResourceConfiguration = row.ResourceConfiguration;
                            wrapper.__mj_CreatedAt = row.__mj_CreatedAt;
                            return true;
                        }),
                        Save: vi.fn(async () => {
                            const row = notifications.get(loadedKey);
                            if (!row) return false;
                            row.Unread = wrapper.Unread;
                            row.ReadAt = wrapper.ReadAt;
                            return true;
                        }),
                    };
                    return wrapper;
                }),
                RunView: vi.fn(
                    async (params: {
                        EntityName: string;
                        ExtraFilter?: string;
                        ResultType?: string;
                        StartRow?: number;
                        MaxRows?: number;
                    }) => {
                        if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                            if (!storedSettingValue) return { Success: true, Results: [] };
                            if (params.ResultType === 'entity_object') {
                                return { Success: true, Results: [makeSettingEntity(storedSettingValue)] };
                            }
                            return {
                                Success: true,
                                Results: [{ ID: 'setting-f1', Value: storedSettingValue }],
                            };
                        }
                        const idMatch = params.ExtraFilter?.match(/(?:^|\s)ID='([^']+)'/);
                        if (idMatch?.[1]) {
                            const row = notifications.get(idMatch[1].toLowerCase());
                            return { Success: true, Results: row ? [{ ...row }] : [] };
                        }
                        // Return ALL rows without SQL filtering to prove client-side triage logic
                        // also stays consistent even if a provider omits SQL cutoff evaluation.
                        const allRows = Array.from(notifications.values());
                        const start = params.StartRow ?? 0;
                        const max = params.MaxRows ?? allRows.length;
                        return {
                            Success: true,
                            Results: allRows.slice(start, start + max).map((r) => ({ ...r })),
                        };
                    },
                ),
            } as unknown as IMetadataProvider & IRunViewProvider;
        };

        const provider = makeProvider();
        await CommitInboxTriageActionToMJ(oldId, 'archive', provider, undefined, tJan2);
        await CommitInboxTriageActionToMJ(newId, 'archive', provider, undefined, tApr21);

        // OLD's explicit entry was pruned after 90 days, keeping settings compact...
        const afterPruneMap = ParseInboxTriageMap(storedSettingValue);
        expect(afterPruneMap[oldId]).toBeUndefined();
        expect(afterPruneMap[newId]?.State).toBe('archived');

        // ...yet OLD MUST stay hidden in LoadInboxThreadsFromMJ AND report 'archived' on deep link,
        // while oldUnreadId (still Unread: true) remains visible!
        const loadedAfter90d = await LoadInboxThreadsFromMJ(provider, undefined, tApr21);
        expect(loadedAfter90d.Available).toBe(true);
        expect(loadedAfter90d.Threads.map((t) => t.ThreadKey)).toEqual([oldUnreadId]);
        expect(await LoadInboxThreadByIdFromMJ(oldId, provider, undefined, tApr21)).toEqual({
            Status: 'archived',
        });
        expect(await LoadInboxThreadByIdFromMJ(oldUnreadId, provider, undefined, tApr21)).toMatchObject({
            Status: 'found',
            Thread: { ThreadKey: oldUnreadId, IsUnread: true },
        });

        // 3. End-to-end > 500 recent archived items: oldest archived item stays hidden after a 502nd triage write!
        const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
        const oldestRecentId = '10000000-0000-4000-8000-000000000000';
        const triggerWriteId = '10000000-0000-4000-8000-000000000505';
        const activeRecentId = '10000000-0000-4000-8000-000000000506';

        notifications.clear();
        const seededMap: InboxTriageMap = {};
        for (let i = 0; i < 505; i += 1) {
            const id = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            const ts = new Date(nowMs - (505 - i) * 60_000);
            seededMap[id] = { State: 'archived', ArchivedAt: ts.toISOString() };
            notifications.set(id, {
                ID: id,
                UserID: userId,
                Title: `Archived #${i}`,
                Message: 'Recent archived item',
                Unread: false,
                ReadAt: ts,
                ResourceConfiguration: null,
                __mj_CreatedAt: ts.toISOString(),
            });
        }
        notifications.set(triggerWriteId, {
            ID: triggerWriteId,
            UserID: userId,
            Title: '506th item to archive',
            Message: 'Triggers settings prune + write',
            Unread: true,
            ReadAt: null,
            ResourceConfiguration: null,
            __mj_CreatedAt: new Date(nowMs).toISOString(),
        });
        notifications.set(activeRecentId, {
            ID: activeRecentId,
            UserID: userId,
            Title: 'Still active recent item',
            Message: 'Untriaged',
            Unread: true,
            ReadAt: null,
            ResourceConfiguration: null,
            __mj_CreatedAt: new Date(nowMs).toISOString(),
        });
        storedSettingValue = JSON.stringify(seededMap);

        // Verify PruneExpiredInboxTriageEntries keeps all 505 recent entries (no 500 count eviction)
        expect(Object.keys(PruneExpiredInboxTriageEntries(seededMap, nowMs))).toHaveLength(505);

        // Commit one more archive write -> triggers PruneExpiredInboxTriageEntries and persists
        await CommitInboxTriageActionToMJ(triggerWriteId, 'archive', provider, undefined, nowMs);
        const persistedAfter506 = ParseInboxTriageMap(storedSettingValue);
        expect(persistedAfter506[oldestRecentId]?.State).toBe('archived');
        expect(persistedAfter506[triggerWriteId]?.State).toBe('archived');

        // LoadInboxThreadsFromMJ & LoadInboxThreadByIdFromMJ both keep the oldest of >500 archived items hidden!
        const loadedAfter506 = await LoadInboxThreadsFromMJ(provider, undefined, nowMs);
        expect(loadedAfter506.Available).toBe(true);
        expect(loadedAfter506.Threads.map((t) => t.ThreadKey)).toEqual([activeRecentId]);
        expect(await LoadInboxThreadByIdFromMJ(oldestRecentId, provider, undefined, nowMs)).toEqual({
            Status: 'archived',
        });
    });

    it('preserves a warm deep-linked inbox thread outside the newest 50 when a foreground Refresh interleaves and completes later (Cycle 2 F-2)', async () => {
        const store = MobileInboxStore.Instance;
        const userId = '11111111-1111-4111-8111-111111111111';
        const deepLinkId = '44444444-4444-4444-8444-444444444444';
        const recentId = '55555555-5555-4555-8555-555555555555';

        // Warm store already loaded with the newest window (missing deepLinkId)
        store.SetSnapshotForTesting({
            Available: true,
            Loaded: true,
            State: CreateInitialInboxState({
                Threads: [
                    {
                        ThreadKey: recentId,
                        Subject: 'Newest Inbox Thread',
                        Preview: 'Inside top 50',
                        SenderName: 'Workspace',
                        Channel: 'in-app',
                        ReceivedLabel: '1m',
                        IsUnread: true,
                        IsShared: false,
                        IsExternal: false,
                        LinkedEntities: [],
                    },
                ],
            }),
        });

        let listCallCount = 0;
        let releaseEnsureRefresh!: () => void;
        let releaseForegroundRefresh!: () => void;

        const interleavedProvider = {
            CurrentUser: { ID: userId },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' ? { Name: name } : undefined,
            ),
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes(`ID='${deepLinkId}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: deepLinkId,
                                UserID: userId,
                                Title: 'Warm Deep-Linked Thread (#75)',
                                Message: 'Outside the newest 50 rows',
                                Unread: true,
                                ResourceConfiguration: '{"channel":"email"}',
                            },
                        ],
                    };
                }
                listCallCount += 1;
                const callNum = listCallCount;
                await new Promise<void>((resolve) => {
                    if (callNum === 1) {
                        releaseEnsureRefresh = resolve;
                    } else {
                        releaseForegroundRefresh = resolve;
                    }
                });
                return {
                    Success: true,
                    Results: [
                        {
                            ID: recentId,
                            UserID: userId,
                            Title: 'Newest Inbox Thread',
                            Message: 'Inside top 50',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"in-app"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // 1. Opening inbox/:threadKey from background starts EnsureThreadVisible (triggers Refresh #1)
        const ensurePromise = store.EnsureThreadVisible(deepLinkId, interleavedProvider);
        await Promise.resolve();
        await Promise.resolve();

        // 2. AppState OnForeground starts Refresh #2, superseding Refresh #1
        const foregroundRefreshPromise = store.Refresh(interleavedProvider);
        await Promise.resolve();
        await Promise.resolve();

        // 3. Refresh #1 resolves early (superseded); EnsureThreadVisible loads deepLinkId by ID and adds it to Threads
        releaseEnsureRefresh();
        const ensureResult = await ensurePromise;
        expect(ensureResult).toBe('found');
        expect(store.GetSnapshot().State.SelectedThreadKey).toBe(deepLinkId);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toContain(deepLinkId);

        // 4. Foreground Refresh #2 finishes later with only the newest 50 (no deepLinkId):
        //    deepLinkId MUST remain visible in State.Threads!
        releaseForegroundRefresh();
        await foregroundRefreshPromise;

        const snapAfterForeground = store.GetSnapshot();
        expect(snapAfterForeground.State.SelectedThreadKey).toBe(deepLinkId);
        expect(snapAfterForeground.State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);

        // 5. If the user subsequently triages deepLinkId, a later Refresh must NOT re-add it
        store.SetCommitHandler(async () => undefined);
        store.ApplyTriage(deepLinkId, 'archive');
        const postTriageProvider = {
            CurrentUser: { ID: userId },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' ? { Name: name } : undefined,
            ),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: recentId,
                        UserID: userId,
                        Title: 'Newest Inbox Thread',
                        Message: 'Inside top 50',
                        Unread: true,
                        ResourceConfiguration: '{"channel":"in-app"}',
                    },
                ],
            })),
        } as unknown as IMetadataProvider & IRunViewProvider;

        await store.Refresh(postTriageProvider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
    });

    it('re-validates deep-linked thread on Refresh: updates fresh row, drops on remote archive/snooze/delete, keeps cached on unavailable, and restores across archive-then-undo (Cycle 3 F-2)', async () => {
        const store = MobileInboxStore.Instance;
        const userId = '11111111-1111-4111-8111-111111111111';
        const deepLinkId = '66666666-6666-4666-8666-666666666666';
        const recentId = '77777777-7777-4777-8777-777777777777';

        let deepLinkServerState: 'unread' | 'read' | 'archived' | 'snoozed' | 'deleted' | 'unavailable' =
            'unread';
        let byIdCalls = 0;

        const provider = {
            CurrentUser: { ID: userId },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    if (deepLinkServerState === 'archived') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'setting-remote',
                                    Value: JSON.stringify({
                                        [deepLinkId]: {
                                            State: 'archived',
                                            ArchivedAt: new Date().toISOString(),
                                        },
                                    }),
                                },
                            ],
                        };
                    }
                    if (deepLinkServerState === 'snoozed') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'setting-remote',
                                    Value: JSON.stringify({
                                        [deepLinkId]: {
                                            State: 'snoozed',
                                            SnoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
                                        },
                                    }),
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }

                if (params.ExtraFilter?.includes(`ID='${deepLinkId}'`)) {
                    byIdCalls += 1;
                    if (deepLinkServerState === 'unavailable') {
                        return { Success: false, ErrorMessage: 'Temporary network blip', Results: [] };
                    }
                    if (deepLinkServerState === 'deleted') {
                        return { Success: true, Results: [] };
                    }
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: deepLinkId,
                                UserID: userId,
                                Title:
                                    deepLinkServerState === 'read'
                                        ? 'Deep Link (Marked Read Remotely)'
                                        : 'Deep Link (#80)',
                                Message: 'Outside top 50',
                                Unread: deepLinkServerState === 'unread',
                                ResourceConfiguration: '{"channel":"email"}',
                            },
                        ],
                    };
                }

                // Newest 50 list never includes deepLinkId
                return {
                    Success: true,
                    Results: [
                        {
                            ID: recentId,
                            UserID: userId,
                            Title: 'Newest Thread',
                            Message: 'Inside top 50',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"in-app"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        // 1. Open deep-linked thread outside top 50
        expect(await store.EnsureThreadVisible(deepLinkId, provider)).toBe('found');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);
        expect(store.GetUnreadCount()).toBe(2);

        // 2. Archive then Undo within 10s window -> deepLinkedThread MUST be restored so next Refresh keeps it!
        const t0 = 1_700_000_000_000;
        store.ApplyTriage(deepLinkId, 'archive', t0);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
        store.UndoPending(t0 + 2_000);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);
        expect(store.GetSnapshot().State.SelectedThreadKey).toBe(deepLinkId);

        await store.Refresh(provider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);

        // 3. Remote update (marked read on another device) -> Refresh replaces stale cached row with fresh row
        deepLinkServerState = 'read';
        await store.Refresh(provider);
        const updatedRow = store.GetSnapshot().State.Threads.find((t) => t.ThreadKey === deepLinkId);
        expect(updatedRow?.IsUnread).toBe(false);
        expect(updatedRow?.Subject).toBe('Deep Link (Marked Read Remotely)');
        expect(store.GetUnreadCount()).toBe(1);

        // 4. Transient 'unavailable' on by-ID check -> preserves cached copy
        deepLinkServerState = 'unavailable';
        await store.Refresh(provider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);

        // 5. Remote archive on another device -> Refresh drops deepLinkId and stops inflating counts
        deepLinkServerState = 'archived';
        await store.Refresh(provider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
        expect(store.GetUnreadCount()).toBe(1);

        // Subsequent refresh does NOT re-query the dropped deep link
        const callsAfterDrop = byIdCalls;
        await store.Refresh(provider);
        expect(byIdCalls).toBe(callsAfterDrop);

        // 6. Remote deletion -> re-open as unread, then delete on server and Refresh
        deepLinkServerState = 'unread';
        expect(await store.EnsureThreadVisible(deepLinkId, provider)).toBe('found');
        expect(store.GetUnreadCount()).toBe(2);

        deepLinkServerState = 'deleted';
        await store.Refresh(provider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
        expect(store.GetUnreadCount()).toBe(1);

        // 7. Remote snooze -> re-open as unread, then snooze on server and Refresh
        deepLinkServerState = 'unread';
        expect(await store.EnsureThreadVisible(deepLinkId, provider)).toBe('found');
        expect(store.GetUnreadCount()).toBe(2);

        deepLinkServerState = 'snoozed';
        await store.Refresh(provider);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
        expect(store.GetUnreadCount()).toBe(1);
    });

    it('resolves a cold-start deep link when a foreground Refresh supersedes its initial load (Cycle 3 F-4)', async () => {
        const store = MobileInboxStore.Instance;
        const userId = '11111111-1111-4111-8111-111111111111';
        const deepLinkId = '88888888-8888-4888-8888-888888888888';
        const archivedDeepLinkId = '99999999-9999-4999-8999-999999999999';
        const recentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

        // Cold-start case A: thread outside newest 50
        store.Reset();
        expect(store.GetSnapshot().Loaded).toBe(false);
        expect(store.GetSnapshot().Available).toBe(false);

        let listCallCount = 0;
        let releaseEnsureRefresh!: () => void;
        let releaseForegroundRefresh!: () => void;
        let signalEnsureStarted!: () => void;
        let signalForegroundStarted!: () => void;
        let ensureStarted = new Promise<void>((r) => {
            signalEnsureStarted = r;
        });
        let foregroundStarted = new Promise<void>((r) => {
            signalForegroundStarted = r;
        });

        const resetGates = () => {
            listCallCount = 0;
            ensureStarted = new Promise<void>((r) => {
                signalEnsureStarted = r;
            });
            foregroundStarted = new Promise<void>((r) => {
                signalForegroundStarted = r;
            });
        };

        const coldProvider = {
            CurrentUser: { ID: userId },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'setting-cold',
                                Value: JSON.stringify({
                                    [archivedDeepLinkId]: {
                                        State: 'archived',
                                        ArchivedAt: new Date().toISOString(),
                                    },
                                }),
                            },
                        ],
                    };
                }
                if (params.ExtraFilter?.includes(`ID='${deepLinkId}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: deepLinkId,
                                UserID: userId,
                                Title: 'Cold Deep-Linked Thread (#90)',
                                Message: 'Outside top 50 on cold start',
                                Unread: true,
                                ResourceConfiguration: '{"channel":"email"}',
                            },
                        ],
                    };
                }
                if (params.ExtraFilter?.includes(`ID='${archivedDeepLinkId}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: archivedDeepLinkId,
                                UserID: userId,
                                Title: 'Cold Archived Thread',
                                Message: 'Archived earlier',
                                Unread: false,
                                ResourceConfiguration: null,
                            },
                        ],
                    };
                }
                listCallCount += 1;
                const callNum = listCallCount;
                await new Promise<void>((resolve) => {
                    if (callNum === 1) {
                        releaseEnsureRefresh = resolve;
                        signalEnsureStarted();
                    } else {
                        releaseForegroundRefresh = resolve;
                        signalForegroundStarted();
                    }
                });
                return {
                    Success: true,
                    Results: [
                        {
                            ID: recentId,
                            UserID: userId,
                            Title: 'Newest Cold Thread',
                            Message: 'Inside top 50',
                            Unread: true,
                            ResourceConfiguration: '{"channel":"in-app"}',
                        },
                    ],
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        const ensurePromise = store.EnsureThreadVisible(deepLinkId, coldProvider);
        await ensureStarted;

        // Face ID / AppState inactive -> active triggers Refresh #2 superseding Refresh #1
        const foregroundRefreshPromise = store.Refresh(coldProvider);
        await foregroundStarted;

        // Superseded Refresh #1 resolves early while snapshot is still Loaded: false, Available: false
        releaseEnsureRefresh();
        const ensureResult = await ensurePromise;
        expect(ensureResult).toBe('found');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toContain(deepLinkId);

        // Superseding foreground Refresh #2 resolves later -> deepLinkId MUST remain visible
        releaseForegroundRefresh();
        await foregroundRefreshPromise;
        expect(store.GetSnapshot().Loaded).toBe(true);
        expect(store.GetSnapshot().Available).toBe(true);
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            deepLinkId,
            recentId,
        ]);

        // Cold-start case B: archived thread must NOT be silently dropped when superseded
        store.Reset();
        resetGates();
        const ensureArchivedPromise = store.EnsureThreadVisible(archivedDeepLinkId, coldProvider);
        await ensureStarted;

        const foregroundRefresh2Promise = store.Refresh(coldProvider);
        await foregroundStarted;

        releaseEnsureRefresh();
        const archivedResult = await ensureArchivedPromise;
        expect(archivedResult).toBe('archived');
        expect(store.GetSnapshot().MissingThreadNotice?.Reason).toBe('archived');

        releaseForegroundRefresh();
        await foregroundRefresh2Promise;
        expect(store.GetSnapshot().MissingThreadNotice?.Reason).toBe('archived');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([recentId]);
    });

    it('uses Inbox.ListFeed and Inbox.GetNotification via RouteOperation while honoring mobile archive/snooze triage (Opus H4)', async () => {
        const nowMs = Date.parse('2026-12-30T12:00:00.000Z');
        const activeId = '11111111-1111-4111-8111-111111111111';
        const archivedId = '22222222-2222-4222-8222-222222222222';
        const snoozedId = '33333333-3333-4333-8333-333333333333';

        const triageJson = JSON.stringify({
            [archivedId]: { State: 'archived', ArchivedAt: '2026-12-29T12:00:00.000Z' },
            [snoozedId]: { State: 'snoozed', SnoozedUntil: '2026-12-31T12:00:00.000Z' },
        });

        const makeFeedItem = (id: string, title: string) => ({
            Kind: 'notification',
            ID: id,
            SortTimestamp: '2026-12-30T11:00:00.000Z',
            IsUnread: true,
            NeedsAction: true,
            Bucket: 'needsYou',
            Priority: 'High',
            Title: title,
            Snippet: 'Snippet',
            SourceAppName: 'Finance',
            IconClass: 'fa-solid fa-bell',
            AccentColor: null,
            CardDriverClass: null,
            ActionCompletedAt: null,
            Notification: {
                ID: id,
                UserID: 'user-ro-1',
                Title: title,
                Message: 'Review item',
                Unread: true,
                ReadAt: null,
                CreatedAt: '2026-12-30T11:00:00.000Z',
                UpdatedAt: null,
                Priority: 'High',
                EffectivePriority: 'High',
                NeedsAction: true,
                ActionCompletedAt: null,
                NotificationTypeID: null,
                NotificationTypeName: 'Approval',
                NotificationTypeIcon: null,
                NotificationTypeColor: null,
                CardDriverClass: null,
                ResourceTypeID: null,
                ResourceTypeName: null,
                ResourceRecordID: null,
                ResourceConfiguration: null,
                SourceApplicationID: null,
                SourceApplicationName: 'Finance',
                SourceAgentID: null,
                SourceAgentName: null,
                SourceConversationDetailID: null,
                SourceInboxMessageID: null,
            },
        });

        const routeOperation = vi.fn(async (opKey: string, input: Record<string, unknown>) => {
            if (opKey === 'Inbox.ListFeed') {
                return {
                    Success: true,
                    Output: {
                        ItemsJSON: JSON.stringify([
                            makeFeedItem(activeId, 'Active item'),
                            makeFeedItem(archivedId, 'Archived item'),
                            makeFeedItem(snoozedId, 'Snoozed item'),
                        ]),
                        TotalCount: 3,
                        HasMore: false,
                        ViewCountsJSON: '{}',
                    },
                };
            }
            if (opKey === 'Inbox.GetNotification') {
                const requestedId = String(input['NotificationID'] ?? '');
                if (requestedId === activeId) {
                    return {
                        Success: true,
                        Output: { Found: true, ItemJSON: JSON.stringify(makeFeedItem(activeId, 'Active item')) },
                    };
                }
                if (requestedId === archivedId) {
                    return {
                        Success: true,
                        Output: { Found: true, ItemJSON: JSON.stringify(makeFeedItem(archivedId, 'Archived item')) },
                    };
                }
                return { Success: true, Output: { Found: false, Reason: 'not_found_or_forbidden' } };
            }
            return { Success: false, ErrorMessage: 'Unexpected op' };
        });

        const roProvider = {
            CurrentUser: { ID: 'user-ro-1' },
            EntityByName: vi.fn((name: string) =>
                name === 'MJ: User Notifications' || name === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Name: name }
                    : undefined,
            ),
            RunView: vi.fn(async (params: { EntityName: string }) =>
                params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME
                    ? { Success: true, Results: [{ ID: 'set-ro-1', Value: triageJson }] }
                    : { Success: true, Results: [] },
            ),
            RouteOperation: routeOperation,
        } as unknown as IMetadataProvider & IRunViewProvider;

        const listRes = await LoadInboxThreadsFromMJ(roProvider, undefined, nowMs);
        expect(listRes.Available).toBe(true);
        expect(listRes.Threads.map((t) => t.ThreadKey)).toEqual([activeId]);
        expect(routeOperation).toHaveBeenCalledWith('Inbox.ListFeed', expect.any(Object), expect.any(Object));

        const archivedLookup = await LoadInboxThreadByIdFromMJ(archivedId, roProvider, undefined, nowMs);
        expect(archivedLookup).toEqual({ Status: 'archived' });

        const activeLookup = await LoadInboxThreadByIdFromMJ(activeId, roProvider, undefined, nowMs);
        expect(activeLookup.Status).toBe('found');
        if (activeLookup.Status === 'found') {
            expect(activeLookup.Thread.ThreadKey).toBe(activeId);
        }
    });
});
