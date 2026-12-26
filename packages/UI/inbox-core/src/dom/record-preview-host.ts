/**
 * Cohesive L1 bridge mounting MJ's universal `MJRecordPreviewPopoverController`
 * (`@memberjunction/record-preview-core/dom`) + `RecordPreviewHoverIntentMachine`
 * onto Inbox entity pills and inline message links with stale-response guards,
 * RLS fail-closed behavior, keyboard focus management, and inline Quick Edit.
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
  MJRecordPreviewPopoverController,
  type RecordPreviewPopoverOptions,
} from '@memberjunction/record-preview-core/dom';
import {
  ApplyQuickEditUpdatesToPreview,
  BuildLoadingInboxRecordPreview,
  BuildResolvedInboxRecordPreview,
  DoesInboxHovercardMatchLink,
  FormatFriendlyInboxEntityDisplayName,
} from '../engines/record-preview-adapter.engine.js';
import { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
  InboxRecordPreviewSaveRequest,
  InboxRecordPreviewSaveResult,
} from '../types/inbox-models.js';
import { CreateEl, InboxDomListenerBag, InboxIdsEqual } from './dom-helpers.js';

const DEFAULT_PREVIEW_HOVER_DELAY_MS = 220; // matches MJ universal record preview hover intent cadence
const DEFAULT_PREVIEW_CLOSE_DELAY_MS = 180; // grace window for pointer travel from pill into popover card

interface InboxPreviewOpenRequest {
  SourceID: string;
  HoverDelayMs?: number;
  Link: InboxEntityLinkModel;
  Trigger: HTMLButtonElement;
}

/** Host hooks supplied by `MJInboxThreadDetailController` to {@link InboxRecordPreviewHost}. */
export interface InboxRecordPreviewHostConfig {
  GetActiveThreadID: () => string | null;
  GetHoverDelayMs: () => number | undefined;
  GetCloseDelayMs: () => number | undefined;
  ResolvePreview: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  GetSavePreview: () => ((request: InboxRecordPreviewSaveRequest) => Promise<InboxRecordPreviewSaveResult>) | undefined;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Owns the single `MJRecordPreviewPopoverController` instance for an Inbox detail surface. */
export class InboxRecordPreviewHost {
  private hostEl: HTMLElement | null = null;
  private popoverController: MJRecordPreviewPopoverController | null = null;
  private hoverIntent: RecordPreviewHoverIntentMachine<InboxPreviewOpenRequest> | null = null;
  private readonly documentListeners = new InboxDomListenerBag();
  private readonly triggerButtonsByLinkId = new Map<string, HTMLButtonElement[]>();
  private activeLink: InboxEntityLinkModel | null = null;
  private activeTrigger: HTMLButtonElement | null = null;
  private activeAnchorRect: RecordPreviewAnchorRect | null = null;
  private summary: RecordPreviewData | null = null;
  private isLoading = false;
  private isAllowed = false;
  private isEditing = false;
  private isSaving = false;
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

    this.documentListeners.Clear();
    this.documentListeners.Add(
      doc,
      'pointerdown',
      (evt) => this.handleDocumentPointerDown(evt),
      { capture: true },
    );
  }

  public ClearRegisteredTriggers(): void {
    this.triggerButtonsByLinkId.clear();
  }

  public GetActiveLinkID(): string | null {
    return this.activeLink?.ID ?? null;
  }

  public BindTrigger(
    trigger: HTMLButtonElement,
    link: InboxEntityLinkModel,
    listenerBag: InboxDomListenerBag,
  ): void {
    const key = link.ID.toLowerCase();
    const existing = this.triggerButtonsByLinkId.get(key) ?? [];
    existing.push(trigger);
    this.triggerButtonsByLinkId.set(key, existing);

    const isExpanded = Boolean(this.activeLink) && InboxIdsEqual(this.activeLink?.ID, link.ID);
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', String(isExpanded));

    listenerBag.Add(trigger, 'mouseenter', () => {
      this.requestOpen(link, trigger);
    });
    listenerBag.Add(trigger, 'mouseleave', () => {
      this.hoverIntent?.RequestClose(link.ID, this.config.GetCloseDelayMs());
    });
    listenerBag.Add(trigger, 'focus', () => {
      if (this.suppressNextFocusOpen) return;
      this.requestOpen(link, trigger, 0);
    });
    listenerBag.Add(trigger, 'blur', (evt) => {
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      if (related && this.hostEl?.contains(related)) {
        return;
      }
      this.hoverIntent?.RequestClose(link.ID, this.config.GetCloseDelayMs());
    });
    listenerBag.Add(trigger, 'click', () => {
      this.requestOpen(link, trigger, 0);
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
    if (!this.activeLink) return;
    const activeId = this.activeLink.ID;
    const stillPresent = activeLinks.some(
      (link) =>
        InboxIdsEqual(link.ID, activeId) &&
        link.State !== 'Dismissed' &&
        link.State !== 'Retracted',
    );
    if (!stillPresent) {
      this.Close();
      return;
    }
    const refreshedTrigger = this.triggerButtonsByLinkId.get(activeId.toLowerCase())?.[0] ?? null;
    if (refreshedTrigger) {
      this.activeTrigger = refreshedTrigger;
    }
    this.syncTriggerExpandedStates();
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
    this.documentListeners.Clear();
    this.triggerButtonsByLinkId.clear();
    this.resetFields();
    this.hostEl?.remove();
    this.hostEl = null;
  }

  private requestOpen(
    link: InboxEntityLinkModel,
    trigger: HTMLButtonElement,
    delayMs?: number,
  ): void {
    if (this.isDestroyed || this.isEditing || this.isSaving) {
      return;
    }
    this.hoverIntent?.RequestOpen({
      SourceID: link.ID,
      HoverDelayMs: delayMs ?? this.config.GetHoverDelayMs(),
      Link: link,
      Trigger: trigger,
    });
  }

  private handleDocumentPointerDown(evt: Event): void {
    if (!this.activeLink || this.isEditing || this.isSaving) {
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

  private async openPreview(request: InboxPreviewOpenRequest): Promise<void> {
    if (this.isDestroyed) return;
    const { Link: link, Trigger: trigger } = request;
    const reqSeq = ++this.requestSeq;
    const threadId = this.config.GetActiveThreadID();

    this.activeLink = link;
    this.activeTrigger = trigger;
    this.activeAnchorRect = measureAnchorRect(trigger);
    this.summary = BuildLoadingInboxRecordPreview(link);
    this.isLoading = true;
    this.isAllowed = false;
    this.isEditing = false;
    this.isSaving = false;
    this.editDrafts = {};
    this.errorMessage = null;
    this.syncTriggerExpandedStates();
    this.syncPopover();

    try {
      const data = await this.config.ResolvePreview(link);
      if (!this.isRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      if (!DoesInboxHovercardMatchLink(link, data)) {
        return;
      }
      const resolved = BuildResolvedInboxRecordPreview(link, data);
      this.summary = resolved.Summary;
      this.isAllowed = resolved.Allowed;
      this.errorMessage = resolved.ErrorMessage;
      this.isLoading = false;
    } catch (error) {
      if (!this.isRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      this.isAllowed = false;
      this.isLoading = false;
      this.summary = {
        ...BuildLoadingInboxRecordPreview(link),
        EntityIcon: 'fa-solid fa-circle-exclamation',
        StatusValue: 'Unavailable',
      };
      this.errorMessage = error instanceof Error ? error.message : String(error);
    }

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
      this.summary = result.Preview
        ? {
            ...result.Preview,
            EntityDisplayName: FormatFriendlyInboxEntityDisplayName(
              result.Preview.EntityDisplayName || link.EntityName,
            ),
          }
        : ApplyQuickEditUpdatesToPreview(summary, updatedFields);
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
      AllowQuickEdit: canQuickEdit,
      IsEditing: this.isEditing,
      IsSavingEdit: this.isSaving,
      EditDrafts: this.editDrafts,
      EditErrorMessage: this.errorMessage,
      OnMouseEnter: () => {
        this.hoverIntent?.CancelClose();
      },
      OnMouseLeave: () => {
        if (!this.isEditing && !this.isSaving) {
          this.hoverIntent?.RequestClose(link?.ID, this.config.GetCloseDelayMs());
        }
      },
      OnNavigate:
        this.isAllowed && link
          ? (event) => {
              this.config.OnRecordOpenRequested?.(
                new RecordOpenRequestedEventArgs(
                  link.EntityName,
                  link.RecordID,
                  link.EntityID,
                  event.OpenInNewTab,
                ),
              );
              this.Close();
            }
          : undefined,
      OnTitleClick: this.isAllowed ? undefined : () => {},
      OnStartEdit: () => {
        if (!canQuickEdit || !summary) return;
        this.hoverIntent?.CancelClose();
        this.isEditing = true;
        this.isSaving = false;
        this.errorMessage = null;
        this.editDrafts = BuildInitialEditDrafts(summary);
        this.syncPopover();
      },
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
        this.Close();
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
    this.popoverController?.Update(this.buildPopoverOptions());
  }

  private clearState(): void {
    this.resetFields();
    this.syncTriggerExpandedStates();
    this.syncPopover();
  }

  private resetFields(): void {
    this.activeLink = null;
    this.activeTrigger = null;
    this.activeAnchorRect = null;
    this.summary = null;
    this.isLoading = false;
    this.isAllowed = false;
    this.isEditing = false;
    this.isSaving = false;
    this.editDrafts = {};
    this.errorMessage = null;
  }

  private syncTriggerExpandedStates(): void {
    const activeKey = this.activeLink?.ID.toLowerCase() ?? null;
    for (const [key, buttons] of this.triggerButtonsByLinkId.entries()) {
      const expanded = activeKey !== null && key === activeKey;
      for (const btn of buttons) {
        btn.setAttribute('aria-expanded', String(expanded));
      }
    }
  }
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
