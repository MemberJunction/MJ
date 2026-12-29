// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { RelatedContextPanelItem } from '@memberjunction/record-preview-core';
import { InboxRelatedContextBridge, type InboxRelatedContextLoadResult } from '../dom/inbox-related-context.bridge.js';

function makeIcfRelatedItems(): RelatedContextPanelItem[] {
    return [
        {
            Key: 'support: cases|case-icf-2042',
            EntityName: 'Support: Cases',
            RecordID: 'case-icf-2042',
            EntityID: 'ent-cases',
            Title: 'Case #ICF-2042: Renewal Portal 504 Timeout',
            Snippet: 'PCC cohort coaches experienced checkout gateway timeout.',
            TargetKind: 'EntityRecord',
            RelationType: 'SimilarIssue',
            Section: 'SimilarIssues',
            EpistemicTier: 'SharedRecord',
            Confidence: 0.9425,
            Rationale: 'Same renewal checkout 504 timeout pattern (94%).',
            IsConfirmed: false,
            IsPrivate: false,
            SourceLanes: ['Vector', 'Entity'],
            EntityDisplayName: 'Support Case',
        },
        {
            Key: 'mj: graph concepts|canon-icf-grace',
            EntityName: 'MJ: Graph Concepts',
            RecordID: 'canon-icf-grace',
            Title: 'ICF Renewal Grace Period & Refund SLA Policy (Canon v4.2)',
            Snippet: 'Automatic 14-day extension on payment portal outages.',
            TargetKind: 'CanonConcept',
            RelationType: 'GoverningPolicy',
            Section: 'PoliciesAndCanon',
            EpistemicTier: 'GovernedCanon',
            Confidence: 0.9472,
            Rationale: 'Governed Canon policy covering payment outage grace extensions (95%).',
            IsConfirmed: false,
            IsPrivate: false,
            SourceLanes: ['Graph'],
            EntityDisplayName: 'Canon Policy',
            GraphName: 'ICF Governance Canon',
        },
    ];
}

describe('InboxRelatedContextBridge (Right Rail Integration)', () => {
    it('loads Related Context per thread, drops stale responses on rapid switch, confirms/dismisses live, and opens Preview & Record', async () => {
        const slot = document.createElement('div');
        document.body.appendChild(slot);

        let resolveT1!: (v: InboxRelatedContextLoadResult) => void;
        const loadMock = vi.fn((threadID: string) => {
            if (threadID === 'thr-1') {
                return new Promise<InboxRelatedContextLoadResult>((resolve) => {
                    resolveT1 = resolve;
                });
            }
            return Promise.resolve({
                Success: true,
                Items: makeIcfRelatedItems(),
                ClassifierModelUsed: 'gemini-decision-2',
                FilteredNoiseCount: 3,
            });
        });
        const confirmMock = vi.fn(async (_threadId, req) => ({
            Success: true,
            EdgeID: 'edge-99',
            EdgeTypeName: req.EdgeTypeName,
            Weight: 1.0,
        }));
        const dismissMock = vi.fn(async () => ({ Success: true }));
        const openMock = vi.fn();

        const bridge = new InboxRelatedContextBridge();
        bridge.Mount(slot, {
            OnLoadRelatedContext: loadMock,
            OnConfirmRelatedContext: confirmMock,
            OnDismissRelatedContext: dismissMock,
            OnRecordOpenRequested: openMock,
        });

        // Switch quickly from thr-1 -> thr-2; thr-1 resolves late and MUST be ignored!
        bridge.Sync('thr-1', false);
        bridge.Sync('thr-2', false);

        await vi.waitFor(() => {
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).not.toBeNull();
        });

        // Late stale resolution for thr-1 MUST NOT clobber thr-2's items!
        resolveT1({ Success: true, Items: [], ClassifierModelUsed: 'stale-model', FilteredNoiseCount: 0 });
        await Promise.resolve();
        expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).not.toBeNull();
        expect(slot.textContent).not.toContain('stale-model');

        // Confirm Case #ICF-2042 live
        slot.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]')?.click();
        await vi.waitFor(() => {
            expect(confirmMock).toHaveBeenCalledWith('thr-2', expect.objectContaining({ EdgeTypeName: 'SimilarIssue' }));
            expect(slot.textContent).toContain('Confirmed · Similar Issue · w=1.0');
        });

        // Instant Preview opens MJRecordPreviewPopoverController
        slot.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-preview-case-icf-2042"]')?.click();
        await vi.waitFor(() => {
            expect(slot.querySelector('.mj-record-preview-popover')).not.toBeNull();
        });

        // Open emits RecordOpenRequestedEventArgs
        slot.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-open-canon-icf-grace"]')?.click();
        expect(openMock).toHaveBeenCalledTimes(1);
        expect(openMock.mock.calls[0]?.[0]?.RecordID).toBe('canon-icf-grace');

        // Dismiss removes item
        slot.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-dismiss-canon-icf-grace"]')?.click();
        await vi.waitFor(() => {
            expect(dismissMock).toHaveBeenCalledTimes(1);
            expect(slot.querySelector('[data-testid="mj-rcp-card-canon-icf-grace"]')).toBeNull();
        });

        bridge.Destroy();
        slot.remove();
    });

    it('clears items on collapse -> switch -> expand and reloads the new thread without stale leakage', async () => {
        const slot = document.createElement('div');
        document.body.appendChild(slot);

        const loadMock = vi.fn(async (threadID: string) => ({
            Success: true,
            Items:
                threadID === 'thr-1'
                    ? [makeIcfRelatedItems()[0]]
                    : [makeIcfRelatedItems()[1]],
            ClassifierModelUsed: 'gemini-decision-2',
            FilteredNoiseCount: 0,
        }));

        const bridge = new InboxRelatedContextBridge();
        bridge.Mount(slot, { OnLoadRelatedContext: loadMock });

        // Load thr-1 while expanded
        bridge.Sync('thr-1', false);
        await vi.waitFor(() => {
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).not.toBeNull();
        });

        // Collapse inspector, switch to thr-2 while collapsed — thr-1 items MUST clear immediately and NOT fetch yet
        bridge.Sync('thr-1', true);
        bridge.Sync('thr-2', true);
        expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).toBeNull();
        expect(loadMock).toHaveBeenCalledTimes(1);

        // Expand inspector on thr-2 — MUST load thr-2 fresh!
        bridge.Sync('thr-2', false);
        await vi.waitFor(() => {
            expect(loadMock).toHaveBeenCalledTimes(2);
            expect(loadMock).toHaveBeenLastCalledWith('thr-2', { BypassCache: false });
            expect(slot.querySelector('[data-testid="mj-rcp-card-canon-icf-grace"]')).not.toBeNull();
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).toBeNull();
        });

        bridge.Destroy();
        slot.remove();
    });

    it('fails closed on live hovercard RLS denial with zero leaked excerpt fields and filters targeted Invalidate calls', async () => {
        const slot = document.createElement('div');
        document.body.appendChild(slot);

        let loadCount = 0;
        const loadMock = vi.fn(async () => {
            loadCount++;
            return {
                Success: true,
                Items: loadCount === 1 ? makeIcfRelatedItems() : [makeIcfRelatedItems()[1]],
                ClassifierModelUsed: 'gemini-decision-2',
                FilteredNoiseCount: 0,
            };
        });
        const hoverMock = vi.fn(async () => ({
            Allowed: false,
            Reason: 'Access revoked by organization policy.',
            Fields: {},
        }));

        const bridge = new InboxRelatedContextBridge();
        bridge.Mount(slot, {
            OnLoadRelatedContext: loadMock,
            OnResolveHovercard: hoverMock,
        });

        bridge.Sync('thr-1', false);
        await vi.waitFor(() => {
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).not.toBeNull();
        });

        // Unrelated recordKey invalidation MUST NOT trigger an unnecessary reload
        bridge.Invalidate('support: cases|unrelated-9999');
        await Promise.resolve();
        expect(loadMock).toHaveBeenCalledTimes(1);

        // Preview click triggers live RLS check -> denied -> Restricted notice without cached snippet + targeted reload purges card
        slot.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-preview-case-icf-2042"]')?.click();
        await vi.waitFor(() => {
            const pop = slot.querySelector('.mj-record-preview-popover');
            expect(pop).not.toBeNull();
            expect(pop?.textContent).toContain('Restricted');
            expect(pop?.textContent).toContain('Access revoked by organization policy.');
            expect(pop?.textContent).not.toContain('PCC cohort coaches experienced checkout gateway timeout');
            expect(loadMock).toHaveBeenCalledTimes(2);
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).toBeNull();
        });

        bridge.Destroy();
        slot.remove();
    });

    it('deduplicates repeated Sync calls during in-flight load, avoids failure retry storms, and preserves BypassCache across collapse and syncView races', async () => {
        const slot = document.createElement('div');
        document.body.appendChild(slot);

        let resolveFirst!: (v: InboxRelatedContextLoadResult) => void;
        const loadMock = vi.fn(
            (_threadID: string, _opts?: { BypassCache?: boolean }) =>
                new Promise<InboxRelatedContextLoadResult>((resolve) => {
                    resolveFirst = resolve;
                }),
        );

        const bridge = new InboxRelatedContextBridge();
        bridge.Mount(slot, { OnLoadRelatedContext: loadMock });

        // Repeated Sync calls while thr-1 is in flight MUST NOT fire duplicate loads (H1)
        bridge.Sync('thr-1', false);
        bridge.Sync('thr-1', false);
        bridge.Sync('thr-1', false);
        expect(loadMock).toHaveBeenCalledTimes(1);

        // Failure MUST NOT trigger automatic retry storms on subsequent Sync calls (H1)
        resolveFirst({ Success: false, Items: [], ErrorMessage: 'Temporary timeout' });
        await vi.waitFor(() => {
            expect(slot.querySelector('[data-testid="mj-rcp-error"]')?.textContent).toContain('Temporary timeout');
        });
        bridge.Sync('thr-1', false);
        bridge.Sync('thr-1', false);
        expect(loadMock).toHaveBeenCalledTimes(1);

        // Invalidate while collapsed -> expand MUST preserve BypassCache: true (H2)
        loadMock.mockImplementation(async () => ({
            Success: true,
            Items: makeIcfRelatedItems(),
            ClassifierModelUsed: 'gemini-decision-2',
            FilteredNoiseCount: 0,
        }));
        bridge.Sync('thr-1', true);
        bridge.Invalidate();
        bridge.Sync('thr-1', false);
        await vi.waitFor(() => {
            expect(loadMock).toHaveBeenCalledTimes(2);
            expect(loadMock).toHaveBeenLastCalledWith('thr-1', { BypassCache: true });
        });

        // Invalidate followed synchronously by Sync before microtask MUST STILL pass BypassCache: true (H2)
        bridge.Invalidate('support: cases|case-icf-2042');
        bridge.Sync('thr-1', false);
        await vi.waitFor(() => {
            expect(loadMock).toHaveBeenCalledTimes(3);
            expect(loadMock).toHaveBeenLastCalledWith('thr-1', { BypassCache: true });
        });

        // Targeted Invalidate during an in-flight first load MUST cancel in-flight and reload with BypassCache: true (M1)
        let resolveStaleInFlight!: (v: InboxRelatedContextLoadResult) => void;
        let callNum = 0;
        loadMock.mockImplementation((_threadID, _opts) => {
            callNum++;
            if (callNum === 1) {
                return new Promise<InboxRelatedContextLoadResult>((resolve) => {
                    resolveStaleInFlight = resolve;
                });
            }
            return Promise.resolve({
                Success: true,
                Items: [makeIcfRelatedItems()[1]],
                ClassifierModelUsed: 'gemini-decision-2',
                FilteredNoiseCount: 0,
            });
        });
        bridge.Sync('thr-9', false);
        bridge.Invalidate('support: cases|case-icf-2042');
        resolveStaleInFlight({ Success: true, Items: makeIcfRelatedItems(), ClassifierModelUsed: 'stale', FilteredNoiseCount: 0 });
        await vi.waitFor(() => {
            expect(loadMock).toHaveBeenLastCalledWith('thr-9', { BypassCache: true });
            expect(slot.querySelector('[data-testid="mj-rcp-card-canon-icf-grace"]')).not.toBeNull();
            expect(slot.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).toBeNull();
        });

        // After global Invalidate(), switching to a DIFFERENT thread later still bypasses pre-revocation server cache once
        bridge.Invalidate();
        bridge.Sync('thr-10', false);
        await vi.waitFor(() => {
            expect(loadMock).toHaveBeenLastCalledWith('thr-10', { BypassCache: true });
        });

        bridge.Destroy();
        slot.remove();
    });
});
