import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    ApplyOptimisticApprovalDecision,
    CountPendingApprovals,
    MJ_APPROVALS_ENTITY_NAME,
    MapAgentRequestToApprovalItem,
    RollbackApprovalDecision,
    type MobileApprovalItem,
} from '@/components/home/approvals-state';
import { MobileApprovalsStore } from '@/components/home/approvals-store';
import { ResolveDesktopExplorerUrl } from '@/components/home/desktop-handoff';
import {
    BuildHomeKpiPulseItems,
    FormatKpiMetricValue,
    MAX_HOME_KPI_PULSE_CARDS,
} from '@/components/home/kpi-pulse-model';
import { SubmitApprovalDecisionToMJ } from '@/data/services/approvals';
import {
    CommitInboxTriageActionToMJ,
    MapUserNotificationToInboxThread,
} from '@/data/services/inbox';
import { MobileInboxStore } from '@/inbox/inbox-store';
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

    it('persists Archive/Snooze via BaseEntity.Save() on MJ: User Notifications and filters archived/snoozed rows on reload', async () => {
        const fakeEntity = {
            ResourceConfiguration: '{"channel":"email","Entity":"MJ: Tasks"}',
            Unread: true,
            ReadAt: null as Date | null,
            LatestResult: { CompleteMessage: 'Permission denied' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const fakeProvider = {
            EntityByName: vi.fn((name: string) => (name === 'MJ: User Notifications' ? { Name: name } : undefined)),
            GetEntityObject: vi.fn(async () => fakeEntity),
        } as unknown as IMetadataProvider;

        await CommitInboxTriageActionToMJ('notif-1', 'archive', fakeProvider);
        expect(fakeEntity.Load).toHaveBeenCalledWith('notif-1');
        expect(fakeEntity.Save).toHaveBeenCalledOnce();
        expect(fakeEntity.Unread).toBe(false);
        const savedCfg = JSON.parse(fakeEntity.ResourceConfiguration) as Record<string, unknown>;
        expect(savedCfg['triageState']).toBe('archived');

        // Archived row is excluded when mapping rows on reload
        expect(
            MapUserNotificationToInboxThread({
                ID: 'notif-1',
                Title: 'Done',
                Message: 'Done',
                Unread: false,
                ResourceConfiguration: fakeEntity.ResourceConfiguration,
            }),
        ).toBeNull();

        // Save() returning false throws with LatestResult.CompleteMessage
        fakeEntity.Save.mockResolvedValueOnce(false);
        await expect(
            CommitInboxTriageActionToMJ('notif-1', 'snooze', fakeProvider),
        ).rejects.toThrow('Permission denied');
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
            Response: null as string | null,
            RespondedAt: null as Date | null,
            ResponseSource: null as string | null,
            ResponseByUserID: null as string | null,
            LatestResult: { CompleteMessage: 'Validation failed on request' },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const fakeProvider = {
            CurrentUser: { ID: 'user-99' },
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
            Priority: 80,
        });
        expect(mapped.Title).toBe('Approve Vendor Invoice');
        expect(mapped.AmountLabel).toBe('Critical');
        expect(mapped.EntityName).toBe('MJ: AI Agent Requests');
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
});
