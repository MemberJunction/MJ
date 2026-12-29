/**
 * @fileoverview Reusable L1 Vanilla DOM Related Context Panel controller.
 *
 * Displays Decision-Model-classified sections (**Similar Issues**, **Related Docs & Storage**,
 * **Policies & Canon**, **Personal Memory**) with crisp 1-line rationales, epistemic tier badges,
 * 1-click Confirm (with relation edge-type selector updating edge type & weight live) & Dismiss
 * feedback, and instant Record/Doc Preview hooks.
 *
 * Zero framework or MJ runtime dependencies — mountable inside Unified Inbox Right Rail,
 * Notetaker, Docs/Artifacts, Record Forms, or any custom app host.
 *
 * @module @memberjunction/record-preview-core/dom
 */

import {
    ApplyRelatedContextConfirm,
    ApplyRelatedContextDismiss,
    FormatRelatedContextConfidence,
    FormatRelatedContextWeight,
    GetRelatedContextEpistemicBadge,
    GetRelatedContextRelationMeta,
    GroupRelatedContextItems,
    RELATED_CONTEXT_RELATION_OPTIONS,
    ResolveRelatedContextItemIcon,
    type BeforeRelatedContextConfirmEventArgs,
    type BeforeRelatedContextDismissEventArgs,
    type RelatedContextConfirmRequest,
    type RelatedContextConfirmResult,
    type RelatedContextDismissRequest,
    type RelatedContextDismissResult,
    type RelatedContextPanelItem,
    type RelatedContextPanelRelationType,
    type RelatedContextPanelSectionKey,
    type RelatedContextSectionGroup,
    type RelatedContextSelectableRelationType,
} from '../related-context.js';
import type { RecordPreviewAnchorRect } from '../geometry.js';

const FEEDBACK_BANNER_TTL_MS = 4500; // Auto-dismisses transient confirmation/dismissal feedback banner
const ERROR_BANNER_TTL_MS = 9000; // Auto-clears transient error banner if not dismissed manually
const DEFAULT_CONFIRMED_WEIGHT = 1.0; // Person-confirmed edge weight displayed on optimistic confirmation

/** Configuration and callbacks accepted by {@link MJRelatedContextPanelController}. */
export interface RelatedContextPanelOptions {
    /** Panel heading text (defaults to `'Related Context'`). */
    Heading?: string;
    /** Ranked items returned by `Graph.GetRelatedContext` (or equivalent host adapter). */
    Items?: ReadonlyArray<RelatedContextPanelItem>;
    /** True while Stage 1 + Stage 2 recall/classification is in flight. */
    IsLoading?: boolean;
    /** Non-empty error message when loading failed. */
    ErrorMessage?: string | null;
    /** Name of the Stage 2 Decision Model that scored these items (e.g. `'gemini-decision-2'`). */
    ClassifierModelUsed?: string | null;
    /** Count of Stage 1 candidates dropped as `Noise` by the Decision Model. */
    FilteredNoiseCount?: number;
    /** Optional empty-state hint when 0 related items remain. */
    EmptyMessage?: string;
    /** Cancelable hook fired prior to confirming an item. */
    OnBeforeConfirm?: (args: BeforeRelatedContextConfirmEventArgs) => void;
    /** Async persistence handler for confirming an item (e.g. `Graph.ConfirmRelatedContext`). */
    OnConfirm?: (request: RelatedContextConfirmRequest) => Promise<RelatedContextConfirmResult>;
    /** Hook fired after a confirmation succeeds. */
    OnAfterConfirm?: (item: RelatedContextPanelItem, result: RelatedContextConfirmResult) => void;
    /** Cancelable hook fired prior to dismissing an item. */
    OnBeforeDismiss?: (args: BeforeRelatedContextDismissEventArgs) => void;
    /** Async persistence handler for dismissing an item (e.g. `Graph.DismissRelatedContext`). */
    OnDismiss?: (request: RelatedContextDismissRequest) => Promise<RelatedContextDismissResult>;
    /** Hook fired after a dismissal succeeds. */
    OnAfterDismiss?: (item: RelatedContextPanelItem, result: RelatedContextDismissResult) => void;
    /** Invoked when the user triggers instant Record/Doc Preview on an item card. */
    OnPreviewItem?: (
        item: RelatedContextPanelItem,
        anchorRect: RecordPreviewAnchorRect,
        trigger: HTMLButtonElement,
    ) => void;
    /** Invoked when the user clicks Open to navigate to a record/document/concept. */
    OnOpenItem?: (item: RelatedContextPanelItem) => void;
    /** Invoked when the user clicks Refresh / Retry. */
    OnRefresh?: () => void;
}

/**
 * Reusable L1 Vanilla DOM controller rendering MJ's Decision-Model Related Context panel.
 */
// mj-ui-layers-allow: mounted by @memberjunction/inbox-core/dom (L1 InboxRelatedContextBridge hosted in @memberjunction/ng-inbox)
export class MJRelatedContextPanelController {
    private readonly container: HTMLElement;
    private readonly doc: Document;
    private options: RelatedContextPanelOptions;
    private items: RelatedContextPanelItem[];
    private itemsGeneration = 0;
    private readonly selectedRelationByKey = new Map<string, RelatedContextSelectableRelationType>();
    private readonly busyKeys = new Set<string>();
    private readonly collapsedSections = new Set<RelatedContextPanelSectionKey>();
    private statusBanner: { Message: string; Tone: 'success' | 'info' | 'error' } | null = null;
    private statusTimer: ReturnType<typeof setTimeout> | null = null;

    // Persistent structural slots preserve focus and screen-reader live-region continuity across updates.
    private rootEl: HTMLElement | null = null;
    private headerSlotEl: HTMLElement | null = null;
    private liveBannerSlotEl: HTMLElement | null = null;
    private bodySlotEl: HTMLElement | null = null;
    private footerSlotEl: HTMLElement | null = null;
    private isDestroyed = false;

    public constructor(container: HTMLElement, options: RelatedContextPanelOptions = {}) {
        this.container = container;
        this.doc = container.ownerDocument;
        this.options = { ...options };
        this.items = [...(options.Items ?? [])];
        this.mountShellOnce();
        this.renderHeaderAndBody();
        this.renderBannerOnly();
    }

    /** Updates any subset of panel options/data cleanly without destroying the root or live region. */
    public Update(patch: Partial<RelatedContextPanelOptions>): void {
        if (this.isDestroyed) {
            return;
        }
        const hadConfirm = Boolean(this.options.OnConfirm);
        const hadDismiss = Boolean(this.options.OnDismiss);
        const hadPreview = Boolean(this.options.OnPreviewItem);
        const hadOpen = Boolean(this.options.OnOpenItem);
        const hadRefresh = Boolean(this.options.OnRefresh);

        this.options = { ...this.options, ...patch };

        const itemsReplaced = patch.Items !== undefined;
        if (itemsReplaced) {
            this.itemsGeneration++;
            this.items = [...patch.Items!];
            this.busyKeys.clear();
            this.clearStatusBanner();
            this.pruneStaleSelections();
        }

        const visualStateChanged =
            itemsReplaced ||
            patch.Heading !== undefined ||
            patch.IsLoading !== undefined ||
            patch.ErrorMessage !== undefined ||
            patch.ClassifierModelUsed !== undefined ||
            patch.FilteredNoiseCount !== undefined ||
            patch.EmptyMessage !== undefined ||
            Boolean(this.options.OnConfirm) !== hadConfirm ||
            Boolean(this.options.OnDismiss) !== hadDismiss ||
            Boolean(this.options.OnPreviewItem) !== hadPreview ||
            Boolean(this.options.OnOpenItem) !== hadOpen ||
            Boolean(this.options.OnRefresh) !== hadRefresh;

        if (visualStateChanged) {
            this.renderHeaderAndBody();
        }
    }

    /** Returns the current rendered items snapshot (reflecting live Confirm/Dismiss mutations). */
    public GetItems(): ReadonlyArray<RelatedContextPanelItem> {
        return this.items;
    }

    /** Tears down DOM elements and pending timers cleanly. */
    public Destroy(): void {
        if (this.isDestroyed) {
            return;
        }
        this.isDestroyed = true;
        this.itemsGeneration++;
        this.clearStatusTimer();
        if (this.rootEl && this.rootEl.parentNode === this.container) {
            this.container.removeChild(this.rootEl);
        }
        this.rootEl = null;
        this.headerSlotEl = null;
        this.liveBannerSlotEl = null;
        this.bodySlotEl = null;
        this.footerSlotEl = null;
        this.selectedRelationByKey.clear();
        this.busyKeys.clear();
        this.collapsedSections.clear();
    }

    private mountShellOnce(): void {
        const root = this.el('section', 'mj-rcp-root');
        root.dataset['testid'] = 'mj-related-context-panel';
        root.dataset['mjUiLayer'] = 'L1';
        root.setAttribute('aria-label', this.options.Heading || 'Related Context');

        const headerSlot = this.el('div', 'mj-rcp-header-slot');
        const liveSlot = this.el('div', 'mj-rcp-live-slot');
        liveSlot.setAttribute('aria-live', 'polite');
        liveSlot.setAttribute('aria-atomic', 'true');
        const bodySlot = this.el('div', 'mj-rcp-body-slot');
        const footerSlot = this.el('div', 'mj-rcp-footer-slot');

        root.append(headerSlot, liveSlot, bodySlot, footerSlot);
        this.rootEl = root;
        this.headerSlotEl = headerSlot;
        this.liveBannerSlotEl = liveSlot;
        this.bodySlotEl = bodySlot;
        this.footerSlotEl = footerSlot;
        this.container.appendChild(root);
    }

    private pruneStaleSelections(): void {
        const activeKeys = new Set(this.items.map((item) => item.Key));
        for (const key of [...this.selectedRelationByKey.keys()]) {
            if (!activeKeys.has(key)) {
                this.selectedRelationByKey.delete(key);
            }
        }
    }

    private clearStatusTimer(): void {
        if (this.statusTimer !== null) {
            clearTimeout(this.statusTimer);
            this.statusTimer = null;
        }
    }

    private clearStatusBanner(): void {
        this.clearStatusTimer();
        if (this.statusBanner !== null) {
            this.statusBanner = null;
            this.renderBannerOnly();
        }
    }

    private setStatusBanner(message: string, tone: 'success' | 'info' | 'error'): void {
        this.clearStatusTimer();
        this.statusBanner = { Message: message, Tone: tone };
        this.renderBannerOnly();
        const ttl = tone === 'error' ? ERROR_BANNER_TTL_MS : FEEDBACK_BANNER_TTL_MS;
        this.statusTimer = setTimeout(() => {
            this.statusTimer = null;
            if (!this.isDestroyed) {
                this.statusBanner = null;
                // Update ONLY the persistent live banner slot so card focus is NEVER stolen on TTL expiry!
                this.renderBannerOnly();
            }
        }, ttl);
    }

    private renderBannerOnly(): void {
        if (this.isDestroyed || !this.liveBannerSlotEl) {
            return;
        }
        if (!this.statusBanner) {
            this.liveBannerSlotEl.replaceChildren();
            return;
        }
        this.liveBannerSlotEl.replaceChildren(this.buildStatusBanner(this.statusBanner));
    }

    private renderHeaderAndBody(): void {
        if (this.isDestroyed || !this.rootEl || !this.headerSlotEl || !this.bodySlotEl || !this.footerSlotEl) {
            return;
        }

        // Preserve keyboard focus across content re-renders (with card/neighbor/section fallbacks after Confirm/Dismiss).
        const activeEl = this.doc.activeElement;
        const hadInternalFocus = activeEl instanceof HTMLElement && this.rootEl.contains(activeEl);
        const focusedTestId = hadInternalFocus ? activeEl.dataset['testid'] ?? null : null;
        const focusedCardEl = hadInternalFocus ? activeEl.closest<HTMLElement>('.mj-rcp-card') : null;
        const focusedCardKey = focusedCardEl?.dataset['itemKey'] ?? null;
        const priorCards = hadInternalFocus
            ? Array.from(this.rootEl.querySelectorAll<HTMLElement>('.mj-rcp-card'))
            : [];
        const focusedCardIndex = focusedCardEl ? priorCards.indexOf(focusedCardEl) : -1;
        const focusedSectionKey = hadInternalFocus
            ? activeEl.closest<HTMLElement>('.mj-rcp-section')?.dataset['section'] ?? null
            : null;

        this.rootEl.setAttribute('aria-label', this.options.Heading || 'Related Context');
        this.headerSlotEl.replaceChildren(this.buildHeader());

        if (this.options.IsLoading) {
            this.bodySlotEl.replaceChildren(this.buildLoadingState());
        } else if (this.options.ErrorMessage) {
            this.bodySlotEl.replaceChildren(this.buildErrorState(this.options.ErrorMessage));
        } else {
            const groups = GroupRelatedContextItems(this.items);
            if (groups.length === 0) {
                this.bodySlotEl.replaceChildren(this.buildEmptyState());
            } else {
                const body = this.el('div', 'mj-rcp-sections');
                for (const group of groups) {
                    body.appendChild(this.buildSectionGroup(group));
                }
                this.bodySlotEl.replaceChildren(body);
            }
        }

        if (this.options.ClassifierModelUsed || (this.options.FilteredNoiseCount ?? 0) > 0) {
            this.footerSlotEl.replaceChildren(this.buildFooterMeta());
        } else {
            this.footerSlotEl.replaceChildren();
        }

        if (hadInternalFocus) {
            this.restoreFocusAfterRender(focusedTestId, focusedCardKey, focusedCardIndex, focusedSectionKey);
        }
    }

    private restoreFocusAfterRender(
        focusedTestId: string | null,
        focusedCardKey: string | null,
        focusedCardIndex: number,
        focusedSectionKey: string | null,
    ): void {
        if (!this.rootEl) {
            return;
        }
        const escapeAttr = (val: string): string => val.replace(/["\\]/g, '\\$&');
        const focusIfEnabled = (el: HTMLElement | null): boolean => {
            if (!el || el.hasAttribute('disabled')) {
                return false;
            }
            el.focus({ preventScroll: true });
            return true;
        };

        // 1. Exact element match by data-testid
        if (
            focusedTestId &&
            focusIfEnabled(this.rootEl.querySelector<HTMLElement>(`[data-testid="${escapeAttr(focusedTestId)}"]`))
        ) {
            return;
        }

        // 2. Same card (e.g. Confirm button removed after confirmation -> move to card's relation select or title)
        if (focusedCardKey) {
            const sameCard = this.rootEl.querySelector<HTMLElement>(
                `.mj-rcp-card[data-item-key="${escapeAttr(focusedCardKey)}"]`,
            );
            if (
                sameCard &&
                (focusIfEnabled(sameCard.querySelector<HTMLElement>('.mj-rcp-relation-select')) ||
                    focusIfEnabled(sameCard.querySelector<HTMLElement>('.mj-rcp-card-title')))
            ) {
                return;
            }
        }

        // 3. Neighbor card (e.g. card dismissed -> focus next card or previous card's title)
        const cards = Array.from(this.rootEl.querySelectorAll<HTMLElement>('.mj-rcp-card'));
        if (cards.length > 0 && focusedCardIndex >= 0) {
            const neighborCard = cards[Math.min(focusedCardIndex, cards.length - 1)] ?? null;
            if (neighborCard && focusIfEnabled(neighborCard.querySelector<HTMLElement>('.mj-rcp-card-title'))) {
                return;
            }
        }

        // 4. Same section <summary>, or first card title / refresh button in panel
        if (
            focusedSectionKey &&
            focusIfEnabled(
                this.rootEl.querySelector<HTMLElement>(
                    `.mj-rcp-section[data-section="${escapeAttr(focusedSectionKey)}"] > summary`,
                ),
            )
        ) {
            return;
        }
        if (focusIfEnabled(this.rootEl.querySelector<HTMLElement>('.mj-rcp-card-title'))) {
            return;
        }
        focusIfEnabled(this.rootEl.querySelector<HTMLElement>('[data-testid="mj-rcp-refresh-btn"]'));
    }

    private buildHeader(): HTMLElement {
        const header = this.el('header', 'mj-rcp-header');
        const titleRow = this.el('div', 'mj-rcp-header-title-row');
        const icon = this.el('i', 'fa-solid fa-wand-magic-sparkles mj-rcp-header-icon');
        icon.setAttribute('aria-hidden', 'true');
        const heading = this.el('h3', 'mj-rcp-heading', this.options.Heading || 'Related Context');
        const count = this.el('span', 'mj-rcp-count-pill', String(this.items.length));
        count.dataset['testid'] = 'mj-rcp-total-count';
        titleRow.append(icon, heading, count);
        header.appendChild(titleRow);

        if (this.options.OnRefresh) {
            const refreshBtn = this.doc.createElement('button');
            refreshBtn.type = 'button';
            refreshBtn.className = 'mj-rcp-icon-btn';
            refreshBtn.dataset['testid'] = 'mj-rcp-refresh-btn';
            refreshBtn.disabled = Boolean(this.options.IsLoading);
            refreshBtn.title = 'Refresh Related Context';
            refreshBtn.setAttribute('aria-label', 'Refresh Related Context');
            const refreshIcon = this.el(
                'i',
                this.options.IsLoading ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-rotate-right',
            );
            refreshIcon.setAttribute('aria-hidden', 'true');
            refreshBtn.appendChild(refreshIcon);
            refreshBtn.addEventListener('click', () => this.options.OnRefresh?.());
            header.appendChild(refreshBtn);
        }

        return header;
    }

    private buildStatusBanner(banner: { Message: string; Tone: 'success' | 'info' | 'error' }): HTMLElement {
        const el = this.el('div', `mj-rcp-banner mj-rcp-banner--${banner.Tone}`);
        el.dataset['testid'] = 'mj-rcp-status-banner';
        // Avoid conflicting aria-live on role="alert"; parent live slot already carries aria-live="polite".
        if (banner.Tone === 'error') {
            el.setAttribute('role', 'alert');
        } else {
            el.setAttribute('role', 'status');
        }

        const iconClass =
            banner.Tone === 'success'
                ? 'fa-solid fa-circle-check'
                : banner.Tone === 'error'
                  ? 'fa-solid fa-circle-exclamation'
                  : 'fa-solid fa-circle-info';
        const icon = this.el('i', iconClass);
        icon.setAttribute('aria-hidden', 'true');
        el.append(icon, this.el('span', 'mj-rcp-banner-text', banner.Message));

        if (banner.Tone === 'error') {
            const closeBtn = this.doc.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'mj-rcp-btn mj-rcp-btn--dismiss';
            closeBtn.setAttribute('aria-label', 'Dismiss error banner');
            const xIcon = this.el('i', 'fa-solid fa-xmark');
            xIcon.setAttribute('aria-hidden', 'true');
            closeBtn.appendChild(xIcon);
            closeBtn.addEventListener('click', () => this.clearStatusBanner());
            el.appendChild(closeBtn);
        }
        return el;
    }

    private buildLoadingState(): HTMLElement {
        const wrap = this.el('div', 'mj-rcp-loading');
        wrap.dataset['testid'] = 'mj-rcp-loading';
        wrap.setAttribute('aria-busy', 'true');
        for (let i = 0; i < 3; i++) {
            const skel = this.el('div', 'mj-rcp-skeleton-card');
            skel.append(
                this.el('div', 'mj-rcp-skeleton-line mj-rcp-skeleton-line--short'),
                this.el('div', 'mj-rcp-skeleton-line mj-rcp-skeleton-line--wide'),
                this.el('div', 'mj-rcp-skeleton-line mj-rcp-skeleton-line--mid'),
            );
            wrap.appendChild(skel);
        }
        return wrap;
    }

    private buildErrorState(message: string): HTMLElement {
        const wrap = this.el('div', 'mj-rcp-empty mj-rcp-empty--error');
        wrap.dataset['testid'] = 'mj-rcp-error';
        const icon = this.el('i', 'fa-solid fa-triangle-exclamation');
        icon.setAttribute('aria-hidden', 'true');
        wrap.append(icon, this.el('span', 'mj-rcp-empty-text', message));
        if (this.options.OnRefresh) {
            const retry = this.doc.createElement('button');
            retry.type = 'button';
            retry.className = 'mj-rcp-btn mj-rcp-btn--ghost';
            retry.textContent = 'Retry';
            retry.addEventListener('click', () => this.options.OnRefresh?.());
            wrap.appendChild(retry);
        }
        return wrap;
    }

    private buildEmptyState(): HTMLElement {
        const wrap = this.el('div', 'mj-rcp-empty');
        wrap.dataset['testid'] = 'mj-rcp-empty';
        const icon = this.el('i', 'fa-solid fa-diagram-project');
        icon.setAttribute('aria-hidden', 'true');
        wrap.append(
            icon,
            this.el(
                'span',
                'mj-rcp-empty-text',
                this.options.EmptyMessage || 'No related issues, docs, or policies surfaced yet.',
            ),
        );
        return wrap;
    }

    private buildSectionGroup(group: RelatedContextSectionGroup): HTMLElement {
        const details = this.doc.createElement('details');
        details.className = 'mj-rcp-section';
        details.dataset['section'] = group.Meta.Key;
        details.dataset['testid'] = `mj-rcp-section-${group.Meta.Key}`;
        details.open = !this.collapsedSections.has(group.Meta.Key);
        details.addEventListener('toggle', () => {
            if (details.open) {
                this.collapsedSections.delete(group.Meta.Key);
            } else {
                this.collapsedSections.add(group.Meta.Key);
            }
        });

        // Modern Web Guidance: no heading element inside <summary> so screen readers preserve native button semantics.
        const summary = this.doc.createElement('summary');
        summary.className = 'mj-rcp-section-summary';
        const secIcon = this.el('i', `${group.Meta.Icon} mj-rcp-section-icon`);
        secIcon.setAttribute('aria-hidden', 'true');
        const label = this.el('span', 'mj-rcp-section-title', group.Meta.Title);
        const pill = this.el('span', 'mj-rcp-section-count', String(group.Items.length));
        summary.append(secIcon, label, pill);
        details.appendChild(summary);

        const list = this.el('div', 'mj-rcp-card-list');
        for (const item of group.Items) {
            list.appendChild(this.buildItemCard(item));
        }
        details.appendChild(list);
        return details;
    }

    private buildItemCard(item: RelatedContextPanelItem): HTMLElement {
        const isBusy = this.busyKeys.has(item.Key);
        const card = this.el(
            'article',
            `mj-rcp-card${item.IsConfirmed ? ' is-confirmed' : ''}${isBusy ? ' is-busy' : ''}`,
        );
        card.dataset['itemKey'] = item.Key;
        card.dataset['testid'] = `mj-rcp-card-${this.toSafeTestId(item.RecordID)}`;
        card.dataset['relationType'] = item.RelationType;
        card.dataset['confirmed'] = item.IsConfirmed ? 'true' : 'false';

        // Row 1: Entity/source badge + Epistemic tier chip + Confidence/Confirmed indicator
        const metaRow = this.el('div', 'mj-rcp-card-meta');

        const sourceBadge = this.el('span', 'mj-rcp-source-badge');
        const srcIcon = this.el('i', ResolveRelatedContextItemIcon(item));
        srcIcon.setAttribute('aria-hidden', 'true');
        sourceBadge.append(srcIcon, this.el('span', 'mj-rcp-source-name', item.EntityDisplayName || item.EntityName));

        const epistemic = GetRelatedContextEpistemicBadge(item.EpistemicTier);
        const tierBadge = this.el('span', `mj-rcp-tier-badge mj-rcp-tier-badge--${epistemic.ToneClass}`);
        tierBadge.dataset['testid'] = `mj-rcp-tier-${epistemic.ToneClass}`;
        const tierIcon = this.el('i', epistemic.Icon);
        tierIcon.setAttribute('aria-hidden', 'true');
        tierBadge.append(tierIcon, this.el('span', undefined, epistemic.Label));

        metaRow.append(sourceBadge, tierBadge);

        if (item.IsConfirmed) {
            const relMeta = GetRelatedContextRelationMeta(item.EdgeTypeName ?? item.RelationType);
            const confirmedChip = this.el('span', 'mj-rcp-confirmed-chip');
            confirmedChip.dataset['testid'] = 'mj-rcp-confirmed-badge';
            const checkIcon = this.el('i', 'fa-solid fa-circle-check');
            checkIcon.setAttribute('aria-hidden', 'true');
            confirmedChip.append(
                checkIcon,
                this.el(
                    'span',
                    undefined,
                    `Confirmed · ${relMeta.ShortLabel} · ${FormatRelatedContextWeight(item.Weight)}`,
                ),
            );
            metaRow.appendChild(confirmedChip);
        } else {
            const confChip = this.el(
                'span',
                'mj-rcp-confidence-chip',
                FormatRelatedContextConfidence(item.Confidence),
            );
            confChip.title = `Decision Model confidence: ${FormatRelatedContextConfidence(item.Confidence)}`;
            metaRow.appendChild(confChip);
        }

        card.appendChild(metaRow);

        // Row 2: Title (triggers instant preview, or Open for non-ExternalStorageFile items)
        const titleBtn = this.doc.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'mj-rcp-card-title';
        titleBtn.textContent = item.Title;
        titleBtn.dataset['testid'] = `mj-rcp-title-${this.toSafeTestId(item.RecordID)}`;
        titleBtn.title = this.options.OnPreviewItem ? `Preview ${item.Title}` : item.Title;
        titleBtn.addEventListener('click', () => {
            if (this.options.OnPreviewItem) {
                this.options.OnPreviewItem(item, this.readRect(titleBtn), titleBtn);
            } else if (item.TargetKind !== 'ExternalStorageFile') {
                this.options.OnOpenItem?.(item);
            }
        });
        card.appendChild(titleBtn);

        // Row 3: 1-line Decision Model rationale
        if (item.Rationale?.trim()) {
            const rationale = this.el('p', 'mj-rcp-card-rationale', item.Rationale.trim());
            rationale.dataset['testid'] = 'mj-rcp-rationale';
            card.appendChild(rationale);
        }

        // Optional sub-caption (Storage Path or Graph Name)
        const provenanceSub = item.StoragePath?.trim() || item.GraphName?.trim();
        if (provenanceSub) {
            const sub = this.el('div', 'mj-rcp-card-provenance');
            const subIcon = this.el(
                'i',
                item.StoragePath ? 'fa-solid fa-folder-open' : 'fa-solid fa-diagram-project',
            );
            subIcon.setAttribute('aria-hidden', 'true');
            sub.append(subIcon, this.el('span', 'mj-rcp-card-provenance-text', provenanceSub));
            card.appendChild(sub);
        }

        // Row 4: Action bar (Preview, Open, Relation-Type Picker + Confirm/Update, Dismiss)
        card.appendChild(this.buildActionRow(item, isBusy));
        return card;
    }

    private buildActionRow(item: RelatedContextPanelItem, isBusy: boolean): HTMLElement {
        const row = this.el('div', 'mj-rcp-card-actions');

        const navGroup = this.el('div', 'mj-rcp-actions-left');
        if (this.options.OnPreviewItem) {
            const previewBtn = this.doc.createElement('button');
            previewBtn.type = 'button';
            previewBtn.className = 'mj-rcp-btn mj-rcp-btn--ghost';
            previewBtn.dataset['testid'] = `mj-rcp-preview-${this.toSafeTestId(item.RecordID)}`;
            const prevIcon = this.el('i', 'fa-solid fa-eye');
            prevIcon.setAttribute('aria-hidden', 'true');
            previewBtn.append(prevIcon, this.el('span', undefined, 'Preview'));
            previewBtn.addEventListener('click', () => {
                this.options.OnPreviewItem?.(item, this.readRect(previewBtn), previewBtn);
            });
            navGroup.appendChild(previewBtn);
        }

        // Do not show entity-record Open on ExternalStorageFile pointers (RecordID is a storage object key, not a File Storage Account row).
        if (this.options.OnOpenItem && item.TargetKind !== 'ExternalStorageFile') {
            const openBtn = this.doc.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'mj-rcp-btn mj-rcp-btn--ghost';
            openBtn.dataset['testid'] = `mj-rcp-open-${this.toSafeTestId(item.RecordID)}`;
            const openIcon = this.el('i', 'fa-solid fa-arrow-up-right-from-square');
            openIcon.setAttribute('aria-hidden', 'true');
            openBtn.append(openIcon, this.el('span', undefined, 'Open'));
            openBtn.addEventListener('click', () => this.options.OnOpenItem?.(item));
            navGroup.appendChild(openBtn);
        }
        row.appendChild(navGroup);

        const feedbackGroup = this.el('div', 'mj-rcp-actions-right');
        const selectedRel = this.getSelectedRelationType(item);
        const persistedRel = this.resolvePersistedSelectableRelation(item);
        const hasPendingRelationChange = item.IsConfirmed && selectedRel !== persistedRel;

        if (this.options.OnConfirm) {
            const select = this.doc.createElement('select');
            select.className = 'mj-rcp-relation-select';
            select.dataset['testid'] = `mj-rcp-rel-select-${this.toSafeTestId(item.RecordID)}`;
            select.setAttribute('aria-label', `Relation type for ${item.Title}`);
            select.disabled = isBusy;
            for (const opt of RELATED_CONTEXT_RELATION_OPTIONS) {
                const optionEl = this.doc.createElement('option');
                optionEl.value = opt.Value;
                optionEl.textContent = opt.Label;
                optionEl.selected = opt.Value === selectedRel;
                select.appendChild(optionEl);
            }
            // Keyboard-safe: changing <select> never fires network writes mid-arrowing; confirmed items show an explicit Update button.
            select.addEventListener('change', () => {
                const matched = RELATED_CONTEXT_RELATION_OPTIONS.find((opt) => opt.Value === select.value);
                if (!matched) {
                    return;
                }
                this.selectedRelationByKey.set(item.Key, matched.Value);
                if (item.IsConfirmed) {
                    this.renderHeaderAndBody();
                }
            });
            feedbackGroup.appendChild(select);

            if (!item.IsConfirmed || hasPendingRelationChange) {
                const confirmBtn = this.doc.createElement('button');
                confirmBtn.type = 'button';
                confirmBtn.className = 'mj-rcp-btn mj-rcp-btn--confirm';
                confirmBtn.dataset['testid'] = `mj-rcp-confirm-${this.toSafeTestId(item.RecordID)}`;
                confirmBtn.disabled = isBusy;
                const checkIcon = this.el('i', isBusy ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-check');
                checkIcon.setAttribute('aria-hidden', 'true');
                confirmBtn.append(checkIcon, this.el('span', undefined, item.IsConfirmed ? 'Update' : 'Confirm'));
                confirmBtn.addEventListener('click', () => {
                    const chosen = this.getSelectedRelationType(item);
                    void this.handleConfirm(item, chosen);
                });
                feedbackGroup.appendChild(confirmBtn);
            }
        }

        if (this.options.OnDismiss) {
            const dismissBtn = this.doc.createElement('button');
            dismissBtn.type = 'button';
            dismissBtn.className = 'mj-rcp-btn mj-rcp-btn--dismiss';
            dismissBtn.dataset['testid'] = `mj-rcp-dismiss-${this.toSafeTestId(item.RecordID)}`;
            dismissBtn.disabled = isBusy;
            dismissBtn.title = `Dismiss ${item.Title}`;
            dismissBtn.setAttribute('aria-label', `Dismiss ${item.Title}`);
            const xIcon = this.el('i', 'fa-solid fa-xmark');
            xIcon.setAttribute('aria-hidden', 'true');
            dismissBtn.appendChild(xIcon);
            dismissBtn.addEventListener('click', () => {
                void this.handleDismiss(item);
            });
            feedbackGroup.appendChild(dismissBtn);
        }

        row.appendChild(feedbackGroup);
        return row;
    }

    private buildFooterMeta(): HTMLElement {
        const footer = this.el('footer', 'mj-rcp-footer');
        if (this.options.ClassifierModelUsed) {
            const modelChip = this.el('span', 'mj-rcp-footer-chip');
            const chipIcon = this.el('i', 'fa-solid fa-microchip');
            chipIcon.setAttribute('aria-hidden', 'true');
            modelChip.append(chipIcon, this.el('span', undefined, this.options.ClassifierModelUsed));
            footer.appendChild(modelChip);
        }
        const noise = this.options.FilteredNoiseCount ?? 0;
        if (noise > 0) {
            footer.appendChild(
                this.el('span', 'mj-rcp-footer-noise', `${noise} noise ${noise === 1 ? 'candidate' : 'candidates'} filtered`),
            );
        }
        return footer;
    }

    private resolvePersistedSelectableRelation(item: RelatedContextPanelItem): RelatedContextSelectableRelationType {
        const match = RELATED_CONTEXT_RELATION_OPTIONS.find(
            (o) => o.Value.toLowerCase() === (item.EdgeTypeName ?? item.RelationType).toLowerCase(),
        );
        return match ? match.Value : 'ConfirmedRelated';
    }

    private getSelectedRelationType(item: RelatedContextPanelItem): RelatedContextSelectableRelationType {
        return this.selectedRelationByKey.get(item.Key) ?? this.resolvePersistedSelectableRelation(item);
    }

    private async handleConfirm(
        item: RelatedContextPanelItem,
        edgeTypeName: RelatedContextSelectableRelationType,
    ): Promise<void> {
        if (this.isDestroyed || this.busyKeys.has(item.Key) || !this.options.OnConfirm) {
            return;
        }
        const beforeArgs: BeforeRelatedContextConfirmEventArgs = {
            Item: item,
            EdgeTypeName: edgeTypeName,
            Cancel: false,
        };
        this.options.OnBeforeConfirm?.(beforeArgs);
        if (beforeArgs.Cancel) {
            this.selectedRelationByKey.delete(item.Key);
            this.renderHeaderAndBody();
            return;
        }

        const gen = this.itemsGeneration;
        const originalItem = item;
        this.busyKeys.add(item.Key);
        this.items = ApplyRelatedContextConfirm(this.items, item.Key, edgeTypeName, DEFAULT_CONFIRMED_WEIGHT, item.EdgeID);
        this.renderHeaderAndBody();

        try {
            const result = await this.options.OnConfirm({ Item: originalItem, EdgeTypeName: edgeTypeName });
            if (this.isDestroyed || this.itemsGeneration !== gen) {
                return;
            }
            this.busyKeys.delete(item.Key);
            if (!result.Success) {
                this.items = this.items.map((cur) => (cur.Key === item.Key ? originalItem : cur));
                this.selectedRelationByKey.delete(item.Key);
                this.setStatusBanner(result.ErrorMessage || 'Could not confirm link.', 'error');
                this.renderHeaderAndBody();
                return;
            }
            const trimmedServerEdge = result.EdgeTypeName?.trim();
            const finalRel: RelatedContextPanelRelationType = trimmedServerEdge
                ? GetRelatedContextRelationMeta(trimmedServerEdge).Value
                : edgeTypeName;
            const finalWeight = typeof result.Weight === 'number' ? result.Weight : DEFAULT_CONFIRMED_WEIGHT;
            // Per-key transition against current `this.items` (never clobbers concurrent mutations on other keys).
            this.items = ApplyRelatedContextConfirm(this.items, item.Key, finalRel, finalWeight, result.EdgeID);
            const selectableMatch = RELATED_CONTEXT_RELATION_OPTIONS.find(
                (o) => o.Value.toLowerCase() === finalRel.toLowerCase(),
            );
            if (selectableMatch) {
                this.selectedRelationByKey.set(item.Key, selectableMatch.Value);
            }
            const relMeta = GetRelatedContextRelationMeta(finalRel);
            this.setStatusBanner(
                `Confirmed "${originalItem.Title}" as ${relMeta.Label} (${FormatRelatedContextWeight(finalWeight)}).`,
                'success',
            );
            const updatedItem = this.items.find((i) => i.Key === item.Key) ?? originalItem;
            this.options.OnAfterConfirm?.(updatedItem, result);
            this.renderHeaderAndBody();
        } catch (err: unknown) {
            if (this.isDestroyed || this.itemsGeneration !== gen) {
                return;
            }
            this.busyKeys.delete(item.Key);
            this.items = this.items.map((cur) => (cur.Key === item.Key ? originalItem : cur));
            this.selectedRelationByKey.delete(item.Key);
            this.setStatusBanner(err instanceof Error ? err.message : 'Failed confirming related context link.', 'error');
            this.renderHeaderAndBody();
        }
    }

    private async handleDismiss(item: RelatedContextPanelItem): Promise<void> {
        if (this.isDestroyed || this.busyKeys.has(item.Key) || !this.options.OnDismiss) {
            return;
        }
        const beforeArgs: BeforeRelatedContextDismissEventArgs = {
            Item: item,
            Cancel: false,
        };
        this.options.OnBeforeDismiss?.(beforeArgs);
        if (beforeArgs.Cancel) {
            return;
        }

        const gen = this.itemsGeneration;
        const originalItem = item;
        const originalIndex = this.items.findIndex((i) => i.Key === item.Key);
        this.busyKeys.add(item.Key);
        this.items = ApplyRelatedContextDismiss(this.items, item.Key);
        this.renderHeaderAndBody();

        try {
            const result = await this.options.OnDismiss({ Item: originalItem });
            if (this.isDestroyed || this.itemsGeneration !== gen) {
                return;
            }
            this.busyKeys.delete(item.Key);
            if (!result.Success) {
                this.reinsertItemIfMissing(originalItem, originalIndex);
                this.setStatusBanner(result.ErrorMessage || 'Could not dismiss suggestion.', 'error');
                this.renderHeaderAndBody();
                return;
            }
            this.selectedRelationByKey.delete(item.Key);
            this.setStatusBanner(`Dismissed "${originalItem.Title}" — hidden from future suggestions.`, 'info');
            this.options.OnAfterDismiss?.(originalItem, result);
            this.renderHeaderAndBody();
        } catch (err: unknown) {
            if (this.isDestroyed || this.itemsGeneration !== gen) {
                return;
            }
            this.busyKeys.delete(item.Key);
            this.reinsertItemIfMissing(originalItem, originalIndex);
            this.setStatusBanner(err instanceof Error ? err.message : 'Failed dismissing suggestion.', 'error');
            this.renderHeaderAndBody();
        }
    }

    private reinsertItemIfMissing(item: RelatedContextPanelItem, index: number): void {
        if (this.items.some((i) => i.Key === item.Key)) {
            return;
        }
        const next = [...this.items];
        const insertAt = index >= 0 ? Math.min(index, next.length) : next.length;
        next.splice(insertAt, 0, item);
        this.items = next;
    }

    private readRect(el: HTMLElement): RecordPreviewAnchorRect {
        const r = el.getBoundingClientRect();
        return {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
        };
    }

    private toSafeTestId(raw: string): string {
        return raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    }

    private el<K extends keyof HTMLElementTagNameMap>(
        tag: K,
        className?: string,
        text?: string,
    ): HTMLElementTagNameMap[K] {
        const node = this.doc.createElement(tag);
        if (className) {
            node.className = className;
        }
        if (text !== undefined) {
            node.textContent = text;
        }
        return node;
    }
}
