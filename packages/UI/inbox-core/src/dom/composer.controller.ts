/**
 * L1 Vanilla DOM Controller #3: `MJInboxComposerController`.
 * Inline Reply / Reply All / Forward composer with:
 * - Per-thread unsent draft preservation across refreshes and state updates
 * - Server-authoritative HMAC AudienceHash preview (never client-made hashes) + two-step TOCTOU re-confirm
 * - User-requested `Draft Reply` gated by monotonic governance
 * - External-Audience Guardrail and 10s Server Undo Outbox / Pending Approval handling
 */

import {
  DEFAULT_BLOCK_SPEC,
  PlainTextToHtml,
} from '@memberjunction/html-editor-core/dom';
import {
  BuildReplySubmission,
  BuildSendDraftSubmission,
  CreateThreadReplyDraft,
  IsChatChannelThread,
  IsExternalSendConfirmationError,
  IsUuidIdentifier,
  ParseRecipientInput,
  ValidateComposerDraft,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
import { EscapeInboxHtml } from '../engines/message-format.engine.js';
import {
  AfterDraftReplyEventArgs,
  AfterReplySendEventArgs,
  BeforeDraftReplyEventArgs,
  BeforeReplySendEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAudiencePreviewRequest,
  InboxAudiencePreviewResult,
  InboxDraftRequestModel,
  InboxDraftResultModel,
  InboxEffectiveGovernanceState,
  InboxParticipantModel,
  InboxReplySubmission,
  InboxSendDraftSubmission,
  InboxSendResultModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateInboxIconButton,
  CreateVendorChannelIcon,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveVendorIconKind,
} from './dom-helpers.js';
import {
  CreateInboxRichEditor,
  type InboxRichEditorHandle,
} from './inbox-rich-editor.js';

/** Options controlling draft restoration into {@link MJInboxComposerController}. */
export interface InboxRestoreDraftOptions {
  /** When true, overwrite even if the user has typed newer draft content. Defaults to false. */
  Force?: boolean;
  /** Optional status notice shown in the composer after restoring. */
  Notice?: string | null;
  /** Optional cancelled or persisted draft message ID this restored draft originated from. */
  SourceDraftMessageID?: string | null;
  /** Original account ID of {@link SourceDraftMessageID}. */
  SourceDraftAccountID?: string | null;
  /** Optional freshly updated thread model used to compute the canonical reply source key. */
  CurrentThread?: InboxThreadModel | null;
}

/** Configuration passed into {@link MJInboxComposerController}. */
export interface InboxComposerControllerOptions {
  Thread: InboxThreadModel | null;
  Governance: InboxEffectiveGovernanceState;
  CurrentUserAddress?: string | null;
  AccountAddress?: string | null;
  InitialMode?: 'reply' | 'replyAll' | 'forward';
  OnBeforeReplySend?: (args: BeforeReplySendEventArgs) => void;
  OnAfterReplySend?: (args: AfterReplySendEventArgs) => void;
  OnSendReply?: (payload: InboxReplySubmission) => Promise<InboxSendResultModel>;
  /** Re-send an existing persisted draft or cancelled message in place (`Inbox.SendDraft`), preserving stored attachments. */
  OnSendDraft?: (payload: InboxSendDraftSubmission) => Promise<InboxSendResultModel>;
  OnPreviewAudience?: (request: InboxAudiencePreviewRequest) => Promise<InboxAudiencePreviewResult>;
  OnBeforeDraftReply?: (args: BeforeDraftReplyEventArgs) => void;
  OnAfterDraftReply?: (args: AfterDraftReplyEventArgs) => void;
  OnDraftReply?: (request: InboxDraftRequestModel) => Promise<InboxDraftResultModel>;
  /** Internal workspace hook invoked synchronously when a reply is queued so Undo can restore the exact draft. */
  OnReplyQueuedDraft?: (draft: InboxComposerDraftState, result: InboxSendResultModel) => void;
  /** Internal workspace hook invoked when a restored cancelled draft is superseded by a newly created message. */
  OnSupersededDraftSent?: (sourceDraftMessageID: string) => void;
  /** Internal workspace hook invoked when an existing draft row was re-queued in place via `OnSendDraft`. */
  OnDraftResentInPlace?: (draftMessageID: string, result: InboxSendResultModel) => void;
  /** Whether the reply composer is currently expanded to fill the Thread Detail reading pane. */
  IsExpanded?: boolean;
  /** Invoked when the user toggles Expand / Restore (`⤢` / `⤡`) in the composer header. */
  OnToggleExpanded?: (expanded: boolean) => void;
  /** Optional user-dragged custom height (px) for the reply dock (`null` resets to auto). */
  CustomHeightPx?: number | null;
  /** Invoked when the user drags the top composer resize handle or double-clicks to reset. */
  OnResizeHeight?: (heightPx: number | null) => void;
  /** User preference: whether external sends require explicit confirmation checkbox (default false). */
  RequireExternalConfirmation?: boolean;
  /** User preference: configured Undo Send delay in seconds (`0` = send immediately, default `0`). */
  UndoSendDelaySeconds?: number;
}

interface SavedForwardModeState {
  BodyPlainText: string;
  BodyHTML?: string | null;
  To: InboxComposerDraftState['To'];
  CC: InboxComposerDraftState['CC'];
  BCC: InboxComposerDraftState['BCC'];
  ExternalAcknowledged: boolean;
  ServerAudienceHash: string | null;
}

interface ThreadModeMemory {
  ReplyBody: string;
  ReplyBodyHtml?: string | null;
  ForwardState: SavedForwardModeState | null;
}

interface DraftReconcileOutcome {
  Draft: InboxComposerDraftState;
  Changed: boolean;
  NeedsPreview: boolean;
}

function serializeParticipants(list: ReadonlyArray<InboxParticipantModel>): string {
  return list
    .map(
      (p) =>
        `${(p.Role ?? 'To').toUpperCase()}:${p.Address.trim().toLowerCase()}:${p.IsExternal ? '1' : '0'}`,
    )
    .sort()
    .join('|');
}

function areRecipientListsEqual(
  a: ReadonlyArray<InboxParticipantModel>,
  b: ReadonlyArray<InboxParticipantModel>,
): boolean {
  return a.length === b.length && serializeParticipants(a) === serializeParticipants(b);
}

function computeThreadReplySourceKey(
  thread: InboxThreadModel,
  currentUserAddress?: string | null,
  accountAddress?: string | null,
): string {
  const nonDraftMessages = thread.Messages.filter(
    (m) => m.MessageKind !== 'Draft' && !m.IsDraft && m.OutboxState !== 'Cancelled',
  );
  const latestInbound = [...nonDraftMessages].reverse().find((m) => m.Direction === 'Inbound');
  const latestAny =
    nonDraftMessages[nonDraftMessages.length - 1] ?? thread.Messages[thread.Messages.length - 1];
  const anchor = latestInbound ?? latestAny ?? null;
  const anchorSig = anchor
    ? [
        anchor.ID.trim().toLowerCase(),
        anchor.Direction,
        anchor.SenderAddress.trim().toLowerCase(),
        anchor.IsExternalAudience ? '1' : '0',
        serializeParticipants(anchor.Recipients),
      ].join('#')
    : '';
  return [
    (currentUserAddress ?? '').trim().toLowerCase(),
    (accountAddress ?? '').trim().toLowerCase(),
    thread.SenderAddress.trim().toLowerCase(),
    thread.IsExternalAudience ? '1' : '0',
    thread.AudienceHash ?? '',
    serializeParticipants(thread.Participants),
    anchorSig,
  ].join('||');
}

/** Standalone L1 Vanilla DOM inline Reply / Reply All / Forward Composer controller. */
export class MJInboxComposerController {
  private container: HTMLElement | null = null;
  private options: InboxComposerControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly draftsByThread = new Map<string, InboxComposerDraftState>();
  private readonly draftSourceKeyByThread = new Map<string, string>();
  private readonly staleRecipientsByThread = new Map<string, string>();
  private readonly modeMemoryByThread = new Map<string, ThreadModeMemory>();
  private readonly sourceDraftMessageIdByThread = new Map<string, string>();
  private draft: InboxComposerDraftState | null = null;
  private lastThreadId: string | null = null;
  private statusNotice: string | null = null;
  private readonly sendingThreadKeys = new Set<string>();
  private readonly draftRequestSeqByThread = new Map<string, number>();
  private isPreviewingAudience = false;
  private editorHandle: InboxRichEditorHandle | null = null;
  private previewSeq = 0;
  private isDestroyed = false;
  private pendingToInputValue = '';
  private chatToolbarOpen = false;
  private restoreFocusAfterSendThreadId: string | null = null;
  private endResizeDrag?: () => void;

  constructor(options: InboxComposerControllerOptions) {
    this.options = { ...options };
    this.syncThread(options.Thread, options.InitialMode ?? 'reply');
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposerControllerOptions>): void {
    const prevThread = this.options.Thread;
    const prevGov = this.options.Governance;
    const prevExpanded = Boolean(this.options.IsExpanded);
    const prevReqExt = Boolean(this.options.RequireExternalConfirmation);
    const prevUndoDelay = this.options.UndoSendDelaySeconds ?? 0;
    this.options = { ...this.options, ...next };
    const nextThread = next.Thread !== undefined ? next.Thread : this.options.Thread;
    const nextId = nextThread?.ID ?? null;
    const prevKey = this.lastThreadId?.toLowerCase() ?? null;
    const nextKey = nextId?.toLowerCase() ?? null;

    if (nextKey !== prevKey) {
      if (prevKey && this.draft) {
        this.draftsByThread.set(prevKey, this.draft);
      }
      this.pendingToInputValue = '';
      this.chatToolbarOpen = false;
      const needsPreview = this.syncThread(
        nextThread,
        next.InitialMode ?? this.options.InitialMode ?? 'reply',
      );
      this.Render();
      if (needsPreview) {
        void this.refreshAudiencePreview();
      }
      return;
    }

    const expandChanged =
      next.IsExpanded !== undefined && next.IsExpanded !== prevExpanded;

    // Same thread updated (e.g. Starred, Read, Hydrated, newer message arrived, Governance or self address updated):
    // NEVER discard the user's typed draft, and NEVER adopt a new AudienceHash without its matching recipients!
    if (nextThread && this.draft) {
      const reconciled = this.reconcileDraftWithThread(nextThread, this.draft);
      if (reconciled.Changed) {
        this.draft = reconciled.Draft;
        this.saveActiveDraft();
        this.Render();
        if (reconciled.NeedsPreview) {
          void this.refreshAudiencePreview();
        }
        return;
      }

      // Preserve focus & typing when only unrelated thread metadata changed (e.g. Star / MarkRead).
      const isTyping = Boolean(this.editorHandle?.HasFocus());
      const govChanged =
        prevGov.EffectivePolicy.AllowAgentDrafting !==
          this.options.Governance.EffectivePolicy.AllowAgentDrafting ||
        prevGov.EffectivePolicy.UndoWindowSeconds !==
          this.options.Governance.EffectivePolicy.UndoWindowSeconds ||
        Boolean(prevGov.EffectivePolicy.RequireExternalSendConfirm) !==
          Boolean(this.options.Governance.EffectivePolicy.RequireExternalSendConfirm) ||
        prevReqExt !== Boolean(this.options.RequireExternalConfirmation) ||
        prevUndoDelay !== (this.options.UndoSendDelaySeconds ?? 0);
      if (isTyping && !govChanged && !expandChanged && InboxIdsEqual(prevThread?.ID, nextThread.ID)) {
        this.updateSendButtonState();
        return;
      }
      if (govChanged || expandChanged) {
        this.Render();
      }
      return;
    }

    if (!nextThread && this.draft) {
      this.draft = null;
      this.Render();
    }
  }

  public SetMode(mode: 'reply' | 'replyAll' | 'forward'): void {
    if (!this.options.Thread || this.isActiveThreadSending()) return;
    const activeKey = this.options.Thread.ID.toLowerCase();
    if (this.draft?.Mode === mode) {
      if (
        mode !== 'forward' &&
        this.staleRecipientsByThread.has(activeKey) &&
        !this.draft.BodyPlainText.trim()
      ) {
        this.handleRefreshRecipients();
      }
      return;
    }

    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.draftRequestSeqByThread.set(
      activeKey,
      (this.draftRequestSeqByThread.get(activeKey) ?? 0) + 1,
    );

    const memory = this.captureCurrentModeIntoMemory(activeKey);
    const preservedAttachments = this.draft?.Attachments ? this.draft.Attachments.map((a) => ({ ...a })) : [];
    const preservedSourceId =
      this.draft?.SourceDraftMessageID ?? this.sourceDraftMessageIdByThread.get(activeKey) ?? null;
    const preservedSourceAccountId = this.draft?.SourceDraftAccountID ?? null;
    const nextDraft: InboxComposerDraftState = {
      ...this.buildDraftForMode(this.options.Thread, mode, memory),
      Attachments: preservedAttachments,
      ...(preservedSourceId ? { SourceDraftMessageID: preservedSourceId } : {}),
      ...(preservedSourceAccountId ? { SourceDraftAccountID: preservedSourceAccountId } : {}),
    };
    this.draft = nextDraft;
    this.statusNotice = null;
    this.staleRecipientsByThread.delete(activeKey);
    this.draftSourceKeyByThread.set(
      activeKey,
      computeThreadReplySourceKey(
        this.options.Thread,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
      ),
    );
    this.saveActiveDraft();
    this.Render();
    if (
      (mode === 'replyAll' || mode === 'forward') &&
      nextDraft.To.length + nextDraft.CC.length + nextDraft.BCC.length > 0 &&
      !nextDraft.ServerAudienceHash
    ) {
      void this.refreshAudiencePreview();
    }
  }

  public InsertDraftText(text: string, expectedThreadID?: string | null): boolean {
    return this.SetDraftBody(text, null, expectedThreadID);
  }

  /** Replace the active draft body with plain text and optional sanitized rich HTML. */
  public SetDraftBody(
    plainText: string,
    html?: string | null,
    expectedThreadID?: string | null,
  ): boolean {
    if (!this.draft) return false;
    if (expectedThreadID !== undefined) {
      if (!expectedThreadID || !InboxIdsEqual(this.draft.ThreadID, expectedThreadID)) {
        return false;
      }
    }
    this.draft = {
      ...this.draft,
      BodyPlainText: plainText,
      BodyHTML: html && html.trim() ? html : null,
    };
    this.saveActiveDraft();
    this.Render();
    return true;
  }

  /**
   * Insert a quoted-reply citation into the active composer, preserving any existing rich HTML
   * formatting, and place the editing caret AFTER the quote block so typing goes into the reply.
   */
  public InsertQuotedMessage(senderName: string, snippet: string): void {
    if (!this.draft) return;
    const cleanSnippet = snippet.replace(/\s+/g, ' ').trim();
    if (!cleanSnippet) {
      this.FocusEditor();
      return;
    }
    const cleanSender = senderName.trim();
    const quoteLine = cleanSender ? `> ${cleanSender}: ${cleanSnippet}` : `> ${cleanSnippet}`;
    const existingPlain = this.draft.BodyPlainText.trim();
    const nextPlain = existingPlain ? `${quoteLine}\n\n${existingPlain}` : `${quoteLine}\n\n`;

    const existingHtml = (this.draft.BodyHTML ?? '').trim();
    let nextHtml: string | null = null;
    if (existingHtml) {
      const safeQuoteInner = cleanSender
        ? `<strong>${EscapeInboxHtml(cleanSender)}</strong>: ${EscapeInboxHtml(cleanSnippet)}`
        : EscapeInboxHtml(cleanSnippet);
      nextHtml = `<blockquote><p>${safeQuoteInner}</p></blockquote>${existingHtml}`;
    } else if (!existingPlain) {
      const safeQuoteInner = cleanSender
        ? `<strong>${EscapeInboxHtml(cleanSender)}</strong>: ${EscapeInboxHtml(cleanSnippet)}`
        : EscapeInboxHtml(cleanSnippet);
      nextHtml = `<blockquote><p>${safeQuoteInner}</p></blockquote><p><br></p>`;
    }

    this.SetDraftBody(nextPlain, nextHtml);
    this.editorHandle?.FocusAtEnd();
  }

  public FocusEditor(): void {
    if (this.editorHandle) {
      this.editorHandle.Focus();
      return;
    }
    const surface = this.container?.querySelector<HTMLElement>(
      '[data-testid="inbox-composer-textarea"]',
    );
    surface?.focus();
  }

  /** Clear any tracked source draft reference after that draft row was explicitly discarded. */
  public ClearSourceDraftReference(messageID: string): void {
    const targetLower = messageID.trim().toLowerCase();
    for (const [threadKey, srcId] of this.sourceDraftMessageIdByThread.entries()) {
      if (srcId.trim().toLowerCase() === targetLower) {
        this.sourceDraftMessageIdByThread.delete(threadKey);
      }
    }
    for (const [threadKey, storedDraft] of this.draftsByThread.entries()) {
      if (storedDraft.SourceDraftMessageID && InboxIdsEqual(storedDraft.SourceDraftMessageID, messageID)) {
        this.draftsByThread.set(threadKey, {
          ...storedDraft,
          SourceDraftMessageID: null,
          SourceDraftAccountID: null,
        });
      }
    }
    if (this.draft?.SourceDraftMessageID && InboxIdsEqual(this.draft.SourceDraftMessageID, messageID)) {
      this.draft = {
        ...this.draft,
        SourceDraftMessageID: null,
        SourceDraftAccountID: null,
      };
      this.Render();
    }
  }

  /**
   * Restore a captured draft (body, To/CC/BCC, mode, attachments) into the target thread's composer.
   * Refuses to overwrite newer text the user has typed since unless `Force` is explicitly true.
   */
  public RestoreDraft(
    draft: InboxComposerDraftState,
    options?: InboxRestoreDraftOptions,
  ): 'restored' | 'skipped-dirty' {
    if (!draft.ThreadID) return 'skipped-dirty';
    const targetKey = draft.ThreadID.toLowerCase();
    if (this.sendingThreadKeys.has(targetKey)) {
      return 'skipped-dirty';
    }
    const isActive = this.isThreadActive(draft.ThreadID);
    const existingDraft = isActive ? this.draft : (this.draftsByThread.get(targetKey) ?? null);
    const sourceThread = options?.CurrentThread ?? (isActive ? this.options.Thread : null);
    if (!options?.Force && this.hasUserAuthoredDraftContent(targetKey, existingDraft, sourceThread)) {
      return 'skipped-dirty';
    }

    const restoredDraft = cloneComposerDraft(draft);
    restoredDraft.ExternalAcknowledged = false;
    restoredDraft.IsDraftingAI = false;
    const resolvedSourceDraftId =
      options?.SourceDraftMessageID !== undefined
        ? options.SourceDraftMessageID
        : (draft.SourceDraftMessageID ?? null);
    const resolvedSourceAccountId =
      options?.SourceDraftAccountID !== undefined
        ? options.SourceDraftAccountID
        : (draft.SourceDraftAccountID ?? draft.AccountID);
    restoredDraft.SourceDraftMessageID = resolvedSourceDraftId;
    restoredDraft.SourceDraftAccountID = resolvedSourceAccountId;

    this.draftRequestSeqByThread.set(
      targetKey,
      (this.draftRequestSeqByThread.get(targetKey) ?? 0) + 1,
    );
    this.staleRecipientsByThread.delete(targetKey);
    this.draftsByThread.set(targetKey, restoredDraft);
    this.saveRestoredDraftModeMemory(targetKey, restoredDraft);
    if (resolvedSourceDraftId) {
      this.sourceDraftMessageIdByThread.set(targetKey, resolvedSourceDraftId);
    } else {
      this.sourceDraftMessageIdByThread.delete(targetKey);
    }

    if (sourceThread) {
      this.draftSourceKeyByThread.set(
        targetKey,
        computeThreadReplySourceKey(
          sourceThread,
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        ),
      );
    } else {
      this.draftSourceKeyByThread.delete(targetKey);
    }

    if (isActive) {
      this.draft = restoredDraft;
      this.statusNotice =
        options?.Notice !== undefined ? options.Notice : 'Send cancelled — draft restored.';
      this.previewSeq++;
      this.isPreviewingAudience = false;
      this.Render();
      if (
        restoredDraft.To.length + restoredDraft.CC.length + restoredDraft.BCC.length > 0 &&
        !restoredDraft.ServerAudienceHash
      ) {
        void this.refreshAudiencePreview();
      }
    }

    return 'restored';
  }

  private saveRestoredDraftModeMemory(
    threadKey: string,
    restoredDraft: InboxComposerDraftState,
  ): void {
    this.modeMemoryByThread.set(
      threadKey,
      restoredDraft.Mode === 'forward'
        ? {
            ReplyBody: '',
            ForwardState: {
              BodyPlainText: restoredDraft.BodyPlainText,
              To: restoredDraft.To.map((r) => ({ ...r })),
              CC: restoredDraft.CC.map((r) => ({ ...r })),
              BCC: restoredDraft.BCC.map((r) => ({ ...r })),
              ExternalAcknowledged: false,
              ServerAudienceHash: restoredDraft.ServerAudienceHash,
            },
          }
        : {
            ReplyBody: restoredDraft.BodyPlainText,
            ForwardState: null,
          },
    );
  }

  public GetDraftSnapshot(): InboxComposerDraftState | null {
    return this.draft ? { ...this.draft } : null;
  }

  public Render(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const hadFocus = Boolean(this.editorHandle?.HasFocus());

    this.destroyEditor();
    this.listeners.Clear();
    ClearEl(this.container);

    if (!this.options.Thread || !this.draft) {
      return;
    }

    const draft = this.draft;
    const validation = this.validateDraft(draft);
    const card = CreateEl(doc, 'section', 'mj-inbox-composer-card');
    card.setAttribute('aria-label', 'Reply composer');
    card.dataset['testid'] = 'inbox-composer';
    if (this.options.IsExpanded) {
      card.dataset['expanded'] = 'true';
    }

    if (this.options.OnResizeHeight && !this.options.IsExpanded) {
      card.appendChild(this.buildResizeHandle(doc));
    }

    const isChatThread = IsChatChannelThread(this.options.Thread);
    if (isChatThread && this.options.Thread) {
      this.renderCompactChatComposer(doc, card, this.options.Thread, draft, validation);
      this.container.appendChild(card);
      if (hadFocus) {
        this.editorHandle?.Focus();
      }
      return;
    }

    card.appendChild(this.buildRouteBar(doc, draft));
    card.appendChild(this.buildEditableRecipientBar(doc, draft));

    if (validation.RequiresExternalAck) {
      card.appendChild(this.buildExternalGuardrail(doc, draft, validation.ExternalRecipients.length));
    }

    const staleNotice = this.lastThreadId
      ? (this.staleRecipientsByThread.get(this.lastThreadId.toLowerCase()) ?? null)
      : null;
    if (staleNotice && draft.Mode !== 'forward') {
      card.appendChild(this.buildStaleRecipientsBanner(doc, staleNotice));
    }

    const editorHost = CreateEl(doc, 'div', 'mj-inbox-composer-editor-slot');
    const ariaLabel = `Write your ${draft.Mode === 'forward' ? 'forward note' : 'reply'}`;
    const placeholder = `Write your ${draft.Mode === 'forward' ? 'forward note' : 'reply'}...`;

    this.editorHandle = CreateInboxRichEditor({
      Document: doc,
      Host: editorHost,
      Listeners: this.listeners,
      TestId: 'inbox-composer-textarea',
      Placeholder: placeholder,
      AriaLabel: ariaLabel,
      InitialPlainText: draft.BodyPlainText,
      InitialHtml: draft.BodyHTML ?? null,
      MinHeight: this.options.IsExpanded ? '12rem' : '4.5rem',
      MaxHeight: this.options.IsExpanded ? null : '14rem',
      Disabled: this.isActiveThreadSending(),
      EnterToSubmit: false,
      OnBodyChange: (nextPlain, nextHtml) => this.handleEditorBodyChange(nextPlain, nextHtml),
      OnSendShortcut: () => {
        void this.handleSend();
      },
    });
    card.appendChild(editorHost);

    if (draft.Attachments.length > 0) {
      card.appendChild(this.buildAttachmentsBar(doc, draft));
    }

    if (this.statusNotice) {
      const notice = CreateEl(doc, 'div', 'mj-inbox-composer-bar', this.statusNotice);
      notice.dataset['testid'] = 'inbox-composer-status';
      card.appendChild(notice);
    }

    card.appendChild(this.buildFooter(doc, validation));
    this.container.appendChild(card);

    if (hadFocus) {
      this.editorHandle.Focus();
    }
  }

  private handleEditorBodyChange(nextPlain: string, nextHtml: string | null): void {
    if (!this.draft) return;
    this.draft = {
      ...this.draft,
      BodyPlainText: nextPlain,
      BodyHTML: nextHtml,
    };
    if (this.draft.Mode !== 'forward' && this.lastThreadId) {
      const mem = this.modeMemoryByThread.get(this.lastThreadId.toLowerCase());
      if (mem) {
        mem.ReplyBody = nextPlain;
        mem.ReplyBodyHtml = nextHtml;
      }
    }
    this.saveActiveDraft();
    this.updateSendButtonState();
  }

  private renderCompactChatComposer(
    doc: Document,
    card: HTMLElement,
    thread: InboxThreadModel,
    draft: InboxComposerDraftState,
    validation: ReturnType<typeof ValidateComposerDraft>,
  ): void {
    const isExpanded = Boolean(this.options.IsExpanded);
    const showToolbar = isExpanded || this.chatToolbarOpen;
    card.dataset['channelMode'] = 'chat';
    card.dataset['chatCompact'] = isExpanded ? 'false' : 'true';
    card.dataset['toolbarOpen'] = String(showToolbar);

    card.appendChild(this.buildChatComposerHeader(doc, thread));

    if (validation.RequiresExternalAck) {
      card.appendChild(this.buildExternalGuardrail(doc, draft, validation.ExternalRecipients.length));
    }

    const staleNotice = this.lastThreadId
      ? (this.staleRecipientsByThread.get(this.lastThreadId.toLowerCase()) ?? null)
      : null;
    if (staleNotice) {
      card.appendChild(this.buildStaleRecipientsBanner(doc, staleNotice));
    }

    const row = CreateEl(doc, 'div', 'mj-inbox-chat-composer-row');
    row.dataset['testid'] = 'inbox-chat-composer-row';

    const editorHost = CreateEl(doc, 'div', 'mj-inbox-composer-editor-slot mj-inbox-chat-editor-slot');
    const ariaLabel = `Message ${thread.Subject || 'chat'}`;
    const placeholder = `Message ${thread.Subject || 'chat'}... (Enter to send, Shift+Enter for new line)`;

    this.editorHandle = CreateInboxRichEditor({
      Document: doc,
      Host: editorHost,
      Listeners: this.listeners,
      TestId: 'inbox-composer-textarea',
      Placeholder: placeholder,
      AriaLabel: ariaLabel,
      InitialPlainText: draft.BodyPlainText,
      InitialHtml: draft.BodyHTML ?? null,
      MinHeight: isExpanded ? '12rem' : '1.45rem',
      MaxHeight: isExpanded ? null : '10rem',
      // Keep the chat editor enabled during in-flight sends so focus never drops to <body>
      // and single-key workspace shortcuts (`s` snooze, `e` archive) can never fire mid-typing.
      Disabled: false,
      InitialShowToolbar: showToolbar,
      EnterToSubmit: true,
      OnBodyChange: (nextPlain, nextHtml) => this.handleEditorBodyChange(nextPlain, nextHtml),
      OnSendShortcut: () => {
        void this.handleSend();
      },
    });
    row.appendChild(editorHost);
    row.appendChild(this.buildCompactChatActions(doc, card, validation, isExpanded));
    card.appendChild(row);

    if (draft.Attachments.length > 0) {
      card.appendChild(this.buildAttachmentsBar(doc, draft));
    }

    if (this.statusNotice) {
      const notice = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-chat-status-bar', this.statusNotice);
      notice.dataset['testid'] = 'inbox-composer-status';
      card.appendChild(notice);
    }
  }

  private buildCompactChatActions(
    doc: Document,
    card: HTMLElement,
    validation: ReturnType<typeof ValidateComposerDraft>,
    isExpanded: boolean,
  ): HTMLElement {
    const actions = CreateEl(doc, 'div', 'mj-inbox-chat-composer-actions');
    const sending = this.isActiveThreadSending();
    const undoSec = this.getEffectiveUndoSeconds();

    if (!isExpanded) {
      const formatBtn = CreateBtn(
        doc,
        'mj-inbox-icon-btn mj-inbox-chat-format-btn',
        '',
        'inbox-chat-format-toggle',
      );
      formatBtn.title = this.chatToolbarOpen ? 'Hide formatting toolbar' : 'Show formatting toolbar';
      formatBtn.setAttribute('aria-label', formatBtn.title);
      formatBtn.setAttribute('aria-pressed', String(this.chatToolbarOpen));
      const fmtIcon = CreateEl(doc, 'i', 'fa-solid fa-font');
      fmtIcon.setAttribute('aria-hidden', 'true');
      formatBtn.appendChild(fmtIcon);
      this.listeners.Add(formatBtn, 'click', () => {
        this.chatToolbarOpen = !this.chatToolbarOpen;
        const open = Boolean(this.options.IsExpanded) || this.chatToolbarOpen;
        card.dataset['toolbarOpen'] = String(open);
        this.editorHandle?.SetToolbarVisible(open);
        formatBtn.setAttribute('aria-pressed', String(this.chatToolbarOpen));
        formatBtn.title = this.chatToolbarOpen ? 'Hide formatting toolbar' : 'Show formatting toolbar';
        formatBtn.setAttribute('aria-label', formatBtn.title);
        this.editorHandle?.Focus();
      });
      actions.appendChild(formatBtn);
    }

    const draftBtn = CreateBtn(
      doc,
      'mj-inbox-icon-btn mj-inbox-chat-draft-btn',
      '',
      'inbox-composer-draft-btn',
    );
    draftBtn.title =
      validation.AIDraftDisabledReason ??
      (this.draft?.IsDraftingAI ? 'Drafting with AI...' : 'Draft with AI');
    draftBtn.setAttribute('aria-label', draftBtn.title);
    const sparkIcon = CreateEl(
      doc,
      'i',
      this.draft?.IsDraftingAI ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-wand-magic-sparkles',
    );
    sparkIcon.setAttribute('aria-hidden', 'true');
    draftBtn.appendChild(sparkIcon);
    draftBtn.disabled = sending || !validation.CanRequestAIDraft || Boolean(this.draft?.IsDraftingAI);
    this.listeners.Add(draftBtn, 'click', () => {
      void this.handleDraftReply();
    });

    const sendBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary mj-inbox-chat-send-btn',
      '',
      'inbox-composer-send-btn',
    );
    const sendIcon = CreateEl(doc, 'i', 'fa-solid fa-paper-plane');
    sendIcon.setAttribute('aria-hidden', 'true');
    const sendLabel = sending
      ? undoSec > 0
        ? 'Queueing...'
        : 'Sending...'
      : undoSec > 0
        ? `Send (${undoSec}s)`
        : 'Send';
    sendBtn.append(sendIcon, CreateEl(doc, 'span', 'mj-inbox-chat-send-label', sendLabel));
    sendBtn.title = 'Send message (Enter)';
    sendBtn.disabled = sending || !validation.CanSend;
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    actions.append(draftBtn, sendBtn);
    return actions;
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.endResizeDrag?.();
    this.destroyEditor();
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private destroyEditor(): void {
    if (this.editorHandle) {
      this.editorHandle.Destroy();
      this.editorHandle = null;
    }
  }

  private isThreadActive(threadId: string | null | undefined): boolean {
    return Boolean(threadId && this.lastThreadId && InboxIdsEqual(this.lastThreadId, threadId));
  }

  private isActiveThreadSending(): boolean {
    return Boolean(this.lastThreadId && this.sendingThreadKeys.has(this.lastThreadId.toLowerCase()));
  }

  private getDefaultForwardBody(
    threadId: string | null | undefined,
    referenceThread?: InboxThreadModel | null,
  ): string {
    const resolvedThread =
      referenceThread && (!threadId || InboxIdsEqual(referenceThread.ID, threadId))
        ? referenceThread
        : this.options.Thread && (!threadId || InboxIdsEqual(this.options.Thread.ID, threadId))
          ? this.options.Thread
          : null;
    if (!resolvedThread) return '';
    return CreateThreadReplyDraft(
      resolvedThread,
      'forward',
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    ).BodyPlainText.trim();
  }

  private hasUserAuthoredDraftContent(
    threadKey: string,
    existingDraft: InboxComposerDraftState | null,
    referenceThread?: InboxThreadModel | null,
  ): boolean {
    const defaultForwardBody = this.getDefaultForwardBody(
      existingDraft?.ThreadID ?? referenceThread?.ID ?? threadKey,
      referenceThread,
    );

    if (existingDraft) {
      if (existingDraft.Attachments.length > 0) {
        return true;
      }
      if (existingDraft.Mode === 'forward') {
        if (
          existingDraft.To.length > 0 ||
          existingDraft.CC.length > 0 ||
          existingDraft.BCC.length > 0
        ) {
          return true;
        }
        const trimmed = existingDraft.BodyPlainText.trim();
        if (trimmed.length > 0 && trimmed !== defaultForwardBody) {
          return true;
        }
      } else if (existingDraft.BodyPlainText.trim().length > 0) {
        return true;
      }
    }

    const memory = this.modeMemoryByThread.get(threadKey);
    if (memory) {
      // When the active draft is in reply / replyAll mode, its visible BodyPlainText is authoritative;
      // ignore any stale memory.ReplyBody (e.g. after clearing the visible reply box).
      const activeIsReplyMode =
        existingDraft !== null && (existingDraft.Mode === 'reply' || existingDraft.Mode === 'replyAll');
      if (!activeIsReplyMode && memory.ReplyBody.trim().length > 0) {
        return true;
      }

      // When the active draft is in forward mode, existingDraft itself is authoritative.
      // Otherwise count saved ForwardState only if it has recipients or differs from the default forward quote.
      const activeIsForwardMode = existingDraft !== null && existingDraft.Mode === 'forward';
      if (!activeIsForwardMode && memory.ForwardState) {
        const hasForwardRecipients =
          memory.ForwardState.To.length > 0 ||
          memory.ForwardState.CC.length > 0 ||
          memory.ForwardState.BCC.length > 0;
        const savedForwardBody = memory.ForwardState.BodyPlainText.trim();
        const hasUserEditedForwardBody =
          savedForwardBody.length > 0 && savedForwardBody !== defaultForwardBody;
        if (hasForwardRecipients || hasUserEditedForwardBody) {
          return true;
        }
      }
    }
    return false;
  }

  private buildAttachmentsBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar');
    bar.dataset['testid'] = 'inbox-composer-attachments';
    const row = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
    for (const att of draft.Attachments) {
      const kb = Math.max(1, Math.round(att.SizeBytes / 1024));
      const chip = CreateBtn(
        doc,
        'mj-inbox-chip mj-inbox-chip-link',
        `${att.FileName} (${kb} KB) ×`,
        `inbox-composer-remove-att-${att.ID}`,
      );
      chip.setAttribute('aria-label', `Remove attachment ${att.FileName}`);
      this.listeners.Add(chip, 'click', () => {
        if (!this.draft) return;
        this.draft = {
          ...this.draft,
          Attachments: this.draft.Attachments.filter((a) => !InboxIdsEqual(a.ID, att.ID)),
        };
        this.saveActiveDraft();
        this.Render();
      });
      row.appendChild(chip);
    }
    bar.appendChild(row);
    return bar;
  }

  private captureCurrentModeIntoMemory(threadKey: string): ThreadModeMemory {
    const existing = this.modeMemoryByThread.get(threadKey) ?? {
      ReplyBody: '',
      ForwardState: null,
    };
    if (this.draft) {
      if (this.draft.Mode === 'forward') {
        const defaultForwardBody = this.getDefaultForwardBody(this.draft.ThreadID, this.options.Thread);
        const hasRecipients =
          this.draft.To.length > 0 || this.draft.CC.length > 0 || this.draft.BCC.length > 0;
        const trimmedBody = this.draft.BodyPlainText.trim();
        const hasUserEditedBody = trimmedBody.length > 0 && trimmedBody !== defaultForwardBody;
        existing.ForwardState =
          hasRecipients || hasUserEditedBody
            ? {
                BodyPlainText: this.draft.BodyPlainText,
                BodyHTML: this.draft.BodyHTML ?? null,
                To: [...this.draft.To],
                CC: [...this.draft.CC],
                BCC: [...this.draft.BCC],
                ExternalAcknowledged: this.draft.ExternalAcknowledged,
                ServerAudienceHash: this.draft.ServerAudienceHash,
              }
            : null;
      } else {
        existing.ReplyBody = this.draft.BodyPlainText;
        existing.ReplyBodyHtml = this.draft.BodyHTML ?? null;
      }
    }
    this.modeMemoryByThread.set(threadKey, existing);
    return existing;
  }

  private buildDraftForMode(
    thread: InboxThreadModel,
    mode: 'reply' | 'replyAll' | 'forward',
    memory: ThreadModeMemory,
  ): InboxComposerDraftState {
    const nextDraft = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    if (mode === 'forward') {
      const savedForward = memory.ForwardState;
      const hasSavedForwardContent =
        savedForward !== null &&
        (savedForward.BodyPlainText.trim().length > 0 ||
          savedForward.To.length > 0 ||
          savedForward.CC.length > 0 ||
          savedForward.BCC.length > 0);
      if (hasSavedForwardContent) {
        return {
          ...nextDraft,
          BodyPlainText: savedForward.BodyPlainText,
          BodyHTML: savedForward.BodyHTML ?? null,
          To: [...savedForward.To],
          CC: [...savedForward.CC],
          BCC: [...savedForward.BCC],
          ExternalAcknowledged: savedForward.ExternalAcknowledged,
          ServerAudienceHash: savedForward.ServerAudienceHash,
        };
      }
      return { ...nextDraft, ServerAudienceHash: null };
    }

    // Restore the thread's saved reply text (never copy a generated forward block into a reply).
    return {
      ...nextDraft,
      BodyPlainText: memory.ReplyBody,
      BodyHTML: memory.ReplyBodyHtml ?? null,
      ServerAudienceHash: mode === 'reply' ? nextDraft.ServerAudienceHash : null,
    };
  }

  private saveActiveDraft(): void {
    if (this.lastThreadId && this.draft) {
      this.draftsByThread.set(this.lastThreadId.toLowerCase(), this.draft);
    }
  }

  private syncThread(
    thread: InboxThreadModel | null,
    mode: 'reply' | 'replyAll' | 'forward',
  ): boolean {
    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.lastThreadId = thread?.ID ?? null;
    this.statusNotice = null;
    if (!thread) {
      this.draft = null;
      return false;
    }
    const threadKey = thread.ID.toLowerCase();
    const saved = this.draftsByThread.get(threadKey);
    if (saved) {
      const reconciled = this.reconcileDraftWithThread(thread, saved);
      this.draft = reconciled.Draft;
      if (reconciled.Changed) {
        this.saveActiveDraft();
      }
      return reconciled.NeedsPreview;
    }
    this.draft = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    this.staleRecipientsByThread.delete(threadKey);
    this.draftSourceKeyByThread.set(
      threadKey,
      computeThreadReplySourceKey(
        thread,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
      ),
    );
    this.saveActiveDraft();
    return false;
  }

  private reconcileDraftWithThread(
    thread: InboxThreadModel,
    draft: InboxComposerDraftState,
  ): DraftReconcileOutcome {
    if (draft.Mode === 'forward') {
      return { Draft: draft, Changed: false, NeedsPreview: false };
    }
    const threadKey = thread.ID.toLowerCase();
    const prevSourceKey = this.draftSourceKeyByThread.get(threadKey);
    const nextSourceKey = computeThreadReplySourceKey(
      thread,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    const sourceChanged = prevSourceKey !== undefined && prevSourceKey !== nextSourceKey;
    const hasNoRecipients = draft.To.length === 0 && draft.CC.length === 0;
    if (!sourceChanged && !hasNoRecipients) {
      return { Draft: draft, Changed: false, NeedsPreview: false };
    }

    const mode: 'reply' | 'replyAll' = draft.Mode === 'replyAll' ? 'replyAll' : 'reply';
    const fresh = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    const sameRecipients =
      areRecipientListsEqual(draft.To, fresh.To) && areRecipientListsEqual(draft.CC, fresh.CC);
    const isBlank = !draft.BodyPlainText.trim();
    this.draftSourceKeyByThread.set(threadKey, nextSourceKey);

    if (isBlank || (hasNoRecipients && (fresh.To.length > 0 || fresh.CC.length > 0))) {
      return this.rebuildBlankReplyDraft(threadKey, mode, draft, fresh, sameRecipients);
    }

    if (sameRecipients) {
      const hadStaleNotice = this.staleRecipientsByThread.delete(threadKey);
      if (
        mode === 'reply' &&
        fresh.ServerAudienceHash &&
        fresh.ServerAudienceHash !== draft.ServerAudienceHash
      ) {
        return {
          Draft: { ...draft, ServerAudienceHash: fresh.ServerAudienceHash },
          Changed: true,
          NeedsPreview: false,
        };
      }
      return { Draft: draft, Changed: hadStaleNotice, NeedsPreview: false };
    }

    const nextLabel =
      [...fresh.To, ...fresh.CC].map((r) => r.Address).filter(Boolean).join(', ') ||
      'updated recipients';
    this.staleRecipientsByThread.set(
      threadKey,
      `New message arrived — recipients changed to ${nextLabel}. Review recipients or update before sending.`,
    );
    return { Draft: draft, Changed: true, NeedsPreview: false };
  }

  private rebuildBlankReplyDraft(
    threadKey: string,
    mode: 'reply' | 'replyAll',
    draft: InboxComposerDraftState,
    fresh: InboxComposerDraftState,
    sameRecipients: boolean,
  ): DraftReconcileOutcome {
    const hadStaleNotice = this.staleRecipientsByThread.delete(threadKey);
    if (!sameRecipients) {
      this.previewSeq++;
      this.isPreviewingAudience = false;
    }
    const nextHash =
      mode === 'reply'
        ? fresh.ServerAudienceHash
        : sameRecipients
          ? draft.ServerAudienceHash
          : null;
    const nextDraft: InboxComposerDraftState = {
      ...draft,
      To: fresh.To,
      CC: fresh.CC,
      Subject: fresh.Subject,
      ServerAudienceHash: nextHash,
      ExternalAcknowledged: sameRecipients ? draft.ExternalAcknowledged : false,
    };
    const needsPreview =
      mode === 'replyAll' &&
      nextDraft.To.length + nextDraft.CC.length > 0 &&
      (!sameRecipients || !nextDraft.ServerAudienceHash);
    const changed =
      hadStaleNotice ||
      !sameRecipients ||
      nextDraft.ServerAudienceHash !== draft.ServerAudienceHash ||
      nextDraft.ExternalAcknowledged !== draft.ExternalAcknowledged ||
      nextDraft.Subject !== draft.Subject;
    return { Draft: nextDraft, Changed: changed, NeedsPreview: needsPreview };
  }

  private handleRefreshRecipients(): void {
    if (!this.options.Thread || !this.draft || this.draft.Mode === 'forward' || this.isActiveThreadSending()) {
      return;
    }
    const mode: 'reply' | 'replyAll' = this.draft.Mode === 'replyAll' ? 'replyAll' : 'reply';
    const fresh = CreateThreadReplyDraft(
      this.options.Thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    const activeKey = this.options.Thread.ID.toLowerCase();
    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.staleRecipientsByThread.delete(activeKey);
    this.draftSourceKeyByThread.set(
      activeKey,
      computeThreadReplySourceKey(
        this.options.Thread,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
      ),
    );
    this.draft = {
      ...this.draft,
      To: fresh.To,
      CC: fresh.CC,
      Subject: fresh.Subject,
      ServerAudienceHash: fresh.ServerAudienceHash,
      ExternalAcknowledged: false,
    };
    this.statusNotice = 'Recipients updated to the latest message.';
    this.saveActiveDraft();
    this.Render();
    if (mode === 'replyAll' && this.draft.To.length + this.draft.CC.length > 0) {
      void this.refreshAudiencePreview();
    }
  }

  private buildStaleRecipientsBanner(doc: Document, message: string): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-guardrail');
    banner.dataset['testid'] = 'inbox-composer-recipients-changed';
    banner.appendChild(CreateEl(doc, 'span', undefined, message));
    const refreshBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle',
      'Update recipients',
      'inbox-composer-refresh-recipients-btn',
    );
    refreshBtn.disabled = this.isActiveThreadSending();
    this.listeners.Add(refreshBtn, 'click', () => this.handleRefreshRecipients());
    banner.appendChild(refreshBtn);
    return banner;
  }

  private async refreshAudiencePreview(): Promise<void> {
    const seq = ++this.previewSeq;
    if (!this.draft || !this.options.OnPreviewAudience) {
      this.isPreviewingAudience = false;
      return;
    }
    const allRecipients = [...this.draft.To, ...this.draft.CC, ...this.draft.BCC];
    if (allRecipients.length === 0) {
      this.isPreviewingAudience = false;
      return;
    }

    const targetThreadId = this.draft.ThreadID;
    const targetMode = this.draft.Mode;
    const messageKind =
      targetMode === 'replyAll' ? 'Reply All' : targetMode === 'forward' ? 'Forward' : 'Reply';
    this.isPreviewingAudience = true;
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: this.draft.AccountID,
        ThreadID: targetThreadId,
        MessageKind: messageKind,
        Recipients: allRecipients,
      });
      if (seq !== this.previewSeq || !this.draft) return;
      if (!InboxIdsEqual(this.draft.ThreadID, targetThreadId) || this.draft.Mode !== targetMode) return;
      if (res.Success) {
        const to = res.Recipients.filter((r) => (r.Role ?? 'To') === 'To');
        const cc = res.Recipients.filter((r) => r.Role === 'CC');
        const bcc = res.Recipients.filter((r) => r.Role === 'BCC');
        this.draft = {
          ...this.draft,
          To: to.length > 0 ? to : this.draft.To,
          CC: cc,
          BCC: bcc,
          ServerAudienceHash: res.AudienceHash ?? null,
        };
        this.saveActiveDraft();
      }
    } catch {
      // Fall back cleanly to two-step server AudienceHash confirmation on send.
    } finally {
      if (seq === this.previewSeq) {
        this.isPreviewingAudience = false;
        this.Render();
      }
    }
  }

  private buildResizeHandle(doc: Document): HTMLElement {
    const handle = CreateEl(doc, 'div', 'mj-inbox-composer-resizer');
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.setAttribute('aria-label', 'Resize reply composer height');
    handle.tabIndex = 0;
    handle.dataset['testid'] = 'inbox-composer-resizer';
    handle.title = 'Drag to resize composer · Double-click to reset';

    this.listeners.Add(handle, 'dblclick', () => {
      this.options.OnResizeHeight?.(null);
    });
    this.listeners.Add(handle, 'pointerdown', (event) => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      const win = doc.defaultView;
      if (!win) return;
      pointer.preventDefault();
      this.endResizeDrag?.();

      const dock = handle.closest<HTMLElement>('.mj-inbox-reply-dock') ?? this.container;
      const reader = handle.closest<HTMLElement>('.mj-inbox-reader-pane');
      const startHeight =
        this.options.CustomHeightPx ??
        (dock ? Math.round(dock.getBoundingClientRect().height) : 220);
      const minHeight = 160;
      const maxHeight = reader ? Math.max(280, Math.round(reader.getBoundingClientRect().height * 0.85)) : 700;

      const drag = new InboxDomListenerBag();
      const prevSelect = doc.body.style.userSelect;
      doc.body.style.userSelect = 'none';
      handle.dataset['dragging'] = 'true';
      if (pointer.isTrusted) handle.setPointerCapture?.(pointer.pointerId);

      this.endResizeDrag = () => {
        drag.Clear();
        if (handle.hasPointerCapture?.(pointer.pointerId)) {
          handle.releasePointerCapture(pointer.pointerId);
        }
        delete handle.dataset['dragging'];
        doc.body.style.userSelect = prevSelect;
        this.endResizeDrag = undefined;
      };
      const finish = (evt: Event) => {
        if ('pointerId' in evt && (evt as PointerEvent).pointerId !== pointer.pointerId) return;
        this.endResizeDrag?.();
      };
      drag.Add(win, 'pointermove', (evt) => {
        const cur = evt as PointerEvent;
        if (cur.pointerId !== pointer.pointerId) return;
        // Dragging UP (smaller clientY) grows the docked composer taller.
        const nextHeight = Math.round(
          Math.max(minHeight, Math.min(maxHeight, startHeight + (pointer.clientY - cur.clientY))),
        );
        this.options.OnResizeHeight?.(nextHeight);
      });
      for (const evtName of ['pointerup', 'pointercancel', 'blur']) {
        drag.Add(win, evtName, finish);
      }
      drag.Add(handle, 'lostpointercapture', finish);
    });
    return handle;
  }

  private buildChatComposerHeader(doc: Document, thread: InboxThreadModel): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-chat-composer-header');
    bar.dataset['testid'] = 'inbox-chat-composer-header';

    const left = CreateEl(doc, 'div', 'mj-inbox-chat-composer-target');
    left.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(thread), 15));

    const selfKeys = new Set(
      [this.options.CurrentUserAddress, this.options.AccountAddress]
        .map((a) => (a ?? '').trim().toLowerCase())
        .filter(Boolean),
    );
    const participants = (thread.Participants ?? []).filter(
      (p) => Boolean(p.Name?.trim()) || (Boolean(p.Address?.trim()) && !IsUuidIdentifier(p.Address)),
    );
    const others = participants.filter((p) => {
      if (p.IsSelf) return false;
      const addr = (p.Address ?? '').trim().toLowerCase();
      return !(addr && selfKeys.has(addr));
    });

    const isOneOnOne = others.length === 1 && participants.length <= 2;
    const labelText = isOneOnOne
      ? `Reply to ${others[0]!.Name || others[0]!.Address}`
      : participants.length > 1
        ? `Reply in ${thread.Subject} · ${participants.length} participants`
        : `Reply in ${thread.Subject}`;
    left.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-composer-title', labelText));

    const rightControls = CreateEl(doc, 'div', 'mj-inbox-composer-bar-right');
    if (this.options.OnToggleExpanded) {
      const expanded = Boolean(this.options.IsExpanded);
      const expandBtn = CreateInboxIconButton(
        doc,
        expanded
          ? 'fa-solid fa-down-left-and-up-right-to-center'
          : 'fa-solid fa-up-right-and-down-left-from-center',
        expanded ? 'Restore composer height' : 'Expand composer to full pane',
        'inbox-composer-expand-btn',
      );
      expandBtn.setAttribute('aria-pressed', String(expanded));
      this.listeners.Add(expandBtn, 'click', () => {
        this.options.OnToggleExpanded?.(!expanded);
      });
      rightControls.appendChild(expandBtn);
    }

    bar.append(left, rightControls);
    return bar;
  }

  private buildRouteBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar');
    const modeTabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs');
    const modes: ReadonlyArray<{ Key: 'reply' | 'replyAll' | 'forward'; Label: string }> = [
      { Key: 'reply', Label: 'Reply' },
      { Key: 'replyAll', Label: 'Reply All' },
      { Key: 'forward', Label: 'Forward' },
    ];
    const sending = this.isActiveThreadSending();
    for (const m of modes) {
      const btn = CreateBtn(doc, 'mj-inbox-mode-tab', m.Label, `inbox-composer-mode-${m.Key}`);
      btn.setAttribute('aria-pressed', String(draft.Mode === m.Key));
      btn.disabled = sending;
      this.listeners.Add(btn, 'click', () => this.SetMode(m.Key));
      modeTabs.appendChild(btn);
    }

    const rightControls = CreateEl(doc, 'div', 'mj-inbox-composer-bar-right');
    if (draft.CC.length > 0) {
      rightControls.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', `CC: ${draft.CC.map((r) => r.Address).join(', ')}`),
      );
    }
    if (draft.BCC.length > 0) {
      rightControls.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', `BCC: ${draft.BCC.map((r) => r.Address).join(', ')}`),
      );
    }
    if (this.options.OnToggleExpanded) {
      const expanded = Boolean(this.options.IsExpanded);
      const expandBtn = CreateInboxIconButton(
        doc,
        expanded
          ? 'fa-solid fa-down-left-and-up-right-to-center'
          : 'fa-solid fa-up-right-and-down-left-from-center',
        expanded ? 'Restore composer height' : 'Expand composer to full pane',
        'inbox-composer-expand-btn',
      );
      expandBtn.setAttribute('aria-pressed', String(expanded));
      this.listeners.Add(expandBtn, 'click', () => {
        this.options.OnToggleExpanded?.(!expanded);
      });
      rightControls.appendChild(expandBtn);
    }

    bar.append(modeTabs, rightControls);
    return bar;
  }

  private buildEditableRecipientBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-to-editor');
    const isForward = draft.Mode === 'forward';
    const label = CreateEl(doc, 'span', 'mj-inbox-to-label', isForward ? 'Forward To:' : 'To:');
    bar.appendChild(label);

    const sending = this.isActiveThreadSending();
    if (!isForward) {
      const chipsWrap = CreateEl(doc, 'div', 'mj-inbox-to-chips');
      for (const rec of draft.To) {
        const chip = CreateEl(doc, 'span', 'mj-inbox-recipient-chip');
        chip.dataset['testid'] = `inbox-composer-to-chip-${rec.Address.toLowerCase()}`;
        chip.appendChild(CreateEl(doc, 'span', undefined, rec.Address));
        const removeBtn = CreateBtn(doc, 'mj-inbox-recipient-chip-remove', '×');
        removeBtn.setAttribute('aria-label', `Remove ${rec.Address}`);
        removeBtn.disabled = sending;
        this.listeners.Add(removeBtn, 'click', () => {
          if (!this.draft) return;
          this.draft = {
            ...this.draft,
            To: this.draft.To.filter(
              (r) => r.Address.trim().toLowerCase() !== rec.Address.trim().toLowerCase(),
            ),
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
          };
          this.saveActiveDraft();
          this.Render();
          if (this.draft.To.length + this.draft.CC.length + this.draft.BCC.length > 0) {
            void this.refreshAudiencePreview();
          }
        });
        chip.appendChild(removeBtn);
        chipsWrap.appendChild(chip);
      }

      const input = doc.createElement('input');
      input.type = 'text';
      input.className = 'mj-inbox-to-input';
      input.placeholder = draft.To.length === 0 ? 'Add recipient email...' : 'Add recipient...';
      input.dataset['testid'] = 'inbox-composer-to-input';
      input.value = this.pendingToInputValue;
      input.disabled = sending;

      const commitReplyInput = (): void => {
        const raw = input.value.trim();
        this.pendingToInputValue = '';
        if (!raw || !this.draft) return;
        const parsed = ParseRecipientInput(
          raw,
          'To',
          this.options.Governance.EffectivePolicy.InternalDomains,
        );
        if (parsed.length === 0) return;
        const existingKeys = new Set(this.draft.To.map((r) => r.Address.trim().toLowerCase()));
        const added = parsed.filter((r) => !existingKeys.has(r.Address.trim().toLowerCase()));
        if (added.length === 0) {
          input.value = '';
          return;
        }
        this.draft = {
          ...this.draft,
          To: [...this.draft.To, ...added],
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
        };
        this.saveActiveDraft();
        this.Render();
        void this.refreshAudiencePreview();
      };

      this.listeners.Add(input, 'input', () => {
        this.pendingToInputValue = input.value;
      });
      this.listeners.Add(input, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        if (keyEvt.key === 'Enter' || keyEvt.key === ',' || keyEvt.key === ';') {
          if (input.value.trim()) {
            keyEvt.preventDefault();
            commitReplyInput();
          }
        } else if (keyEvt.key === 'Backspace' && !input.value && this.draft && this.draft.To.length > 0) {
          this.draft = {
            ...this.draft,
            To: this.draft.To.slice(0, -1),
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
          };
          this.saveActiveDraft();
          this.Render();
          if (this.draft.To.length + this.draft.CC.length + this.draft.BCC.length > 0) {
            void this.refreshAudiencePreview();
          }
        }
      });
      this.listeners.Add(input, 'change', commitReplyInput);
      chipsWrap.appendChild(input);
      bar.appendChild(chipsWrap);
      return bar;
    }

    // Forward mode preserves exact `inbox-forward-to-input` value + change semantics.
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.style.flex = '1';
    input.placeholder = 'Forward to (comma-separated emails)...';
    input.dataset['testid'] = 'inbox-forward-to-input';
    input.value = draft.To.map((r) => r.Address).join(', ');
    input.disabled = sending;
    this.listeners.Add(input, 'change', () => {
      if (!this.draft) return;
      const parsed = ParseRecipientInput(
        input.value,
        'To',
        this.options.Governance.EffectivePolicy.InternalDomains,
      );
      this.draft = {
        ...this.draft,
        To: parsed,
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
      };
      this.saveActiveDraft();
      this.Render();
      if (parsed.length > 0) {
        void this.refreshAudiencePreview();
      }
    });
    bar.appendChild(input);
    return bar;
  }

  private buildExternalGuardrail(
    doc: Document,
    draft: InboxComposerDraftState,
    externalCount: number,
  ): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-guardrail');
    banner.dataset['testid'] = 'inbox-external-guardrail';
    banner.appendChild(
      CreateEl(
        doc,
        'span',
        undefined,
        externalCount === 0
          ? 'External recipient detected — confirm audience before sending'
          : externalCount === 1
            ? 'External recipient'
            : `${externalCount} external recipients`,
      ),
    );

    const ackLabel = CreateEl(doc, 'label', 'mj-inbox-guardrail-ack');
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = draft.ExternalAcknowledged;
    checkbox.dataset['testid'] = 'inbox-external-ack-checkbox';
    this.listeners.Add(checkbox, 'change', () => {
      if (!this.draft) return;
      this.draft = { ...this.draft, ExternalAcknowledged: checkbox.checked };
      this.saveActiveDraft();
      this.updateSendButtonState();
    });
    ackLabel.append(checkbox, doc.createTextNode('Confirm external send'));
    banner.appendChild(ackLabel);
    return banner;
  }

  private validateDraft(draft: InboxComposerDraftState): ReturnType<typeof ValidateComposerDraft> {
    return ValidateComposerDraft(draft, this.options.Governance, {
      RequireExternalConfirmation: this.options.RequireExternalConfirmation,
    });
  }

  private getEffectiveUndoSeconds(): number {
    return Math.max(
      0,
      this.options.Governance.EffectivePolicy.UndoWindowSeconds ?? 0,
      this.options.UndoSendDelaySeconds ?? 0,
    );
  }

  private buildFooter(
    doc: Document,
    validation: ReturnType<typeof ValidateComposerDraft>,
  ): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-composer-footer');
    const leftGroup = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const sending = this.isActiveThreadSending();
    const undoSec = this.getEffectiveUndoSeconds();

    const sendBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      sending
        ? undoSec > 0
          ? 'Queueing...'
          : 'Sending...'
        : undoSec > 0
          ? `Send (${undoSec}s Undo)`
          : 'Send',
      'inbox-composer-send-btn',
    );
    sendBtn.disabled = sending || !validation.CanSend;
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    const draftBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      '',
      'inbox-composer-draft-btn',
    );
    const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
    sparkIcon.setAttribute('aria-hidden', 'true');
    draftBtn.append(sparkIcon, doc.createTextNode(this.draft?.IsDraftingAI ? 'Drafting...' : 'Draft with AI'));
    draftBtn.disabled = sending || !validation.CanRequestAIDraft || Boolean(this.draft?.IsDraftingAI);
    if (validation.AIDraftDisabledReason) {
      draftBtn.title = validation.AIDraftDisabledReason;
    }
    this.listeners.Add(draftBtn, 'click', () => {
      void this.handleDraftReply();
    });

    leftGroup.append(sendBtn, draftBtn);

    const hint = CreateEl(doc, 'span', 'mj-inbox-verified-hint');
    const shieldIcon = CreateEl(doc, 'i', 'fa-solid fa-shield-halved');
    shieldIcon.setAttribute('aria-hidden', 'true');
    const statusText = this.isPreviewingAudience
      ? 'Checking recipients...'
      : validation.EffectiveAudienceHash
        ? 'Verified recipients'
        : 'Recipients checked on send';
    hint.append(shieldIcon, doc.createTextNode(statusText));

    footer.append(leftGroup, hint);
    return footer;
  }

  private updateSendButtonState(): void {
    if (!this.container || !this.draft) return;
    const sending = this.isActiveThreadSending();
    const validation = this.validateDraft(this.draft);
    const sendBtn = this.container.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-composer-send-btn"]',
    );
    if (sendBtn) {
      sendBtn.disabled = sending || !validation.CanSend;
      const labelSpan = sendBtn.querySelector<HTMLElement>('.mj-inbox-chat-send-label');
      if (labelSpan) {
        const undoSec = this.getEffectiveUndoSeconds();
        labelSpan.textContent = sending
          ? undoSec > 0
            ? 'Queueing...'
            : 'Sending...'
          : undoSec > 0
            ? `Send (${undoSec}s)`
            : 'Send';
      }
    }
    const draftBtn = this.container.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-composer-draft-btn"]',
    );
    if (draftBtn) {
      draftBtn.disabled = sending || !validation.CanRequestAIDraft || Boolean(this.draft.IsDraftingAI);
    }
    const ackCheckbox = this.container.querySelector<HTMLInputElement>(
      '[data-testid="inbox-external-ack-checkbox"]',
    );
    if (ackCheckbox) {
      ackCheckbox.checked = Boolean(this.draft.ExternalAcknowledged);
    }
  }

  private async handleDraftReply(): Promise<void> {
    if (!this.draft || !this.draft.ThreadID) return;
    const targetThreadId = this.draft.ThreadID;
    const targetKey = targetThreadId.toLowerCase();
    const targetMode = this.draft.Mode;
    if (this.draft.IsDraftingAI || this.sendingThreadKeys.has(targetKey)) return;

    const validation = this.validateDraft(this.draft);
    if (!validation.CanRequestAIDraft) {
      this.statusNotice = validation.AIDraftDisabledReason;
      this.Render();
      return;
    }

    const messageKind =
      targetMode === 'replyAll' ? 'Reply All' : targetMode === 'forward' ? 'Forward' : 'Reply';
    const request: InboxDraftRequestModel = {
      ThreadID: targetThreadId,
      MessageKind: messageKind,
    };

    const before = new BeforeDraftReplyEventArgs(request);
    this.options.OnBeforeDraftReply?.(before);
    if (before.Cancel) return;

    const fallbackSubject = this.options.Thread?.Subject ?? this.draft.Subject;
    const reqSeq = (this.draftRequestSeqByThread.get(targetKey) ?? 0) + 1;
    this.draftRequestSeqByThread.set(targetKey, reqSeq);

    const pendingDraft: InboxComposerDraftState = { ...this.draft, IsDraftingAI: true };
    this.draft = pendingDraft;
    this.draftsByThread.set(targetKey, pendingDraft);
    this.statusNotice = 'Generating editable draft for your review...';
    this.Render();

    let result: InboxDraftResultModel;
    try {
      result = this.options.OnDraftReply
        ? await this.options.OnDraftReply(request)
        : {
            Success: true,
            BodyPlainText: `Thanks for the update on "${fallbackSubject}". I have reviewed the details and will follow up shortly.`,
            Cautions: ['Review recipient list before sending.'],
          };
    } catch (err) {
      result = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

    if (this.isDestroyed) return;
    const isLatestForThread = this.draftRequestSeqByThread.get(targetKey) === reqSeq;
    const stillActive = this.isThreadActive(targetThreadId);
    const storedDraft = stillActive ? this.draft : (this.draftsByThread.get(targetKey) ?? null);

    if (storedDraft) {
      const shouldApplyText =
        isLatestForThread &&
        storedDraft.Mode === targetMode &&
        Boolean(result.Success && result.BodyPlainText);
      const updatedDraft: InboxComposerDraftState = {
        ...storedDraft,
        IsDraftingAI: isLatestForThread ? false : storedDraft.IsDraftingAI,
        BodyPlainText: shouldApplyText ? result.BodyPlainText! : storedDraft.BodyPlainText,
        BodyHTML: shouldApplyText ? null : storedDraft.BodyHTML,
      };
      this.draftsByThread.set(targetKey, updatedDraft);
      if (stillActive) {
        this.draft = updatedDraft;
      }
    }

    if (stillActive && isLatestForThread) {
      this.statusNotice = result.Success
        ? 'Draft inserted for human review — edit freely before sending.'
        : (result.ErrorMessage ?? 'Unable to generate draft reply.');
      this.Render();
    }
    this.options.OnAfterDraftReply?.(new AfterDraftReplyEventArgs(request, result));
  }

  private async resolvePreSendAudiencePreview(
    capturedDraft: InboxComposerDraftState,
  ): Promise<InboxComposerDraftState> {
    if (!this.options.OnPreviewAudience) {
      return capturedDraft;
    }
    const allRecipients = [...capturedDraft.To, ...capturedDraft.CC, ...capturedDraft.BCC];
    if (allRecipients.length === 0) {
      return capturedDraft;
    }
    const messageKind =
      capturedDraft.Mode === 'replyAll'
        ? 'Reply All'
        : capturedDraft.Mode === 'forward'
          ? 'Forward'
          : 'Reply';
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: capturedDraft.AccountID,
        ThreadID: capturedDraft.ThreadID,
        MessageKind: messageKind,
        Recipients: allRecipients,
      });
      if (!res.Success) {
        return capturedDraft;
      }
      const prevExternalKeys = new Set(
        allRecipients.filter((r) => r.IsExternal).map((r) => r.Address.trim().toLowerCase()),
      );
      const escalatedExternal = res.Recipients.some(
        (r) => r.IsExternal && !prevExternalKeys.has(r.Address.trim().toLowerCase()),
      );
      const to = res.Recipients.filter((r) => (r.Role ?? 'To') === 'To');
      const cc = res.Recipients.filter((r) => r.Role === 'CC');
      const bcc = res.Recipients.filter((r) => r.Role === 'BCC');
      return {
        ...capturedDraft,
        To: to.length > 0 ? to : capturedDraft.To,
        CC: cc,
        BCC: bcc,
        ExternalAcknowledged: escalatedExternal ? false : capturedDraft.ExternalAcknowledged,
        ServerAudienceHash: res.AudienceHash ?? null,
      };
    } catch {
      return capturedDraft;
    }
  }

  private async handleSend(): Promise<void> {
    if (!this.draft || !this.draft.ThreadID) return;
    const targetThreadId = this.draft.ThreadID;
    if (this.pendingToInputValue.trim() && this.draft.Mode !== 'forward') {
      const parsed = ParseRecipientInput(
        this.pendingToInputValue,
        'To',
        this.options.Governance.EffectivePolicy.InternalDomains,
      );
      this.pendingToInputValue = '';
      if (parsed.length > 0) {
        const existingKeys = new Set(this.draft.To.map((r) => r.Address.trim().toLowerCase()));
        const added = parsed.filter((r) => !existingKeys.has(r.Address.trim().toLowerCase()));
        if (added.length > 0) {
          this.draft = {
            ...this.draft,
            To: [...this.draft.To, ...added],
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
          };
          this.saveActiveDraft();
        }
      }
    }
    const targetKey = targetThreadId.toLowerCase();
    if (this.sendingThreadKeys.has(targetKey)) return;
    const capturedSourceKey = this.draftSourceKeyByThread.get(targetKey) ?? null;

    let capturedDraft: InboxComposerDraftState = {
      ...this.draft,
      To: [...this.draft.To],
      CC: [...this.draft.CC],
      BCC: [...this.draft.BCC],
      Attachments: [...this.draft.Attachments],
    };

    const isChat = IsChatChannelThread(this.options.Thread);
    const shouldRestoreFocusAfterSend = Boolean(this.editorHandle?.HasFocus()) || isChat;

    let validation = this.validateDraft(capturedDraft);
    if (!validation.CanSend) {
      if (shouldRestoreFocusAfterSend) {
        this.restoreFocusAfterSendThreadId = targetThreadId;
      }
      this.statusNotice = validation.BlockingReason;
      this.Render();
      this.restoreComposerFocusIfAppropriate(targetThreadId, Boolean(this.draft?.BodyPlainText.trim()));
      return;
    }

    const sourceDraftMessageId =
      this.sourceDraftMessageIdByThread.get(targetKey) ?? capturedDraft.SourceDraftMessageID ?? null;
    const canUseSendDraft = Boolean(sourceDraftMessageId && this.options.OnSendDraft);

    if (!canUseSendDraft) {
      const missingContent = capturedDraft.Attachments.filter(
        (a) => !a.ContentBase64 || !a.ContentBase64.trim(),
      );
      if (missingContent.length > 0) {
        if (shouldRestoreFocusAfterSend) {
          this.restoreFocusAfterSendThreadId = targetThreadId;
        }
        const names = missingContent.map((a) => `"${a.FileName}"`).join(', ');
        this.statusNotice = `Cannot send attachment ${names} because its file content is stored on the server draft. Remove and re-attach it before sending.`;
        this.Render();
        this.restoreComposerFocusIfAppropriate(targetThreadId, Boolean(this.draft?.BodyPlainText.trim()));
        return;
      }
    }

    if (shouldRestoreFocusAfterSend) {
      this.restoreFocusAfterSendThreadId = targetThreadId;
    }

    this.sendingThreadKeys.add(targetKey);
    if (isChat) {
      // Optimistically clear the chat composer in place WITHOUT destroying the mounted editor,
      // and move focus back to the editor BEFORE disabling the Send button so clicking Send
      // never causes Chromium/WebKit to drop focus to <body> and fire single-key workspace shortcuts.
      this.draft = {
        ...this.draft,
        BodyPlainText: '',
        BodyHTML: null,
        Attachments: [],
        ExternalAcknowledged: false,
        ServerRequiresExternalConfirmation: false,
      };
      this.statusNotice = null;
      this.saveActiveDraft();
      this.editorHandle?.SetContent('', null);
      this.container?.querySelector('[data-testid="inbox-composer-status"]')?.remove();
      this.container?.querySelector('[data-testid="inbox-composer-attachments"]')?.remove();
      if (shouldRestoreFocusAfterSend) {
        this.editorHandle?.Focus();
      }
      this.updateSendButtonState();
    } else {
      this.Render();
    }

    // Obtain a server HMAC AudienceHash before external sends when none is cached yet.
    if (
      validation.HasExternalRecipients &&
      !validation.EffectiveAudienceHash &&
      this.options.OnPreviewAudience
    ) {
      capturedDraft = await this.resolvePreSendAudiencePreview(capturedDraft);
      if (this.isDestroyed) {
        this.sendingThreadKeys.delete(targetKey);
        return;
      }
      validation = this.validateDraft(capturedDraft);
      if (!validation.CanSend) {
        this.sendingThreadKeys.delete(targetKey);
        this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
        this.reconcileRestoredChatDraftIfActive(targetThreadId, capturedSourceKey);
        if (this.isThreadActive(targetThreadId)) {
          this.statusNotice = validation.BlockingReason;
          this.Render();
          this.restoreComposerFocusIfAppropriate(
            targetThreadId,
            Boolean(this.draft?.BodyPlainText.trim()),
          );
        }
        return;
      }
    }

    const payload = BuildReplySubmission(capturedDraft, validation);
    const before = new BeforeReplySendEventArgs(payload);
    this.options.OnBeforeReplySend?.(before);
    if (before.Cancel) {
      this.sendingThreadKeys.delete(targetKey);
      this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
      this.reconcileRestoredChatDraftIfActive(targetThreadId, capturedSourceKey);
      if (this.isThreadActive(targetThreadId)) {
        this.Render();
        this.restoreComposerFocusIfAppropriate(
          targetThreadId,
          Boolean(this.draft?.BodyPlainText.trim()),
        );
      }
      return;
    }

    let result: InboxSendResultModel;
    try {
      if (canUseSendDraft && sourceDraftMessageId && this.options.OnSendDraft) {
        const sendDraftPayload = BuildSendDraftSubmission(
          { ...capturedDraft, SourceDraftMessageID: sourceDraftMessageId },
          validation,
        );
        result = await this.options.OnSendDraft(sendDraftPayload);
      } else {
        const undoSec = this.getEffectiveUndoSeconds();
        result = this.options.OnSendReply
          ? await this.options.OnSendReply(payload)
          : undoSec > 0
            ? {
                Success: true,
                ThreadID: payload.ThreadID,
                MessageID: `outbox-${Date.now()}`,
                OutboxState: 'Queued',
                OutboxSendsAt: new Date(Date.now() + undoSec * 1000).toISOString(),
                AudienceHash: payload.ExpectedAudienceHash ?? undefined,
              }
            : {
                Success: true,
                ThreadID: payload.ThreadID,
                MessageID: `sent-${Date.now()}`,
                OutboxState: 'Sent',
                AudienceHash: payload.ExpectedAudienceHash ?? undefined,
              };
      }
    } catch (err) {
      result = {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    this.sendingThreadKeys.delete(targetKey);
    if (this.isDestroyed) return;
    this.applySendCompletion(
      targetThreadId,
      targetKey,
      capturedDraft,
      capturedSourceKey,
      result,
      canUseSendDraft,
      sourceDraftMessageId,
      isChat,
    );
    this.options.OnAfterReplySend?.(new AfterReplySendEventArgs(payload, result));
  }

  private restoreComposerFocusIfAppropriate(targetThreadId: string, toEnd = false): void {
    if (!InboxIdsEqual(this.restoreFocusAfterSendThreadId, targetThreadId)) {
      return;
    }
    this.restoreFocusAfterSendThreadId = null;
    const doc = this.container?.ownerDocument;
    const active = doc?.activeElement;
    const userMovedElsewhere =
      active instanceof HTMLElement &&
      active !== doc?.body &&
      active !== doc?.documentElement &&
      !this.container?.contains(active);
    if (!userMovedElsewhere) {
      if (toEnd) {
        this.editorHandle?.FocusAtEnd();
      } else {
        this.editorHandle?.Focus();
      }
    }
  }

  /**
   * Ensure a draft fragment renders as its own block element when merging original + follow-up HTML,
   * so bare single-line editor HTML (`"Line A"` + `"Line B"`) never runs together on one line and
   * multi-paragraph plain text preserves paragraph breaks.
   */
  private toMergedBlockHtml(html: string, plain: string): string {
    const trimmedHtml = html.trim();
    if (trimmedHtml) {
      const startsBlock = /^<(?:p|div|ul|ol|blockquote|pre|h[1-6]|table)\b/i.test(trimmedHtml);
      const endsBlock = /<\/(?:p|div|ul|ol|blockquote|pre|h[1-6]|table)>\s*$/i.test(trimmedHtml);
      if (startsBlock && endsBlock) {
        return trimmedHtml;
      }
      return `<p>${trimmedHtml}</p>`;
    }
    const trimmedPlain = plain.trim();
    if (!trimmedPlain) return '';
    return PlainTextToHtml(trimmedPlain, DEFAULT_BLOCK_SPEC, false);
  }

  /**
   * Re-reconcile a restored draft against the latest thread state by ALWAYS restoring the
   * pre-send `draftSourceKey` first (even when the user switched to another thread mid-send),
   * so returning to the thread immediately detects participant/recipient changes.
   */
  private reconcileRestoredChatDraftIfActive(
    targetThreadId: string,
    capturedSourceKey: string | null,
  ): void {
    const targetKey = targetThreadId.toLowerCase();
    if (capturedSourceKey !== null) {
      this.draftSourceKeyByThread.set(targetKey, capturedSourceKey);
    } else {
      this.draftSourceKeyByThread.delete(targetKey);
    }
    if (!this.isThreadActive(targetThreadId) || !this.options.Thread || !this.draft) {
      return;
    }
    const reconciled = this.reconcileDraftWithThread(this.options.Thread, this.draft);
    if (reconciled.Changed) {
      this.draft = reconciled.Draft;
      this.saveActiveDraft();
    }
  }

  /**
   * Restore an optimistically cleared chat draft on failure, cancel, external re-confirm, or
   * pre-send validation block. If the user already typed follow-up text while the send was in flight,
   * merge BOTH texts cleanly (original first, then follow-up, each in separate block elements)
   * so neither message is ever lost or run together.
   */
  private restoreOptimisticallyClearedChatDraft(
    targetThreadId: string,
    targetKey: string,
    capturedDraft: InboxComposerDraftState,
    isChat: boolean,
  ): void {
    const stillActive = this.isThreadActive(targetThreadId);
    const existing = stillActive ? this.draft : (this.draftsByThread.get(targetKey) ?? null);
    const liveIsDraftingAI = Boolean(existing?.IsDraftingAI);
    const restoredBase: InboxComposerDraftState = {
      ...capturedDraft,
      IsDraftingAI: liveIsDraftingAI,
    };
    if (!isChat || !existing) {
      this.draftsByThread.set(targetKey, restoredBase);
      if (stillActive) {
        this.draft = restoredBase;
      }
      return;
    }

    const followUpPlain = existing.BodyPlainText.trim();
    const followUpHtml = (existing.BodyHTML ?? '').trim();
    const hasFollowUp = Boolean(followUpPlain || followUpHtml || existing.Attachments.length > 0);
    if (!hasFollowUp) {
      this.draftsByThread.set(targetKey, restoredBase);
      if (stillActive) {
        this.draft = restoredBase;
      }
      return;
    }

    const origPlain = capturedDraft.BodyPlainText.trim();
    const mergedPlain =
      origPlain && followUpPlain
        ? `${origPlain}\n\n${followUpPlain}`
        : origPlain || followUpPlain;

    const origHtml = (capturedDraft.BodyHTML ?? '').trim();
    let mergedHtml: string | null = null;
    if (origHtml || followUpHtml) {
      const origHtmlPart = this.toMergedBlockHtml(origHtml, origPlain);
      const followHtmlPart = this.toMergedBlockHtml(followUpHtml, followUpPlain);
      mergedHtml = `${origHtmlPart}${followHtmlPart}` || null;
    }

    const seenAttKeys = new Set(
      capturedDraft.Attachments.map((a) => `${a.ID ?? ''}:${a.FileName}:${a.SizeBytes}`),
    );
    const mergedAttachments = [
      ...capturedDraft.Attachments,
      ...existing.Attachments.filter(
        (a) => !seenAttKeys.has(`${a.ID ?? ''}:${a.FileName}:${a.SizeBytes}`),
      ),
    ];

    const mergedDraft: InboxComposerDraftState = {
      ...restoredBase,
      BodyPlainText: mergedPlain,
      BodyHTML: mergedHtml,
      Attachments: mergedAttachments,
    };
    this.draftsByThread.set(targetKey, mergedDraft);
    if (stillActive) {
      this.draft = mergedDraft;
    }
  }

  private applySendCompletion(
    targetThreadId: string,
    targetKey: string,
    capturedDraft: InboxComposerDraftState,
    capturedSourceKey: string | null,
    result: InboxSendResultModel,
    usedSendDraft: boolean,
    sourceDraftMessageId: string | null,
    isChat: boolean,
  ): void {
    const stillActive = this.isThreadActive(targetThreadId);

    if (result.Success) {
      // Read follow-up draft BEFORE clearing `draftsByThread` so typing before switching threads is preserved!
      const liveOrStoredDraft = stillActive
        ? this.draft
        : (this.draftsByThread.get(targetKey) ?? null);
      const followUpPlain = isChat ? (liveOrStoredDraft?.BodyPlainText ?? '') : '';
      const followUpHtml = isChat ? (liveOrStoredDraft?.BodyHTML ?? null) : null;
      const followUpAttachments = isChat
        ? (liveOrStoredDraft?.Attachments ?? []).map((a) => ({ ...a }))
        : [];
      const hasFollowUp = Boolean(
        followUpPlain.trim() ||
          (followUpHtml && followUpHtml.trim()) ||
          followUpAttachments.length > 0,
      );

      const supersededDraftId =
        sourceDraftMessageId ?? this.sourceDraftMessageIdByThread.get(targetKey) ?? null;
      this.sourceDraftMessageIdByThread.delete(targetKey);
      this.draftRequestSeqByThread.set(
        targetKey,
        (this.draftRequestSeqByThread.get(targetKey) ?? 0) + 1,
      );
      this.draftsByThread.delete(targetKey);
      this.draftSourceKeyByThread.delete(targetKey);
      this.staleRecipientsByThread.delete(targetKey);
      this.modeMemoryByThread.delete(targetKey);
      if (result.OutboxState === 'Queued') {
        const queuedDraft = cloneComposerDraft(capturedDraft);
        queuedDraft.SourceDraftMessageID = result.MessageID ?? supersededDraftId;
        queuedDraft.SourceDraftAccountID = capturedDraft.AccountID;
        this.options.OnReplyQueuedDraft?.(queuedDraft, result);
      }
      if (usedSendDraft && supersededDraftId) {
        this.options.OnDraftResentInPlace?.(supersededDraftId, result);
      } else if (supersededDraftId) {
        const allAttachmentsCarriedOver = capturedDraft.Attachments.every(
          (a) => Boolean(a.ContentBase64 && a.ContentBase64.trim()),
        );
        if (allAttachmentsCarriedOver) {
          this.options.OnSupersededDraftSent?.(supersededDraftId);
        }
      }
      if (stillActive && this.options.Thread) {
        const freshDraft = CreateThreadReplyDraft(
          this.options.Thread,
          'reply',
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        );
        this.draft = hasFollowUp
          ? {
              ...freshDraft,
              BodyPlainText: followUpPlain,
              BodyHTML: followUpHtml,
              Attachments: followUpAttachments,
            }
          : freshDraft;
        this.draftSourceKeyByThread.set(
          targetKey,
          computeThreadReplySourceKey(
            this.options.Thread,
            this.options.CurrentUserAddress,
            this.options.AccountAddress,
          ),
        );
        this.saveActiveDraft();
        this.statusNotice =
          result.OutboxState === 'Pending Approval'
            ? 'Queued for human approval (pending review).'
            : result.OutboxState === 'Sent'
              ? 'Reply sent.'
              : 'Queued in Server Undo Outbox.';
        if (hasFollowUp && this.editorHandle?.HasFocus()) {
          // User is actively typing a follow-up in the live chat editor — update controls & checkbox
          // in place without destroying the editor DOM or disrupting their caret.
          this.updateSendButtonState();
          this.restoreFocusAfterSendThreadId = null;
        } else {
          this.Render();
          this.restoreComposerFocusIfAppropriate(targetThreadId, hasFollowUp);
        }
      } else if (!stillActive && hasFollowUp && liveOrStoredDraft) {
        // User typed a follow-up and switched to another thread before the send completed —
        // keep their follow-up stored for when they return!
        this.draftsByThread.set(targetKey, {
          ...cloneComposerDraft(liveOrStoredDraft),
          BodyPlainText: followUpPlain,
          BodyHTML: followUpHtml,
          Attachments: followUpAttachments,
          SourceDraftMessageID: null,
          SourceDraftAccountID: null,
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
        });
      }
      return;
    }

    if (IsExternalSendConfirmationError(result)) {
      this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
      const baseDraft = stillActive
        ? (this.draft ?? capturedDraft)
        : (this.draftsByThread.get(targetKey) ?? capturedDraft);
      // Only refresh recipients from the thread for chat replies (whose audience is the channel's
      // participant list). NEVER overwrite manually edited email Reply / Reply All To/CC/BCC fields!
      let refreshedRecipients: Pick<InboxComposerDraftState, 'To' | 'CC' | 'BCC'> = {
        To: baseDraft.To,
        CC: baseDraft.CC,
        BCC: baseDraft.BCC,
      };
      if (
        isChat &&
        stillActive &&
        this.options.Thread &&
        (baseDraft.Mode === 'reply' || baseDraft.Mode === 'replyAll')
      ) {
        const fresh = CreateThreadReplyDraft(
          this.options.Thread,
          baseDraft.Mode,
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        );
        refreshedRecipients = { To: fresh.To, CC: fresh.CC, BCC: fresh.BCC };
      }
      const updatedDraft: InboxComposerDraftState = {
        ...baseDraft,
        ...refreshedRecipients,
        ServerAudienceHash: result.AudienceHash ?? null,
        ExternalAcknowledged: false,
        ServerRequiresExternalConfirmation: true,
      };
      this.draftsByThread.set(targetKey, updatedDraft);
      if (stillActive) {
        this.draft = updatedDraft;
        if (isChat && this.options.Thread) {
          this.staleRecipientsByThread.delete(targetKey);
          this.draftSourceKeyByThread.set(
            targetKey,
            computeThreadReplySourceKey(
              this.options.Thread,
              this.options.CurrentUserAddress,
              this.options.AccountAddress,
            ),
          );
        }
        this.statusNotice = `${result.ErrorMessage ?? 'Please confirm the verified audience'} — check Confirm external send and click Send again.`;
        this.Render();
        this.restoreComposerFocusIfAppropriate(targetThreadId, true);
        if (
          this.options.OnPreviewAudience &&
          ![...updatedDraft.To, ...updatedDraft.CC, ...updatedDraft.BCC].some((r) => r.IsExternal)
        ) {
          void this.refreshAudiencePreview();
        }
      } else if (capturedSourceKey !== null) {
        // Thread is inactive while external refusal arrived: restore pre-send source key so
        // switching back reconciles against the latest participants and displays the warning.
        this.draftSourceKeyByThread.set(targetKey, capturedSourceKey);
      }
      return;
    }

    this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
    this.reconcileRestoredChatDraftIfActive(targetThreadId, capturedSourceKey);
    if (stillActive) {
      this.statusNotice = result.ErrorMessage ?? 'Send failed.';
      this.Render();
      this.restoreComposerFocusIfAppropriate(
        targetThreadId,
        Boolean(this.draft?.BodyPlainText.trim()),
      );
    }
  }
}

function cloneComposerDraft(draft: InboxComposerDraftState): InboxComposerDraftState {
  return {
    ...draft,
    To: draft.To.map((r) => ({ ...r })),
    CC: draft.CC.map((r) => ({ ...r })),
    BCC: draft.BCC.map((r) => ({ ...r })),
    Attachments: draft.Attachments.map((a) => ({ ...a })),
  };
}
