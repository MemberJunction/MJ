/**
 * Single-source-of-truth Connected Records right-rail manager mounting MJ's universal
 * `MJRecordPreviewCardController` (`@memberjunction/record-preview-core/dom`) for every
 * linked record — zero bespoke card HTML or duplicated Quick Edit/Copy ID logic!
 */

import {
  BuildInitialEditDrafts,
  ComputeQuickEditDiff,
  type RecordPreviewData,
  type RecordPreviewDrafts,
} from '@memberjunction/record-preview-core';
import {
  MJRecordPreviewCardController,
  type RecordPreviewFooterAction,
  type RecordPreviewCardOptions,
} from '@memberjunction/record-preview-core/dom';
import { InboxRecordKey } from '../engines/connected-records.engine.js';
import { NormalizeInboxRecordKey } from '../engines/inbox-ids.js';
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
  InboxLinkFeedbackKind,
  InboxRecordPreviewSaveRequest,
  InboxRecordPreviewSaveResult,
} from '../types/inbox-models.js';
import { CreateEl, InboxIdsEqual } from './dom-helpers.js';

/** Host callbacks required by {@link InboxConnectedRecords}. */
export interface InboxConnectedRecordsCallbacks {
  GetActiveThreadID: () => string | null;
  ResolvePreview: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  GetSavePreview: () => ((request: InboxRecordPreviewSaveRequest) => Promise<InboxRecordPreviewSaveResult>) | undefined;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  HasSubmitLinkFeedback?: () => boolean;
}

interface MountedRecordCard {
  Key: string;
  Link: InboxEntityLinkModel;
  Controller: MJRecordPreviewCardController;
  Summary: RecordPreviewData;
  IsLoading: boolean;
  IsAllowed: boolean;
  IsEditing: boolean;
  IsSaving: boolean;
  EditDrafts: RecordPreviewDrafts;
  ErrorMessage: string | null;
  RequestSeq: number;
}

interface CachedResolvedPreview {
  Summary: RecordPreviewData;
  Allowed: boolean;
  ErrorMessage: string | null;
}

/**
 * Renders every Connected Record in the right-rail inspector as a real docked
 * `MJRecordPreviewCardController` with live RLS-verified fields, Copy ID, inline Quick Edit,
 * Open in New Tab, and Confirm/Dismiss feedback actions.
 */
export class InboxConnectedRecords {
  private readonly mounted = new Map<string, MountedRecordCard>();
  private readonly previewCache = new Map<string, CachedResolvedPreview>();
  private callbacks: InboxConnectedRecordsCallbacks | null = null;
  private isDestroyed = false;

  public SetCallbacks(callbacks: InboxConnectedRecordsCallbacks): void {
    this.callbacks = callbacks;
  }

  public Clear(): void {
    for (const entry of this.mounted.values()) {
      entry.RequestSeq++;
      entry.Controller.Destroy();
    }
    this.mounted.clear();
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.Clear();
    this.previewCache.clear();
    this.callbacks = null;
  }

  /**
   * Mount a real `@memberjunction/record-preview-core` docked card for `link` and hydrate its
   * live RLS-checked fields automatically when not already provided or cached.
   */
  public BuildCard(doc: Document, link: InboxEntityLinkModel): HTMLElement {
    const key = InboxRecordKey(link);
    const slot = CreateEl(doc, 'div', 'mj-inbox-record-card-slot');
    slot.dataset['testid'] = `inbox-record-${link.ID}`;

    const preloaded =
      link.Preview &&
      link.EntityName === link.Preview.EntityName &&
      NormalizeInboxRecordKey(link.RecordID) === NormalizeInboxRecordKey(link.Preview.RecordID)
        ? { Summary: link.Preview, Allowed: true, ErrorMessage: null }
        : null;
    const cached = preloaded ?? this.previewCache.get(key) ?? null;

    const initialSummary = cached ? cached.Summary : BuildLoadingInboxRecordPreview(link);
    const entry: MountedRecordCard = {
      Key: key,
      Link: link,
      Controller: new MJRecordPreviewCardController(slot, {
        Summary: initialSummary,
        IsLoading: !cached,
      }),
      Summary: initialSummary,
      IsLoading: !cached,
      IsAllowed: cached ? cached.Allowed : false,
      IsEditing: false,
      IsSaving: false,
      EditDrafts: {},
      ErrorMessage: cached ? cached.ErrorMessage : null,
      RequestSeq: 0,
    };

    this.mounted.set(key, entry);
    this.syncCard(entry);

    if (!cached && this.callbacks) {
      void this.hydrateCard(entry);
    }

    return slot;
  }

  /** Synchronize a newly resolved or quick-edited summary from the inline hover popover into the docked card. */
  public ShowSummary(link: InboxEntityLinkModel, summary: RecordPreviewData, allowed: boolean): void {
    const key = InboxRecordKey(link);
    this.previewCache.set(key, { Summary: summary, Allowed: allowed, ErrorMessage: null });
    const entry = this.mounted.get(key);
    if (!entry) return;
    entry.Summary = summary;
    entry.IsAllowed = allowed;
    entry.IsLoading = false;
    entry.ErrorMessage = null;
    this.syncCard(entry);
  }

  private async hydrateCard(entry: MountedRecordCard): Promise<void> {
    if (this.isDestroyed || !this.callbacks) return;
    const reqSeq = ++entry.RequestSeq;
    const threadId = this.callbacks.GetActiveThreadID();
    try {
      const data = await this.callbacks.ResolvePreview(entry.Link);
      if (!this.isEntryCurrent(entry, reqSeq, threadId)) return;
      if (!DoesInboxHovercardMatchLink(entry.Link, data)) return;
      const resolved = BuildResolvedInboxRecordPreview(entry.Link, data);
      entry.Summary = resolved.Summary;
      entry.IsAllowed = resolved.Allowed;
      entry.ErrorMessage = resolved.ErrorMessage;
      entry.IsLoading = false;
      this.previewCache.set(entry.Key, {
        Summary: resolved.Summary,
        Allowed: resolved.Allowed,
        ErrorMessage: resolved.ErrorMessage,
      });
    } catch (error) {
      if (!this.isEntryCurrent(entry, reqSeq, threadId)) return;
      entry.IsAllowed = false;
      entry.IsLoading = false;
      entry.Summary = {
        ...BuildLoadingInboxRecordPreview(entry.Link),
        EntityIcon: 'fa-solid fa-circle-exclamation',
        StatusValue: 'Unavailable',
      };
      entry.ErrorMessage = error instanceof Error ? error.message : String(error);
    }
    this.syncCard(entry);
  }

  private async saveQuickEdit(entry: MountedRecordCard): Promise<void> {
    const saveHandler = this.callbacks?.GetSavePreview();
    if (this.isDestroyed || !entry.IsAllowed || !saveHandler || entry.IsSaving) return;

    const updatedFields = ComputeQuickEditDiff(entry.Summary, entry.EditDrafts);
    if (Object.keys(updatedFields).length === 0) {
      entry.IsEditing = false;
      entry.EditDrafts = {};
      entry.ErrorMessage = null;
      this.syncCard(entry);
      return;
    }

    const reqSeq = entry.RequestSeq;
    const threadId = this.callbacks?.GetActiveThreadID() ?? null;
    entry.IsSaving = true;
    entry.ErrorMessage = null;
    this.syncCard(entry);

    try {
      const result = await saveHandler({
        Link: entry.Link,
        Summary: entry.Summary,
        UpdatedFields: updatedFields,
      });
      if (!this.isEntryCurrent(entry, reqSeq, threadId)) return;
      if (!result.Success) {
        entry.IsSaving = false;
        entry.ErrorMessage = result.ErrorMessage?.trim() || 'Unable to save record changes.';
        this.syncCard(entry);
        return;
      }
      entry.Summary = result.Preview
        ? {
            ...result.Preview,
            EntityDisplayName: FormatFriendlyInboxEntityDisplayName(
              result.Preview.EntityDisplayName || entry.Link.EntityName,
            ),
          }
        : ApplyQuickEditUpdatesToPreview(entry.Summary, updatedFields);
      this.previewCache.set(entry.Key, {
        Summary: entry.Summary,
        Allowed: true,
        ErrorMessage: null,
      });
      entry.IsEditing = false;
      entry.IsSaving = false;
      entry.EditDrafts = {};
      entry.ErrorMessage = null;
      this.syncCard(entry);
    } catch (error) {
      if (!this.isEntryCurrent(entry, reqSeq, threadId)) return;
      entry.IsSaving = false;
      entry.ErrorMessage = error instanceof Error ? error.message : String(error);
      this.syncCard(entry);
    }
  }

  private isEntryCurrent(
    entry: MountedRecordCard,
    reqSeq: number,
    threadId: string | null,
  ): boolean {
    if (this.isDestroyed || entry.RequestSeq !== reqSeq) return false;
    if (this.mounted.get(entry.Key) !== entry) return false;
    if (threadId !== null && !InboxIdsEqual(this.callbacks?.GetActiveThreadID(), threadId)) {
      return false;
    }
    return true;
  }

  private buildFooterActions(entry: MountedRecordCard): RecordPreviewFooterAction[] {
    if (!this.callbacks?.OnSubmitLinkFeedback) return [];
    if (this.callbacks.HasSubmitLinkFeedback && !this.callbacks.HasSubmitLinkFeedback()) return [];
    const actions: RecordPreviewFooterAction[] = [];
    if (entry.Link.State !== 'Confirmed') {
      actions.push({
        ID: 'confirm', Label: 'Confirm',
        Icon: 'fa-solid fa-check',
        TestId: `inbox-record-confirm-${entry.Link.ID}`,
        Title: 'Confirm this linked record',
        OnClick: () => {
          void this.callbacks?.OnSubmitLinkFeedback?.(entry.Link.ID, 'Confirm');
        },
      });
    }
    actions.push({
      ID: 'dismiss', Label: 'Dismiss',
      Icon: 'fa-solid fa-xmark',
      TestId: `inbox-record-dismiss-${entry.Link.ID}`,
      Title: 'Dismiss this linked record',
      OnClick: () => {
        void this.callbacks?.OnSubmitLinkFeedback?.(entry.Link.ID, 'Dismiss');
      },
    });
    return actions;
  }

  private syncCard(entry: MountedRecordCard): void {
    const canQuickEdit = Boolean(
      entry.IsAllowed && Boolean(this.callbacks?.GetSavePreview()) && entry.Summary.CanEditRecord,
    );
    const options: RecordPreviewCardOptions = {
      Summary: entry.Summary,
      IsLoading: entry.IsLoading,
      AllowQuickEdit: canQuickEdit,
      IsEditing: entry.IsEditing,
      IsSavingEdit: entry.IsSaving,
      EditDrafts: entry.EditDrafts,
      EditErrorMessage: entry.ErrorMessage,
      FooterActions: this.buildFooterActions(entry),
      OnNavigate:
        entry.IsAllowed && this.callbacks?.OnRecordOpenRequested
          ? (event) => {
              this.callbacks?.OnRecordOpenRequested?.(
                new RecordOpenRequestedEventArgs(
                  entry.Link.EntityName,
                  entry.Link.RecordID,
                  entry.Link.EntityID,
                  event.OpenInNewTab,
                ),
              );
            }
          : undefined,
      OnTitleClick: entry.IsAllowed ? undefined : () => {},
      OnStartEdit: () => {
        if (!canQuickEdit) return;
        entry.IsEditing = true;
        entry.IsSaving = false;
        entry.ErrorMessage = null;
        entry.EditDrafts = BuildInitialEditDrafts(entry.Summary);
        this.syncCard(entry);
      },
      OnDraftChange: (name, value) => {
        entry.EditDrafts = { ...entry.EditDrafts, [name]: value };
        this.syncCard(entry);
      },
      OnCancelEdit: () => {
        if (entry.IsSaving) return;
        entry.IsEditing = false;
        entry.EditDrafts = {};
        entry.ErrorMessage = null;
        this.syncCard(entry);
      },
      OnSaveEdit: () => {
        void this.saveQuickEdit(entry);
      },
    };
    entry.Controller.Update(options);
  }
}
