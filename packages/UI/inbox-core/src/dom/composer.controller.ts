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
  FromCapabilityReplyMode,
  IsChannelThreadedModel,
  IsChatConversationModel,
  IsReplyModeSupported,
  ResolveThreadCapabilities,
  type ResolvedInboxChannelCapabilities,
} from '../engines/channel-capabilities.engine.js';
import { ResolveThreadChannelContext } from '../engines/channel-context.engine.js';
import {
  BuildReplySubmission,
  BuildSendDraftSubmission,
  CreateThreadReplyDraft,
  IsEligibleReplyAnchorMessage,
  IsExternalSendConfirmationError,
  IsUuidIdentifier,
  NormalizeRecipientClassification,
  ParseRecipientInput,
  RankAndMergeRecipientCandidates,
  ValidateComposerDraft,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
import { EscapeInboxHtml } from '../engines/message-format.engine.js';
import {
  ExtractSafeClientFileName,
  FormatAttachmentFileSize,
  ValidateClientOutboundAttachment,
} from '../engines/outbound-attachments.engine.js';
import {
  AfterDraftReplyEventArgs,
  AfterReplySendEventArgs,
  BeforeDraftReplyEventArgs,
  BeforeReplySendEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAttachmentModel,
  InboxAudiencePreviewRequest,
  InboxAudiencePreviewResult,
  InboxChannelTypeModel,
  InboxDefaultEmailReplyMode,
  InboxDraftRequestModel,
  InboxDraftResultModel,
  InboxEffectiveGovernanceState,
  InboxParticipantModel,
  InboxRecipientCandidate,
  InboxReplySubmission,
  InboxSendDraftSubmission,
  InboxSendResultModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  BuildAttachFileControl,
  BuildComposerDropOverlay,
  BuildOutboundAttachmentChip,
  ReadFileToBase64,
  WireComposerDropZone,
} from './attachment-dropzone.js';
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
  BuildInboxFormatToggleButton,
  CreateInboxRichEditor,
  type InboxRichEditorHandle,
} from './inbox-rich-editor.js';
import {
  CreateRecipientAutocompleteState,
  HandleRecipientAutocompleteKeyDown,
  RenderRecipientAutocompleteList,
  ResetRecipientAutocompleteState,
  type RecipientAutocompleteState,
} from './recipient-autocomplete.js';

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
  /** Connected channel type metadata used to resolve provider capabilities without hardcoded vendor checks. */
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  /** Local recipient autocomplete candidates for To/Cc/Forward inputs. */
  RecipientCandidates?: ReadonlyArray<InboxRecipientCandidate>;
  /** Async provider-scoped recipient autocomplete search handler. */
  OnSearchRecipients?: (
    query: string,
    accountID?: string | null,
  ) => Promise<InboxRecipientCandidate[]>;
  InitialMode?: 'reply' | 'replyAll' | 'forward';
  /** User preference: default reply mode pre-selected on multi-recipient email-threaded messages (`'reply'` default). */
  DefaultEmailReplyMode?: InboxDefaultEmailReplyMode;
  /** User preference: keep the full email reply composer expanded by default (`false` default -> compact 44px bar). */
  AlwaysShowEmailComposer?: boolean;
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
  ServerRequiresExternalConfirmation?: boolean;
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

interface PendingRefusalRefresh {
  ErrorMessage: string;
  ServerDemandsExternalAck: boolean;
}

interface SyncThreadOutcome {
  NeedsPreview: boolean;
  PendingRefusalRefresh: PendingRefusalRefresh | null;
}

function serializeParticipants(list: ReadonlyArray<InboxParticipantModel>): string {
  return list
    .map((p) => {
      const identity = (
        (p.Address ?? '').trim() ||
        (p.ExternalUserID ?? '').trim() ||
        (p.Name ?? '').trim()
      ).toLowerCase();
      return `${(p.Role ?? 'To').toUpperCase()}:${identity}:${p.IsExternal ? '1' : '0'}`;
    })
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
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): string {
  const nonDraftMessages = thread.Messages.filter(IsEligibleReplyAnchorMessage);
  const latestInbound = [...nonDraftMessages].reverse().find((m) => m.Direction === 'Inbound');
  const latestAny = nonDraftMessages[nonDraftMessages.length - 1];
  const anchor = latestInbound ?? latestAny ?? null;
  const anchorSig = anchor
    ? [
        (anchor.ID ?? '').trim().toLowerCase(),
        anchor.Direction,
        (anchor.SenderAddress ?? '').trim().toLowerCase(),
        anchor.IsExternalAudience ? '1' : '0',
        serializeParticipants(anchor.Recipients ?? []),
      ].join('#')
    : '';
  return [
    thread.ChannelShape,
    thread.ChannelDriverClass,
    thread.SourceChannelKind ?? '',
    IsChatConversationModel(ResolveThreadCapabilities(thread, channelTypes)) ? '1' : '0',
    (currentUserAddress ?? '').trim().toLowerCase(),
    (accountAddress ?? '').trim().toLowerCase(),
    (thread.SenderAddress ?? '').trim().toLowerCase(),
    thread.IsExternalAudience ? '1' : '0',
    thread.AudienceHash ?? '',
    serializeParticipants(thread.AudienceRecipients ?? []),
    serializeParticipants(thread.Participants ?? []),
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
  private readonly userEditedRecipientsByThread = new Set<string>();
  private readonly openedEmailComposerByThread = new Set<string>();
  private readonly pendingRefusalRefreshByThread = new Map<string, PendingRefusalRefresh>();
  private draft: InboxComposerDraftState | null = null;
  private lastThreadId: string | null = null;
  private statusNotice: string | null = null;
  private statusNoticeKind: 'general' | 'audience' = 'general';
  private readonly sendingThreadKeys = new Set<string>();
  private readonly pendingAttachmentReadsByThread = new Map<string, number>();
  private readonly draftGenByThread = new Map<string, number>();
  private readonly attachmentErrorByThread = new Map<string, string>();
  private readonly draftRequestSeqByThread = new Map<string, number>();
  private readonly previewSeqByThread = new Map<string, number>();
  private readonly autocompleteListeners: Record<'To' | 'CC', InboxDomListenerBag> = {
    To: new InboxDomListenerBag(),
    CC: new InboxDomListenerBag(),
  };
  private readonly autocompleteState: Record<'To' | 'CC', RecipientAutocompleteState> = {
    To: CreateRecipientAutocompleteState(),
    CC: CreateRecipientAutocompleteState(),
  };
  private readonly remoteSuggestions: Record<'To' | 'CC', InboxRecipientCandidate[]> = {
    To: [],
    CC: [],
  };
  private readonly recipientSearchSeq: Record<'To' | 'CC', number> = { To: 0, CC: 0 };
  private activeRecipientInputs: Record<'To' | 'CC', HTMLInputElement | null> = { To: null, CC: null };
  private activeSuggestionHosts: Record<'To' | 'CC', HTMLElement | null> = { To: null, CC: null };
  private renderGen = 0;
  private isPreviewingAudience = false;
  private editorHandle: InboxRichEditorHandle | null = null;
  private isDestroyed = false;
  private pendingToInputValue = '';
  private pendingCcInputValue = '';
  private pendingForwardRawValue: string | null = null;
  private emailToolbarOpen = false;
  private chatToolbarOpen = false;
  private restoreFocusAfterSendThreadId: string | null = null;
  private endResizeDrag?: () => void;

  constructor(options: InboxComposerControllerOptions) {
    this.options = { ...options };
    this.syncThread(options.Thread, this.resolveInitialModeForThread(options.Thread, options.InitialMode));
  }

  private resolveInitialModeForThread(
    thread: InboxThreadModel | null,
    explicitMode?: 'reply' | 'replyAll' | 'forward',
  ): 'reply' | 'replyAll' | 'forward' {
    if (!thread) return explicitMode ?? 'reply';
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    if (IsChatConversationModel(caps)) {
      return 'reply';
    }
    if (explicitMode && IsReplyModeSupported(caps, explicitMode)) {
      return explicitMode;
    }
    const pref = this.options.DefaultEmailReplyMode ?? 'reply';
    if (pref === 'reply-all' && IsReplyModeSupported(caps, 'replyAll')) {
      const replyAllDraft = CreateThreadReplyDraft(
        thread,
        'replyAll',
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
        this.options.ChannelTypes,
        caps,
      );
      if (replyAllDraft.To.length + replyAllDraft.CC.length > 1) {
        return 'replyAll';
      }
    }
    const firstSupported = caps.SupportedReplyModes[0];
    return firstSupported ? FromCapabilityReplyMode(firstSupported) : 'reply';
  }

  private isEmailComposerExpandedForThread(thread: InboxThreadModel): boolean {
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    if (IsChatConversationModel(caps)) return true;
    if (this.options.AlwaysShowEmailComposer || this.options.IsExpanded) return true;
    const key = thread.ID.toLowerCase();
    if (this.openedEmailComposerByThread.has(key)) return true;
    if (this.sendingThreadKeys.has(key)) return true;
    if (this.hasUserAuthoredDraftContent(key, this.draft, thread)) return true;
    return false;
  }

  /** Smoothly expand a collapsed email composer into `mode` and focus the editor. */
  public ExpandEmailComposer(mode?: 'reply' | 'replyAll' | 'forward'): void {
    if (!this.options.Thread) return;
    const thread = this.options.Thread;
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const key = thread.ID.toLowerCase();
    this.openedEmailComposerByThread.add(key);
    const targetMode =
      mode && IsReplyModeSupported(caps, mode)
        ? mode
        : this.resolveInitialModeForThread(thread);
    if (this.draft && this.draft.Mode !== targetMode) {
      this.SetMode(targetMode);
    } else {
      this.Render();
    }
    this.FocusEditor();
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposerControllerOptions>): void {
    const prevThread = this.options.Thread;
    const prevChannelTypes = this.options.ChannelTypes;
    const prevCaps = prevThread ? ResolveThreadCapabilities(prevThread, prevChannelTypes) : null;
    const prevGov = this.options.Governance;
    const prevExpanded = Boolean(this.options.IsExpanded);
    const prevAlwaysShow = Boolean(this.options.AlwaysShowEmailComposer);
    const prevDefaultReply = this.options.DefaultEmailReplyMode ?? 'reply';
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
      this.pendingCcInputValue = '';
      this.pendingForwardRawValue = null;
      this.resetAllRecipientAutocompleteState();
      this.emailToolbarOpen = false;
      this.chatToolbarOpen = false;
      const syncOutcome = this.syncThread(
        nextThread,
        this.resolveInitialModeForThread(nextThread, next.InitialMode ?? this.options.InitialMode),
      );
      this.Render();
      if (syncOutcome.PendingRefusalRefresh && nextThread && this.draft) {
        void this.refreshAudienceAfterSendRefusal(
          nextThread.ID,
          nextThread.ID.toLowerCase(),
          this.draft,
          syncOutcome.PendingRefusalRefresh.ErrorMessage,
          syncOutcome.PendingRefusalRefresh.ServerDemandsExternalAck,
        );
      } else if (syncOutcome.NeedsPreview) {
        void this.refreshAudiencePreview();
      }
      return;
    }

    const expandChanged =
      (next.IsExpanded !== undefined && next.IsExpanded !== prevExpanded) ||
      (next.AlwaysShowEmailComposer !== undefined && Boolean(next.AlwaysShowEmailComposer) !== prevAlwaysShow) ||
      (next.DefaultEmailReplyMode !== undefined && next.DefaultEmailReplyMode !== prevDefaultReply);

    // Same thread updated (e.g. Starred, Read, Hydrated, newer message arrived, Account, Governance or self address updated):
    // NEVER discard the user's typed draft, and NEVER adopt a new AudienceHash without its matching recipients!
    if (nextThread && this.draft) {
      const nextCaps = ResolveThreadCapabilities(nextThread, this.options.ChannelTypes);
      const capabilitiesChanged = Boolean(
        prevCaps &&
          (prevCaps.SupportsRichFormatting !== nextCaps.SupportsRichFormatting ||
            prevCaps.SupportsOutboundAttachments !== nextCaps.SupportsOutboundAttachments ||
            prevCaps.ConversationModel !== nextCaps.ConversationModel),
      );
      if (capabilitiesChanged && !nextCaps.SupportsRichFormatting) {
        this.emailToolbarOpen = false;
        this.chatToolbarOpen = false;
        if (this.draft.BodyHTML) {
          this.draft = { ...this.draft, BodyHTML: null };
          this.saveActiveDraft();
        }
      }
      const accountChangedOnSameThread =
        Boolean(nextThread.AccountID) && !InboxIdsEqual(nextThread.AccountID, this.draft.AccountID);
      if (accountChangedOnSameThread) {
        this.draft = {
          ...this.draft,
          AccountID: nextThread.AccountID,
          AccountAddress: this.options.AccountAddress ?? this.draft.AccountAddress,
        };
        this.saveActiveDraft();
        this.resetAllRecipientAutocompleteState();
      }
      const reconciled = this.reconcileDraftWithThread(nextThread, this.draft);
      if (reconciled.Changed) {
        this.draft = nextCaps.SupportsRichFormatting
          ? reconciled.Draft
          : { ...reconciled.Draft, BodyHTML: null };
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
      if (isTyping && !govChanged && !expandChanged && !capabilitiesChanged && InboxIdsEqual(prevThread?.ID, nextThread.ID)) {
        this.updateSendButtonState();
        return;
      }
      if (govChanged || expandChanged || capabilitiesChanged) {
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
    const caps = ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes);
    if (!IsReplyModeSupported(caps, mode)) {
      return;
    }
    const activeKey = this.options.Thread.ID.toLowerCase();
    this.openedEmailComposerByThread.add(activeKey);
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

    this.invalidatePendingPreviews();
    this.pendingToInputValue = '';
    this.pendingCcInputValue = '';
    this.pendingForwardRawValue = null;
    this.resetAllRecipientAutocompleteState();
    this.userEditedRecipientsByThread.delete(activeKey);
    this.pendingRefusalRefreshByThread.delete(activeKey);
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
    this.setStatusNotice(null);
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
    const caps = ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes);
    this.draft = {
      ...this.draft,
      BodyPlainText: plainText,
      BodyHTML: caps.SupportsRichFormatting && html && html.trim() ? html : null,
    };
    this.saveActiveDraft();
    this.Render();
    return true;
  }

  /**
   * Insert a quoted-reply citation into the active composer, preserving any existing rich HTML
   * formatting when the provider supports rich formatting, and place the editing caret AFTER
   * the quote block so typing goes into the reply.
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

    const caps = ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes);
    let nextHtml: string | null = null;
    if (caps.SupportsRichFormatting) {
      const existingHtml = (this.draft.BodyHTML ?? '').trim();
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
    if (
      sourceThread &&
      !ResolveThreadCapabilities(sourceThread, this.options.ChannelTypes).SupportsRichFormatting
    ) {
      restoredDraft.BodyHTML = null;
    }
    const restoredIsChat = Boolean(restoredDraft.IsChatReply && restoredDraft.Mode !== 'forward');
    const internalDomains = this.options.Governance.EffectivePolicy.InternalDomains ?? [];
    const restoredAccountAddress = restoredDraft.AccountAddress ?? this.options.AccountAddress ?? null;
    restoredDraft.AccountAddress = restoredAccountAddress;
    restoredDraft.To = NormalizeRecipientClassification(
      restoredDraft.To,
      internalDomains,
      restoredAccountAddress,
      restoredIsChat,
    );
    restoredDraft.CC = NormalizeRecipientClassification(
      restoredDraft.CC,
      internalDomains,
      restoredAccountAddress,
      restoredIsChat,
    );
    restoredDraft.BCC = NormalizeRecipientClassification(
      restoredDraft.BCC,
      internalDomains,
      restoredAccountAddress,
      restoredIsChat,
    );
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
    this.bumpDraftGen(targetKey);
    this.staleRecipientsByThread.delete(targetKey);
    // R4-H14: Preserve explicit recipient intent on restored non-chat drafts (especially BCC-only
    // or customized drafts) so unrelated thread updates (e.g. starring) never overwrite or add recipients.
    const hasExplicitRestoredRecipients =
      !restoredIsChat &&
      (restoredDraft.To.length + restoredDraft.CC.length + restoredDraft.BCC.length > 0);
    const preserveRestoredRecipients =
      hasExplicitRestoredRecipients &&
      (restoredDraft.BCC.length > 0 ||
        Boolean(resolvedSourceDraftId) ||
        (() => {
          if (!sourceThread || restoredDraft.Mode === 'forward') return true;
          const defMode: 'reply' | 'replyAll' =
            restoredDraft.Mode === 'replyAll' ? 'replyAll' : 'reply';
          const def = CreateThreadReplyDraft(
            sourceThread,
            defMode,
            this.options.CurrentUserAddress,
            this.options.AccountAddress,
            this.options.ChannelTypes,
            ResolveThreadCapabilities(sourceThread, this.options.ChannelTypes),
          );
          return !(
            areRecipientListsEqual(restoredDraft.To, def.To) &&
            areRecipientListsEqual(restoredDraft.CC, def.CC) &&
            areRecipientListsEqual(restoredDraft.BCC, def.BCC)
          );
        })());
    if (preserveRestoredRecipients) {
      this.userEditedRecipientsByThread.add(targetKey);
    } else {
      this.userEditedRecipientsByThread.delete(targetKey);
    }
    this.pendingRefusalRefreshByThread.delete(targetKey);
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
      this.pendingToInputValue = '';
      this.pendingCcInputValue = '';
      this.pendingForwardRawValue = null;
      this.resetAllRecipientAutocompleteState();
      this.setStatusNotice(
        options?.Notice !== undefined ? options.Notice : 'Send cancelled — draft restored.',
        'general',
      );
      this.nextPreviewSeq(targetKey);
      this.isPreviewingAudience = false;
      this.Render();
      if (
        (restoredIsChat ||
          restoredDraft.To.length + restoredDraft.CC.length + restoredDraft.BCC.length > 0) &&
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
    this.renderGen++;
    const doc = this.container.ownerDocument;
    const hadFocus = Boolean(this.editorHandle?.HasFocus());

    this.destroyEditor();
    this.listeners.Clear();
    this.autocompleteListeners.To.Clear();
    this.autocompleteListeners.CC.Clear();
    this.activeRecipientInputs = { To: null, CC: null };
    this.activeSuggestionHosts = { To: null, CC: null };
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

    const caps = ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes);
    const isChatThread = IsChatConversationModel(caps);
    if (isChatThread && this.options.Thread) {
      this.renderCompactChatComposer(doc, card, this.options.Thread, draft, caps, validation);
      if (caps.SupportsOutboundAttachments) {
        card.appendChild(BuildComposerDropOverlay(doc, 'Drop files to attach'));
        WireComposerDropZone(card, this.listeners, {
          Enabled: true,
          IsDisabled: () => this.isActiveThreadSending(),
          OnFilesDropped: (files) => {
            void this.addSelectedFiles(files);
          },
        });
      }
      this.container.appendChild(card);
      if (hadFocus) {
        this.editorHandle?.Focus();
      }
      return;
    }

    if (!this.isEmailComposerExpandedForThread(this.options.Thread)) {
      this.renderCollapsedEmailActionBar(doc, card, this.options.Thread, caps, validation);
      this.container.appendChild(card);
      return;
    }

    card.appendChild(this.buildRouteBar(doc, draft, caps));
    if (caps.SupportsRecipientEditing) {
      card.appendChild(this.buildEditableRecipientBar(doc, draft));
      if (draft.Mode === 'replyAll' || draft.CC.length > 0) {
        card.appendChild(this.buildEditableCcBar(doc, draft));
      }
    }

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
    const supportsRichFormatting = caps.SupportsRichFormatting;
    const showEmailToolbar = supportsRichFormatting && this.emailToolbarOpen;
    card.dataset['toolbarOpen'] = String(showEmailToolbar);

    this.editorHandle = CreateInboxRichEditor({
      Document: doc,
      Host: editorHost,
      Listeners: this.listeners,
      TestId: 'inbox-composer-textarea',
      Placeholder: placeholder,
      AriaLabel: ariaLabel,
      InitialPlainText: draft.BodyPlainText,
      InitialHtml: supportsRichFormatting ? (draft.BodyHTML ?? null) : null,
      MinHeight: this.options.IsExpanded ? '12rem' : '4.5rem',
      MaxHeight: this.options.IsExpanded ? null : '14rem',
      Disabled: this.isActiveThreadSending(),
      AllowRichFormatting: supportsRichFormatting,
      InitialShowToolbar: showEmailToolbar,
      EnterToSubmit: false,
      OnBodyChange: (nextPlain, nextHtml) =>
        this.handleEditorBodyChange(nextPlain, supportsRichFormatting ? nextHtml : null),
      OnSendShortcut: () => {
        void this.handleSend();
      },
    });
    card.appendChild(editorHost);

    const activeAttError = this.getActiveAttachmentError();
    if (draft.Attachments.length > 0 || activeAttError || this.isActiveThreadReadingAttachments()) {
      card.appendChild(this.buildAttachmentsBar(doc, draft, activeAttError));
    }

    if (this.statusNotice) {
      const notice = CreateEl(doc, 'div', 'mj-inbox-composer-bar', this.statusNotice);
      notice.dataset['testid'] = 'inbox-composer-status';
      card.appendChild(notice);
    }

    card.appendChild(this.buildFooter(doc, validation, caps, card));
    if (caps.SupportsOutboundAttachments) {
      card.appendChild(BuildComposerDropOverlay(doc, 'Drop files to attach'));
      WireComposerDropZone(card, this.listeners, {
        Enabled: true,
        IsDisabled: () => this.isActiveThreadSending(),
        OnFilesDropped: (files) => {
          void this.addSelectedFiles(files);
        },
      });
    }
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

  private renderCollapsedEmailActionBar(
    doc: Document,
    card: HTMLElement,
    thread: InboxThreadModel,
    caps: ReturnType<typeof ResolveThreadCapabilities>,
    validation: ReturnType<typeof ValidateComposerDraft>,
  ): void {
    card.dataset['collapsedEmailBar'] = 'true';
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-collapsed-bar');
    bar.dataset['testid'] = 'inbox-composer-collapsed-bar';

    const leftActions = CreateEl(doc, 'div', 'mj-inbox-composer-collapsed-actions');
    const modeDefs: ReadonlyArray<{
      Cap: 'reply' | 'reply-all' | 'forward';
      Mode: 'reply' | 'replyAll' | 'forward';
      Label: string;
      Icon: string;
      Primary?: boolean;
    }> = [
      { Cap: 'reply', Mode: 'reply', Label: 'Reply', Icon: 'fa-solid fa-reply', Primary: true },
      { Cap: 'reply-all', Mode: 'replyAll', Label: 'Reply All', Icon: 'fa-solid fa-reply-all' },
      { Cap: 'forward', Mode: 'forward', Label: 'Forward', Icon: 'fa-solid fa-share' },
    ];
    const defaultPref = this.options.DefaultEmailReplyMode ?? 'reply';
    for (const def of modeDefs) {
      if (!caps.SupportedReplyModes.includes(def.Cap)) continue;
      const isPrimaryAction =
        (defaultPref === 'reply-all' && def.Cap === 'reply-all') ||
        (defaultPref !== 'reply-all' && def.Primary);
      const btn = CreateBtn(
        doc,
        isPrimaryAction
          ? 'mj-inbox-btn-primary mj-inbox-collapsed-reply-btn'
          : 'mj-inbox-btn-secondary mj-inbox-collapsed-reply-btn',
        '',
        `inbox-composer-collapsed-${def.Mode}`,
      );
      const ic = CreateEl(doc, 'i', def.Icon);
      ic.setAttribute('aria-hidden', 'true');
      btn.append(ic, doc.createTextNode(def.Label));
      this.listeners.Add(btn, 'click', () => {
        this.ExpandEmailComposer(def.Mode);
      });
      leftActions.appendChild(btn);
    }

    bar.appendChild(leftActions);

    if (validation.CanRequestAIDraft) {
      const draftBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-collapsed-ai-btn',
        '',
        'inbox-composer-collapsed-draft',
      );
      const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
      sparkIcon.setAttribute('aria-hidden', 'true');
      draftBtn.append(sparkIcon, doc.createTextNode('Draft with AI'));
      this.listeners.Add(draftBtn, 'click', () => {
        this.ExpandEmailComposer(this.resolveInitialModeForThread(thread));
        void this.handleDraftReply();
      });
      bar.appendChild(draftBtn);
    }

    card.appendChild(bar);
  }

  private renderCompactChatComposer(
    doc: Document,
    card: HTMLElement,
    thread: InboxThreadModel,
    draft: InboxComposerDraftState,
    caps: ResolvedInboxChannelCapabilities,
    validation: ReturnType<typeof ValidateComposerDraft>,
  ): void {
    const isExpanded = Boolean(this.options.IsExpanded);
    const supportsRichFormatting = caps.SupportsRichFormatting;
    const showToolbar = supportsRichFormatting && this.chatToolbarOpen;
    const isChannelThread = IsChannelThreadedModel(caps);
    const channelCtx = isChannelThread
      ? ResolveThreadChannelContext(thread, this.options.ChannelTypes)
      : null;
    card.dataset['channelMode'] = isChannelThread ? 'channel-thread' : 'chat';
    card.dataset['chatCompact'] = isExpanded ? 'false' : 'true';
    card.dataset['toolbarOpen'] = String(showToolbar);

    // Safe public-channel composer hint so users never confuse a public channel reply with a private DM.
    if (isChannelThread && channelCtx) {
      const channelHint = CreateEl(doc, 'div', 'mj-inbox-channel-composer-hint');
      channelHint.dataset['testid'] = 'inbox-channel-composer-hint';
      channelHint.setAttribute('role', 'note');
      const hintIcon = CreateEl(doc, 'i', 'fa-solid fa-hashtag');
      hintIcon.setAttribute('aria-hidden', 'true');
      const targetName = channelCtx.ChannelHashtagLabel ?? 'channel';
      const hintText = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-composer-hint-text',
        `Reply in ${targetName} · Visible to channel members`,
      );
      if (channelCtx.ContainerName) {
        channelHint.title = `Replies in ${channelCtx.ContainerName} › ${targetName} are visible to all members of this channel.`;
      }
      channelHint.append(hintIcon, hintText);
      card.appendChild(channelHint);
    }

    // Compact chat-stream composer: NO redundant participant banner or dead vertical expand row!
    // Only render external guardrail or audience drift banner when explicitly required.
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
    const ariaLabel = isChannelThread
      ? `Reply in ${channelCtx?.ChannelHashtagLabel ?? 'channel'}`
      : `Message ${thread.Subject || 'chat'}`;
    const placeholder = isChannelThread
      ? `Reply in ${channelCtx?.ChannelHashtagLabel ?? 'channel'}... (Enter to send, Shift+Enter for new line)`
      : `Message ${thread.Subject || 'chat'}... (Enter to send, Shift+Enter for new line)`;

    this.editorHandle = CreateInboxRichEditor({
      Document: doc,
      Host: editorHost,
      Listeners: this.listeners,
      TestId: 'inbox-composer-textarea',
      Placeholder: placeholder,
      AriaLabel: ariaLabel,
      InitialPlainText: draft.BodyPlainText,
      InitialHtml: supportsRichFormatting ? (draft.BodyHTML ?? null) : null,
      MinHeight: isExpanded ? '12rem' : '1.45rem',
      MaxHeight: isExpanded ? null : '10rem',
      // Keep the chat editor enabled during in-flight sends so focus never drops to <body>
      // and single-key workspace shortcuts (`s` snooze, `e` archive) can never fire mid-typing.
      Disabled: false,
      AllowRichFormatting: supportsRichFormatting,
      InitialShowToolbar: showToolbar,
      EnterToSubmit: true,
      OnBodyChange: (nextPlain, nextHtml) =>
        this.handleEditorBodyChange(nextPlain, supportsRichFormatting ? nextHtml : null),
      OnSendShortcut: () => {
        void this.handleSend();
      },
    });
    row.appendChild(editorHost);
    row.appendChild(this.buildCompactChatActions(doc, card, caps, validation, isExpanded));
    card.appendChild(row);

    const activeAttError = this.getActiveAttachmentError();
    if (draft.Attachments.length > 0 || activeAttError || this.isActiveThreadReadingAttachments()) {
      card.appendChild(this.buildAttachmentsBar(doc, draft, activeAttError));
    }

    if (this.statusNotice) {
      const notice = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-chat-status-bar', this.statusNotice);
      notice.dataset['testid'] = 'inbox-composer-status';
      if (this.statusNoticeKind === 'audience') {
        const verifiedRoster = this.buildChatAudienceNoticeRoster(doc, draft);
        if (verifiedRoster) {
          notice.appendChild(verifiedRoster);
        }
      }
      card.appendChild(notice);
    }
  }

  private buildCompactChatActions(
    doc: Document,
    card: HTMLElement,
    caps: ResolvedInboxChannelCapabilities,
    validation: ReturnType<typeof ValidateComposerDraft>,
    isExpanded: boolean,
  ): HTMLElement {
    const actions = CreateEl(doc, 'div', 'mj-inbox-chat-composer-actions');
    const sending = this.isActiveThreadSending();
    const readingAtts = this.isActiveThreadReadingAttachments();
    const undoSec = this.getEffectiveUndoSeconds();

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
    sendBtn.disabled = sending || readingAtts || !validation.CanSend;
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    // MJ Convention: Primary action button ALWAYS leftmost
    actions.appendChild(sendBtn);

    if (caps.SupportsOutboundAttachments) {
      const attachCtrl = BuildAttachFileControl(doc, this.listeners, {
        ButtonTestId: 'inbox-composer-attach-btn',
        InputTestId: 'inbox-composer-attachment-input',
        Disabled: sending,
        Compact: true,
        Tooltip: `Attach files (max ${FormatAttachmentFileSize(caps.MaxAttachmentSizeBytes)} each, up to ${caps.MaxAttachmentCount})`,
        OnFilesSelected: (files) => {
          void this.addSelectedFiles(files);
        },
      });
      actions.appendChild(attachCtrl.Wrapper);
    }

    if (caps.SupportsRichFormatting) {
      const formatBtn = BuildInboxFormatToggleButton(doc, this.listeners, {
        TestId: 'inbox-chat-format-toggle',
        IsOpen: this.chatToolbarOpen,
        ToolbarId: this.editorHandle?.ToolbarId,
        Disabled: false,
        Compact: true,
        OnToggle: (nextOpen) => {
          this.chatToolbarOpen = nextOpen;
          card.dataset['toolbarOpen'] = String(nextOpen);
          this.editorHandle?.SetToolbarVisible(nextOpen);
          this.editorHandle?.Focus();
        },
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

    actions.append(draftBtn);
    if (this.options.OnToggleExpanded) {
      const expandBtn = CreateInboxIconButton(
        doc,
        isExpanded
          ? 'fa-solid fa-down-left-and-up-right-to-center'
          : 'fa-solid fa-up-right-and-down-left-from-center',
        isExpanded ? 'Restore composer height' : 'Expand composer to full pane',
        'inbox-composer-expand-btn',
      );
      expandBtn.classList.add('mj-inbox-chat-expand-btn');
      expandBtn.setAttribute('aria-pressed', String(isExpanded));
      this.listeners.Add(expandBtn, 'click', () => {
        this.options.OnToggleExpanded?.(!isExpanded);
      });
      actions.appendChild(expandBtn);
    }
    return actions;
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.endResizeDrag?.();
    this.destroyEditor();
    this.listeners.Clear();
    this.autocompleteListeners.To.Clear();
    this.autocompleteListeners.CC.Clear();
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

  private isActiveThreadReadingAttachments(): boolean {
    return Boolean(
      this.lastThreadId && (this.pendingAttachmentReadsByThread.get(this.lastThreadId.toLowerCase()) ?? 0) > 0,
    );
  }

  private getDraftGen(threadKey: string): number {
    return this.draftGenByThread.get(threadKey) ?? 0;
  }

  private bumpDraftGen(threadKey: string): number {
    const next = this.getDraftGen(threadKey) + 1;
    this.draftGenByThread.set(threadKey, next);
    return next;
  }

  private resetAllRecipientAutocompleteState(): void {
    this.recipientSearchSeq.To++;
    this.recipientSearchSeq.CC++;
    this.remoteSuggestions.To = [];
    this.remoteSuggestions.CC = [];
    ResetRecipientAutocompleteState(
      this.autocompleteState.To,
      this.activeRecipientInputs.To,
      'mj-inbox-composer-listbox-to',
      false,
    );
    ResetRecipientAutocompleteState(
      this.autocompleteState.CC,
      this.activeRecipientInputs.CC,
      'mj-inbox-composer-listbox-cc',
      false,
    );
    this.autocompleteListeners.To.Clear();
    this.autocompleteListeners.CC.Clear();
    if (this.activeSuggestionHosts.To) ClearEl(this.activeSuggestionHosts.To);
    if (this.activeSuggestionHosts.CC) ClearEl(this.activeSuggestionHosts.CC);
  }

  private getActiveAttachmentError(): string | null {
    return this.lastThreadId ? (this.attachmentErrorByThread.get(this.lastThreadId.toLowerCase()) ?? null) : null;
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
      this.options.ChannelTypes,
      ResolveThreadCapabilities(resolvedThread, this.options.ChannelTypes),
    ).BodyPlainText.trim();
  }

  private hasUserAuthoredDraftContent(
    threadKey: string,
    existingDraft: InboxComposerDraftState | null,
    referenceThread?: InboxThreadModel | null,
  ): boolean {
    if ((this.pendingAttachmentReadsByThread.get(threadKey) ?? 0) > 0) {
      return true;
    }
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

  private buildAttachmentsBar(
    doc: Document,
    draft: InboxComposerDraftState,
    attachmentError: string | null,
  ): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-composer-att-bar');
    const sending = this.isActiveThreadSending();

    if (this.isActiveThreadReadingAttachments()) {
      const progress = CreateEl(doc, 'div', 'mj-inbox-att-progress', 'Reading attachment...');
      progress.dataset['testid'] = 'inbox-composer-attachment-progress';
      bar.appendChild(progress);
    }

    if (attachmentError) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-att-error', attachmentError);
      errEl.dataset['testid'] = 'inbox-composer-attachment-error';
      errEl.setAttribute('role', 'alert');
      bar.appendChild(errEl);
    }

    if (draft.Attachments.length > 0) {
      const row = CreateEl(doc, 'div', 'mj-inbox-compose-att-list');
      row.dataset['testid'] = 'inbox-composer-attachments';
      for (const att of draft.Attachments) {
        const chip = BuildOutboundAttachmentChip(doc, this.listeners, att, {
          Disabled: sending,
          RemoveTestId: `inbox-composer-remove-att-${att.ID}`,
          OnRemove: () => {
            if (!this.draft || this.isActiveThreadSending()) return;
            this.draft = {
              ...this.draft,
              Attachments: this.draft.Attachments.filter((a) => !InboxIdsEqual(a.ID, att.ID)),
            };
            if (this.lastThreadId) {
              this.attachmentErrorByThread.delete(this.lastThreadId.toLowerCase());
            }
            this.saveActiveDraft();
            this.Render();
          },
        });
        row.appendChild(chip);
      }
      bar.appendChild(row);
    }

    return bar;
  }

  private async addSelectedFiles(fileList: FileList): Promise<void> {
    if (!this.options.Thread || !this.draft || this.isActiveThreadSending()) return;
    const targetThreadId = this.options.Thread.ID;
    const targetKey = targetThreadId.toLowerCase();
    const caps = ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes);
    if (!caps.SupportsOutboundAttachments) {
      this.attachmentErrorByThread.set(
        targetKey,
        'This channel does not support outbound file attachments.',
      );
      this.Render();
      return;
    }

    const files: File[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList.item(i);
      if (f) files.push(f);
    }
    if (files.length === 0) return;

    const originDraftGen = this.getDraftGen(targetKey);
    this.attachmentErrorByThread.delete(targetKey);
    this.pendingAttachmentReadsByThread.set(
      targetKey,
      (this.pendingAttachmentReadsByThread.get(targetKey) ?? 0) + 1,
    );
    this.updateSendButtonState();

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        if (
          this.isDestroyed ||
          this.sendingThreadKeys.has(targetKey) ||
          originDraftGen !== this.getDraftGen(targetKey)
        ) {
          return;
        }
        const liveDraft = this.isThreadActive(targetThreadId)
          ? this.draft
          : (this.draftsByThread.get(targetKey) ?? null);
        if (!liveDraft) return;

        const safeName = ExtractSafeClientFileName(file.name);
        const check = ValidateClientOutboundAttachment(
          {
            FileName: safeName,
            ContentType: file.type || 'application/octet-stream',
            SizeBytes: file.size,
          },
          liveDraft.Attachments,
          {
            MaxAttachmentSizeBytes: caps.MaxAttachmentSizeBytes,
            MaxAttachmentCount: caps.MaxAttachmentCount,
          },
        );
        if (check.Valid === false) {
          this.attachmentErrorByThread.set(targetKey, check.ErrorMessage);
          if (this.isThreadActive(targetThreadId)) {
            this.Render();
          }
          continue;
        }

        try {
          const base64 = await ReadFileToBase64(file);
          if (
            this.isDestroyed ||
            this.sendingThreadKeys.has(targetKey) ||
            originDraftGen !== this.getDraftGen(targetKey)
          ) {
            return;
          }
          const latestDraft = this.isThreadActive(targetThreadId)
            ? this.draft
            : (this.draftsByThread.get(targetKey) ?? null);
          if (!latestDraft) return;
          const newAttachment: InboxAttachmentModel = {
            ID: `att-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            FileName: check.SafeFileName,
            ContentType: check.SafeContentType,
            SizeBytes: file.size,
            ContentBase64: base64,
          };
          const updatedDraft: InboxComposerDraftState = {
            ...latestDraft,
            Attachments: [...latestDraft.Attachments, newAttachment],
          };
          this.draftsByThread.set(targetKey, updatedDraft);
          if (this.isThreadActive(targetThreadId)) {
            this.draft = updatedDraft;
          }
        } catch (err) {
          if (this.isDestroyed) return;
          this.attachmentErrorByThread.set(
            targetKey,
            `Failed to read "${safeName}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      const remaining = (this.pendingAttachmentReadsByThread.get(targetKey) ?? 1) - 1;
      if (remaining > 0) {
        this.pendingAttachmentReadsByThread.set(targetKey, remaining);
      } else {
        this.pendingAttachmentReadsByThread.delete(targetKey);
      }
      if (!this.isDestroyed && this.isThreadActive(targetThreadId)) {
        this.Render();
      }
    }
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
                ServerRequiresExternalConfirmation: Boolean(this.draft.ServerRequiresExternalConfirmation),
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
      this.options.ChannelTypes,
      ResolveThreadCapabilities(thread, this.options.ChannelTypes),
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
          ServerRequiresExternalConfirmation: Boolean(savedForward.ServerRequiresExternalConfirmation),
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
  ): SyncThreadOutcome {
    if (this.lastThreadId) {
      const prevKey = this.lastThreadId.toLowerCase();
      if (!this.sendingThreadKeys.has(prevKey)) {
        this.nextPreviewSeq(prevKey);
      }
    }
    if (thread) {
      const nextKey = thread.ID.toLowerCase();
      if (!this.sendingThreadKeys.has(nextKey)) {
        this.nextPreviewSeq(nextKey);
      }
    }
    this.isPreviewingAudience = false;
    this.lastThreadId = thread?.ID ?? null;
    this.setStatusNotice(null);
    if (!thread) {
      this.draft = null;
      return { NeedsPreview: false, PendingRefusalRefresh: null };
    }
    const threadKey = thread.ID.toLowerCase();
    const saved = this.draftsByThread.get(threadKey);
    if (saved) {
      const reconciled = this.reconcileDraftWithThread(thread, saved);
      this.draft = reconciled.Draft;
      if (reconciled.Changed) {
        this.saveActiveDraft();
      }
      const pendingRefusal = this.pendingRefusalRefreshByThread.get(threadKey) ?? null;
      if (pendingRefusal) {
        if (this.options.OnPreviewAudience) {
          // Keep pendingRefusal in the map until refreshAudienceAfterSendRefusal applies a usable
          // hash so navigating away mid-refresh still triggers recovery upon returning (R3-M4).
          this.isPreviewingAudience = true;
          this.setStatusNotice(`${pendingRefusal.ErrorMessage} — refreshing recipients...`, 'audience');
          return { NeedsPreview: false, PendingRefusalRefresh: pendingRefusal };
        }
        this.pendingRefusalRefreshByThread.delete(threadKey);
        const validation = this.validateDraft(this.draft);
        this.setStatusNotice(
          validation.RequiresExternalAck
            ? `${pendingRefusal.ErrorMessage} — check Confirm external send and click Send again.`
            : `${pendingRefusal.ErrorMessage} — review recipients and click Send again.`,
          'audience',
        );
        return { NeedsPreview: false, PendingRefusalRefresh: null };
      }
      return { NeedsPreview: reconciled.NeedsPreview, PendingRefusalRefresh: null };
    }
    this.draft = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
      this.options.ChannelTypes,
      ResolveThreadCapabilities(thread, this.options.ChannelTypes),
    );
    this.staleRecipientsByThread.delete(threadKey);
    this.userEditedRecipientsByThread.delete(threadKey);
    this.pendingRefusalRefreshByThread.delete(threadKey);
    this.draftSourceKeyByThread.set(
      threadKey,
      computeThreadReplySourceKey(
        thread,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
        this.options.ChannelTypes,
      ),
    );
    this.saveActiveDraft();
    return { NeedsPreview: false, PendingRefusalRefresh: null };
  }

  private reconcileDraftWithThread(
    thread: InboxThreadModel,
    draft: InboxComposerDraftState,
  ): DraftReconcileOutcome {
    const threadKey = thread.ID.toLowerCase();
    const resolvedCaps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const isThreadChat = IsChatConversationModel(resolvedCaps);
    // R6-11: If thread hydration failed/revoked (HydrationError or scrubbed unhydrated thread),
    // immediately scrub any cached verified hash/participants even when user has an unsent body!
    const isRevokedOrScrubbed =
      Boolean(thread.HydrationError) ||
      (!thread.IsHydrated &&
        thread.AudienceHash === null &&
        (thread.AudienceRecipients === null || thread.AudienceRecipients === undefined) &&
        thread.Messages.length === 0 &&
        Boolean(draft.ServerAudienceHash));
    if (isRevokedOrScrubbed) {
      const nextSourceKey = computeThreadReplySourceKey(
        thread,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
      );
      this.draftSourceKeyByThread.set(threadKey, nextSourceKey);
      this.nextPreviewSeq(threadKey);
      this.isPreviewingAudience = false;
      const parkedMem = this.modeMemoryByThread.get(threadKey);
      if (parkedMem?.ForwardState) {
        parkedMem.ForwardState = {
          ...parkedMem.ForwardState,
          ServerAudienceHash: null,
          ExternalAcknowledged: false,
        };
      }
      // Preserve explicitly typed email recipients (Forward or user-edited Reply/BCC) across
      // transient load errors while always clearing cached hashes, consent, and chat rosters.
      const preserveUserRecipients =
        !draft.IsChatReply &&
        !isThreadChat &&
        (draft.Mode === 'forward' || this.userEditedRecipientsByThread.has(threadKey));
      return {
        Draft: {
          ...draft,
          To: preserveUserRecipients ? draft.To : [],
          CC: preserveUserRecipients ? draft.CC : [],
          BCC: preserveUserRecipients ? draft.BCC : [],
          ServerAudienceHash: null,
          ExternalAcknowledged: false,
          ServerRequiresAudienceVerification: Boolean(draft.IsChatReply || isThreadChat),
        },
        Changed: true,
        NeedsPreview: false,
      };
    }

    // R6-12: If a LocalJson thread started in Forward mode while email-shaped and then hydrated
    // into a chat/conversation channel (Teams/Slack/Collaboration), switch cleanly to Reply chat mode!
    if (draft.Mode === 'forward') {
      if (!isThreadChat) {
        return { Draft: draft, Changed: false, NeedsPreview: false };
      }
      const freshChat = CreateThreadReplyDraft(
        thread,
        'reply',
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
        this.options.ChannelTypes,
        resolvedCaps,
      );
      this.draftSourceKeyByThread.set(
        threadKey,
        computeThreadReplySourceKey(
          thread,
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        ),
      );
      this.nextPreviewSeq(threadKey);
      this.isPreviewingAudience = false;
      return {
        Draft: {
          ...draft,
          Mode: 'reply',
          IsChatReply: true,
          AccountAddress: freshChat.AccountAddress ?? draft.AccountAddress ?? null,
          To: freshChat.To,
          CC: [],
          BCC: [],
          Subject: freshChat.Subject,
          ServerAudienceHash: freshChat.ServerAudienceHash,
          ExternalAcknowledged: false,
          ServerRequiresExternalConfirmation: false,
          ServerRequiresAudienceVerification: false,
        },
        Changed: true,
        NeedsPreview: false,
      };
    }
    const prevSourceKey = this.draftSourceKeyByThread.get(threadKey);
    const nextSourceKey = computeThreadReplySourceKey(
      thread,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    const sourceChanged = prevSourceKey !== undefined && prevSourceKey !== nextSourceKey;
    const chatShapeChanged = Boolean(draft.IsChatReply) !== isThreadChat;
    const userEditedRecipients = this.userEditedRecipientsByThread.has(threadKey);
    const pendingRefusal = this.pendingRefusalRefreshByThread.has(threadKey);
    const hasNoRecipients =
      !userEditedRecipients &&
      !pendingRefusal &&
      draft.To.length === 0 &&
      draft.CC.length === 0 &&
      draft.BCC.length === 0;
    if (!sourceChanged && !hasNoRecipients && !chatShapeChanged) {
      return { Draft: draft, Changed: false, NeedsPreview: false };
    }

    const mode: 'reply' | 'replyAll' = draft.Mode === 'replyAll' ? 'replyAll' : 'reply';
    const fresh = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
      this.options.ChannelTypes,
      resolvedCaps,
    );
    const sameRecipients =
      areRecipientListsEqual(draft.To, fresh.To) &&
      areRecipientListsEqual(draft.CC, fresh.CC) &&
      areRecipientListsEqual(draft.BCC, fresh.BCC);
    const isBlank =
      !draft.BodyPlainText.trim() && draft.Attachments.length === 0 && draft.BCC.length === 0;
    this.draftSourceKeyByThread.set(threadKey, nextSourceKey);

    if (
      !userEditedRecipients &&
      !pendingRefusal &&
      (isBlank ||
        chatShapeChanged ||
        (hasNoRecipients && (fresh.To.length > 0 || fresh.CC.length > 0 || fresh.BCC.length > 0)))
    ) {
      return this.rebuildBlankReplyDraft(threadKey, mode, draft, fresh, sameRecipients, chatShapeChanged);
    }

    if (sameRecipients && !chatShapeChanged) {
      const hadStaleNotice = this.staleRecipientsByThread.delete(threadKey);
      if (
        mode === 'reply' &&
        !userEditedRecipients &&
        !pendingRefusal &&
        fresh.ServerAudienceHash !== draft.ServerAudienceHash
      ) {
        // Any change in server-verified AudienceHash invalidates prior acknowledgement (R3-H4).
        return {
          Draft: {
            ...draft,
            ServerAudienceHash: fresh.ServerAudienceHash,
            ExternalAcknowledged: false,
          },
          Changed: true,
          NeedsPreview: false,
        };
      }
      return { Draft: draft, Changed: hadStaleNotice, NeedsPreview: false };
    }

    if (pendingRefusal) {
      return { Draft: draft, Changed: false, NeedsPreview: false };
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
    chatShapeChanged: boolean = false,
  ): DraftReconcileOutcome {
    const hadStaleNotice = this.staleRecipientsByThread.delete(threadKey);
    if (!sameRecipients || chatShapeChanged) {
      this.nextPreviewSeq(threadKey);
      this.isPreviewingAudience = false;
    }
    const effectiveMode: 'reply' | 'replyAll' = fresh.IsChatReply ? 'reply' : mode;
    const nextHash =
      effectiveMode === 'reply'
        ? fresh.ServerAudienceHash
        : sameRecipients && !chatShapeChanged
          ? draft.ServerAudienceHash
          : null;
    const hashChanged = nextHash !== draft.ServerAudienceHash;
    const nextDraft: InboxComposerDraftState = {
      ...draft,
      Mode: effectiveMode,
      IsChatReply: fresh.IsChatReply,
      AccountAddress: fresh.AccountAddress ?? draft.AccountAddress ?? null,
      To: fresh.To,
      CC: fresh.CC,
      BCC: fresh.BCC,
      Subject: fresh.Subject,
      ServerAudienceHash: nextHash,
      ExternalAcknowledged:
        sameRecipients && !hashChanged && !chatShapeChanged ? draft.ExternalAcknowledged : false,
      ServerRequiresExternalConfirmation:
        sameRecipients && !hashChanged && !chatShapeChanged
          ? Boolean(draft.ServerRequiresExternalConfirmation)
          : false,
      ServerRequiresAudienceVerification:
        sameRecipients && !hashChanged && !chatShapeChanged
          ? Boolean(draft.ServerRequiresAudienceVerification)
          : false,
    };
    const needsPreview =
      effectiveMode === 'replyAll' &&
      !fresh.IsChatReply &&
      nextDraft.To.length + nextDraft.CC.length > 0 &&
      (!sameRecipients || !nextDraft.ServerAudienceHash);
    const changed =
      hadStaleNotice ||
      chatShapeChanged ||
      !sameRecipients ||
      nextDraft.Mode !== draft.Mode ||
      nextDraft.IsChatReply !== draft.IsChatReply ||
      nextDraft.AccountAddress !== draft.AccountAddress ||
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
      this.options.ChannelTypes,
      ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes),
    );
    const activeKey = this.options.Thread.ID.toLowerCase();
    this.invalidatePendingPreviews();
    this.staleRecipientsByThread.delete(activeKey);
    this.userEditedRecipientsByThread.delete(activeKey);
    this.pendingRefusalRefreshByThread.delete(activeKey);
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
      Mode: fresh.IsChatReply ? 'reply' : this.draft.Mode,
      IsChatReply: fresh.IsChatReply,
      AccountAddress: fresh.AccountAddress ?? this.draft.AccountAddress ?? null,
      To: fresh.To,
      CC: fresh.CC,
      BCC: fresh.BCC,
      Subject: fresh.Subject,
      ServerAudienceHash: fresh.ServerAudienceHash,
      ExternalAcknowledged: false,
      ServerRequiresExternalConfirmation: false,
      ServerRequiresAudienceVerification:
        Boolean(fresh.IsChatReply) && !fresh.ServerAudienceHash
          ? Boolean(this.draft.ServerRequiresAudienceVerification)
          : false,
    };
    this.setStatusNotice('Recipients updated to the latest message.', 'audience');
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

  private normalizeRecipientsForPreview(draft: InboxComposerDraftState): InboxParticipantModel[] {
    return NormalizeRecipientClassification(
      [...draft.To, ...draft.CC, ...draft.BCC],
      this.options.Governance.EffectivePolicy.InternalDomains ?? [],
      draft.AccountAddress ?? this.options.AccountAddress,
      false,
    );
  }

  private nextPreviewSeq(threadKey: string): number {
    const next = (this.previewSeqByThread.get(threadKey) ?? 0) + 1;
    this.previewSeqByThread.set(threadKey, next);
    return next;
  }

  private isLatestPreviewSeq(threadKey: string, seq: number): boolean {
    return this.previewSeqByThread.get(threadKey) === seq;
  }

  private resolveSourceDraftIdForDraft(draft: InboxComposerDraftState): string | null {
    const threadKey = draft.ThreadID?.toLowerCase();
    return (
      (threadKey ? this.sourceDraftMessageIdByThread.get(threadKey) : undefined) ??
      draft.SourceDraftMessageID ??
      null
    );
  }

  private async refreshAudiencePreview(): Promise<void> {
    if (!this.draft || !this.draft.ThreadID || !this.options.OnPreviewAudience) {
      this.isPreviewingAudience = false;
      return;
    }
    const targetThreadId = this.draft.ThreadID;
    const targetKey = targetThreadId.toLowerCase();
    const seq = this.nextPreviewSeq(targetKey);
    const isChatReply = Boolean(this.draft.IsChatReply && this.draft.Mode !== 'forward');
    const allRecipients = isChatReply ? [] : this.normalizeRecipientsForPreview(this.draft);
    if (allRecipients.length === 0 && !isChatReply) {
      this.isPreviewingAudience = false;
      return;
    }

    const targetMode = this.draft.Mode;
    const messageKind =
      targetMode === 'replyAll' ? 'Reply All' : targetMode === 'forward' ? 'Forward' : 'Reply';
    const sourceDraftId = this.resolveSourceDraftIdForDraft(this.draft);
    this.isPreviewingAudience = true;
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: this.draft.AccountID,
        ThreadID: targetThreadId,
        ...(sourceDraftId ? { DraftMessageID: sourceDraftId } : {}),
        MessageKind: messageKind,
        Recipients: isChatReply ? [] : allRecipients,
      });
      if (this.isDestroyed || !this.isLatestPreviewSeq(targetKey, seq) || !this.draft) return;
      if (!InboxIdsEqual(this.draft.ThreadID, targetThreadId) || this.draft.Mode !== targetMode) return;
      if (res.Success) {
        const applied = this.applyPreviewResultToDraft(this.draft, res, false);
        if (applied.Valid) {
          this.draft = applied.Draft;
          this.saveActiveDraft();
        }
      }
    } catch {
      // Fall back cleanly to two-step server AudienceHash confirmation on send.
    } finally {
      if (!this.isDestroyed && this.isLatestPreviewSeq(targetKey, seq)) {
        this.isPreviewingAudience = false;
        if (this.isThreadActive(targetThreadId)) {
          this.Render();
        }
      }
    }
  }

  private applyPreviewResultToDraft(
    draft: InboxComposerDraftState,
    res: InboxAudiencePreviewResult,
    forceExternalConfirmOnExternal: boolean,
  ): { Draft: InboxComposerDraftState; Valid: boolean } {
    const isChatReply = Boolean(draft.IsChatReply && draft.Mode !== 'forward');
    const rawList: unknown = res.Recipients;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return {
        Valid: false,
        Draft: {
          ...draft,
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
        },
      };
    }

    const normalizedRecipients: InboxParticipantModel[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      const rec = item as Record<string, unknown>;
      // R5-M5: Strict field-type & role validation — reject malformed addresses, string booleans,
      // and non-delivery roles (such as 'From' or unknown values) before committing any preview!
      if (rec['Address'] !== undefined && typeof rec['Address'] !== 'string') {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      if (rec['Name'] !== undefined && typeof rec['Name'] !== 'string') {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      if (
        rec['ExternalUserID'] !== undefined &&
        rec['ExternalUserID'] !== null &&
        typeof rec['ExternalUserID'] !== 'string'
      ) {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      if (rec['IsExternal'] !== undefined && typeof rec['IsExternal'] !== 'boolean') {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      const roleRaw = rec['Role'];
      if (
        roleRaw !== undefined &&
        roleRaw !== 'To' &&
        roleRaw !== 'CC' &&
        roleRaw !== 'BCC'
      ) {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      const addr = typeof rec['Address'] === 'string' ? rec['Address'].trim() : '';
      const extId = typeof rec['ExternalUserID'] === 'string' ? rec['ExternalUserID'].trim() : '';
      const name = typeof rec['Name'] === 'string' ? rec['Name'].trim() : '';
      if (!addr && !extId && !name) {
        return {
          Valid: false,
          Draft: { ...draft, ExternalAcknowledged: false, ServerAudienceHash: null },
        };
      }
      const role: 'To' | 'CC' | 'BCC' =
        roleRaw === 'CC' || roleRaw === 'BCC' ? roleRaw : 'To';
      const isExternal = rec['IsExternal'] === true;
      if (isChatReply && IsUuidIdentifier(addr)) {
        normalizedRecipients.push({
          ...(item as InboxParticipantModel),
          Name: name || 'Teams Participant',
          ExternalUserID: extId || addr,
          Address: '',
          Role: role,
          IsExternal: isExternal,
        });
      } else {
        normalizedRecipients.push({
          ...(item as InboxParticipantModel),
          Name: name || addr || extId,
          Address: addr,
          ...(extId ? { ExternalUserID: extId } : {}),
          Role: role,
          IsExternal: isExternal,
        });
      }
    }

    const to = normalizedRecipients.filter((r) => r.Role === 'To');
    const cc = normalizedRecipients.filter((r) => r.Role === 'CC');
    const bcc = normalizedRecipients.filter((r) => r.Role === 'BCC');
    if (to.length + cc.length + bcc.length === 0) {
      return {
        Valid: false,
        Draft: {
          ...draft,
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
        },
      };
    }
    const prevAll = [...draft.To, ...draft.CC, ...draft.BCC];
    const prevSig = serializeParticipants(prevAll);
    const nextSig = serializeParticipants([...to, ...cc, ...bcc]);
    const nextHash =
      res.AudienceHash && res.AudienceHash.trim().length > 0 ? res.AudienceHash.trim() : null;
    const prevHash =
      draft.ServerAudienceHash && draft.ServerAudienceHash.trim().length > 0
        ? draft.ServerAudienceHash.trim()
        : null;
    // R4-H10: Any change to the verified recipient set, roles, external flags, or server hash
    // invalidates prior external acknowledgement across ALL preview paths.
    const audienceOrHashChanged =
      prevSig !== nextSig || (prevHash !== null && nextHash !== prevHash);
    const hasServerExternal = res.HasExternalRecipient || normalizedRecipients.some((r) => r.IsExternal);
    return {
      Valid: true,
      Draft: {
        ...draft,
        To: to,
        CC: cc,
        BCC: bcc,
        ExternalAcknowledged: audienceOrHashChanged ? false : draft.ExternalAcknowledged,
        ServerAudienceHash: nextHash,
        ServerRequiresExternalConfirmation: forceExternalConfirmOnExternal
          ? hasServerExternal
          : hasServerExternal
            ? draft.ServerRequiresExternalConfirmation
            : false,
        ServerRequiresAudienceVerification: nextHash
          ? false
          : Boolean(draft.ServerRequiresAudienceVerification),
      },
    };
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

  private buildChatAudienceNoticeRoster(
    doc: Document,
    draft: InboxComposerDraftState,
  ): HTMLElement | null {
    const peers = draft.To.filter(
      (p) => !p.IsSelf && (Boolean(p.Name?.trim()) || Boolean(p.ExternalUserID?.trim()) || Boolean(p.Address?.trim())),
    );
    if (peers.length === 0) return null;
    const rosterList = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
    rosterList.dataset['testid'] = 'inbox-chat-roster-list';
    for (const peer of peers) {
      const cleanAddr = !IsUuidIdentifier(peer.Address) ? (peer.Address ?? '').trim() : '';
      const displayName = (peer.Name ?? '').trim() || cleanAddr || 'Participant';
      const extUid = (peer.ExternalUserID ?? '').trim() || (IsUuidIdentifier(peer.Address) ? peer.Address.trim() : '');
      const detail =
        cleanAddr && cleanAddr.toLowerCase() !== displayName.toLowerCase()
          ? `${displayName} <${cleanAddr}>`
          : extUid
            ? `${displayName} [ID …${extUid.slice(-6)}]`
            : displayName;
      const chip = CreateEl(
        doc,
        'span',
        peer.IsExternal ? 'mj-inbox-chip mj-inbox-chip-ext' : 'mj-inbox-chip mj-inbox-chip-link',
        peer.IsExternal ? `${detail} (External)` : detail,
      );
      rosterList.appendChild(chip);
    }
    return rosterList;
  }

  private buildRouteBar(
    doc: Document,
    draft: InboxComposerDraftState,
    caps: ReturnType<typeof ResolveThreadCapabilities>,
  ): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar');
    const modeTabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs');
    const modes: ReadonlyArray<{
      Cap: 'reply' | 'reply-all' | 'forward';
      Key: 'reply' | 'replyAll' | 'forward';
      Label: string;
    }> = [
      { Cap: 'reply', Key: 'reply', Label: 'Reply' },
      { Cap: 'reply-all', Key: 'replyAll', Label: 'Reply All' },
      { Cap: 'forward', Key: 'forward', Label: 'Forward' },
    ];
    const sending = this.isActiveThreadSending();
    for (const m of modes) {
      if (!caps.SupportedReplyModes.includes(m.Cap)) continue;
      const btn = CreateBtn(doc, 'mj-inbox-mode-tab', m.Label, `inbox-composer-mode-${m.Key}`);
      btn.setAttribute('aria-pressed', String(draft.Mode === m.Key));
      btn.disabled = sending;
      // Prevent blur->change on To:/Cc:/Forward inputs from synchronously tearing down the button before click completes.
      this.listeners.Add(btn, 'mousedown', (evt) => {
        if (!btn.disabled) {
          evt.preventDefault();
        }
      });
      this.listeners.Add(btn, 'click', () => this.SetMode(m.Key));
      modeTabs.appendChild(btn);
    }

    const rightControls = CreateEl(doc, 'div', 'mj-inbox-composer-bar-right');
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
    if (!this.options.AlwaysShowEmailComposer && this.options.Thread) {
      const collapseBtn = CreateInboxIconButton(
        doc,
        'fa-solid fa-chevron-down',
        'Collapse reply composer',
        'inbox-composer-collapse-btn',
      );
      this.listeners.Add(collapseBtn, 'click', () => {
        if (!this.options.Thread) return;
        const key = this.options.Thread.ID.toLowerCase();
        if (this.options.IsExpanded) {
          this.options.OnToggleExpanded?.(false);
        }
        this.openedEmailComposerByThread.delete(key);
        this.Render();
      });
      rightControls.appendChild(collapseBtn);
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
          this.markActiveRecipientsEdited();
          this.draft = {
            ...this.draft,
            To: this.draft.To.filter(
              (r) => r.Address.trim().toLowerCase() !== rec.Address.trim().toLowerCase(),
            ),
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
            ServerRequiresExternalConfirmation: false,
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

      const inputWrap = CreateEl(doc, 'div', 'mj-inbox-composer-autocomplete-wrap');
      const input = doc.createElement('input');
      input.type = 'text';
      input.className = 'mj-inbox-to-input';
      input.placeholder = draft.To.length === 0 ? 'Add recipient email...' : 'Add recipient...';
      input.dataset['testid'] = 'inbox-composer-to-input';
      input.value = this.pendingToInputValue;
      input.disabled = sending;

      const suggestionsHost = CreateEl(doc, 'div', 'mj-inbox-composer-suggestions-host');

      const commitReplyInput = (): void => {
        const raw = input.value.trim();
        this.pendingToInputValue = '';
        this.autocompleteListeners.To.Clear();
        ClearEl(suggestionsHost);
        if (!raw || !this.draft) return;
        const parsed = ParseRecipientInput(
          raw,
          'To',
          this.options.Governance.EffectivePolicy.InternalDomains,
          this.draft.AccountAddress ?? this.options.AccountAddress,
        );
        if (parsed.length === 0) return;
        const existingKeys = new Set(this.draft.To.map((r) => r.Address.trim().toLowerCase()));
        const added = parsed.filter((r) => !existingKeys.has(r.Address.trim().toLowerCase()));
        if (added.length === 0) {
          input.value = '';
          return;
        }
        this.markActiveRecipientsEdited();
        this.draft = {
          ...this.draft,
          To: [...this.draft.To, ...added],
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
          ServerRequiresExternalConfirmation: false,
        };
        this.saveActiveDraft();
        this.Render();
        void this.refreshAudiencePreview();
      };

      this.activeRecipientInputs.To = input;
      this.activeSuggestionHosts.To = suggestionsHost;
      this.listeners.Add(input, 'input', () => {
        this.pendingToInputValue = input.value;
        this.autocompleteState.To.IsDismissed = false;
        this.autocompleteState.To.ActiveIndex = 0;
        this.autocompleteState.To.HasExplicitSelection = false;
        this.autocompleteState.To.SelectedAddressKey = null;
        this.renderReplySuggestions(doc, 'To', input, suggestionsHost);
        this.triggerReplyRecipientSearch(doc, 'To');
      });
      this.listeners.Add(input, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        const handled = HandleRecipientAutocompleteKeyDown(
          keyEvt,
          this.autocompleteState.To,
          suggestionsHost,
          input,
          'mj-inbox-composer-listbox-to',
          {
            OnSelect: (candidate) => this.selectReplyAutocompleteCandidate('To', candidate),
            OnDismiss: () => {
              this.autocompleteListeners.To.Clear();
              ClearEl(suggestionsHost);
            },
          },
        );
        if (handled) return;
        if (keyEvt.key === 'Enter' || keyEvt.key === ',' || keyEvt.key === ';') {
          if (input.value.trim()) {
            keyEvt.preventDefault();
            commitReplyInput();
          }
        } else if (keyEvt.key === 'Backspace' && !input.value && this.draft && this.draft.To.length > 0) {
          this.markActiveRecipientsEdited();
          this.draft = {
            ...this.draft,
            To: this.draft.To.slice(0, -1),
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
            ServerRequiresExternalConfirmation: false,
          };
          this.saveActiveDraft();
          this.Render();
          if (this.draft.To.length + this.draft.CC.length + this.draft.BCC.length > 0) {
            void this.refreshAudiencePreview();
          }
        }
      });
      this.listeners.Add(input, 'blur', (evt) => {
        const focusEvt = evt as FocusEvent;
        if (focusEvt.relatedTarget instanceof Node && suggestionsHost.contains(focusEvt.relatedTarget)) {
          return;
        }
        ResetRecipientAutocompleteState(
          this.autocompleteState.To,
          input,
          'mj-inbox-composer-listbox-to',
          true,
        );
        this.autocompleteListeners.To.Clear();
        ClearEl(suggestionsHost);
      });
      this.listeners.Add(input, 'change', commitReplyInput);
      inputWrap.append(input, suggestionsHost);
      chipsWrap.appendChild(inputWrap);
      bar.appendChild(chipsWrap);
      return bar;
    }

    // Forward mode preserves exact `inbox-forward-to-input` value + change semantics + smart autocomplete.
    const fwdWrap = CreateEl(doc, 'div', 'mj-inbox-composer-autocomplete-wrap mj-inbox-forward-autocomplete-wrap');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.style.flex = '1';
    input.placeholder = 'Forward to (search or type comma-separated emails)...';
    input.dataset['testid'] = 'inbox-forward-to-input';
    input.value =
      this.pendingForwardRawValue !== null
        ? this.pendingForwardRawValue
        : draft.To.map((r) => r.Address).join(', ');
    input.disabled = sending;
    const fwdSuggestionsHost = CreateEl(doc, 'div', 'mj-inbox-composer-suggestions-host');
    this.activeRecipientInputs.To = input;
    this.activeSuggestionHosts.To = fwdSuggestionsHost;

    const applyForwardAutocomplete = (candidate: InboxRecipientCandidate): void => {
      if (!this.draft) return;
      const rawSegments = input.value.split(/[;,]/);
      const prefixSegments = rawSegments.slice(0, -1).map((s) => s.trim()).filter(Boolean);
      const prefixParsed = prefixSegments.length > 0
        ? ParseRecipientInput(
            prefixSegments.join(', '),
            'To',
            this.options.Governance.EffectivePolicy.InternalDomains,
            this.draft.AccountAddress ?? this.options.AccountAddress,
          )
        : [];
      const merged: InboxParticipantModel[] = [];
      const seen = new Set<string>();
      for (const p of prefixParsed) {
        const key = p.Address.trim().toLowerCase();
        if (key && !seen.has(key)) {
          seen.add(key);
          merged.push(p);
        }
      }
      const candKey = candidate.Address.trim().toLowerCase();
      if (candKey && !seen.has(candKey)) {
        seen.add(candKey);
        merged.push({
          Name: candidate.Name,
          Address: candidate.Address,
          Role: 'To',
          IsExternal: candidate.IsExternal,
        });
      }
      this.markActiveRecipientsEdited();
      this.draft = {
        ...this.draft,
        To: merged,
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
        ServerRequiresExternalConfirmation: false,
      };
      this.saveActiveDraft();
      this.pendingToInputValue = '';
      this.pendingForwardRawValue = null;
      this.recipientSearchSeq.To++;
      this.remoteSuggestions.To = [];
      ResetRecipientAutocompleteState(
        this.autocompleteState.To,
        input,
        'mj-inbox-composer-listbox-to',
        false,
      );
      this.Render();
      void this.refreshAudiencePreview();
    };

    this.listeners.Add(input, 'input', () => {
      this.pendingForwardRawValue = input.value;
      const parts = input.value.split(/[;,]/);
      const lastToken = (parts[parts.length - 1] ?? '').trim();
      this.pendingToInputValue = lastToken;
      this.autocompleteState.To.IsDismissed = false;
      this.autocompleteState.To.ActiveIndex = 0;
      this.autocompleteState.To.HasExplicitSelection = false;
      this.autocompleteState.To.SelectedAddressKey = null;
      this.renderReplySuggestions(doc, 'To', input, fwdSuggestionsHost, applyForwardAutocomplete);
      this.triggerReplyRecipientSearch(doc, 'To', applyForwardAutocomplete);
    });
    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      HandleRecipientAutocompleteKeyDown(
        keyEvt,
        this.autocompleteState.To,
        fwdSuggestionsHost,
        input,
        'mj-inbox-composer-listbox-to',
        {
          OnSelect: applyForwardAutocomplete,
          OnDismiss: () => {
            this.autocompleteListeners.To.Clear();
            ClearEl(fwdSuggestionsHost);
          },
        },
      );
    });
    this.listeners.Add(input, 'blur', (evt) => {
      const focusEvt = evt as FocusEvent;
      if (focusEvt.relatedTarget instanceof Node && fwdSuggestionsHost.contains(focusEvt.relatedTarget)) {
        return;
      }
      this.autocompleteState.To.IsDismissed = true;
      this.autocompleteListeners.To.Clear();
      ClearEl(fwdSuggestionsHost);
    });
    this.listeners.Add(input, 'change', () => {
      if (!this.draft) return;
      this.markActiveRecipientsEdited();
      const parsed = ParseRecipientInput(
        input.value,
        'To',
        this.options.Governance.EffectivePolicy.InternalDomains,
        this.draft.AccountAddress ?? this.options.AccountAddress,
      );
      this.pendingForwardRawValue = null;
      this.pendingToInputValue = '';
      this.draft = {
        ...this.draft,
        To: parsed,
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
        ServerRequiresExternalConfirmation: false,
      };
      this.saveActiveDraft();
      this.Render();
      if (parsed.length > 0) {
        void this.refreshAudiencePreview();
      }
    });
    fwdWrap.append(input, fwdSuggestionsHost);
    bar.appendChild(fwdWrap);
    return bar;
  }

  private buildEditableCcBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar mj-inbox-to-editor mj-inbox-cc-editor');
    bar.dataset['testid'] = 'inbox-composer-cc-editor';
    bar.appendChild(CreateEl(doc, 'span', 'mj-inbox-to-label', 'Cc:'));

    const sending = this.isActiveThreadSending();
    const chipsWrap = CreateEl(doc, 'div', 'mj-inbox-to-chips');
    for (const rec of draft.CC) {
      const chip = CreateEl(doc, 'span', 'mj-inbox-recipient-chip');
      chip.dataset['testid'] = `inbox-composer-cc-chip-${rec.Address.toLowerCase()}`;
      chip.appendChild(CreateEl(doc, 'span', undefined, rec.Address));
      const removeBtn = CreateBtn(doc, 'mj-inbox-recipient-chip-remove', '×');
      removeBtn.setAttribute('aria-label', `Remove CC ${rec.Address}`);
      removeBtn.disabled = sending;
      this.listeners.Add(removeBtn, 'click', () => {
        if (!this.draft) return;
        this.markActiveRecipientsEdited();
        this.draft = {
          ...this.draft,
          CC: this.draft.CC.filter(
            (r) => r.Address.trim().toLowerCase() !== rec.Address.trim().toLowerCase(),
          ),
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
          ServerRequiresExternalConfirmation: false,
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

    const ccWrap = CreateEl(doc, 'div', 'mj-inbox-composer-autocomplete-wrap');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-to-input';
    input.placeholder = draft.CC.length === 0 ? 'Add Cc recipient...' : 'Add Cc...';
    input.dataset['testid'] = 'inbox-composer-cc-input';
    input.value = this.pendingCcInputValue;
    input.disabled = sending;
    const ccSuggestionsHost = CreateEl(doc, 'div', 'mj-inbox-composer-suggestions-host');
    this.activeRecipientInputs.CC = input;
    this.activeSuggestionHosts.CC = ccSuggestionsHost;

    const commitCcInput = (restoreFocus: boolean): void => {
      const raw = input.value.trim();
      this.pendingCcInputValue = '';
      this.recipientSearchSeq.CC++;
      this.remoteSuggestions.CC = [];
      ResetRecipientAutocompleteState(
        this.autocompleteState.CC,
        input,
        'mj-inbox-composer-listbox-cc',
        false,
      );
      this.autocompleteListeners.CC.Clear();
      ClearEl(ccSuggestionsHost);
      if (!raw || !this.draft) return;
      const parsed = ParseRecipientInput(
        raw,
        'CC',
        this.options.Governance.EffectivePolicy.InternalDomains,
        this.draft.AccountAddress ?? this.options.AccountAddress,
      );
      if (parsed.length === 0) return;
      const existingKeys = new Set([
        ...this.draft.To.map((r) => r.Address.trim().toLowerCase()),
        ...this.draft.CC.map((r) => r.Address.trim().toLowerCase()),
      ]);
      const added: typeof parsed = [];
      for (const r of parsed) {
        const key = r.Address.trim().toLowerCase();
        if (!key || existingKeys.has(key)) continue;
        existingKeys.add(key);
        added.push(r);
      }
      if (added.length === 0) {
        input.value = '';
        return;
      }
      this.markActiveRecipientsEdited();
      this.draft = {
        ...this.draft,
        CC: [...this.draft.CC, ...added],
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
        ServerRequiresExternalConfirmation: false,
      };
      this.saveActiveDraft();
      this.Render();
      if (restoreFocus) {
        this.container
          ?.querySelector<HTMLInputElement>('[data-testid="inbox-composer-cc-input"]')
          ?.focus();
      }
      void this.refreshAudiencePreview();
    };

    this.listeners.Add(input, 'input', () => {
      this.pendingCcInputValue = input.value;
      this.autocompleteState.CC.IsDismissed = false;
      this.autocompleteState.CC.ActiveIndex = 0;
      this.autocompleteState.CC.HasExplicitSelection = false;
      this.autocompleteState.CC.SelectedAddressKey = null;
      this.renderReplySuggestions(doc, 'CC', input, ccSuggestionsHost);
      this.triggerReplyRecipientSearch(doc, 'CC');
    });
    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      const handled = HandleRecipientAutocompleteKeyDown(
        keyEvt,
        this.autocompleteState.CC,
        ccSuggestionsHost,
        input,
        'mj-inbox-composer-listbox-cc',
        {
          OnSelect: (candidate) => this.selectReplyAutocompleteCandidate('CC', candidate),
          OnDismiss: () => {
            this.autocompleteListeners.CC.Clear();
            ClearEl(ccSuggestionsHost);
          },
        },
      );
      if (handled) return;
      if (keyEvt.key === 'Enter' || keyEvt.key === ',' || keyEvt.key === ';') {
        if (input.value.trim()) {
          keyEvt.preventDefault();
          commitCcInput(true);
        }
      } else if (keyEvt.key === 'Backspace' && !input.value && this.draft && this.draft.CC.length > 0) {
        this.markActiveRecipientsEdited();
        this.draft = {
          ...this.draft,
          CC: this.draft.CC.slice(0, -1),
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
          ServerRequiresExternalConfirmation: false,
        };
        this.saveActiveDraft();
        this.Render();
        this.container
          ?.querySelector<HTMLInputElement>('[data-testid="inbox-composer-cc-input"]')
          ?.focus();
        if (this.draft.To.length + this.draft.CC.length + this.draft.BCC.length > 0) {
          void this.refreshAudiencePreview();
        }
      }
    });
    this.listeners.Add(input, 'blur', (evt) => {
      const focusEvt = evt as FocusEvent;
      if (focusEvt.relatedTarget instanceof Node && ccSuggestionsHost.contains(focusEvt.relatedTarget)) {
        return;
      }
      this.autocompleteState.CC.IsDismissed = true;
      ResetRecipientAutocompleteState(
        this.autocompleteState.CC,
        input,
        'mj-inbox-composer-listbox-cc',
        true,
      );
      this.autocompleteListeners.CC.Clear();
      ClearEl(ccSuggestionsHost);
    });
    this.listeners.Add(input, 'change', () => commitCcInput(false));
    ccWrap.append(input, ccSuggestionsHost);
    chipsWrap.appendChild(ccWrap);
    bar.appendChild(chipsWrap);
    return bar;
  }

  private triggerReplyRecipientSearch(
    doc: Document,
    role: 'To' | 'CC',
    onSelectOverride?: (candidate: InboxRecipientCandidate) => void,
  ): void {
    if (!this.options.OnSearchRecipients || !this.draft) return;
    const rawQuery = role === 'To' ? this.pendingToInputValue : this.pendingCcInputValue;
    const trimmed = rawQuery.trim();
    const seq = ++this.recipientSearchSeq[role];
    const originRenderGen = this.renderGen;
    const originThreadId = this.lastThreadId;
    const accountId = this.draft.AccountID || null;
    if (trimmed.length < 2) {
      this.remoteSuggestions[role] = [];
      return;
    }
    void this.options
      .OnSearchRecipients(trimmed, accountId)
      .then((results) => {
        if (this.isDestroyed || seq !== this.recipientSearchSeq[role]) return;
        if (originRenderGen !== this.renderGen) return;
        if (!this.draft || !InboxIdsEqual(this.lastThreadId, originThreadId)) return;
        if (accountId && !InboxIdsEqual(this.draft.AccountID, accountId)) return;
        const currentQuery = (role === 'To' ? this.pendingToInputValue : this.pendingCcInputValue).trim();
        if (currentQuery !== trimmed) return;
        const liveInput = this.activeRecipientInputs[role];
        const liveHost = this.activeSuggestionHosts[role];
        if (!liveInput || !liveHost || !liveHost.isConnected) return;
        this.remoteSuggestions[role] = results;
        this.renderReplySuggestions(doc, role, liveInput, liveHost, onSelectOverride);
      })
      .catch(() => {
        // Non-fatal autocomplete error falls back to local candidates.
      });
  }

  private renderReplySuggestions(
    doc: Document,
    role: 'To' | 'CC',
    input: HTMLInputElement,
    suggestionsHost: HTMLElement,
    onSelectOverride?: (candidate: InboxRecipientCandidate) => void,
  ): void {
    if (!this.draft) return;
    const query = (role === 'To' ? this.pendingToInputValue : this.pendingCcInputValue).trim();
    if (!query) {
      this.autocompleteState[role].VisibleMatches = [];
      this.autocompleteState[role].ActiveIndex = -1;
      this.autocompleteListeners[role].Clear();
      ClearEl(suggestionsHost);
      return;
    }
    const exclude =
      this.draft.Mode === 'forward' && role === 'To'
        ? input.value
            .split(/[;,]/)
            .slice(0, -1)
            .map((seg) => seg.trim())
            .filter(Boolean)
            .concat([...this.draft.CC, ...this.draft.BCC].map((r) => r.Address))
        : [...this.draft.To, ...this.draft.CC, ...this.draft.BCC].map((r) => r.Address);
    const matches = RankAndMergeRecipientCandidates(
      this.options.RecipientCandidates ?? [],
      this.remoteSuggestions[role],
      query,
      exclude,
    );
    const roleLower = role.toLowerCase();
    RenderRecipientAutocompleteList({
      Document: doc,
      Host: suggestionsHost,
      InputEl: input,
      Listeners: this.autocompleteListeners[role],
      State: this.autocompleteState[role],
      Matches: matches,
      ListboxId: `mj-inbox-composer-listbox-${roleLower}`,
      ListTestId: `inbox-composer-suggestions-${roleLower}`,
      BuildItemTestId: (candidate) => `inbox-composer-suggest-${roleLower}-${candidate.ID}`,
      OnSelect: onSelectOverride ?? ((candidate) => this.selectReplyAutocompleteCandidate(role, candidate)),
    });
  }

  private selectReplyAutocompleteCandidate(role: 'To' | 'CC', candidate: InboxRecipientCandidate): void {
    if (!this.draft || this.isActiveThreadSending()) return;
    const addrLower = candidate.Address.trim().toLowerCase();
    const existing = role === 'To' ? this.draft.To : this.draft.CC;
    const alreadyPresent = existing.some((r) => r.Address.trim().toLowerCase() === addrLower);
    if (role === 'To') {
      this.pendingToInputValue = '';
    } else {
      this.pendingCcInputValue = '';
    }
    this.remoteSuggestions[role] = [];
    this.autocompleteState[role] = CreateRecipientAutocompleteState();
    this.recipientSearchSeq[role]++;
    if (!alreadyPresent) {
      this.markActiveRecipientsEdited();
      const nextParticipant: InboxParticipantModel = {
        Name: candidate.Name,
        Address: candidate.Address,
        Role: role,
        IsExternal: candidate.IsExternal,
      };
      this.draft = {
        ...this.draft,
        [role]: [...existing, nextParticipant],
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
        ServerRequiresExternalConfirmation: false,
      };
      this.saveActiveDraft();
    }
    this.Render();
    const focusTestId = role === 'To' ? 'inbox-composer-to-input' : 'inbox-composer-cc-input';
    this.container?.querySelector<HTMLInputElement>(`[data-testid="${focusTestId}"]`)?.focus();
    void this.refreshAudiencePreview();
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
        externalCount === 1
          ? 'External recipient'
          : externalCount > 1
            ? `${externalCount} external recipients`
            : 'External audience',
      ),
    );

    const ackLabel = CreateEl(doc, 'label', 'mj-inbox-guardrail-ack');
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = draft.ExternalAcknowledged;
    checkbox.disabled = this.isActiveThreadSending();
    checkbox.dataset['testid'] = 'inbox-external-ack-checkbox';
    this.listeners.Add(checkbox, 'change', () => {
      if (!this.draft || this.isActiveThreadSending()) return;
      this.draft = { ...this.draft, ExternalAcknowledged: checkbox.checked };
      this.saveActiveDraft();
      this.updateSendButtonState();
    });
    ackLabel.append(checkbox, doc.createTextNode('Confirm external send'));
    banner.appendChild(ackLabel);
    return banner;
  }

  private validateDraft(draft: InboxComposerDraftState): ReturnType<typeof ValidateComposerDraft> {
    const thread = this.options.Thread;
    const caps = thread ? ResolveThreadCapabilities(thread, this.options.ChannelTypes) : null;
    const matchedChannel =
      thread && !thread.Capabilities && this.options.ChannelTypes && thread.ChannelTypeID
        ? this.options.ChannelTypes.find((c) => InboxIdsEqual(c.ID, thread.ChannelTypeID))
        : undefined;
    const explicitOutboundFlag =
      thread?.Capabilities?.SupportsOutboundAttachments ??
      matchedChannel?.Capabilities?.SupportsOutboundAttachments;
    return ValidateComposerDraft(draft, this.options.Governance, {
      RequireExternalConfirmation: this.options.RequireExternalConfirmation,
      CanRefreshAudiencePreview: Boolean(this.options.OnPreviewAudience),
      Capabilities: caps
        ? {
            ...caps,
            SupportsOutboundAttachments:
              explicitOutboundFlag !== undefined ? explicitOutboundFlag : true,
          }
        : null,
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
    caps: ResolvedInboxChannelCapabilities,
    card: HTMLElement,
  ): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-composer-footer');
    const leftGroup = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const sending = this.isActiveThreadSending();
    const readingAtts = this.isActiveThreadReadingAttachments();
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
    sendBtn.disabled = sending || readingAtts || !validation.CanSend;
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

    if (caps.SupportsOutboundAttachments) {
      const attachCtrl = BuildAttachFileControl(doc, this.listeners, {
        ButtonTestId: 'inbox-composer-attach-btn',
        InputTestId: 'inbox-composer-attachment-input',
        Disabled: sending,
        Label: 'Attach',
        Tooltip: `Attach files (max ${FormatAttachmentFileSize(caps.MaxAttachmentSizeBytes)} each, up to ${caps.MaxAttachmentCount} · drag & drop supported)`,
        OnFilesSelected: (files) => {
          void this.addSelectedFiles(files);
        },
      });
      leftGroup.appendChild(attachCtrl.Wrapper);
    }

    if (caps.SupportsRichFormatting) {
      const formatBtn = BuildInboxFormatToggleButton(doc, this.listeners, {
        TestId: 'inbox-composer-format-toggle',
        IsOpen: this.emailToolbarOpen,
        ToolbarId: this.editorHandle?.ToolbarId,
        Disabled: sending,
        OnToggle: (nextOpen) => {
          this.emailToolbarOpen = nextOpen;
          card.dataset['toolbarOpen'] = String(nextOpen);
          this.editorHandle?.SetToolbarVisible(nextOpen);
          this.editorHandle?.Focus();
        },
      });
      leftGroup.appendChild(formatBtn);
    }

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
    const readingAtts = this.isActiveThreadReadingAttachments();
    const validation = this.validateDraft(this.draft);
    const sendBtn = this.container.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-composer-send-btn"]',
    );
    if (sendBtn) {
      sendBtn.disabled = sending || readingAtts || !validation.CanSend;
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
      this.setStatusNotice(validation.AIDraftDisabledReason, 'general');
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
    this.setStatusNotice('Generating editable draft for your review...', 'general');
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
      this.setStatusNotice(
        result.Success
          ? 'Draft inserted for human review — edit freely before sending.'
          : (result.ErrorMessage ?? 'Unable to generate draft reply.'),
        'general',
      );
      this.Render();
    }
    this.options.OnAfterDraftReply?.(new AfterDraftReplyEventArgs(request, result));
  }

  private setStatusNotice(message: string | null, kind: 'general' | 'audience' = 'general'): void {
    this.statusNotice = message;
    this.statusNoticeKind = message ? kind : 'general';
  }

  private async resolvePreSendAudiencePreview(
    capturedDraft: InboxComposerDraftState,
  ): Promise<{
    Draft: InboxComposerDraftState;
    Succeeded: boolean;
    AudienceChanged: boolean;
    Superseded?: boolean;
    ErrorMessage?: string;
  }> {
    if (!this.options.OnPreviewAudience) {
      return { Draft: capturedDraft, Succeeded: false, AudienceChanged: false };
    }
    const isChatReply = Boolean(capturedDraft.IsChatReply && capturedDraft.Mode !== 'forward');
    const allRecipients = isChatReply ? [] : this.normalizeRecipientsForPreview(capturedDraft);
    if (allRecipients.length === 0 && !isChatReply) {
      return { Draft: capturedDraft, Succeeded: false, AudienceChanged: false };
    }
    const targetKey = capturedDraft.ThreadID?.toLowerCase() ?? '';
    // R4-M6 + R5-M7: Capture our own preview sequence so stale pre-send previews that resolve
    // after thread switching or a newer refusal refresh NEVER clobber the newer state!
    const seq = targetKey ? this.nextPreviewSeq(targetKey) : 0;
    if (targetKey) {
      this.isPreviewingAudience = false;
    }
    const messageKind =
      capturedDraft.Mode === 'replyAll'
        ? 'Reply All'
        : capturedDraft.Mode === 'forward'
          ? 'Forward'
          : 'Reply';
    const sourceDraftId = this.resolveSourceDraftIdForDraft(capturedDraft);
    const beforeRecipients = [...capturedDraft.To, ...capturedDraft.CC, ...capturedDraft.BCC];
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: capturedDraft.AccountID,
        ThreadID: capturedDraft.ThreadID,
        ...(sourceDraftId ? { DraftMessageID: sourceDraftId } : {}),
        MessageKind: messageKind,
        Recipients: isChatReply ? [] : allRecipients,
      });
      if (this.isDestroyed || (targetKey && !this.isLatestPreviewSeq(targetKey, seq))) {
        return { Draft: capturedDraft, Succeeded: false, AudienceChanged: false, Superseded: true };
      }
      const usableHash =
        res.AudienceHash && res.AudienceHash.trim().length > 0 ? res.AudienceHash.trim() : null;
      const applied = this.applyPreviewResultToDraft(capturedDraft, res, false);
      if (!res.Success || !applied.Valid || (isChatReply && !usableHash)) {
        return {
          Draft: {
            ...capturedDraft,
            ServerAudienceHash: null,
          },
          Succeeded: false,
          AudienceChanged: false,
          ErrorMessage: res.ErrorMessage || 'Unable to verify recipients before sending.',
        };
      }
      const nextDraft = applied.Draft;
      const afterRecipients = [...nextDraft.To, ...nextDraft.CC, ...nextDraft.BCC];
      const audienceChanged =
        isChatReply && !areRecipientListsEqual(beforeRecipients, afterRecipients);
      if (audienceChanged) {
        nextDraft.ExternalAcknowledged = false;
      }
      return {
        Draft: nextDraft,
        Succeeded: true,
        AudienceChanged: audienceChanged,
      };
    } catch (err) {
      if (this.isDestroyed || (targetKey && !this.isLatestPreviewSeq(targetKey, seq))) {
        return { Draft: capturedDraft, Succeeded: false, AudienceChanged: false, Superseded: true };
      }
      return {
        Draft: capturedDraft,
        Succeeded: false,
        AudienceChanged: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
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
        this.draft.AccountAddress ?? this.options.AccountAddress,
      );
      this.pendingToInputValue = '';
      if (parsed.length > 0) {
        const existingKeys = new Set(this.draft.To.map((r) => r.Address.trim().toLowerCase()));
        const added = parsed.filter((r) => !existingKeys.has(r.Address.trim().toLowerCase()));
        if (added.length > 0) {
          this.markActiveRecipientsEdited();
          this.draft = {
            ...this.draft,
            To: [...this.draft.To, ...added],
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
            ServerRequiresExternalConfirmation: false,
          };
          this.saveActiveDraft();
        }
      }
    }
    if (this.draft.Mode === 'forward' && this.pendingForwardRawValue !== null) {
      const parsedForward = ParseRecipientInput(
        this.pendingForwardRawValue,
        'To',
        this.options.Governance.EffectivePolicy.InternalDomains,
        this.draft.AccountAddress ?? this.options.AccountAddress,
      );
      this.pendingForwardRawValue = null;
      this.pendingToInputValue = '';
      this.markActiveRecipientsEdited();
      this.draft = {
        ...this.draft,
        To: parsedForward,
        ExternalAcknowledged: false,
        ServerAudienceHash: null,
        ServerRequiresExternalConfirmation: false,
      };
      this.saveActiveDraft();
    }
    if (this.pendingCcInputValue.trim() && this.draft.Mode !== 'forward') {
      const parsedCc = ParseRecipientInput(
        this.pendingCcInputValue,
        'CC',
        this.options.Governance.EffectivePolicy.InternalDomains,
        this.draft.AccountAddress ?? this.options.AccountAddress,
      );
      this.pendingCcInputValue = '';
      if (parsedCc.length > 0) {
        const existingCcKeys = new Set(this.draft.CC.map((r) => r.Address.trim().toLowerCase()));
        const addedCc = parsedCc.filter((r) => !existingCcKeys.has(r.Address.trim().toLowerCase()));
        if (addedCc.length > 0) {
          this.markActiveRecipientsEdited();
          this.draft = {
            ...this.draft,
            CC: [...this.draft.CC, ...addedCc],
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
            ServerRequiresExternalConfirmation: false,
          };
          this.saveActiveDraft();
        }
      }
    }
    const targetKey = targetThreadId.toLowerCase();
    if (this.sendingThreadKeys.has(targetKey) || (this.pendingAttachmentReadsByThread.get(targetKey) ?? 0) > 0) return;
    const capturedSourceKey = this.draftSourceKeyByThread.get(targetKey) ?? null;

    const capturedThreadSourceKey =
      this.options.Thread && InboxIdsEqual(this.options.Thread.ID, targetThreadId)
        ? computeThreadReplySourceKey(
            this.options.Thread,
            this.options.CurrentUserAddress,
            this.options.AccountAddress,
            this.options.ChannelTypes,
          )
        : null;

    let capturedDraft: InboxComposerDraftState = {
      ...this.draft,
      To: [...this.draft.To],
      CC: [...this.draft.CC],
      BCC: [...this.draft.BCC],
      Attachments: [...this.draft.Attachments],
    };

    const capturedThreadCaps = ResolveThreadCapabilities(
      this.options.Thread,
      this.options.ChannelTypes,
    );
    const isChat = IsChatConversationModel(capturedThreadCaps);
    const capturedSupportsRichFormatting = capturedThreadCaps.SupportsRichFormatting;
    const shouldRestoreFocusAfterSend = Boolean(this.editorHandle?.HasFocus()) || isChat;

    let validation = this.validateDraft(capturedDraft);
    if (!validation.CanSend) {
      if (shouldRestoreFocusAfterSend) {
        this.restoreFocusAfterSendThreadId = targetThreadId;
      }
      this.setStatusNotice(validation.BlockingReason, 'general');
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
        this.setStatusNotice(
          `Cannot send attachment ${names} because its file content is stored on the server draft. Remove and re-attach it before sending.`,
          'general',
        );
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
      this.setStatusNotice(null);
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

    // Obtain a server HMAC AudienceHash before external or chat-channel sends when none is cached yet.
    const isChatReply = Boolean(capturedDraft.IsChatReply && capturedDraft.Mode !== 'forward');
    const mergeAudienceIntoCurrentDraft = (audienceSource: InboxComposerDraftState): InboxComposerDraftState => {
      // R4-M7: Merge ONLY verified audience fields onto the live draft so concurrent AI drafting
      // completions (`BodyPlainText`, `IsDraftingAI`) are never clobbered by stale `capturedDraft`.
      const latestDraft =
        (this.isThreadActive(targetThreadId)
          ? this.draft
          : this.draftsByThread.get(targetKey)) ?? capturedDraft;
      return {
        ...latestDraft,
        To: audienceSource.To.map((r) => ({ ...r })),
        CC: audienceSource.CC.map((r) => ({ ...r })),
        BCC: audienceSource.BCC.map((r) => ({ ...r })),
        ServerAudienceHash: audienceSource.ServerAudienceHash,
        ExternalAcknowledged: audienceSource.ExternalAcknowledged,
        ServerRequiresExternalConfirmation: Boolean(
          audienceSource.ServerRequiresExternalConfirmation,
        ),
        ServerRequiresAudienceVerification: Boolean(
          audienceSource.ServerRequiresAudienceVerification,
        ),
      };
    };

    if (
      (validation.HasExternalRecipients || isChatReply) &&
      !validation.EffectiveAudienceHash &&
      this.options.OnPreviewAudience
    ) {
      const preSendOutcome = await this.resolvePreSendAudiencePreview(capturedDraft);
      if (this.isDestroyed || preSendOutcome.Superseded) {
        this.sendingThreadKeys.delete(targetKey);
        if (!this.isDestroyed && this.isThreadActive(targetThreadId)) {
          this.Render();
        }
        return;
      }
      capturedDraft = preSendOutcome.Draft;
      // R3-H5: Connected implicit-audience chats MUST NOT dispatch if live audience verification
      // failed/omitted a hash OR discovered different participants than the user reviewed.
      const restorePreSendDraft = (): void => {
        const liveNow = this.isThreadActive(targetThreadId)
          ? this.draft
          : (this.draftsByThread.get(targetKey) ?? null);
        // If an AI draft completed while pre-send preview was pending, keep the AI draft intact
        // rather than merging the superseded pre-send body ahead of it (R4-M7).
        const aiDraftArrived =
          Boolean(capturedDraft.IsDraftingAI) &&
          Boolean(liveNow && !liveNow.IsDraftingAI && liveNow.BodyPlainText.trim());
        if (!aiDraftArrived) {
          this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
        }
      };
      if (isChatReply && !preSendOutcome.Succeeded) {
        this.sendingThreadKeys.delete(targetKey);
        restorePreSendDraft();
        const mergedDraft = mergeAudienceIntoCurrentDraft(capturedDraft);
        this.draftsByThread.set(targetKey, mergedDraft);
        if (this.isThreadActive(targetThreadId)) {
          this.draft = mergedDraft;
          this.setStatusNotice(
            preSendOutcome.ErrorMessage
              ? `Unable to verify recipients: ${preSendOutcome.ErrorMessage}`
              : 'Unable to verify recipients before sending. Please try again.',
            'audience',
          );
          this.Render();
          this.restoreComposerFocusIfAppropriate(
            targetThreadId,
            Boolean(this.draft?.BodyPlainText.trim()),
          );
        }
        return;
      }
      validation = this.validateDraft(capturedDraft);
      if (preSendOutcome.AudienceChanged || !validation.CanSend) {
        this.sendingThreadKeys.delete(targetKey);
        restorePreSendDraft();
        const mergedDraft = mergeAudienceIntoCurrentDraft(capturedDraft);
        this.draftsByThread.set(targetKey, mergedDraft);
        if (this.isThreadActive(targetThreadId)) {
          this.draft = mergedDraft;
          this.setStatusNotice(
            !validation.CanSend
              ? validation.BlockingReason
              : 'Recipients updated — review the current participants and click Send again.',
            'audience',
          );
          this.Render();
          this.restoreComposerFocusIfAppropriate(
            targetThreadId,
            Boolean(this.draft?.BodyPlainText.trim()),
          );
        }
        return;
      }
    }

    const effectiveCapturedDraft: InboxComposerDraftState = capturedSupportsRichFormatting
      ? capturedDraft
      : { ...capturedDraft, BodyHTML: null };
    const payload = BuildReplySubmission(effectiveCapturedDraft, validation);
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
          { ...effectiveCapturedDraft, SourceDraftMessageID: sourceDraftMessageId },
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
      capturedThreadSourceKey,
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
    capturedThreadSourceKey: string | null,
  ): void {
    const stillActive = this.isThreadActive(targetThreadId);

    if (result.Success) {
      if (stillActive) {
        this.invalidatePendingPreviews();
      }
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
      this.userEditedRecipientsByThread.delete(targetKey);
      this.pendingRefusalRefreshByThread.delete(targetKey);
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
        const currentSourceKey = computeThreadReplySourceKey(
          this.options.Thread,
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        );
        const freshBlankDraft = CreateThreadReplyDraft(
          this.options.Thread,
          'reply',
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
          this.options.ChannelTypes,
          ResolveThreadCapabilities(this.options.Thread, this.options.ChannelTypes),
        );
        this.bumpDraftGen(targetKey);
        const threadUnchangedSinceSend =
          capturedThreadSourceKey !== null && currentSourceKey === capturedThreadSourceKey;
        const shouldCarryChatAudience =
          threadUnchangedSinceSend &&
          Boolean(capturedDraft.IsChatReply && capturedDraft.Mode !== 'forward') &&
          capturedDraft.To.length > 0;
        // R6-13: Only carry a post-send AudienceHash alongside capturedDraft.To when the server
        // returned no different hash (so hash and displayed roster can never diverge!).
        const carriedHash =
          capturedDraft.ServerAudienceHash &&
          (!result.AudienceHash || result.AudienceHash === capturedDraft.ServerAudienceHash)
            ? capturedDraft.ServerAudienceHash
            : null;
        const baseNextDraft = shouldCarryChatAudience
          ? {
              ...freshBlankDraft,
              To: capturedDraft.To.map((r) => ({ ...r })),
              ServerAudienceHash: carriedHash,
              ServerRequiresExternalConfirmation: Boolean(
                capturedDraft.ServerRequiresExternalConfirmation,
              ),
              ExternalAcknowledged: false,
            }
          : freshBlankDraft;
        this.draft = hasFollowUp
          ? {
              ...baseNextDraft,
              BodyPlainText: followUpPlain,
              BodyHTML: followUpHtml,
              Attachments: followUpAttachments,
            }
          : baseNextDraft;
        this.draftSourceKeyByThread.set(targetKey, currentSourceKey);
        this.saveActiveDraft();
        this.setStatusNotice(
          result.OutboxState === 'Pending Approval'
            ? 'Queued for human approval (pending review).'
            : result.OutboxState === 'Sent'
              ? 'Reply sent.'
              : 'Queued in Server Undo Outbox.',
          'general',
        );
        if (hasFollowUp && this.editorHandle?.HasFocus()) {
          // User is actively typing a follow-up in the live chat editor — update controls & checkbox
          // in place without destroying the editor DOM or disrupting their caret.
          this.updateSendButtonState();
          this.restoreFocusAfterSendThreadId = null;
        } else {
          this.Render();
          this.restoreComposerFocusIfAppropriate(targetThreadId, hasFollowUp);
        }
      } else if (
        !stillActive &&
        (hasFollowUp ||
          (Boolean(capturedDraft.IsChatReply && capturedDraft.Mode !== 'forward') &&
            capturedDraft.To.length > 0 &&
            capturedThreadSourceKey !== null))
      ) {
        // Preserve follow-up draft typed before switching threads AND refreshed chat participants/hash.
        const carriedBgHash =
          capturedDraft.ServerAudienceHash &&
          (!result.AudienceHash || result.AudienceHash === capturedDraft.ServerAudienceHash)
            ? capturedDraft.ServerAudienceHash
            : null;
        this.draftsByThread.set(targetKey, {
          Mode: 'reply',
          AccountID: capturedDraft.AccountID,
          AccountAddress: capturedDraft.AccountAddress ?? this.options.AccountAddress ?? null,
          ThreadID: targetThreadId,
          To: capturedDraft.To.map((r) => ({ ...r })),
          CC: [],
          BCC: [],
          Subject: capturedDraft.Subject,
          BodyPlainText: followUpPlain,
          BodyHTML: followUpHtml,
          Attachments: followUpAttachments,
          ExternalAcknowledged: false,
          IsDraftingAI: false,
          ServerAudienceHash: carriedBgHash,
          IsChatReply: Boolean(capturedDraft.IsChatReply),
          ServerRequiresExternalConfirmation: Boolean(
            capturedDraft.ServerRequiresExternalConfirmation,
          ),
        });
        if (capturedThreadSourceKey !== null) {
          this.draftSourceKeyByThread.set(targetKey, capturedThreadSourceKey);
        }
      }
      return;
    }

    if (IsExternalSendConfirmationError(result)) {
      this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
      const baseDraft = stillActive
        ? (this.draft ?? capturedDraft)
        : (this.draftsByThread.get(targetKey) ?? capturedDraft);
      const errMsg = result.ErrorMessage ?? 'Please confirm the verified audience';
      const serverDemandsExternalAck = /externalacknowledged/i.test(errMsg);
      const hasPreviewHook = Boolean(this.options.OnPreviewAudience);
      const isChatReply = Boolean(baseDraft.IsChatReply && baseDraft.Mode !== 'forward');
      const willAsyncRefresh = stillActive && hasPreviewHook;
      const isDeferredChatRefresh = !stillActive && isChatReply && hasPreviewHook;
      // R4-H12: Never install an unverified refusal AudienceHash onto an implicit-audience chat
      // reply when participants cannot be refreshed via OnPreviewAudience.
      const canInstallRefusalHashDirectly = !willAsyncRefresh && !isDeferredChatRefresh && !isChatReply;
      const provisionalDraft: InboxComposerDraftState = {
        ...baseDraft,
        ServerAudienceHash: canInstallRefusalHashDirectly ? (result.AudienceHash ?? null) : null,
        ExternalAcknowledged: false,
        ServerRequiresExternalConfirmation:
          serverDemandsExternalAck || Boolean(baseDraft.ServerRequiresExternalConfirmation),
        // R5-H9: Block hashless chat retries after an audience refusal until a fresh verified
        // server preview supplies both refreshed participants and a matching AudienceHash!
        ServerRequiresAudienceVerification:
          isChatReply ? true : Boolean(baseDraft.ServerRequiresAudienceVerification),
      };
      const provisionalValidation = this.validateDraft(provisionalDraft);
      this.draftsByThread.set(targetKey, provisionalDraft);
      if (stillActive) {
        this.draft = provisionalDraft;
        if (willAsyncRefresh) {
          // Record pending refusal refresh BEFORE invoking async preview so navigating away
          // mid-refresh triggers recovery upon return (R3-M4).
          this.pendingRefusalRefreshByThread.set(targetKey, {
            ErrorMessage: errMsg,
            ServerDemandsExternalAck: serverDemandsExternalAck,
          });
          this.isPreviewingAudience = true;
          this.setStatusNotice(`${errMsg} — refreshing recipients...`, 'audience');
          this.Render();
          this.restoreComposerFocusIfAppropriate(targetThreadId, true);
          void this.refreshAudienceAfterSendRefusal(
            targetThreadId,
            targetKey,
            provisionalDraft,
            errMsg,
            serverDemandsExternalAck,
          );
        } else {
          this.pendingRefusalRefreshByThread.delete(targetKey);
          this.setStatusNotice(
            isChatReply
              ? `${errMsg} — unable to refresh updated chat participants.`
              : provisionalValidation.RequiresExternalAck
                ? `${errMsg} — check Confirm external send and click Send again.`
                : `${errMsg} — review recipients and click Send again.`,
            'audience',
          );
          this.Render();
          this.restoreComposerFocusIfAppropriate(targetThreadId, true);
        }
      } else if (isDeferredChatRefresh) {
        this.pendingRefusalRefreshByThread.set(targetKey, {
          ErrorMessage: errMsg,
          ServerDemandsExternalAck: serverDemandsExternalAck,
        });
      } else if (capturedSourceKey !== null) {
        this.draftSourceKeyByThread.set(targetKey, capturedSourceKey);
      }
      return;
    }

    this.restoreOptimisticallyClearedChatDraft(targetThreadId, targetKey, capturedDraft, isChat);
    this.reconcileRestoredChatDraftIfActive(targetThreadId, capturedSourceKey);
    if (stillActive) {
      this.setStatusNotice(result.ErrorMessage ?? 'Send failed.', 'general');
      this.Render();
      this.restoreComposerFocusIfAppropriate(
        targetThreadId,
        Boolean(this.draft?.BodyPlainText.trim()),
      );
    }
  }

  private markActiveRecipientsEdited(): void {
    const activeKey = (this.draft?.ThreadID ?? this.lastThreadId)?.toLowerCase() ?? null;
    if (activeKey) {
      this.userEditedRecipientsByThread.add(activeKey);
      this.pendingRefusalRefreshByThread.delete(activeKey);
    }
    this.invalidatePendingPreviews(true);
  }

  private invalidatePendingPreviews(clearAudienceNotice: boolean = false): void {
    const wasPreviewing = this.isPreviewingAudience;
    const activeKey = (this.draft?.ThreadID ?? this.lastThreadId)?.toLowerCase() ?? null;
    if (activeKey) {
      this.nextPreviewSeq(activeKey);
    }
    this.isPreviewingAudience = false;
    if (
      clearAudienceNotice &&
      (wasPreviewing ||
        this.statusNoticeKind === 'audience' ||
        (this.statusNotice !== null && /refreshing recipients/i.test(this.statusNotice)))
    ) {
      this.setStatusNotice(null);
    }
  }

  private async refreshAudienceAfterSendRefusal(
    targetThreadId: string,
    targetKey: string,
    baseDraft: InboxComposerDraftState,
    errorMessage: string,
    serverDemandsExternalAck: boolean,
  ): Promise<void> {
    if (!this.options.OnPreviewAudience) return;
    const seq = this.nextPreviewSeq(targetKey);
    const isChatReply = Boolean(baseDraft.IsChatReply && baseDraft.Mode !== 'forward');
    const allRecipients = isChatReply ? [] : this.normalizeRecipientsForPreview(baseDraft);
    if (allRecipients.length === 0 && !isChatReply) {
      this.isPreviewingAudience = false;
      if (this.isThreadActive(targetThreadId)) {
        this.setStatusNotice(
          `${errorMessage} — unable to refresh recipients; please verify and try again.`,
          'audience',
        );
        this.Render();
      }
      return;
    }

    const messageKind =
      baseDraft.Mode === 'replyAll'
        ? 'Reply All'
        : baseDraft.Mode === 'forward'
          ? 'Forward'
          : 'Reply';
    const sourceDraftId = this.resolveSourceDraftIdForDraft(baseDraft);
    this.isPreviewingAudience = true;
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: baseDraft.AccountID,
        ThreadID: targetThreadId,
        ...(sourceDraftId ? { DraftMessageID: sourceDraftId } : {}),
        MessageKind: messageKind,
        Recipients: isChatReply ? [] : allRecipients,
      });
      if (this.isDestroyed || !this.isLatestPreviewSeq(targetKey, seq)) return;

      const stillActive = this.isThreadActive(targetThreadId);
      const currentDraft = stillActive
        ? (this.draft ?? baseDraft)
        : (this.draftsByThread.get(targetKey) ?? baseDraft);
      if (!InboxIdsEqual(currentDraft.ThreadID, targetThreadId) || currentDraft.Mode !== baseDraft.Mode) {
        return;
      }

      if (!res.Success) {
        if (stillActive) {
          this.setStatusNotice(
            `${errorMessage} — unable to refresh recipients; please try again.`,
            'audience',
          );
        }
        return;
      }

      const usableHash =
        res.AudienceHash && res.AudienceHash.trim().length > 0 ? res.AudienceHash.trim() : null;
      const applied = this.applyPreviewResultToDraft(
        {
          ...currentDraft,
          ExternalAcknowledged: false,
        },
        res,
        serverDemandsExternalAck,
      );
      if (!applied.Valid) {
        if (stillActive) {
          this.setStatusNotice(
            `${errorMessage} — unable to verify updated recipients; please try again.`,
            'audience',
          );
        }
        return;
      }
      const refreshed = applied.Draft;
      refreshed.ServerAudienceHash = usableHash;
      refreshed.ServerRequiresAudienceVerification = usableHash
        ? false
        : Boolean(currentDraft.ServerRequiresAudienceVerification);
      const nextValidation = this.validateDraft(refreshed);
      this.draftsByThread.set(targetKey, refreshed);
      if (usableHash) {
        this.pendingRefusalRefreshByThread.delete(targetKey);
      }
      if (stillActive) {
        this.draft = refreshed;
        if (nextValidation.RequiresExternalAck && usableHash) {
          this.setStatusNotice(
            `${errorMessage} — check Confirm external send and click Send again.`,
            'audience',
          );
        } else if (usableHash) {
          this.setStatusNotice(
            `${errorMessage} — audience refreshed; review recipients and click Send again.`,
            'audience',
          );
        } else {
          this.setStatusNotice(
            `${errorMessage} — unable to verify updated recipients; please try again.`,
            'audience',
          );
        }
      }
    } catch {
      if (
        !this.isDestroyed &&
        this.isLatestPreviewSeq(targetKey, seq) &&
        this.isThreadActive(targetThreadId)
      ) {
        this.setStatusNotice(
          `${errorMessage} — unable to refresh recipients; please try again.`,
          'audience',
        );
      }
    } finally {
      if (!this.isDestroyed && this.isLatestPreviewSeq(targetKey, seq)) {
        this.isPreviewingAudience = false;
        if (this.isThreadActive(targetThreadId)) {
          this.Render();
        }
      }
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
