// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
    ApplyRelatedContextConfirm,
    ApplyRelatedContextDismiss,
    FormatRelatedContextConfidence,
    FormatRelatedContextWeight,
    GetRelatedContextEpistemicBadge,
    GroupRelatedContextItems,
    type RelatedContextPanelItem,
} from '../related-context.js';
import { MJRelatedContextPanelController } from '../dom/related-context-panel.controller.js';

function makeIcfItems(): RelatedContextPanelItem[] {
    return [
        {
            Key: 'support: cases|case-icf-2042',
            EntityName: 'Support: Cases',
            RecordID: 'case-icf-2042',
            Title: 'Case #ICF-2042: Renewal Portal 504 Timeout (PCC Cohort)',
            Snippet: 'Gateway timeout during final checkout step; replayed payment webhook.',
            TargetKind: 'EntityRecord',
            RelationType: 'SimilarIssue',
            Section: 'SimilarIssues',
            EpistemicTier: 'SharedRecord',
            Confidence: 0.9425,
            Rationale: 'Matches the same ICF credential renewal checkout 504 timeout pattern (94%).',
            IsConfirmed: false,
            IsPrivate: false,
            SourceLanes: ['Vector', 'Entity'],
            EntityDisplayName: 'Support Case',
        },
        {
            Key: 'storage|acct-icf-ops|icf-runbook-pdf',
            EntityName: 'MJ: File Storage Accounts',
            RecordID: 'icf-runbook-pdf',
            Title: 'ICF_Portal_Checkout_Runbook.pdf',
            Snippet: 'Payment gateway circuit breaker & webhook replay guide.',
            TargetKind: 'ExternalStorageFile',
            RelationType: 'ReferencedDocument',
            Section: 'RelatedDocsAndStorage',
            EpistemicTier: 'SharedRecord',
            Confidence: 0.9581,
            Rationale: 'Referenced runbook for resolving renewal portal checkout timeouts (96%).',
            IsConfirmed: false,
            IsPrivate: false,
            SourceLanes: ['Storage'],
            EntityDisplayName: 'External Storage File',
            StorageAccountID: 'acct-icf-ops',
            StorageObjectID: 'icf-runbook-pdf',
            StoragePath: 'ICF-Operations/Runbooks/ICF_Portal_Checkout_Runbook.pdf',
        },
        {
            Key: 'mj: graph concepts|canon-icf-grace-sla',
            EntityName: 'MJ: Graph Concepts',
            RecordID: 'canon-icf-grace-sla',
            Title: 'ICF Credential Renewal Grace Period & Refund SLA Policy (Canon v4.2)',
            Snippet: 'Payment portal outages extend renewal grace period by 14 calendar days.',
            TargetKind: 'CanonConcept',
            RelationType: 'GoverningPolicy',
            Section: 'PoliciesAndCanon',
            EpistemicTier: 'GovernedCanon',
            Confidence: 0.9472,
            Rationale: 'Governed Canon policy defining the automatic 14-day outage grace period (95%).',
            IsConfirmed: false,
            IsPrivate: false,
            SourceLanes: ['Graph'],
            EntityDisplayName: 'Canon Policy',
            GraphName: 'ICF Governance Canon',
        },
        {
            Key: 'mj: notetaker sessions|sess-icf-steering',
            EntityName: 'MJ: Notetaker Sessions',
            RecordID: 'sess-icf-steering',
            Title: 'ICF Accreditation Steering Call — Renewal Operations Sync',
            Snippet: 'Operations lead committed to 14-day extension for impacted ACC coaches.',
            TargetKind: 'OwnPrivateItem',
            RelationType: 'PriorCommitment',
            Section: 'PersonalMemory',
            EpistemicTier: 'OwnItem',
            Confidence: 0.9274,
            Rationale: 'Prior commitment from your steering call to extend ACC cohort grace period (93%).',
            IsConfirmed: false,
            IsPrivate: true,
            SourceLanes: ['ContributorPrivate'],
            EntityDisplayName: 'Notetaker Session',
        },
    ];
}

describe('L0/L1 MJRelatedContextPanel (@memberjunction/record-preview-core)', () => {
    it('groups items into canonical 4 sections and applies immutable Confirm / Dismiss transitions', () => {
        const items = makeIcfItems();
        const groups = GroupRelatedContextItems(items);
        expect(groups.map((g) => g.Meta.Key)).toEqual([
            'SimilarIssues',
            'RelatedDocsAndStorage',
            'PoliciesAndCanon',
            'PersonalMemory',
        ]);
        expect(GetRelatedContextEpistemicBadge('GovernedCanon').Label).toBe('Governed Canon');
        expect(FormatRelatedContextConfidence(0.9425)).toBe('94%');
        expect(FormatRelatedContextWeight(1)).toBe('w=1.0');

        const confirmed = ApplyRelatedContextConfirm(items, 'support: cases|case-icf-2042', 'SimilarIssue', 1.0, 'edge-42');
        const caseItem = confirmed.find((i) => i.RecordID === 'case-icf-2042');
        expect(caseItem?.IsConfirmed).toBe(true);
        expect(caseItem?.Weight).toBe(1.0);
        expect(caseItem?.EdgeID).toBe('edge-42');

        const dismissed = ApplyRelatedContextDismiss(confirmed, 'mj: notetaker sessions|sess-icf-steering');
        expect(dismissed.some((i) => i.RecordID === 'sess-icf-steering')).toBe(false);
    });

    it('renders all 4 Decision-Model sections, updates edge type & weight live on Confirm, removes on Dismiss, and triggers Preview/Open', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const onConfirm = vi.fn(async ({ EdgeTypeName }) => ({
            Success: true,
            EdgeID: 'edge-confirmed-1',
            EdgeTypeName,
            Weight: 1.0,
        }));
        const onDismiss = vi.fn(async () => ({ Success: true }));
        const onPreview = vi.fn();
        const onOpen = vi.fn();

        const ctrl = new MJRelatedContextPanelController(container, {
            Items: makeIcfItems(),
            ClassifierModelUsed: 'gemini-decision-2',
            FilteredNoiseCount: 2,
            OnConfirm: onConfirm,
            OnDismiss: onDismiss,
            OnPreviewItem: onPreview,
            OnOpenItem: onOpen,
        });

        expect(container.querySelector('[data-testid="mj-rcp-section-SimilarIssues"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mj-rcp-section-RelatedDocsAndStorage"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mj-rcp-section-PoliciesAndCanon"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mj-rcp-section-PersonalMemory"]')).not.toBeNull();
        expect(container.textContent).toContain('Governed Canon');
        expect(container.textContent).toContain('gemini-decision-2');
        expect(container.textContent).toContain('2 noise candidates filtered');

        // 1-click Preview & Open triggers (ExternalStorageFile hides entity-record Open to prevent bogus navigation)
        const previewBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-preview-case-icf-2042"]');
        previewBtn?.click();
        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0]?.[0]?.RecordID).toBe('case-icf-2042');

        expect(container.querySelector('[data-testid="mj-rcp-open-icf-runbook-pdf"]')).toBeNull();
        const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-open-case-icf-2042"]');
        openBtn?.click();
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(onOpen.mock.calls[0]?.[0]?.RecordID).toBe('case-icf-2042');

        // 1-click Confirm updates edge type & weight live
        const confirmBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]');
        confirmBtn?.click();
        await vi.waitFor(() => {
            expect(onConfirm).toHaveBeenCalledTimes(1);
            const badge = container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"] [data-testid="mj-rcp-confirmed-badge"]');
            expect(badge?.textContent).toContain('Confirmed · Similar Issue · w=1.0');
        });

        // 1-click Dismiss removes item optimistically and stays removed on success
        const dismissBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-dismiss-sess-icf-steering"]');
        dismissBtn?.click();
        await vi.waitFor(() => {
            expect(onDismiss).toHaveBeenCalledTimes(1);
            expect(container.querySelector('[data-testid="mj-rcp-card-sess-icf-steering"]')).toBeNull();
        });

        ctrl.Destroy();
        expect(container.childElementCount).toBe(0);
        container.remove();
    });

    it('rolls back optimistic Dismiss cleanly when persistence returns failure', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const ctrl = new MJRelatedContextPanelController(container, {
            Items: makeIcfItems().slice(0, 1),
            OnDismiss: vi.fn(async () => ({ Success: false, ErrorMessage: 'Offline error' })),
        });

        const dismissBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-dismiss-case-icf-2042"]');
        dismissBtn?.click();
        await vi.waitFor(() => {
            expect(container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="mj-rcp-status-banner"]')?.textContent).toContain('Offline error');
        });

        ctrl.Destroy();
        container.remove();
    });

    it('isolates concurrent Confirm and Dismiss rollbacks per key and discards stale results after Items replacement', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);

        let resolveConfirm!: (v: { Success: boolean; ErrorMessage?: string }) => void;
        let resolveDismiss!: (v: { Success: boolean }) => void;

        const ctrl = new MJRelatedContextPanelController(container, {
            Items: makeIcfItems(),
            OnConfirm: vi.fn(
                () =>
                    new Promise<{ Success: boolean; ErrorMessage?: string }>((resolve) => {
                        resolveConfirm = resolve;
                    }),
            ),
            OnDismiss: vi.fn(
                () =>
                    new Promise<{ Success: boolean }>((resolve) => {
                        resolveDismiss = resolve;
                    }),
            ),
        });

        // Start Confirm on item A and Dismiss on item B concurrently
        container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]')?.click();
        container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-dismiss-sess-icf-steering"]')?.click();

        // Dismiss succeeds first, Confirm fails afterward — Dismiss MUST NOT be reverted by Confirm's rollback!
        resolveDismiss({ Success: true });
        await Promise.resolve();
        resolveConfirm({ Success: false, ErrorMessage: 'Confirm rejected' });

        await vi.waitFor(() => {
            expect(container.querySelector('[data-testid="mj-rcp-card-sess-icf-steering"]')).toBeNull();
            const caseCard = container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]');
            expect(caseCard?.getAttribute('data-confirmed')).toBe('false');
            expect(container.querySelector('[data-testid="mj-rcp-status-banner"]')?.textContent).toContain('Confirm rejected');
        });

        // Replacing Items mid-flight discards stale async Confirm and clears error banners cleanly
        let resolveStale!: (v: { Success: boolean; EdgeID?: string }) => void;
        ctrl.Update({
            OnConfirm: vi.fn(
                () =>
                    new Promise<{ Success: boolean; EdgeID?: string }>((resolve) => {
                        resolveStale = resolve;
                    }),
            ),
        });
        container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]')?.click();
        ctrl.Update({ Items: [makeIcfItems()[2]] });
        expect(container.querySelector('[data-testid="mj-rcp-status-banner"]')).toBeNull();
        resolveStale({ Success: true, EdgeID: 'stale-edge' });
        await Promise.resolve();
        expect(ctrl.GetItems().map((i) => i.RecordID)).toEqual(['canon-icf-grace-sla']);

        ctrl.Destroy();
        container.remove();
    });

    it('requires explicit Update button when changing relation type on a confirmed item and resets picker on failure', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const onConfirm = vi.fn(async () => ({ Success: false, ErrorMessage: 'Permission denied' }));

        const confirmedItem: RelatedContextPanelItem = {
            ...makeIcfItems()[0],
            IsConfirmed: true,
            EdgeTypeName: 'SimilarIssue',
            Weight: 1.0,
        };
        const ctrl = new MJRelatedContextPanelController(container, {
            Items: [confirmedItem],
            OnConfirm: onConfirm,
        });

        const select = container.querySelector<HTMLSelectElement>('[data-testid="mj-rcp-rel-select-case-icf-2042"]');
        expect(select).not.toBeNull();
        expect(container.querySelector('[data-testid="mj-rcp-confirm-case-icf-2042"]')).toBeNull();

        // Changing select does NOT auto-submit — it reveals an explicit Update button
        select!.value = 'SameCustomer';
        select!.dispatchEvent(new Event('change'));
        expect(onConfirm).not.toHaveBeenCalled();

        const updateBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]');
        expect(updateBtn?.textContent).toContain('Update');
        updateBtn?.click();

        await vi.waitFor(() => {
            expect(onConfirm).toHaveBeenCalledTimes(1);
            const resetSelect = container.querySelector<HTMLSelectElement>(
                '[data-testid="mj-rcp-rel-select-case-icf-2042"]',
            );
            expect(resetSelect?.value).toBe('SimilarIssue');
            expect(container.querySelector('[data-testid="mj-rcp-confirm-case-icf-2042"]')).toBeNull();
        });

        ctrl.Destroy();
        container.remove();
    });

    it('preserves keyboard focus inside the rail after Confirm and Dismiss and prevents stale promises from clearing newer busy keys', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);

        let resolveFirstConfirm!: (v: { Success: boolean; EdgeTypeName?: string }) => void;
        let resolveSecondConfirm!: (v: { Success: boolean; EdgeTypeName?: string }) => void;
        let confirmCall = 0;
        const ctrl = new MJRelatedContextPanelController(container, {
            Items: makeIcfItems().slice(0, 2),
            OnConfirm: vi.fn(
                () =>
                    new Promise<{ Success: boolean; EdgeTypeName?: string }>((resolve) => {
                        confirmCall++;
                        if (confirmCall === 1) {
                            resolveFirstConfirm = resolve;
                        } else {
                            resolveSecondConfirm = resolve;
                        }
                    }),
            ),
            OnDismiss: vi.fn(async () => ({ Success: true })),
        });

        // Focus Confirm button on item 0 and click — once confirmed, focus moves to same card's select (never body) (M3)
        const firstConfirmBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]')!;
        firstConfirmBtn.focus();
        firstConfirmBtn.click();

        // Replace items -> switch back -> start second Confirm on same key -> resolve stale FIRST promise (M2)
        ctrl.Update({ Items: [makeIcfItems()[1]] });
        ctrl.Update({ Items: makeIcfItems().slice(0, 2) });
        const secondConfirmBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-confirm-case-icf-2042"]')!;
        secondConfirmBtn.focus();
        secondConfirmBtn.click();

        // Stale first promise resolves — MUST NOT clear busy state while second Confirm is still running!
        resolveFirstConfirm({ Success: true, EdgeTypeName: '' });
        await Promise.resolve();
        expect(container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')?.classList.contains('is-busy')).toBe(
            true,
        );

        // Now resolve second promise (with empty EdgeTypeName -> normalized cleanly to SimilarIssue)
        resolveSecondConfirm({ Success: true, EdgeTypeName: '' });
        await vi.waitFor(() => {
            const card = container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]');
            expect(card?.classList.contains('is-busy')).toBe(false);
            expect(card?.getAttribute('data-relation-type')).toBe('SimilarIssue');
            expect(document.activeElement).not.toBe(document.body);
            expect(container.contains(document.activeElement)).toBe(true);
        });

        // Focus Dismiss on item 0 and dismiss -> focus moves to neighbor card inside panel (never body) (M3)
        const dismissBtn = container.querySelector<HTMLButtonElement>('[data-testid="mj-rcp-dismiss-case-icf-2042"]')!;
        dismissBtn.focus();
        dismissBtn.click();
        await vi.waitFor(() => {
            expect(container.querySelector('[data-testid="mj-rcp-card-case-icf-2042"]')).toBeNull();
            expect(document.activeElement).not.toBe(document.body);
            expect(container.contains(document.activeElement)).toBe(true);
        });

        ctrl.Destroy();
        container.remove();
    });
});
