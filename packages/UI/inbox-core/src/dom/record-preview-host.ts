/**
 * Cohesive L1 bridge mounting MJ's universal `MJRecordPreviewPopoverController`
 * (`@memberjunction/record-preview-core/dom`) + `RecordPreviewHoverIntentMachine`
 * onto Connected Records actions and inline message links with stale-response guards,
 * RLS fail-closed behavior, keyboard focus management, Confirm/Dismiss feedback
 * footer actions, and inline Quick Edit.
 */

import {
  BuildInitialEditDrafts,
  ComputeQuickEditDiff,
  RecordPreviewHoverIntentMachine,
  type RecordPreviewAnchorRect,
  type RecordPreviewData,
  type RecordPreviewDrafts,
} from '@memberjunction/record-preview-core';
import {
  IsPreviewNewTabClick,
  MJRecordPreviewPopoverController,
  type RecordPreviewFooterAction,
  type RecordPreviewPopoverOptions,
} from '@memberjunction/record-preview-core/dom';
import {
  ApplyQuickEditUpdatesToPreview,
  BuildLoadingInboxRecordPreview,
  BuildResolvedInboxRecordPreview,
  DoesInboxHovercardMatchLink,
} from '../engines/record-preview-adapter.engine.js';
import { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
  InboxLinkFeedbackKind,
  InboxRecordPreviewSaveRequest,
  InboxRecordPreviewSaveResult,
} from '../types/inbox-models.js';
import { CreateEl, InboxDomListenerBag, InboxIdsEqual } from './dom-helpers.js';

const DEFAULT_PREVIEW_HOVER_DELAY_MS = 220; // matches MJ universal record preview hover intent cadence
const DEFAULT_PREVIEW_CLOSE_DELAY_MS = 180; // grace window for pointer travel from pill into popover card

export type InboxPreviewTriggerKind = 'pill' | 'inline' | 'preview';

interface BoundPreviewTrigger {
  Button: HTMLButtonElement;
  Kind: InboxPreviewTriggerKind;
}

interface InboxPreviewOpenRequest {
  SourceID: string;
  HoverDelayMs?: number;
  Link: InboxEntityLinkModel;
  Trigger: HTMLButtonElement | null;
  VirtualRect?: RecordPreviewAnchorRect;
  RestoreFocus?: () => void;
  FocusActions?: boolean;
  Kind: InboxPreviewTriggerKind;
}

/** Result of invoking link feedback through the detail controller. */
export interface InboxLinkFeedbackExecutionResult {
  Cancelled: boolean;
  Success: boolean;
}

/** Host hooks supplied by `MJInboxThreadDetailController` to {@link InboxRecordPreviewHost}. */
export interface InboxRecordPreviewHostConfig {
  OnSummary?: (link: InboxEntityLinkModel, summary: RecordPreviewData, allowed: boolean) => void;
  GetActiveThreadID: () => string | null;
  GetActiveLinks: () => ReadonlyArray<InboxEntityLinkModel>;
  GetHoverDelayMs: () => number | undefined;
  GetCloseDelayMs: () => number | undefined;
  ResolvePreview: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  GetSavePreview: () =>
    | ((request: InboxRecordPreviewSaveRequest) => Promise<InboxRecordPreviewSaveResult>)
    | undefined;
  SubmitLinkFeedback: (
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ) => Promise<InboxLinkFeedbackExecutionResult>;
  OnOpenSemanticDocumentPreview?: (link: InboxEntityLinkModel, hovercard?: InboxHovercardModel | null) => Promise<boolean> | boolean;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Owns the single `MJRecordPreviewPopoverController` instance for an Inbox detail surface. */
export class InboxRecordPreviewHost {
  private hostEl: HTMLElement | null = null;
  private popoverController: MJRecordPreviewPopoverController | null = null;
  private hoverIntent: RecordPreviewHoverIntentMachine<InboxPreviewOpenRequest> | null = null;
  private readonly hostListeners = new InboxDomListenerBag();
  private readonly triggerButtonsByLinkId = new Map<string, BoundPreviewTrigger[]>();
  private activeLink: InboxEntityLinkModel | null = null;
  private restoreVirtualFocus?: () => void;
  private focusActionsWhenReady = false;
  private hovercard: InboxHovercardModel | null = null;
  private activeTrigger: HTMLButtonElement | null = null;
  private activeTriggerKind: InboxPreviewTriggerKind = 'pill';
  private activeAnchorRect: RecordPreviewAnchorRect | null = null;
  private summary: RecordPreviewData | null = null;
  private isLoading = false;
  private isAllowed = false;
  private isEditing = false;
  private isSaving = false;
  private isSubmittingFeedback = false;
  private isSyncingPopover = false;
  private editDrafts: RecordPreviewDrafts = {};
  private errorMessage: string | null = null;
  private requestSeq = 0;
  private suppressNextFocusOpen = false;
  private isDestroyed = false;

  constructor(private readonly config: InboxRecordPreviewHostConfig) {}

  public Mount(parent: HTMLElement): void {
    this.isDestroyed = false;
    const doc = parent.ownerDocument;
    this.hostEl = CreateEl(doc, 'div', 'mj-inbox-record-preview-host');
    this.hostEl.dataset['testid'] = 'inbox-record-preview-host';
    this.hostEl.style.display = 'contents';
    parent.appendChild(this.hostEl);

    this.popoverController = new MJRecordPreviewPopoverController(
      this.hostEl,
      this.buildPopoverOptions(),
    );
    this.hoverIntent = new RecordPreviewHoverIntentMachine<InboxPreviewOpenRequest>({
      HoverDelayMs: this.config.GetHoverDelayMs() ?? DEFAULT_PREVIEW_HOVER_DELAY_MS,
      CloseDelayMs: this.config.GetCloseDelayMs() ?? DEFAULT_PREVIEW_CLOSE_DELAY_MS,
      IsLocked: () => this.isEditing || this.isSaving,
      OnOpen: (request) => {
        void this.openPreview(request);
      },
      OnClose: () => {
        this.clearState();
      },
    });

    this.hostListeners.Clear();
    this.hostListeners.Add(
      doc,
      'pointerdown',
      (evt) => this.handleDocumentPointerDown(evt),
      { capture: true },
    );
    this.hostListeners.Add(this.hostEl, 'focusout', (evt) => this.handleHostFocusOut(evt));
  }

  public ClearRegisteredTriggers(): void {
    this.triggerButtonsByLinkId.clear();
  }

  public GetActiveLinkID(): string | null {
    return this.activeLink?.ID ?? null;
  }

  /** Accept only viewport geometry validated and translated by the parent-side email bridge. */
  public OpenVirtualAnchor(
    link: InboxEntityLinkModel,
    rect: RecordPreviewAnchorRect,
    immediate = false,
    restoreFocus?: () => void,
    focusActions = false,
  ): void {
    if (this.isDestroyed || this.isEditing || this.isSaving) return;
    if (this.activeLink && InboxIdsEqual(this.activeLink.ID, link.ID) && (this.isLoading || this.isAllowed)) {
      this.hoverIntent?.CancelOpen();
      this.hoverIntent?.CancelClose();
      this.activeTrigger = null;
      this.activeAnchorRect = rect;
      this.restoreVirtualFocus = restoreFocus;
      this.focusActionsWhenReady ||= focusActions;
      this.syncPopover();
      return;
    }
    this.hoverIntent?.RequestOpen({
      SourceID: link.ID, Link: link, Trigger: null, Kind: 'inline', VirtualRect: rect,
      HoverDelayMs: immediate ? 0 : this.config.GetHoverDelayMs(), RestoreFocus: restoreFocus, FocusActions: focusActions,
    });
  }

  public LeaveVirtualAnchor(link: InboxEntityLinkModel): void {
    if (!this.hostEl?.matches(':focus-within')) {
      this.hoverIntent?.RequestClose(link.ID, this.config.GetCloseDelayMs());
    }
  }

  public BindTrigger(
    trigger: HTMLButtonElement,
    link: InboxEntityLinkModel,
    kind: InboxPreviewTriggerKind,
    listenerBag: InboxDomListenerBag,
    exitBoundary: HTMLElement = trigger,
  ): void {
    const key = link.ID.toLowerCase();
    const existing = this.triggerButtonsByLinkId.get(key) ?? [];
    existing.push({ Button: trigger, Kind: kind });
    this.triggerButtonsByLinkId.set(key, existing);

    const isExpanded = Boolean(this.activeLink) && InboxIdsEqual(this.activeLink?.ID, link.ID);
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', String(isExpanded));

    listenerBag.Add(trigger, 'mouseenter', () => {
      this.requestOpen(link, trigger, kind);
    });
    // Resolving live fields can move a card's footer under a stationary pointer.
    listenerBag.Add(exitBoundary, 'mouseleave', () => {
      this.hoverIntent?.RequestClose(link.ID, this.config.GetCloseDelayMs());
    });
    listenerBag.Add(trigger, 'focus', () => {
      if (this.suppressNextFocusOpen) return;
      this.requestOpen(link, trigger, kind, 0);
    });
    listenerBag.Add(trigger, 'blur', (evt) => {
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      if (related && this.hostEl?.contains(related)) {
        return;
      }
      this.hoverIntent?.RequestClose(link.ID, this.config.GetCloseDelayMs());
    });
    listenerBag.Add(trigger, 'click', () => {
      this.requestOpen(link, trigger, kind, 0);
    });
    listenerBag.Add(trigger, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (
        keyEvt.key !== 'Tab' ||
        keyEvt.shiftKey ||
        !this.activeLink ||
        !InboxIdsEqual(this.activeLink.ID, link.ID)
      ) {
        return;
      }
      const firstAction = this.hostEl?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if (!firstAction) return;
      keyEvt.preventDefault();
      firstAction.focus();
    });
  }

  public ReconcileActiveTrigger(activeLinks: ReadonlyArray<InboxEntityLinkModel>): void {
    if (!this.activeLink) {
      const pendingSourceId = this.hoverIntent?.ActiveSourceID ?? null;
      if (pendingSourceId && !findVisibleLink(activeLinks, pendingSourceId)) {
        this.hoverIntent?.CancelOpen();
      }
      return;
    }

    const liveLink = findVisibleLink(activeLinks, this.activeLink.ID);
    if (!liveLink) {
      this.Close();
      return;
    }
    this.activeLink = liveLink;
    if (this.hovercard && this.summary && !this.isEditing && !this.isSaving) {
      this.summary = BuildResolvedInboxRecordPreview(liveLink, { ...this.hovercard, Preview: this.summary }).Summary;
    }
    const refreshed = this.activeTrigger && this.findLiveTrigger(liveLink.ID, this.activeTriggerKind);
    if (refreshed) {
      this.activeTrigger = refreshed.Button;
      this.activeTriggerKind = refreshed.Kind;
      this.activeAnchorRect = measureAnchorRect(refreshed.Button);
      if (this.summary && !this.isLoading) {
        this.config.OnSummary?.(this.activeLink, this.summary, this.isAllowed);
      }
    }
    this.syncTriggerExpandedStates();
    this.syncPopover();
  }

  public Close(): void {
    this.requestSeq++;
    this.hoverIntent?.CloseImmediately();
    this.clearState();
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.requestSeq++;
    this.hoverIntent?.Destroy();
    this.hoverIntent = null;
    this.popoverController?.Destroy();
    this.popoverController = null;
    this.hostListeners.Clear();
    this.triggerButtonsByLinkId.clear();
    this.resetFields();
    this.hostEl?.remove();
    this.hostEl = null;
  }

  private requestOpen(
    link: InboxEntityLinkModel,
    trigger: HTMLButtonElement,
    kind: InboxPreviewTriggerKind,
    delayMs?: number,
  ): void {
    if (this.isDestroyed || this.isEditing || this.isSaving) {
      return;
    }
    // Idempotent for the currently open/loading link: never flash back to Loading or re-fetch.
    if (
      this.activeLink &&
      InboxIdsEqual(this.activeLink.ID, link.ID) &&
      (this.isLoading || this.isAllowed)
    ) {
      this.hoverIntent?.CancelClose();
      if (trigger !== this.activeTrigger) {
        this.restoreVirtualFocus = undefined;
        this.focusActionsWhenReady = false;
        this.activeTrigger = trigger;
        this.activeTriggerKind = kind;
        this.activeAnchorRect = measureAnchorRect(trigger);
        this.syncPopover();
      }
      return;
    }
    this.hoverIntent?.RequestOpen({
      SourceID: link.ID,
      HoverDelayMs: delayMs ?? this.config.GetHoverDelayMs(),
      Link: link,
      Trigger: trigger,
      Kind: kind,
    });
  }

  private handleHostFocusOut(evt: Event): void {
    if (
      this.isDestroyed ||
      this.isSyncingPopover ||
      !this.activeLink ||
      this.isEditing ||
      this.isSaving ||
      this.isSubmittingFeedback
    ) {
      return;
    }
    const related = (evt as FocusEvent).relatedTarget as Node | null;
    if (related && this.hostEl?.contains(related)) {
      return;
    }
    if (related && this.activeTrigger && (related === this.activeTrigger || this.activeTrigger.contains(related))) {
      return;
    }
    this.hoverIntent?.RequestClose(this.activeLink.ID, this.config.GetCloseDelayMs());
  }

  private handleDocumentPointerDown(evt: Event): void {
    if (!this.activeLink || this.isEditing || this.isSaving || this.isSubmittingFeedback) {
      return;
    }
    const path = typeof evt.composedPath === 'function' ? evt.composedPath() : [];
    const target = evt.target as Node | null;
    if (
      this.hostEl &&
      (path.includes(this.hostEl) || (target && this.hostEl.contains(target)))
    ) {
      return;
    }
    if (
      this.activeTrigger &&
      (path.includes(this.activeTrigger) || (target && this.activeTrigger.contains(target)))
    ) {
      return;
    }
    this.Close();
  }

  private findLiveTrigger(
    linkId: string,
    preferredKind: InboxPreviewTriggerKind,
  ): BoundPreviewTrigger | null {
    const entries = this.triggerButtonsByLinkId.get(linkId.toLowerCase()) ?? [];
    const live = entries.filter((entry) => entry.Button.isConnected);
    const pool = live.length > 0 ? live : entries;
    return pool.find((entry) => entry.Kind === preferredKind) ?? pool[0] ?? null;
  }

  private async openPreview(request: InboxPreviewOpenRequest): Promise<void> {
    if (this.isDestroyed) return;
    const liveLink = findVisibleLink(this.config.GetActiveLinks(), request.Link.ID);
    if (!liveLink) {
      this.hoverIntent?.CloseImmediately();
      return;
    }

    let trigger: HTMLButtonElement | null = request.Trigger;
    let triggerKind: InboxPreviewTriggerKind = request.Kind;
    if (trigger && !trigger.isConnected) {
      const replacement = this.findLiveTrigger(liveLink.ID, request.Kind);
      if (replacement && (replacement.Button.isConnected || !this.hostEl?.isConnected)) {
        trigger = replacement.Button;
        triggerKind = replacement.Kind;
      } else if (this.hostEl?.isConnected) {
        this.hoverIntent?.CloseImmediately();
        return;
      }
    }

    const reqSeq = ++this.requestSeq;
    const threadId = this.config.GetActiveThreadID();

    this.activeLink = liveLink;
    this.activeTrigger = trigger;
    this.activeTriggerKind = triggerKind;
    this.activeAnchorRect = trigger ? measureAnchorRect(trigger) : request.VirtualRect ?? null;
    this.restoreVirtualFocus = request.RestoreFocus;
    this.focusActionsWhenReady = !!request.FocusActions;
    this.hovercard = null;
    this.summary = BuildLoadingInboxRecordPreview(liveLink);
    this.isLoading = true;
    this.isAllowed = false;
    this.isEditing = false;
    this.isSaving = false;
    this.isSubmittingFeedback = false;
    this.editDrafts = {};
    this.errorMessage = null;
    this.syncTriggerExpandedStates();
    this.syncPopover();

    try {
      const data = await this.config.ResolvePreview(liveLink);
      if (!this.isRequestCurrent(reqSeq, liveLink.ID, threadId)) {
        return;
      }
      if (!DoesInboxHovercardMatchLink(liveLink, data)) {
        this.isAllowed = false;
        this.isLoading = false;
        this.summary = {
          ...BuildLoadingInboxRecordPreview(liveLink),
          EntityIcon: 'fa-solid fa-circle-exclamation',
          StatusValue: 'Unavailable',
        };
        this.errorMessage = 'Preview unavailable.';
        this.syncPopover();
        return;
      }
      const resolved = BuildResolvedInboxRecordPreview(liveLink, data);
      this.hovercard = resolved.Allowed ? data : null;
      this.summary = resolved.Summary;
      this.isAllowed = resolved.Allowed;
      this.config.OnSummary?.(liveLink, resolved.Summary, resolved.Allowed);
      this.errorMessage = resolved.ErrorMessage;
      this.isLoading = false;
    } catch (error) {
      if (!this.isRequestCurrent(reqSeq, liveLink.ID, threadId)) {
        return;
      }
      this.isAllowed = false;
      this.isLoading = false;
      this.summary = {
        ...BuildLoadingInboxRecordPreview(liveLink),
        EntityIcon: 'fa-solid fa-circle-exclamation',
        StatusValue: 'Unavailable',
      };
      this.errorMessage = error instanceof Error ? error.message : String(error);
    }

    this.syncPopover();
  }

  private async handleLinkFeedback(feedback: InboxLinkFeedbackKind): Promise<void> {
    const link = this.activeLink;
    if (this.isDestroyed || !link || this.isSubmittingFeedback || this.isSaving) {
      return;
    }
    const reqSeq = this.requestSeq;
    const threadId = this.config.GetActiveThreadID();
    this.hoverIntent?.CancelClose();
    this.isSubmittingFeedback = true;
    this.errorMessage = null;
    this.syncPopover();

    const result = await this.config.SubmitLinkFeedback(link.ID, feedback);
    if (!this.isRequestCurrent(reqSeq, link.ID, threadId)) {
      return;
    }
    this.isSubmittingFeedback = false;
    if (result.Cancelled) {
      this.syncPopover();
      return;
    }
    if (result.Success) {
      this.Close();
      return;
    }
    this.errorMessage = `Unable to ${feedback.toLowerCase()} entity link.`;
    this.syncPopover();
  }

  private async saveQuickEdit(): Promise<void> {
    const link = this.activeLink;
    const summary = this.summary;
    const saveHandler = this.config.GetSavePreview();
    if (this.isDestroyed || !link || !summary || !this.isAllowed || !saveHandler || this.isSaving) {
      return;
    }

    const updatedFields = ComputeQuickEditDiff(summary, this.editDrafts);
    if (Object.keys(updatedFields).length === 0) {
      this.isEditing = false;
      this.editDrafts = {};
      this.errorMessage = null;
      this.syncPopover();
      return;
    }

    const reqSeq = this.requestSeq;
    const threadId = this.config.GetActiveThreadID();
    this.isSaving = true;
    this.errorMessage = null;
    this.syncPopover();

    try {
      const result = await saveHandler({ Link: link, Summary: summary, UpdatedFields: updatedFields });
      if (!this.isRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      if (!result.Success) {
        this.isSaving = false;
        this.errorMessage = result.ErrorMessage?.trim() || 'Unable to save record changes.';
        this.syncPopover();
        return;
      }
      this.summary = result.Preview && this.hovercard
        ? BuildResolvedInboxRecordPreview(link, { ...this.hovercard, Preview: result.Preview }).Summary
        : ApplyQuickEditUpdatesToPreview(summary, updatedFields);
      this.config.OnSummary?.(link, this.summary, true);
      this.isEditing = false;
      this.isSaving = false;
      this.editDrafts = {};
      this.errorMessage = null;
      this.syncPopover();
    } catch (error) {
      if (!this.isRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      this.isSaving = false;
      this.errorMessage = error instanceof Error ? error.message : String(error);
      this.syncPopover();
    }
  }

  private isRequestCurrent(reqSeq: number, linkId: string, threadId: string | null): boolean {
    if (this.isDestroyed || reqSeq !== this.requestSeq) {
      return false;
    }
    if (!this.activeLink || !InboxIdsEqual(this.activeLink.ID, linkId)) {
      return false;
    }
    if (threadId !== null && !InboxIdsEqual(this.config.GetActiveThreadID(), threadId)) {
      return false;
    }
    return true;
  }

  private buildFooterActions(link: InboxEntityLinkModel | null): RecordPreviewFooterAction[] | undefined {
    if (!link || !this.isAllowed || this.isEditing || this.isLoading) {
      return undefined;
    }
    const actions: RecordPreviewFooterAction[] = [];
    const suggested = this.summary?.VerificationState === 'suggested';
    // Older adapters have no verification metadata and still support manual confirmation.
    if (suggested || (!this.summary?.VerificationState && link.State !== 'Confirmed')) {
      actions.push({
        ID: 'confirm-link',
        Label: 'Confirm',
        Icon: 'fa-solid fa-check',
        Variant: 'primary',
        Disabled: this.isSubmittingFeedback,
        TestId: 'inbox-hc-confirm',
        OnClick: () => {
          void this.handleLinkFeedback('Confirm');
        },
      });
    }
    actions.push({
      ID: 'open-link', Label: 'Open', Icon: 'fa-solid fa-arrow-up-right-from-square',
      Variant: actions.length ? 'secondary' : 'primary', TestId: 'inbox-hc-open',
      Disabled: this.isSubmittingFeedback,
      OnClick: event => void this.openTarget(link, IsPreviewNewTabClick(event)),
    });
    if (!suggested && this.summary?.VerificationState && this.summary.CanEditRecord && this.config.GetSavePreview()) {
      actions.push({
        ID: 'quick-edit', Label: 'Quick Edit', Icon: 'fa-solid fa-pen', Variant: 'secondary',
        Disabled: this.isSubmittingFeedback, TestId: 'inbox-hc-quick-edit',
        OnClick: () => this.startEdit(),
      });
    }
    actions.push({
      ID: 'dismiss-link',
      Label: 'Dismiss',
      Icon: 'fa-solid fa-xmark',
      Variant: 'ghost',
      Disabled: this.isSubmittingFeedback,
      TestId: 'inbox-hc-dismiss',
      OnClick: () => {
        void this.handleLinkFeedback('Dismiss');
      },
    });
    return actions;
  }

  private async openTarget(link: InboxEntityLinkModel, newTab: boolean): Promise<void> {
    if (!this.isAllowed || !this.activeLink || !InboxIdsEqual(link.ID, this.activeLink.ID)) return;
    const threadID = this.config.GetActiveThreadID();
    const hovercard = this.hovercard;
    const preview = this.summary?.BadgeTone === 'document' && !newTab
      ? this.config.OnOpenSemanticDocumentPreview : undefined;
    this.Close();
    if (preview) {
      try {
        if (await preview(link, hovercard)) return;
      } catch {
        // A failed authorization or stream must not trigger an alternate navigation.
        return;
      }
      if (this.isDestroyed || !InboxIdsEqual(this.config.GetActiveThreadID(), threadID) ||
          !findVisibleLink(this.config.GetActiveLinks(), link.ID)) return;
    }
    this.config.OnRecordOpenRequested?.(
      new RecordOpenRequestedEventArgs(link.EntityName, link.RecordID, link.EntityID, newTab),
    );
  }

  private startEdit(): void {
    if (!this.isAllowed || !this.summary?.CanEditRecord || !this.config.GetSavePreview()) return;
    this.hoverIntent?.CancelClose();
    this.isEditing = true;
    this.isSaving = false;
    this.errorMessage = null;
    this.editDrafts = BuildInitialEditDrafts(this.summary);
    this.syncPopover();
  }

  private buildPopoverOptions(): RecordPreviewPopoverOptions {
    const link = this.activeLink;
    const summary = this.summary;
    const visible = Boolean(link && summary && this.activeAnchorRect);
    const canQuickEdit = Boolean(
      this.isAllowed && Boolean(this.config.GetSavePreview()) && summary?.CanEditRecord,
    );

    return {
      Summary: visible ? summary : null,
      AnchorRect: visible ? this.activeAnchorRect : null,
      Visible: visible,
      IsLoading: this.isLoading,
      AllowQuickEdit: canQuickEdit && !summary?.VerificationState,
      PrimaryActionFirst: true,
      IsEditing: this.isEditing,
      IsSavingEdit: this.isSaving,
      EditDrafts: this.editDrafts,
      EditErrorMessage: this.errorMessage,
      FooterActions: visible ? this.buildFooterActions(link) : undefined,
      OnMouseEnter: () => {
        this.hoverIntent?.CancelClose();
      },
      OnMouseLeave: () => {
        if (!this.isEditing && !this.isSaving && !this.isSubmittingFeedback) {
          this.hoverIntent?.RequestClose(link?.ID, this.config.GetCloseDelayMs());
        }
      },
      OnNavigate: this.isAllowed && link ? event => void this.openTarget(link, event.OpenInNewTab) : undefined,
      OnTitleClick: this.isAllowed ? undefined : () => {},
      OnStartEdit: () => this.startEdit(),
      OnDraftChange: (name, value) => {
        this.editDrafts = { ...this.editDrafts, [name]: value };
        this.syncPopover();
      },
      OnCancelEdit: () => {
        if (this.isSaving) return;
        this.isEditing = false;
        this.editDrafts = {};
        this.errorMessage = null;
        this.syncPopover();
      },
      OnSaveEdit: () => {
        void this.saveQuickEdit();
      },
      OnClose: () => {
        const doc = this.hostEl?.ownerDocument;
        const triggerToRestore =
          doc && this.hostEl?.contains(doc.activeElement) ? this.activeTrigger : null;
        const restoreVirtual = this.restoreVirtualFocus;
        this.Close();
        restoreVirtual?.();
        if (triggerToRestore?.isConnected) {
          this.suppressNextFocusOpen = true;
          try {
            triggerToRestore.focus({ preventScroll: true });
          } finally {
            this.suppressNextFocusOpen = false;
          }
        }
      },
    };
  }

  private syncPopover(): void {
    // A status or summary can change the card height after the first paint.
    if (this.activeTrigger?.isConnected) this.activeAnchorRect = measureAnchorRect(this.activeTrigger);
    this.isSyncingPopover = true;
    try {
      this.popoverController?.Update(this.buildPopoverOptions());
      if (this.focusActionsWhenReady && !this.isLoading) {
        this.focusActionsWhenReady = false;
        const primary = this.hostEl?.querySelector<HTMLButtonElement>('.mj-record-preview-btn--primary:not(:disabled)');
        const dialog = this.hostEl?.querySelector<HTMLElement>('[role="dialog"]');
        (primary ?? dialog)?.focus({ preventScroll: true });
      }
    } finally {
      this.isSyncingPopover = false;
    }
  }

  private clearState(): void {
    this.resetFields();
    this.syncTriggerExpandedStates();
    this.syncPopover();
  }

  private resetFields(): void {
    this.activeLink = null;
    this.activeTrigger = null;
    this.restoreVirtualFocus = undefined;
    this.focusActionsWhenReady = false;
    this.hovercard = null;
    this.activeTriggerKind = 'pill';
    this.activeAnchorRect = null;
    this.summary = null;
    this.isLoading = false;
    this.isAllowed = false;
    this.isEditing = false;
    this.isSaving = false;
    this.isSubmittingFeedback = false;
    this.editDrafts = {};
    this.errorMessage = null;
  }

  private syncTriggerExpandedStates(): void {
    const activeKey = this.activeLink?.ID.toLowerCase() ?? null;
    for (const [key, entries] of this.triggerButtonsByLinkId.entries()) {
      const expanded = activeKey !== null && key === activeKey;
      for (const entry of entries) {
        entry.Button.setAttribute('aria-expanded', String(expanded));
      }
    }
  }
}

function findVisibleLink(
  links: ReadonlyArray<InboxEntityLinkModel>,
  linkId: string,
): InboxEntityLinkModel | null {
  return (
    links.find(
      (link) =>
        InboxIdsEqual(link.ID, linkId) &&
        link.State !== 'Dismissed' &&
        link.State !== 'Retracted',
    ) ?? null
  );
}

function measureAnchorRect(trigger: HTMLButtonElement): RecordPreviewAnchorRect {
  const rect = trigger.getBoundingClientRect();
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
    width: rect.width,
    height: rect.height,
  };
}
