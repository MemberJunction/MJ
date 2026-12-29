/**
 * @fileoverview Cohesive L1 bridge mounting MJ's reusable {@link MJRelatedContextPanelController}
 * and {@link MJRecordPreviewPopoverController} inside the Unified Inbox right rail alongside
 * Connected Records.
 *
 * Strictly zero MJ Core or framework dependencies — communicates exclusively via typed host
 * callbacks (`OnLoadRelatedContext`, `OnConfirmRelatedContext`, `OnDismissRelatedContext`,
 * `OnResolveHovercard`, `OnRecordOpenRequested`).
 *
 * @module @memberjunction/inbox-core/dom
 */

import {
  FormatRelatedContextConfidence,
  GetRelatedContextEpistemicBadge,
  GetRelatedContextRelationMeta,
  ResolveRelatedContextItemIcon,
  type RecordPreviewAnchorRect,
  type RecordPreviewData,
  type RecordPreviewFieldItemCore,
  type RelatedContextConfirmRequest,
  type RelatedContextConfirmResult,
  type RelatedContextDismissRequest,
  type RelatedContextDismissResult,
  type RelatedContextPanelItem,
} from '@memberjunction/record-preview-core';
import {
  MJRecordPreviewPopoverController,
  MJRelatedContextPanelController,
} from '@memberjunction/record-preview-core/dom';
import { ExcludeInboxRailDuplicates, SelectInboxRelatedMentions, InboxTargetAliases } from '../engines/connected-records.engine.js';
import { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import type { InboxEntityLinkModel, InboxHovercardModel } from '../types/inbox-models.js';
import { CreateEl, InboxDomListenerBag, InboxIdsEqual } from './dom-helpers.js';

/** Result returned by host `OnLoadRelatedContext` adapters (`Graph.GetRelatedContext`). */
export interface InboxRelatedContextLoadResult {
  readonly Success: boolean;
  readonly Items: ReadonlyArray<RelatedContextPanelItem>;
  readonly ClassifierModelUsed?: string | null;
  readonly FilteredNoiseCount?: number;
  readonly ErrorMessage?: string;
}

/** Host callbacks wired by {@link MJInboxWorkspaceController} into {@link InboxRelatedContextBridge}. */
export interface InboxRelatedContextBridgeCallbacks {
  OnLoadRelatedContext?: (
    threadID: string,
    options?: { BypassCache?: boolean },
  ) => Promise<InboxRelatedContextLoadResult>;
  OnConfirmRelatedContext?: (
    threadID: string,
    request: RelatedContextConfirmRequest,
  ) => Promise<RelatedContextConfirmResult>;
  OnDismissRelatedContext?: (
    threadID: string,
    request: RelatedContextDismissRequest,
  ) => Promise<RelatedContextDismissResult>;
  OnSubmitMentionFeedback?: (linkID: string, feedback: 'Confirm' | 'Dismiss') => Promise<boolean>;
  OnResolveHovercard?: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/**
 * Owns the persistent Right Rail `MJRelatedContextPanelController` and instant
 * `MJRecordPreviewPopoverController` for the active Inbox thread.
 */
export class InboxRelatedContextBridge {
  private slotEl: HTMLElement | null = null;
  private popoverHostEl: HTMLElement | null = null;
  private panelCtrl: MJRelatedContextPanelController | null = null;
  private popoverCtrl: MJRecordPreviewPopoverController | null = null;
  private callbacks: InboxRelatedContextBridgeCallbacks = {};
  private railLinks: readonly InboxEntityLinkModel[] = [];
  private railSignature = '';
  private hasSuggestions = false;
  private activeThreadId: string | null = null;
  private loadedThreadId: string | null = null;
  private attemptedThreadId: string | null = null;
  private inFlightThreadId: string | null = null;
  private dirty = false;
  private pendingBypassCache = false;
  private revocationEpoch = 0;
  private readonly fetchedEpochByThread = new Map<string, number>();
  private invalidationScheduled = false;
  private collapsed = false;
  private loadSeq = 0;
  private previewSeq = 0;
  private isDestroyed = false;
  private readonly listeners = new InboxDomListenerBag();

  public Mount(slotEl: HTMLElement, callbacks: InboxRelatedContextBridgeCallbacks): void {
    this.Destroy();
    this.isDestroyed = false;
    this.slotEl = slotEl;
    this.callbacks = callbacks;

    const doc = slotEl.ownerDocument;
    const panelHost = CreateEl(doc, 'div', 'mj-inbox-related-context-host');
    this.popoverHostEl = CreateEl(doc, 'div', 'mj-inbox-related-context-popover-host');
    this.popoverHostEl.style.display = 'contents';
    slotEl.append(panelHost, this.popoverHostEl);

    this.panelCtrl = new MJRelatedContextPanelController(panelHost, {
      Heading: 'Related Context',
      Items: [],
      IsLoading: false,
      OnConfirm: callbacks.OnConfirmRelatedContext
        ? (req) => this.handleConfirm(req)
        : undefined,
      OnDismiss: callbacks.OnDismissRelatedContext
        ? (req) => this.handleDismiss(req)
        : undefined,
      OnPreviewItem: (item, rect) => {
        void this.openPreview(item, rect);
      },
      OnOpenItem: (item) => this.openItem(item, false),
      OnRefresh: () => {
        if (this.activeThreadId) {
          void this.loadForThread(this.activeThreadId, true);
        }
      },
    });

    this.popoverCtrl = new MJRecordPreviewPopoverController(this.popoverHostEl, {
      Summary: null,
      Visible: false,
      OnClose: () => this.ClosePreview(),
    });

    this.listeners.Add(
      doc,
      'pointerdown',
      (evt) => {
        const target = evt.target as Node | null;
        if (!target) return;
        if (this.popoverHostEl?.contains(target) || this.slotEl?.contains(target)) {
          return;
        }
        this.ClosePreview();
      },
      { capture: true },
    );

    this.syncVisibility();
  }

  public UpdateCallbacks(callbacks: InboxRelatedContextBridgeCallbacks): void {
    this.callbacks = callbacks;
    this.panelCtrl?.Update({
      OnConfirm: callbacks.OnConfirmRelatedContext
        ? (req) => this.handleConfirm(req)
        : undefined,
      OnDismiss: callbacks.OnDismissRelatedContext
        ? (req) => this.handleDismiss(req)
        : undefined,
    });
    this.syncVisibility();
  }

  public Sync(threadId: string | null, inspectorCollapsed: boolean, links: readonly InboxEntityLinkModel[] = []): void {
    // The semantic row owns the target (and its storage alias) even if the graph loaded first.
    const signature = JSON.stringify(links.map(link => [link.State, link.SourceOrigin, ...InboxTargetAliases(link)]));
    if (signature !== this.railSignature) {
      this.railSignature = signature;
      this.railLinks = links;
      this.hasSuggestions = SelectInboxRelatedMentions(links).length > 0;
      this.panelCtrl?.Update({
        Heading: this.hasSuggestions ? 'More Related Context' : 'Related Context',
        Items: ExcludeInboxRailDuplicates(this.panelCtrl.GetItems(), links),
      });
    }
    this.collapsed = inspectorCollapsed;
    const threadChanged = !InboxIdsEqual(this.activeThreadId, threadId);
    this.activeThreadId = threadId;
    this.syncVisibility();

    if (threadChanged) {
      this.ClosePreview();
      this.loadedThreadId = null;
      this.attemptedThreadId = null;
      this.inFlightThreadId = null;
      this.dirty = Boolean(threadId);
      this.pendingBypassCache = false;
      this.loadSeq++;
      // Unconditionally clear prior thread's items immediately — even when inspector is collapsed!
      this.panelCtrl?.Update({
        Items: [],
        IsLoading: false,
        ErrorMessage: null,
        ClassifierModelUsed: null,
        FilteredNoiseCount: 0,
      });
    }

    const alreadyAttempted = InboxIdsEqual(this.attemptedThreadId, threadId);
    const alreadyInFlight = InboxIdsEqual(this.inFlightThreadId, threadId);
    if (
      !inspectorCollapsed &&
      threadId &&
      this.callbacks.OnLoadRelatedContext &&
      (this.dirty || (!alreadyAttempted && !alreadyInFlight))
    ) {
      this.dirty = false;
      void this.loadForThread(threadId, false);
    }
  }

  /**
   * Invalidates loaded Related Context when a global revocation occurs (`recordKey` omitted),
   * when a load is currently in flight, or when `recordKey` matches a currently surfaced item.
   * Preserves `BypassCache: true` across collapsed/syncView races and coalesces rapid calls in a microtask.
   */
  public Invalidate(recordKey?: string, options?: { KeepPreviewOpen?: boolean }): void {
    const hasInFlightLoad = Boolean(this.inFlightThreadId);
    if (recordKey && recordKey.trim() && !hasInFlightLoad) {
      const normalized = recordKey.trim().toLowerCase();
      const items = this.panelCtrl?.GetItems() ?? [];
      const matchesLoaded = items.some((item) => {
        const entityPair = `${item.EntityName.trim().toLowerCase()}|${item.RecordID.trim().toLowerCase()}`;
        return (
          item.Key.toLowerCase() === normalized ||
          entityPair === normalized ||
          item.RecordID.trim().toLowerCase() === normalized ||
          entityPair.includes(normalized)
        );
      });
      if (!matchesLoaded) {
        return;
      }
    }

    if (!options?.KeepPreviewOpen) {
      this.ClosePreview();
    }
    if (!recordKey || !recordKey.trim()) {
      // Global revocation signal: advance epoch so ANY thread opened afterward bypasses pre-revocation server cache once.
      this.revocationEpoch++;
    }
    this.dirty = true;
    this.pendingBypassCache = true;
    this.loadedThreadId = null;
    this.attemptedThreadId = null;
    if (hasInFlightLoad) {
      // Cancel any in-flight pre-revocation response immediately so it can never land.
      this.inFlightThreadId = null;
      this.loadSeq++;
    }
    if (this.collapsed) {
      // Clear stale/revoked items immediately while collapsed so expanding always reloads fresh with BypassCache: true.
      this.loadSeq++;
      this.panelCtrl?.Update({
        Items: [],
        IsLoading: false,
        ErrorMessage: null,
        ClassifierModelUsed: null,
        FilteredNoiseCount: 0,
      });
      return;
    }

    if (!this.invalidationScheduled && this.activeThreadId && this.callbacks.OnLoadRelatedContext) {
      this.invalidationScheduled = true;
      queueMicrotask(() => {
        this.invalidationScheduled = false;
        if (!this.isDestroyed && !this.collapsed && this.activeThreadId && this.dirty) {
          this.dirty = false;
          void this.loadForThread(this.activeThreadId, true);
        }
      });
    }
  }

  public ClosePreview(): void {
    this.previewSeq++;
    this.popoverCtrl?.Update({ Visible: false, Summary: null });
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.loadSeq++;
    this.previewSeq++;
    this.invalidationScheduled = false;
    this.dirty = false;
    this.pendingBypassCache = false;
    this.revocationEpoch = 0;
    this.fetchedEpochByThread.clear();
    this.railLinks = [];
    this.railSignature = '';
    this.hasSuggestions = false;
    this.loadedThreadId = null;
    this.attemptedThreadId = null;
    this.inFlightThreadId = null;
    this.listeners.Clear();
    this.popoverCtrl?.Destroy();
    this.panelCtrl?.Destroy();
    this.popoverCtrl = null;
    this.panelCtrl = null;
    this.slotEl?.replaceChildren();
    this.slotEl = null;
    this.popoverHostEl = null;
    this.activeThreadId = null;
  }

  private syncVisibility(): void {
    if (!this.slotEl) return;
    const shouldShow =
      !this.collapsed &&
      Boolean(this.activeThreadId) &&
      Boolean(this.callbacks.OnLoadRelatedContext);
    this.slotEl.hidden = !shouldShow || (this.hasSuggestions && !this.panelCtrl?.GetItems().length);
  }

  private async loadForThread(threadId: string, bypassCache: boolean): Promise<void> {
    const loader = this.callbacks.OnLoadRelatedContext;
    if (!loader || this.isDestroyed) return;
    const threadKey = threadId.trim().toLowerCase();
    const lastFetchedEpoch = this.fetchedEpochByThread.get(threadKey) ?? 0;
    const needsPostRevocationBypass = this.revocationEpoch > 0 && lastFetchedEpoch < this.revocationEpoch;
    const effectiveBypass = bypassCache || this.pendingBypassCache || needsPostRevocationBypass;
    const epochAtStart = this.revocationEpoch;
    this.pendingBypassCache = false;
    const seq = ++this.loadSeq;
    this.inFlightThreadId = threadId;
    this.panelCtrl?.Update({ IsLoading: true, ErrorMessage: null });

    try {
      const res = await loader(threadId, { BypassCache: effectiveBypass });
      if (this.isDestroyed || seq !== this.loadSeq || !InboxIdsEqual(this.activeThreadId, threadId)) {
        return;
      }
      this.inFlightThreadId = null;
      this.attemptedThreadId = threadId;
      if (!res.Success) {
        this.loadedThreadId = null;
        this.dirty = false;
        this.panelCtrl?.Update({
          IsLoading: false,
          Items: ExcludeInboxRailDuplicates(res.Items ?? [], this.railLinks),
          ErrorMessage: res.ErrorMessage || 'Could not load related context.',
          ClassifierModelUsed: res.ClassifierModelUsed ?? null,
          FilteredNoiseCount: res.FilteredNoiseCount ?? 0,
        });
        return;
      }
      this.fetchedEpochByThread.set(threadKey, epochAtStart);
      this.loadedThreadId = threadId;
      this.dirty = false;
      this.panelCtrl?.Update({
        IsLoading: false,
        Items: ExcludeInboxRailDuplicates(res.Items, this.railLinks),
        ErrorMessage: null,
        ClassifierModelUsed: res.ClassifierModelUsed ?? null,
        FilteredNoiseCount: res.FilteredNoiseCount ?? 0,
      });
    } catch (err: unknown) {
      if (this.isDestroyed || seq !== this.loadSeq || !InboxIdsEqual(this.activeThreadId, threadId)) {
        return;
      }
      this.inFlightThreadId = null;
      this.loadedThreadId = null;
      this.attemptedThreadId = threadId;
      this.dirty = false;
      this.panelCtrl?.Update({
        IsLoading: false,
        Items: [],
        ErrorMessage: err instanceof Error ? err.message : 'Failed loading related context.',
      });
    } finally {
      this.syncVisibility();
    }
  }

  /** A graph action may already be queued when thread hydration supplies the exact occurrence. */
  private routeMention(item: RelatedContextPanelItem, feedback: 'Confirm' | 'Dismiss'): Promise<RelatedContextDismissResult> | null {
    const aliases = new Set(InboxTargetAliases(item));
    const link = this.railLinks.find(candidate =>
      candidate.SourceOrigin === 'SemanticSpan' && candidate.State === 'Active' &&
      InboxTargetAliases(candidate).some(alias => aliases.has(alias)));
    if (!link) return null;
    const submit = this.callbacks.OnSubmitMentionFeedback;
    if (!submit) return Promise.resolve({ Success: false, ErrorMessage: 'Link feedback is unavailable.' });
    return submit(link.ID, feedback).then(Success => ({ Success }));
  }

  private async handleConfirm(request: RelatedContextConfirmRequest): Promise<RelatedContextConfirmResult> {
    const mention = this.routeMention(request.Item, 'Confirm');
    if (mention) return mention;
    if (!this.activeThreadId || !this.callbacks.OnConfirmRelatedContext) {
      return { Success: false, ErrorMessage: 'No active thread selected.' };
    }
    return this.callbacks.OnConfirmRelatedContext(this.activeThreadId, request);
  }

  private async handleDismiss(request: RelatedContextDismissRequest): Promise<RelatedContextDismissResult> {
    const mention = this.routeMention(request.Item, 'Dismiss');
    if (mention) return mention;
    if (!this.activeThreadId || !this.callbacks.OnDismissRelatedContext) {
      return { Success: false, ErrorMessage: 'No active thread selected.' };
    }
    return this.callbacks.OnDismissRelatedContext(this.activeThreadId, request);
  }

  private openItem(item: RelatedContextPanelItem, openInNewTab: boolean): void {
    // ExternalStorageFile RecordID is a provider object key, not a File Storage Account row ID.
    if (item.TargetKind === 'ExternalStorageFile') {
      return;
    }
    this.callbacks.OnRecordOpenRequested?.(
      new RecordOpenRequestedEventArgs(
        item.EntityName,
        item.RecordID,
        item.EntityID ?? null,
        openInNewTab,
      ),
    );
  }

  private async openPreview(item: RelatedContextPanelItem, anchorRect: RecordPreviewAnchorRect): Promise<void> {
    if (!this.popoverCtrl || this.isDestroyed) return;
    const seq = ++this.previewSeq;
    const shouldResolveLive =
      Boolean(this.callbacks.OnResolveHovercard) &&
      item.TargetKind !== 'ExternalStorageFile' &&
      Boolean(item.EntityID?.trim());

    // For live-resolvable records, show minimal header-only loading shell (NEVER expose cached excerpt before live RLS passes).
    const initialSummary = shouldResolveLive
      ? this.buildMinimalPreview(item, null, [])
      : this.buildDirectPreview(item);

    const onNavigate =
      item.TargetKind === 'ExternalStorageFile'
        ? undefined
        : (_evt: unknown, mouse: MouseEvent) => {
            this.openItem(item, Boolean(mouse.ctrlKey || mouse.metaKey || mouse.shiftKey));
            this.ClosePreview();
          };

    this.popoverCtrl.Update({
      Summary: initialSummary,
      AnchorRect: anchorRect,
      Visible: true,
      IsLoading: shouldResolveLive,
      OnClose: () => this.ClosePreview(),
      OnNavigate: onNavigate,
    });

    if (!shouldResolveLive || !this.callbacks.OnResolveHovercard) {
      return;
    }

    try {
      const syntheticLink: InboxEntityLinkModel = {
        ID: `related-ctx-${item.Key}`,
        ThreadID: this.activeThreadId ?? '',
        EntityID: item.EntityID ?? '',
        EntityName: item.EntityName,
        RecordID: item.RecordID,
        DisplayName: item.Title,
        MatchedText: item.Title,
        State: item.IsConfirmed ? 'Confirmed' : 'Active',
        Confidence: item.Confidence,
      };
      const hover = await this.callbacks.OnResolveHovercard(syntheticLink);
      if (this.isDestroyed || seq !== this.previewSeq) return;
      if (!hover.Allowed) {
        // Fail closed on live RLS denial: show restricted notice with zero leaked excerpt fields & purge stale card.
        this.popoverCtrl.Update({
          Summary: this.buildMinimalPreview(item, 'Restricted', [
            {
              FieldName: 'Access',
              Label: 'Access',
              Value: hover.Reason || 'You no longer have access to this record.',
              IsStatusField: false,
              IsWide: true,
            },
          ]),
          AnchorRect: anchorRect,
          Visible: true,
          IsLoading: false,
          OnNavigate: undefined,
        });
        this.Invalidate(item.Key, { KeepPreviewOpen: true });
        return;
      }
      if (hover.Preview) {
        this.popoverCtrl.Update({
          Summary: hover.Preview,
          AnchorRect: anchorRect,
          Visible: true,
          IsLoading: false,
          OnNavigate: onNavigate,
        });
        return;
      }
      // Allowed with plain Fields map -> render only live-verified fields returned by hovercard.
      const verifiedFields: RecordPreviewFieldItemCore[] = Object.entries(hover.Fields ?? {}).map(
        ([label, value]) => ({
          FieldName: label,
          Label: label,
          Value: value,
          IsStatusField: false,
        }),
      );
      this.popoverCtrl.Update({
        Summary: this.buildMinimalPreview(item, null, verifiedFields),
        AnchorRect: anchorRect,
        Visible: true,
        IsLoading: false,
        OnNavigate: onNavigate,
      });
    } catch {
      if (this.isDestroyed || seq !== this.previewSeq) return;
      // Fail closed on live hovercard errors: show title + error message only, never stale excerpt fields.
      this.popoverCtrl.Update({
        Summary: this.buildMinimalPreview(item, 'Unavailable', [
          {
            FieldName: 'Error',
            Label: 'Preview Unavailable',
            Value: 'Could not verify live record details right now.',
            IsStatusField: false,
            IsWide: true,
          },
        ]),
        AnchorRect: anchorRect,
        Visible: true,
        IsLoading: false,
      });
    }
  }

  private buildMinimalPreview(
    item: RelatedContextPanelItem,
    statusValue: string | null,
    fields: RecordPreviewFieldItemCore[],
  ): RecordPreviewData {
    return {
      EntityName: item.EntityName,
      EntityDisplayName: item.EntityDisplayName || item.EntityName,
      EntityIcon: ResolveRelatedContextItemIcon(item),
      RecordID: item.RecordID,
      Title: item.Title,
      StatusValue: statusValue,
      Fields: fields,
    };
  }

  private buildDirectPreview(item: RelatedContextPanelItem): RecordPreviewData {
    const relMeta = GetRelatedContextRelationMeta(item.EdgeTypeName ?? item.RelationType);
    const tierMeta = GetRelatedContextEpistemicBadge(item.EpistemicTier);
    const fields: RecordPreviewFieldItemCore[] = [
      { FieldName: 'Relation', Label: 'Relation', Value: relMeta.Label, IsStatusField: false },
      { FieldName: 'EpistemicTier', Label: 'Source Tier', Value: tierMeta.Label, IsStatusField: false },
      {
        FieldName: 'Confidence',
        Label: item.IsConfirmed ? 'Edge Weight' : 'Confidence',
        Value: item.IsConfirmed
          ? `Confirmed (w=${(item.Weight ?? 1).toFixed(1)})`
          : FormatRelatedContextConfidence(item.Confidence),
        IsStatusField: false,
      },
    ];
    if (item.Rationale?.trim()) {
      fields.push({ FieldName: 'Rationale', Label: 'Why It Matches', Value: item.Rationale.trim(), IsStatusField: false, IsWide: true });
    }
    if (item.Snippet?.trim()) {
      fields.push({ FieldName: 'Snippet', Label: 'Excerpt', Value: item.Snippet.trim(), IsStatusField: false, IsWide: true });
    }
    if (item.StoragePath?.trim()) {
      fields.push({ FieldName: 'StoragePath', Label: 'Storage Path', Value: item.StoragePath.trim(), IsStatusField: false, IsWide: true });
    }
    if (item.GraphName?.trim()) {
      fields.push({ FieldName: 'GraphName', Label: 'Graph', Value: item.GraphName.trim(), IsStatusField: false });
    }
    return this.buildMinimalPreview(
      item,
      item.IsConfirmed ? 'Confirmed' : relMeta.ShortLabel,
      fields,
    );
  }
}
