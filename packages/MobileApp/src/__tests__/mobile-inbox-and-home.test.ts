import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    ApplyOptimisticApprovalDecision,
    CountPendingApprovals,
    DEFAULT_PENDING_APPROVALS,
    RollbackApprovalDecision,
} from '@/components/home/approvals-state';
import { ResolveDesktopExplorerUrl } from '@/components/home/desktop-handoff';
import {
    BuildHomeKpiPulseItems,
    FormatKpiMetricValue,
    MAX_HOME_KPI_PULSE_CARDS,
} from '@/components/home/kpi-pulse-model';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxFilterCounts,
    ComputeInboxUnreadCount,
    CreateInitialInboxState,
    DEFAULT_COMPANION_INBOX_THREADS,
    FilterInboxThreads,
    GetUndoRemainingSeconds,
    INBOX_UNDO_WINDOW_MS,
    SetInboxFilter,
    ShouldRenderInboxAiChrome,
    UndoInboxAction,
} from '@/inbox/inbox-triage-state';

describe('Mobile Unified Inbox triage state, 10s Undo & Zero-Agent-Coupling', () => {
    it('filters threads across All, Unread, Shared, and External chips with accurate counts', () => {
        const counts = ComputeInboxFilterCounts(DEFAULT_COMPANION_INBOX_THREADS);
        expect(counts.all).toBe(4);
        expect(counts.unread).toBe(3);
        expect(counts.shared).toBe(3);
        expect(counts.external).toBe(2);
        expect(ComputeInboxUnreadCount(DEFAULT_COMPANION_INBOX_THREADS)).toBe(3);

        expect(FilterInboxThreads(DEFAULT_COMPANION_INBOX_THREADS, 'all')).toHaveLength(4);
        expect(FilterInboxThreads(DEFAULT_COMPANION_INBOX_THREADS, 'unread').every((t) => t.IsUnread)).toBe(true);
        expect(FilterInboxThreads(DEFAULT_COMPANION_INBOX_THREADS, 'shared').every((t) => t.IsShared)).toBe(true);
        expect(FilterInboxThreads(DEFAULT_COMPANION_INBOX_THREADS, 'external').every((t) => t.IsExternal)).toBe(true);

        const state = CreateInitialInboxState();
        expect(SetInboxFilter(state, 'external').ActiveFilter).toBe('external');
    });

    it('supports 1-tap Archive & Snooze with a 10-second Undo window and clean expiry commit', () => {
        expect(INBOX_UNDO_WINDOW_MS).toBe(10_000);
        const start = CreateInitialInboxState();
        const t0 = 1_700_000_000_000;

        // Archive second thread -> removed from list & undo armed for 10s
        const archived = ApplyInboxTriageAction(start, 'thr-ops-escalation', 'archive', t0);
        expect(archived.Threads.map((t) => t.ThreadKey)).not.toContain('thr-ops-escalation');
        expect(archived.ArchivedThreadKeys).toEqual(['thr-ops-escalation']);
        expect(archived.PendingUndo?.Kind).toBe('archive');
        expect(GetUndoRemainingSeconds(archived.PendingUndo, t0 + 3_500)).toBe(7);

        // Undo within 10s restores thread at exact original index
        const restored = UndoInboxAction(archived, t0 + 4_000);
        expect(restored.Threads[1]?.ThreadKey).toBe('thr-ops-escalation');
        expect(restored.ArchivedThreadKeys).toEqual([]);
        expect(restored.PendingUndo).toBeNull();

        // Snooze + expired undo (>10s) does NOT restore thread
        const snoozed = ApplyInboxTriageAction(restored, 'thr-member-inquiry', 'snooze', t0);
        expect(snoozed.SnoozedThreadKeys).toEqual(['thr-member-inquiry']);
        expect(GetUndoRemainingSeconds(snoozed.PendingUndo, t0 + 10_001)).toBe(0);
        const expiredUndo = UndoInboxAction(snoozed, t0 + 10_001);
        expect(expiredUndo.Threads.map((t) => t.ThreadKey)).not.toContain('thr-member-inquiry');
        expect(expiredUndo.PendingUndo).toBeNull();

        // Explicit commit clears banner
        const committed = CommitPendingInboxUndo(snoozed);
        expect(committed.PendingUndo).toBeNull();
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

describe('Mobile Home KPI pulse strip, 1-Tap Approvals & Continue on Desktop handoff', () => {
    it('builds 2-4 compact KPI pulse cards using viewing-core & dashboards-core formatters', () => {
        const items = BuildHomeKpiPulseItems({
            UnreadInboxCount: 12,
            PendingApprovalsCount: 2,
            ActiveConversationsCount: 1_240,
            AvailableAppsCount: 5,
        });
        expect(items.length).toBeGreaterThanOrEqual(2);
        expect(items.length).toBeLessThanOrEqual(MAX_HOME_KPI_PULSE_CARDS);
        expect(items.map((i) => i.ID)).toEqual(['kpi-inbox', 'kpi-approvals', 'kpi-chats', 'kpi-apps']);
        expect(FormatKpiMetricValue(1_240)).toContain('1');
        expect(items[0]?.SizeClass).toBeDefined();
    });

    it('handles optimistic Approve/Reject decisions and rolls back cleanly on error', () => {
        expect(CountPendingApprovals(DEFAULT_PENDING_APPROVALS)).toBe(2);

        const approved = ApplyOptimisticApprovalDecision(
            DEFAULT_PENDING_APPROVALS,
            'appr-summit-av',
            'approved',
        );
        expect(CountPendingApprovals(approved)).toBe(1);
        expect(approved[0]?.Status).toBe('approved');
        expect(approved[0]?.FeedbackMessage).toBe('Approved');

        const rolledBack = RollbackApprovalDecision(approved, 'appr-summit-av', 'Network error');
        expect(CountPendingApprovals(rolledBack)).toBe(2);
        expect(rolledBack[0]?.Status).toBe('pending');
        expect(rolledBack[0]?.FeedbackMessage).toBe('Network error');

        const rejected = ApplyOptimisticApprovalDecision(
            DEFAULT_PENDING_APPROVALS,
            'appr-member-grant',
            'rejected',
        );
        expect(rejected[1]?.Status).toBe('rejected');
        expect(rejected[1]?.FeedbackMessage).toBe('Rejected');
    });

    it('resolves safe Continue on Desktop Explorer URLs from brand explorerUrl or active server URL', () => {
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'https://explorer.acme-assoc.org/',
                ActiveServerUrl: 'https://api.acme-assoc.org/graphql',
                DeepLinkPath: '/app/DataExplorer',
            }),
        ).toBe('https://explorer.acme-assoc.org/app/DataExplorer');

        // Falls back to active server origin stripping /graphql when explorerUrl is absent
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: '',
                ActiveServerUrl: 'https://api.acme-assoc.org/graphql',
            }),
        ).toBe('https://api.acme-assoc.org');

        // Rejects unsafe schemes
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: 'javascript:alert(1)',
                ActiveServerUrl: 'http://untrusted.remote.example/graphql',
            }),
        ).toBeNull();

        // Permits localhost loopback for local dev
        expect(
            ResolveDesktopExplorerUrl({
                BrandExplorerUrl: null,
                ActiveServerUrl: 'http://localhost:4000/graphql',
            }),
        ).toBe('http://localhost:4000');
    });
});
