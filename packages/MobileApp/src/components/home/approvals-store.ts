/**
 * @fileoverview Shared reactive approvals store synchronizing `PendingApprovalsHomeCard`
 * and `HomeScreen` KPI pulse counts against real `'MJ: AI Agent Requests'` data.
 */

import { useSyncExternalStore } from 'react';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import {
    ApplyOptimisticApprovalDecision,
    CountPendingApprovals,
    RollbackApprovalDecision,
    type ApprovalDecision,
    type MobileApprovalItem,
} from '@/components/home/approvals-state';
import {
    LoadPendingApprovalsFromMJ,
    SubmitApprovalDecisionToMJ,
} from '@/data/services/approvals';

/** Immutable snapshot published by {@link MobileApprovalsStore}. */
export interface MobileApprovalsSnapshot {
    readonly Items: readonly MobileApprovalItem[];
    readonly Loading: boolean;
    readonly Loaded: boolean;
    readonly Available: boolean;
    readonly Error: string | null;
}

type StoreListener = () => void;

const INITIAL_SNAPSHOT: MobileApprovalsSnapshot = {
    Items: [],
    Loading: false,
    Loaded: false,
    Available: false,
    Error: null,
};

/**
 * Process-wide reactive store for Mobile 1-Tap Approvals.
 * Backed by `BaseSingleton` so Home KPI counts and the Approvals Home card always read
 * identical live state and clear cleanly on sign-out or workspace switch.
 */
export class MobileApprovalsStore extends BaseSingleton<MobileApprovalsStore> {
    private snapshot: MobileApprovalsSnapshot = INITIAL_SNAPSHOT;
    private readonly listeners = new Set<StoreListener>();
    private refreshSeq = 0;

    public constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): MobileApprovalsStore {
        return MobileApprovalsStore.getInstance<MobileApprovalsStore>();
    }

    /** Current immutable approvals snapshot. */
    public GetSnapshot(): MobileApprovalsSnapshot {
        return this.snapshot;
    }

    /** Current pending approval count across live items. */
    public GetPendingCount(): number {
        return CountPendingApprovals(this.snapshot.Items);
    }

    /** Subscribes a listener invoked whenever the approvals snapshot changes. */
    public Subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Loads real pending approvals from `'MJ: AI Agent Requests'`, discarding stale responses. */
    public async Refresh(provider?: IMetadataProvider, contextUser?: UserInfo): Promise<void> {
        const seq = ++this.refreshSeq;
        this.setSnapshot({ ...this.snapshot, Loading: true, Error: null });
        try {
            const loaded = await LoadPendingApprovalsFromMJ(provider, contextUser);
            if (seq !== this.refreshSeq) return;
            this.setSnapshot({
                Items: loaded.Items,
                Loading: false,
                Loaded: true,
                Available: loaded.Available,
                Error: loaded.Error,
            });
        } catch (err) {
            if (seq !== this.refreshSeq) return;
            const message = err instanceof Error ? err.message : String(err);
            this.setSnapshot({
                Items: this.snapshot.Items,
                Loading: false,
                Loaded: true,
                Available: false,
                Error: message,
            });
        }
    }

    /**
     * Applies an optimistic Approve/Reject decision and persists it through `submitFn`
     * (defaulting to {@link SubmitApprovalDecisionToMJ}). Rolls back cleanly on any failure.
     * Never reports success when no persistence handler / data source is available.
     */
    public async SubmitDecision(
        approvalId: string,
        decision: ApprovalDecision,
        submitFn?: (id: string, decision: ApprovalDecision) => Promise<void>,
    ): Promise<boolean> {
        if (!submitFn && !this.snapshot.Available) {
            this.setSnapshot({
                ...this.snapshot,
                Items: RollbackApprovalDecision(
                    this.snapshot.Items,
                    approvalId,
                    'Unable to submit decision: no connected approval data source.',
                ),
            });
            return false;
        }

        const handler = submitFn ?? SubmitApprovalDecisionToMJ;
        this.setSnapshot({
            ...this.snapshot,
            Items: ApplyOptimisticApprovalDecision(this.snapshot.Items, approvalId, decision),
        });

        try {
            await handler(approvalId, decision);
            return true;
        } catch (err) {
            const message =
                err instanceof Error && err.message.trim()
                    ? err.message.trim()
                    : 'Could not save approval decision.';
            this.setSnapshot({
                ...this.snapshot,
                Items: RollbackApprovalDecision(this.snapshot.Items, approvalId, message),
            });
            return false;
        }
    }

    /** Replaces the store snapshot (used by tests to verify reactive state wiring). */
    public SetSnapshotForTesting(next: Partial<MobileApprovalsSnapshot>): void {
        this.refreshSeq += 1;
        this.setSnapshot({ ...this.snapshot, ...next });
    }

    /** Clears all approval state on sign-out or workspace switch. */
    public Reset(): void {
        this.refreshSeq += 1;
        this.setSnapshot(INITIAL_SNAPSHOT);
    }

    private setSnapshot(next: MobileApprovalsSnapshot): void {
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener();
        }
    }
}

/** Reactive React hook subscribing to {@link MobileApprovalsStore}. */
export function UseMobileApprovalsStore(): MobileApprovalsSnapshot {
    const store = MobileApprovalsStore.Instance;
    return useSyncExternalStore(
        (listener) => store.Subscribe(listener),
        () => store.GetSnapshot(),
        () => store.GetSnapshot(),
    );
}
