/**
 * L1 Vanilla DOM Controller #4: `MJInboxComposeModalController`.
 * Brand-new Compose modal with:
 * - Connected Account picker
 * - To / CC / BCC People & Organization type-ahead autocomplete (local + async provider search)
 * - End-to-end file attachments (file picker, list, remove, base64 encoding)
 * - Server-authoritative HMAC AudienceHash preview (never client-made hashes) + two-step re-confirm
 * - Draft preservation across background workspace refreshes
 */

import {
  IsChatConversationModel,
  ResolveAccountCapabilities,
  ResolveDefaultComposeAccount,
  type ResolvedInboxChannelCapabilities,
} from '../engines/channel-capabilities.engine.js';
import {
  BuildComposeSubmission,
  BuildSendDraftSubmission,
  CreateNewComposeDraft,
  FindUnbackedAttachments,
  IsAddressExternal,
  IsExternalSendConfirmationError,
  IsPlausibleRecipientAddress,
  NormalizeRecipientClassification,
  ParseRecipientInput,
  RankAndMergeRecipientCandidates,
  ValidateComposerDraft,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
import {
  ExtractSafeClientFileName,
  FormatAttachmentFileSize,
  ValidateClientOutboundAttachment,
} from '../engines/outbound-attachments.engine.js';
import {
  AfterSendMessageEventArgs,
  BeforeSendMessageEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAccountModel,
  InboxAttachmentModel,
  InboxAudiencePreviewRequest,
  InboxAudiencePreviewResult,
  InboxChannelTypeModel,
  InboxComposeSubmission,
  InboxEffectiveGovernanceState,
  InboxParticipantModel,
  InboxRecipientCandidate,
  InboxSendDraftSubmission,
  InboxSendResultModel,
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

type RecipientRoleKey = 'To' | 'CC' | 'BCC';

/** Configuration passed into {@link MJInboxComposeModalController}. */
export interface InboxComposeModalControllerOptions {
  IsOpen: boolean;
  Accounts: InboxAccountModel[];
  /** Channel type metadata driving account capability adaptation (zero hardcoded provider checks). */
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  /** Currently active channel filter in the workspace used to smart-default the From account. */
  ActiveChannelTypeID?: string | null;
  /** Explicit preferred default account ID when opening Compose. */
  DefaultAccountID?: string | null;
  RecipientCandidates: InboxRecipientCandidate[];
  Governance: InboxEffectiveGovernanceState;
  OnClose?: (abandonedSourceDraftMessageID?: string | null) => void;
  OnBeforeSendMessage?: (args: BeforeSendMessageEventArgs) => void;
  OnAfterSendMessage?: (args: AfterSendMessageEventArgs) => void;
  OnSendMessage?: (payload: InboxComposeSubmission) => Promise<InboxSendResultModel>;
  /** Re-send an existing persisted draft or cancelled message in place (`Inbox.SendDraft`), preserving stored attachments. */
  OnSendDraft?: (payload: InboxSendDraftSubmission) => Promise<InboxSendResultModel>;
  OnPreviewAudience?: (request: InboxAudiencePreviewRequest) => Promise<InboxAudiencePreviewResult>;
  OnSearchRecipients?: (
    query: string,
    accountID?: string | null,
  ) => Promise<InboxRecipientCandidate[]>;
  /** Internal workspace hook invoked synchronously when a Compose message is queued so Undo can restore it. */
  OnComposeQueuedDraft?: (draft: InboxComposerDraftState, result: InboxSendResultModel) => void;
  /** Internal workspace hook invoked when a restored cancelled Compose draft is superseded by a new message. */
  OnSupersededDraftSent?: (sourceDraftMessageID: string) => void;
  /** Internal workspace hook invoked when an existing Compose draft was re-queued in place via `OnSendDraft`. */
  OnDraftResentInPlace?: (draftMessageID: string, result: InboxSendResultModel) => void;
  /** User preference: whether external sends require explicit confirmation checkbox (default false). */
  RequireExternalConfirmation?: boolean;
  /** User preference: configured Undo Send delay in seconds (`0` = send immediately, default `0`). */
  UndoSendDelaySeconds?: number;
}

/** Standalone L1 Vanilla DOM New Message Compose Modal controller. */
export class MJInboxComposeModalController {
  private container: HTMLElement | null = null;
  private options: InboxComposeModalControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly guardrailListeners = new InboxDomListenerBag();
  private readonly recipientChipListeners: Record<RecipientRoleKey, InboxDomListenerBag> = {
    To: new InboxDomListenerBag(),
    CC: new InboxDomListenerBag(),
    BCC: new InboxDomListenerBag(),
  };
  private readonly recipientSuggestionListeners: Record<RecipientRoleKey, InboxDomListenerBag> = {
    To: new InboxDomListenerBag(),
    CC: new InboxDomListenerBag(),
    BCC: new InboxDomListenerBag(),
  };
  private guardrailHostEl: HTMLElement | null = null;
  private audienceHashEl: HTMLElement | null = null;
  private errorHostEl: HTMLElement | null = null;
  private recipientChipHosts: Record<RecipientRoleKey, HTMLElement | null> = {
    To: null,
    CC: null,
    BCC: null,
  };
  private recipientInputs: Record<RecipientRoleKey, HTMLInputElement | null> = {
    To: null,
    CC: null,
    BCC: null,
  };
  private recipientSuggestionHosts: Record<RecipientRoleKey, HTMLElement | null> = {
    To: null,
    CC: null,
    BCC: null,
  };
  private draft: InboxComposerDraftState;
  private queries: Record<RecipientRoleKey, string> = { To: '', CC: '', BCC: '' };
  private remoteSuggestions: Record<RecipientRoleKey, InboxRecipientCandidate[]> = {
    To: [],
    CC: [],
    BCC: [],
  };
  private autocompleteState: Record<RecipientRoleKey, RecipientAutocompleteState> = {
    To: CreateRecipientAutocompleteState(),
    CC: CreateRecipientAutocompleteState(),
    BCC: CreateRecipientAutocompleteState(),
  };
  private searchSeq: Record<RecipientRoleKey, number> = { To: 0, CC: 0, BCC: 0 };
  private renderGen = 0;
  private previewSeq = 0;
  private sendSessionSeq = 0;
  private sendingSessionSeq: number | null = null;
  private readonly pendingAttachmentReadsBySession = new Map<number, number>();
  private isPreviewingAudience = false;
  private editorHandle: InboxRichEditorHandle | null = null;
  private showFormattingToolbar = false;
  private errorMessage: string | null = null;
  private attachmentErrorMessage: string | null = null;
  private sourceDraftMessageId: string | null = null;
  private sourceDraftAccountId: string | null = null;
  private isDestroyed = false;

  private get isSending(): boolean {
    return this.sendingSessionSeq !== null && this.sendingSessionSeq === this.sendSessionSeq;
  }

  private get hasPendingAttachmentReads(): boolean {
    return (this.pendingAttachmentReadsBySession.get(this.sendSessionSeq) ?? 0) > 0;
  }

  private getSendCapableAccounts(): InboxAccountModel[] {
    const active = this.options.Accounts.filter((a) => a.IsActive);
    const base = active.length > 0 ? active : this.options.Accounts;
    return base.filter(
      (a) => ResolveAccountCapabilities(a, this.options.ChannelTypes).SupportsNewConversation,
    );
  }

  private getSelectedAccount(): InboxAccountModel | null {
    const candidates = this.getSendCapableAccounts();
    if (this.draft?.AccountID) {
      const match = candidates.find((a) => InboxIdsEqual(a.ID, this.draft.AccountID));
      if (match) return match;
      const anyMatch = this.options.Accounts.find((a) => InboxIdsEqual(a.ID, this.draft.AccountID));
      if (anyMatch) return anyMatch;
    }
    return candidates[0] ?? null;
  }

  private getActiveRecipientRoles(caps?: ResolvedInboxChannelCapabilities): ReadonlyArray<RecipientRoleKey> {
    const effectiveCaps = caps ?? this.getSelectedAccountCapabilities();
    return IsChatConversationModel(effectiveCaps) ? ['To'] : ['To', 'CC', 'BCC'];
  }

  private getSelectedAccountCapabilities(): ResolvedInboxChannelCapabilities {
    return ResolveAccountCapabilities(this.getSelectedAccount(), this.options.ChannelTypes);
  }

  constructor(options: InboxComposeModalControllerOptions) {
    this.options = {
      ...options,
      Accounts: [...options.Accounts],
      RecipientCandidates: [...options.RecipientCandidates],
    };
    const defaultAcct =
      ResolveDefaultComposeAccount(options.Accounts, options.ChannelTypes, {
        PreferredAccountID: options.DefaultAccountID,
        ActiveChannelTypeID: options.ActiveChannelTypeID,
      }) ?? options.Accounts[0] ?? null;
    this.draft = CreateNewComposeDraft(
      defaultAcct?.ID ?? '',
      defaultAcct?.AddressOrHandle ?? null,
    );
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposeModalControllerOptions>): void {
    const wasOpen = this.options.IsOpen;
    const prevCaps = wasOpen ? this.getSelectedAccountCapabilities() : null;
    this.options = {
      ...this.options,
      ...next,
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
      RecipientCandidates: next.RecipientCandidates
        ? [...next.RecipientCandidates]
        : this.options.RecipientCandidates,
    };

    // Only reset draft when opening fresh from closed state — NEVER clobber an open Compose draft!
    if (!wasOpen && this.options.IsOpen) {
      this.resetDraft();
    } else if (wasOpen && !this.options.IsOpen) {
      this.previewSeq++;
      this.sendSessionSeq++;
      this.sendingSessionSeq = null;
      this.isPreviewingAudience = false;
    } else if (!this.draft.AccountID && this.options.Accounts[0]) {
      this.draft = {
        ...this.draft,
        AccountID: this.options.Accounts[0].ID,
        AccountAddress: this.options.Accounts[0].AddressOrHandle ?? null,
      };
    }

    const nextCaps = this.options.IsOpen ? this.getSelectedAccountCapabilities() : null;
    const capabilitiesChanged = Boolean(
      prevCaps &&
        nextCaps &&
        (prevCaps.SupportsRichFormatting !== nextCaps.SupportsRichFormatting ||
          prevCaps.SupportsOutboundAttachments !== nextCaps.SupportsOutboundAttachments ||
          prevCaps.SupportsSubjectEditing !== nextCaps.SupportsSubjectEditing ||
          prevCaps.ConversationModel !== nextCaps.ConversationModel),
    );
    if (capabilitiesChanged && nextCaps && !nextCaps.SupportsRichFormatting) {
      this.showFormattingToolbar = false;
      this.draft = { ...this.draft, BodyHTML: null };
    }

    // Skip clobbering active text inputs if the modal is already open and caller only updated background data.
    if (wasOpen && this.options.IsOpen && next.IsOpen === undefined && !capabilitiesChanged) {
      if (this.container) {
        this.renderGuardrailInPlace(this.container.ownerDocument);
      }
      this.updateSubmitButton();
      return;
    }

    this.Render();
  }

  public Open(prefill?: { To?: InboxParticipantModel[] }): boolean {
    const wasOpen = this.options.IsOpen;
    this.Update({ IsOpen: true });
    if (prefill?.To && prefill.To.length > 0) {
      if (wasOpen && this.hasUserAuthoredDraftContent()) {
        return false;
      }
      const internalDomains = this.options.Governance.EffectivePolicy.InternalDomains ?? [];
      const accountAddr = this.draft.AccountAddress ?? null;
      const seeded: InboxParticipantModel[] = prefill.To.filter((p) => Boolean(p.Address?.trim())).map((p) => ({
        Name: p.Name?.trim() || p.Address.trim(),
        Address: p.Address.trim(),
        Role: 'To',
        IsExternal: IsAddressExternal(p.Address.trim(), internalDomains, accountAddr),
      }));
      if (seeded.length > 0) {
        this.draft = {
          ...this.draft,
          To: seeded,
          ServerAudienceHash: null,
          ExternalAcknowledged: false,
        };
        this.Render();
        void this.refreshAudiencePreview();
      }
    }
    return true;
  }

  /** Clear any tracked source draft reference after that draft row was explicitly discarded. */
  public ClearSourceDraftReference(messageID: string): void {
    if (this.sourceDraftMessageId && InboxIdsEqual(this.sourceDraftMessageId, messageID)) {
      this.sourceDraftMessageId = null;
      this.sourceDraftAccountId = null;
      this.draft = {
        ...this.draft,
        SourceDraftMessageID: null,
        SourceDraftAccountID: null,
      };
      if (this.options.IsOpen) {
        this.Render();
      }
    }
  }

  /**
   * Reopen the Compose modal populated with a captured draft (account, To/CC/BCC, subject, body, attachments).
   * Refuses to overwrite newer content if the modal is already open with user-authored input unless `Force` is true.
   */
  public RestoreDraftAndOpen(
    draft: InboxComposerDraftState,
    options?: {
      Force?: boolean;
      SourceDraftMessageID?: string | null;
      SourceDraftAccountID?: string | null;
    },
  ): 'restored' | 'skipped-dirty' {
    if (this.isSending) {
      return 'skipped-dirty';
    }
    if (!options?.Force && this.hasUserAuthoredDraftContent()) {
      return 'skipped-dirty';
    }

    this.previewSeq++;
    this.sendSessionSeq++;
    this.sendingSessionSeq = null;
    this.isPreviewingAudience = false;
    this.searchSeq = {
      To: this.searchSeq.To + 1,
      CC: this.searchSeq.CC + 1,
      BCC: this.searchSeq.BCC + 1,
    };

    const resolvedSourceDraftId =
      options?.SourceDraftMessageID !== undefined
        ? options.SourceDraftMessageID
        : (draft.SourceDraftMessageID ?? null);
    const resolvedSourceAccountId =
      options?.SourceDraftAccountID !== undefined
        ? options.SourceDraftAccountID
        : (draft.SourceDraftAccountID ?? draft.AccountID);
    const resolvedAccountId =
      draft.AccountID && this.options.Accounts.some((a) => InboxIdsEqual(a.ID, draft.AccountID))
        ? draft.AccountID
        : draft.AccountID || this.options.Accounts[0]?.ID || '';
    const resolvedAccountAddress =
      this.findAccountAddress(resolvedAccountId) ?? draft.AccountAddress ?? null;
    const internalDomains = this.options.Governance.EffectivePolicy.InternalDomains ?? [];
    const resolvedAccount =
      this.options.Accounts.find((a) => InboxIdsEqual(a.ID, resolvedAccountId)) ?? null;
    const restoredCaps = ResolveAccountCapabilities(resolvedAccount, this.options.ChannelTypes);
    this.draft = {
      Mode: 'compose',
      AccountID: resolvedAccountId,
      AccountAddress: resolvedAccountAddress,
      ThreadID: null,
      To: NormalizeRecipientClassification(
        draft.To.map((r) => ({ ...r, Role: 'To' as const })),
        internalDomains,
        resolvedAccountAddress,
        false,
      ),
      CC: NormalizeRecipientClassification(
        draft.CC.map((r) => ({ ...r, Role: 'CC' as const })),
        internalDomains,
        resolvedAccountAddress,
        false,
      ),
      BCC: NormalizeRecipientClassification(
        draft.BCC.map((r) => ({ ...r, Role: 'BCC' as const })),
        internalDomains,
        resolvedAccountAddress,
        false,
      ),
      Subject: draft.Subject,
      BodyPlainText: draft.BodyPlainText,
      BodyHTML: restoredCaps.SupportsRichFormatting ? (draft.BodyHTML ?? null) : null,
      Attachments: draft.Attachments.map((a) => ({ ...a })),
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: draft.ServerAudienceHash ?? null,
      SourceDraftMessageID: resolvedSourceDraftId,
      SourceDraftAccountID: resolvedSourceAccountId,
    };
    this.sourceDraftMessageId = resolvedSourceDraftId;
    this.sourceDraftAccountId = resolvedSourceAccountId;
    this.queries = { To: '', CC: '', BCC: '' };
    this.remoteSuggestions = { To: [], CC: [], BCC: [] };
    this.autocompleteState = {
      To: CreateRecipientAutocompleteState(),
      CC: CreateRecipientAutocompleteState(),
      BCC: CreateRecipientAutocompleteState(),
    };
    this.attachmentErrorMessage = null;
    this.errorMessage = null;
    this.showFormattingToolbar = false;
    this.syncAttachmentValidationErrors();
    this.options.IsOpen = true;
    this.Render();
    if (
      this.draft.To.length + this.draft.CC.length + this.draft.BCC.length > 0 &&
      !this.draft.ServerAudienceHash
    ) {
      void this.refreshAudiencePreview();
    }
    return 'restored';
  }

  public Close(): void {
    const abandonedSourceId = this.sourceDraftMessageId;
    this.sourceDraftMessageId = null;
    this.sourceDraftAccountId = null;
    this.previewSeq++;
    this.sendSessionSeq++;
    this.sendingSessionSeq = null;
    this.isPreviewingAudience = false;
    this.showFormattingToolbar = false;
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.(abandonedSourceId);
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public GetDraftSnapshot(): InboxComposerDraftState {
    return { ...this.draft };
  }

  public Render(): void {
    if (!this.container) return;
    this.renderGen++;
    this.clearDynamicHosts();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = 'inbox-compose-modal';

    if (!this.options.IsOpen) {
      this.container.appendChild(backdrop);
      return;
    }

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-compose-modal-shell');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Compose new message');
    const caps = this.getSelectedAccountCapabilities();
    modal.dataset['conversationModel'] = caps.ConversationModel;
    modal.dataset['toolbarOpen'] = String(caps.SupportsRichFormatting && this.showFormattingToolbar);

    modal.append(this.buildHeader(doc), this.buildBody(doc, caps), this.buildFooter(doc, caps, modal));
    if (caps.SupportsOutboundAttachments) {
      modal.appendChild(BuildComposerDropOverlay(doc, 'Drop files to attach to message'));
      WireComposerDropZone(modal, this.listeners, {
        Enabled: true,
        IsDisabled: () => this.isSending,
        OnFilesDropped: (files) => {
          void this.addSelectedFiles(files);
        },
      });
    }
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.previewSeq++;
    this.sendSessionSeq++;
    this.sendingSessionSeq = null;
    this.clearDynamicHosts();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private clearDynamicHosts(): void {
    if (this.editorHandle) {
      this.editorHandle.Destroy();
      this.editorHandle = null;
    }
    this.listeners.Clear();
    this.guardrailListeners.Clear();
    this.recipientChipListeners.To.Clear();
    this.recipientChipListeners.CC.Clear();
    this.recipientChipListeners.BCC.Clear();
    this.recipientSuggestionListeners.To.Clear();
    this.recipientSuggestionListeners.CC.Clear();
    this.recipientSuggestionListeners.BCC.Clear();
    this.guardrailHostEl = null;
    this.audienceHashEl = null;
    this.errorHostEl = null;
    this.recipientChipHosts = { To: null, CC: null, BCC: null };
    this.recipientInputs = { To: null, CC: null, BCC: null };
    this.recipientSuggestionHosts = { To: null, CC: null, BCC: null };
  }

  private resetDraft(): void {
    this.previewSeq++;
    this.sendSessionSeq++;
    this.sendingSessionSeq = null;
    this.searchSeq = {
      To: this.searchSeq.To + 1,
      CC: this.searchSeq.CC + 1,
      BCC: this.searchSeq.BCC + 1,
    };
    const defaultAcct =
      ResolveDefaultComposeAccount(this.options.Accounts, this.options.ChannelTypes, {
        PreferredAccountID: this.options.DefaultAccountID,
        ActiveChannelTypeID: this.options.ActiveChannelTypeID,
      }) ?? this.getSendCapableAccounts()[0] ?? null;
    this.draft = CreateNewComposeDraft(
      defaultAcct?.ID ?? '',
      defaultAcct?.AddressOrHandle ?? null,
    );
    this.sourceDraftMessageId = null;
    this.sourceDraftAccountId = null;
    this.queries = { To: '', CC: '', BCC: '' };
    this.remoteSuggestions = { To: [], CC: [], BCC: [] };
    this.autocompleteState = {
      To: CreateRecipientAutocompleteState(),
      CC: CreateRecipientAutocompleteState(),
      BCC: CreateRecipientAutocompleteState(),
    };
    this.errorMessage = null;
    this.attachmentErrorMessage = null;
    this.isPreviewingAudience = false;
    this.showFormattingToolbar = false;
  }

  private hasUserAuthoredDraftContent(): boolean {
    if (!this.options.IsOpen) {
      return false;
    }
    return (
      this.draft.Subject.trim().length > 0 ||
      this.draft.BodyPlainText.trim().length > 0 ||
      this.draft.To.length > 0 ||
      this.draft.CC.length > 0 ||
      this.draft.BCC.length > 0 ||
      this.draft.Attachments.length > 0 ||
      this.queries.To.trim().length > 0 ||
      this.queries.CC.trim().length > 0 ||
      this.queries.BCC.trim().length > 0
    );
  }

  private clearSendingIfSession(sessionSeq: number): boolean {
    if (this.sendingSessionSeq !== sessionSeq) {
      return false;
    }
    this.sendingSessionSeq = null;
    return true;
  }

  private findAccountAddress(accountId: string | null | undefined): string | null {
    if (!accountId) return null;
    const found = this.options.Accounts.find((a) => InboxIdsEqual(a.ID, accountId));
    return found?.AddressOrHandle ?? null;
  }

  private getSelectedAccountAddress(): string | null {
    return this.findAccountAddress(this.draft.AccountID) ?? this.draft.AccountAddress ?? null;
  }

  private validateDraft(draft: InboxComposerDraftState): ReturnType<typeof ValidateComposerDraft> {
    return ValidateComposerDraft(draft, this.options.Governance, {
      RequireExternalConfirmation: this.options.RequireExternalConfirmation,
      Capabilities: this.getSelectedAccountCapabilities(),
    });
  }

  private getEffectiveUndoSeconds(): number {
    return Math.max(
      0,
      this.options.Governance.EffectivePolicy.UndoWindowSeconds ?? 0,
      this.options.UndoSendDelaySeconds ?? 0,
    );
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    const undoSec = this.getEffectiveUndoSeconds();
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'New Message'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        undoSec > 0
          ? `Dispatched through your connected account with ${undoSec}s Undo.`
          : 'Dispatched immediately through your connected account.',
      ),
    );
    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-compose-close');
    closeBtn.setAttribute('aria-label', 'Close compose dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(doc: Document, caps: ResolvedInboxChannelCapabilities): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');
    const isChatModel = IsChatConversationModel(caps);

    // Account / Provider selector row
    body.appendChild(this.buildAccountSelectorSection(doc, caps));

    // To / CC / BCC People & Organization smart autocomplete (metadata-driven by ConversationModel)
    body.appendChild(
      this.buildRecipientSection(
        doc,
        'To',
        isChatModel ? 'To (Participants / Channel)' : 'To',
      ),
    );
    if (!isChatModel) {
      const ccBccGrid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
      ccBccGrid.dataset['testid'] = 'inbox-compose-cc-bcc-row';
      ccBccGrid.append(
        this.buildRecipientSection(doc, 'CC', 'Cc'),
        this.buildRecipientSection(doc, 'BCC', 'Bcc'),
      );
      body.appendChild(ccBccGrid);
    }

    // Subject (shown only when provider capabilities declare SupportsSubjectEditing)
    if (caps.SupportsSubjectEditing) {
      const subjectField = CreateEl(doc, 'label', 'mj-inbox-field', 'Subject');
      const subjectInput = doc.createElement('input');
      subjectInput.type = 'text';
      subjectInput.className = 'mj-inbox-input';
      subjectInput.dataset['testid'] = 'inbox-compose-subject';
      subjectInput.placeholder = 'Subject...';
      subjectInput.value = this.draft.Subject;
      subjectInput.disabled = this.isSending;
      this.listeners.Add(subjectInput, 'input', () => {
        this.draft = { ...this.draft, Subject: subjectInput.value };
        this.updateSubmitButton();
      });
      subjectField.appendChild(subjectInput);
      body.appendChild(subjectField);
    }

    // External guardrail host (updated in place by audience preview without rebuilding inputs!)
    const guardrailHost = CreateEl(doc, 'div');
    this.guardrailHostEl = guardrailHost;
    this.renderGuardrailInPlace(doc);
    body.appendChild(guardrailHost);

    // Message body powered by @memberjunction/html-editor-core (WYSIWYG toolbar + HTML & plain-text output)
    const bodyField = CreateEl(doc, 'div', 'mj-inbox-field');
    bodyField.appendChild(CreateEl(doc, 'span', undefined, 'Message'));

    const editorBox = CreateEl(doc, 'div', 'mj-inbox-compose-editor-box');
    const supportsRichFormatting = caps.SupportsRichFormatting;
    const showToolbar = supportsRichFormatting && this.showFormattingToolbar;
    this.editorHandle = CreateInboxRichEditor({
      Document: doc,
      Host: editorBox,
      Listeners: this.listeners,
      TestId: 'inbox-compose-body',
      Placeholder: isChatModel ? 'Write a message...' : 'Write your message...',
      AriaLabel: 'Message',
      InitialPlainText: this.draft.BodyPlainText,
      InitialHtml: supportsRichFormatting ? (this.draft.BodyHTML ?? null) : null,
      MinHeight: '7.5rem',
      MaxHeight: '18rem',
      Disabled: this.isSending,
      AllowRichFormatting: supportsRichFormatting,
      InitialShowToolbar: showToolbar,
      OnBodyChange: (nextPlain, nextHtml) => {
        this.draft = {
          ...this.draft,
          BodyPlainText: nextPlain,
          BodyHTML: supportsRichFormatting ? nextHtml : null,
        };
        this.updateSubmitButton();
      },
      OnSendShortcut: () => {
        void this.handleSend();
      },
    });
    bodyField.appendChild(editorBox);
    body.appendChild(bodyField);

    // Outbound attachments (shown when SupportsOutboundAttachments === true OR staged attachments need removal)
    if (caps.SupportsOutboundAttachments || this.draft.Attachments.length > 0) {
      body.appendChild(this.buildAttachmentsSection(doc, caps));
    }

    const errorHost = CreateEl(doc, 'div');
    this.errorHostEl = errorHost;
    this.renderErrorInPlace(doc);
    body.appendChild(errorHost);

    return body;
  }

  private buildAccountSelectorSection(
    doc: Document,
    caps: ResolvedInboxChannelCapabilities,
  ): HTMLElement {
    const accountField = CreateEl(doc, 'div', 'mj-inbox-field mj-inbox-from-field');
    accountField.appendChild(CreateEl(doc, 'label', 'mj-inbox-from-label', 'From'));

    const accounts = this.getSendCapableAccounts();
    const selectedAcct = this.getSelectedAccount();
    const selectorRow = CreateEl(doc, 'div', 'mj-inbox-from-selector-row');
    selectorRow.dataset['testid'] = 'inbox-compose-from-bar';

    const iconBadge = CreateEl(doc, 'span', 'mj-inbox-from-provider-badge');
    iconBadge.setAttribute('aria-hidden', 'true');
    const matchedChannel =
      selectedAcct && this.options.ChannelTypes
        ? this.options.ChannelTypes.find((c) => InboxIdsEqual(c.ID, selectedAcct.ChannelTypeID))
        : undefined;
    const rawChannelIcon = matchedChannel?.Icon?.trim() ?? '';
    if (rawChannelIcon) {
      const faIcon = CreateEl(doc, 'i', rawChannelIcon);
      faIcon.setAttribute('aria-hidden', 'true');
      iconBadge.appendChild(faIcon);
    } else {
      const fallbackIcon = CreateEl(
        doc,
        'i',
        IsChatConversationModel(caps) ? 'fa-solid fa-comments' : 'fa-solid fa-envelope',
      );
      fallbackIcon.setAttribute('aria-hidden', 'true');
      iconBadge.appendChild(fallbackIcon);
    }

    const select = doc.createElement('select');
    select.className = 'mj-inbox-select mj-inbox-from-select';
    select.setAttribute('aria-label', 'From account');
    select.dataset['testid'] = 'inbox-compose-account-select';
    select.disabled = this.isSending || this.hasPendingAttachmentReads;
    for (const acct of accounts) {
      const opt = doc.createElement('option');
      opt.value = acct.ID;
      const channelLabel = acct.ChannelTypeName?.trim();
      const baseLabel = acct.DisplayLabel?.trim() || acct.AddressOrHandle;
      const handleSuffix =
        acct.AddressOrHandle && !baseLabel.toLowerCase().includes(acct.AddressOrHandle.toLowerCase())
          ? ` (${acct.AddressOrHandle})`
          : '';
      const providerPrefix =
        channelLabel && !baseLabel.toLowerCase().includes(channelLabel.toLowerCase())
          ? `[${channelLabel}] `
          : '';
      opt.textContent = `${providerPrefix}${baseLabel}${handleSuffix}`;
      opt.selected = InboxIdsEqual(acct.ID, this.draft.AccountID);
      select.appendChild(opt);
    }

    const modeBadge = CreateEl(
      doc,
      'span',
      'mj-inbox-from-mode-pill',
      IsChatConversationModel(caps) ? 'Chat' : 'Email',
    );
    modeBadge.dataset['testid'] = 'inbox-compose-provider-mode';
    modeBadge.dataset['model'] = caps.ConversationModel;

    this.listeners.Add(select, 'change', () => this.handleAccountSelectionChange(select));

    selectorRow.append(iconBadge, select, modeBadge);
    accountField.appendChild(selectorRow);
    return accountField;
  }

  private handleAccountSelectionChange(select: HTMLSelectElement): void {
    // R5-M10: Prevent account switching while attachment reads are in flight so
    // pending FileReader operations are never orphaned by advancing sendSessionSeq.
    if (this.hasPendingAttachmentReads) {
      select.value = this.draft.AccountID;
      return;
    }
    this.sendSessionSeq++;
    this.sendingSessionSeq = null;
    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.searchSeq = {
      To: this.searchSeq.To + 1,
      CC: this.searchSeq.CC + 1,
      BCC: this.searchSeq.BCC + 1,
    };
    this.remoteSuggestions = { To: [], CC: [], BCC: [] };
    this.autocompleteState = {
      To: CreateRecipientAutocompleteState(),
      CC: CreateRecipientAutocompleteState(),
      BCC: CreateRecipientAutocompleteState(),
    };
    const nextAccountAddress = this.findAccountAddress(select.value);
    const internalDomains = this.options.Governance.EffectivePolicy.InternalDomains;
    const reclassify = (list: InboxComposerDraftState['To']): InboxComposerDraftState['To'] =>
      list.map((r) => ({
        ...r,
        IsExternal: IsAddressExternal(r.Address, internalDomains, nextAccountAddress),
      }));
    const nextAccount = this.getSendCapableAccounts().find((a) => InboxIdsEqual(a.ID, select.value)) ?? null;
    const nextCaps = ResolveAccountCapabilities(nextAccount, this.options.ChannelTypes);
    const isNextChat = IsChatConversationModel(nextCaps);
    if (isNextChat) {
      this.queries.CC = '';
      this.queries.BCC = '';
    }
    this.draft = {
      ...this.draft,
      AccountID: select.value,
      AccountAddress: nextAccountAddress,
      To: reclassify(this.draft.To),
      CC: isNextChat ? [] : reclassify(this.draft.CC),
      BCC: isNextChat ? [] : reclassify(this.draft.BCC),
      ServerAudienceHash: null,
      ExternalAcknowledged: false,
      ServerRequiresExternalConfirmation: false,
    };
    this.attachmentErrorMessage = null;
    this.errorMessage = null;
    if (!nextCaps.SupportsRichFormatting) {
      this.showFormattingToolbar = false;
      this.draft = { ...this.draft, BodyHTML: null };
    }
    this.syncAttachmentValidationErrors();
    // Always re-render so provider icon, dynamic CC/BCC/Subject fields, and attachment controls adapt immediately!
    this.Render();
    void this.refreshAudiencePreview();
  }

  private syncAttachmentValidationErrors(): void {
    const nextCaps = this.getSelectedAccountCapabilities();
    if (this.draft.Attachments.length === 0) {
      this.attachmentErrorMessage = null;
      return;
    }
    const check = this.validateDraft(this.draft);
    const unbacked = FindUnbackedAttachments(this.draft);
    if (
      !nextCaps.SupportsOutboundAttachments ||
      this.draft.Attachments.length > nextCaps.MaxAttachmentCount ||
      this.draft.Attachments.some((a) => a.SizeBytes > nextCaps.MaxAttachmentSizeBytes)
    ) {
      this.attachmentErrorMessage = check.BlockingReason;
      this.errorMessage = null;
    } else if (unbacked.length > 0) {
      this.attachmentErrorMessage = null;
      this.errorMessage = check.BlockingReason;
    }
  }

  private renderErrorInPlace(doc: Document): void {
    const host = this.errorHostEl;
    if (!host) return;
    ClearEl(host);
    if (!this.errorMessage || this.errorMessage === this.attachmentErrorMessage) return;
    const errEl = CreateEl(doc, 'div', 'mj-inbox-preflight', this.errorMessage);
    errEl.dataset['testid'] = 'inbox-compose-error';
    host.appendChild(errEl);
  }

  private buildAttachmentsSection(
    doc: Document,
    caps: ResolvedInboxChannelCapabilities,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-field mj-inbox-compose-att-section');
    wrap.dataset['testid'] = 'inbox-compose-attachments-section';

    const headerRow = CreateEl(doc, 'div', 'mj-inbox-toast-row');
    const titleSpan = CreateEl(
      doc,
      'span',
      'mj-inbox-att-section-label',
      caps.SupportsOutboundAttachments
        ? `Attachments (up to ${caps.MaxAttachmentCount}, max ${FormatAttachmentFileSize(caps.MaxAttachmentSizeBytes)} each · drag & drop supported)`
        : 'Attachments (not supported on this account)',
    );
    headerRow.appendChild(titleSpan);

    if (caps.SupportsOutboundAttachments) {
      const attachControl = BuildAttachFileControl(doc, this.listeners, {
        ButtonTestId: 'inbox-compose-attach-btn',
        InputTestId: 'inbox-compose-attachment-input',
        Disabled: this.isSending,
        Label: 'Attach file',
        Tooltip: `Attach files (max ${FormatAttachmentFileSize(caps.MaxAttachmentSizeBytes)} each, up to ${caps.MaxAttachmentCount})`,
        OnFilesSelected: (files) => {
          void this.addSelectedFiles(files);
        },
      });
      headerRow.appendChild(attachControl.Wrapper);
    }

    wrap.appendChild(headerRow);

    if (this.hasPendingAttachmentReads) {
      const progress = CreateEl(doc, 'div', 'mj-inbox-att-progress', 'Reading attachment...');
      progress.dataset['testid'] = 'inbox-compose-attachment-progress';
      wrap.appendChild(progress);
    }

    if (this.attachmentErrorMessage) {
      const attErr = CreateEl(doc, 'div', 'mj-inbox-att-error', this.attachmentErrorMessage);
      attErr.dataset['testid'] = 'inbox-compose-attachment-error';
      attErr.setAttribute('role', 'alert');
      wrap.appendChild(attErr);
    }

    if (this.draft.Attachments.length > 0) {
      const list = CreateEl(doc, 'div', 'mj-inbox-compose-att-list');
      list.dataset['testid'] = 'inbox-compose-attachments';
      for (const att of this.draft.Attachments) {
        const chip = BuildOutboundAttachmentChip(doc, this.listeners, att, {
          Disabled: this.isSending,
          RemoveTestId: `inbox-compose-remove-att-${att.ID}`,
          OnRemove: () => {
            this.draft = {
              ...this.draft,
              Attachments: this.draft.Attachments.filter((a) => !InboxIdsEqual(a.ID, att.ID)),
            };
            this.attachmentErrorMessage = null;
            this.errorMessage = null;
            this.syncAttachmentValidationErrors();
            this.Render();
          },
        });
        list.appendChild(chip);
      }
      wrap.appendChild(list);
    }

    return wrap;
  }

  private async addSelectedFiles(fileList: FileList): Promise<void> {
    if (this.isSending) return;
    const caps = this.getSelectedAccountCapabilities();
    if (!caps.SupportsOutboundAttachments) {
      this.attachmentErrorMessage = 'The selected account does not support outbound file attachments.';
      this.Render();
      return;
    }
    const sessionSeq = this.sendSessionSeq;
    const files: File[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList.item(i);
      if (f) files.push(f);
    }
    if (files.length === 0) return;

    // R4-H16: Bind async FileReader operations to the originating session generation so closing or
    // opening a different draft discards stale completions, prevents resurrecting removed files,
    // and blocks Send until selected attachments finish loading.
    this.pendingAttachmentReadsBySession.set(
      sessionSeq,
      (this.pendingAttachmentReadsBySession.get(sessionSeq) ?? 0) + 1,
    );
    this.attachmentErrorMessage = null;
    this.updateSubmitButton();

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        if (this.isDestroyed || sessionSeq !== this.sendSessionSeq || !this.options.IsOpen) {
          return;
        }
        const safeName = ExtractSafeClientFileName(file.name);
        const check = ValidateClientOutboundAttachment(
          {
            FileName: safeName,
            ContentType: file.type || 'application/octet-stream',
            SizeBytes: file.size,
          },
          this.draft.Attachments,
          {
            MaxAttachmentSizeBytes: caps.MaxAttachmentSizeBytes,
            MaxAttachmentCount: caps.MaxAttachmentCount,
          },
        );
        if (check.Valid === false) {
          this.attachmentErrorMessage = check.ErrorMessage;
          this.Render();
          continue;
        }
        try {
          const base64 = await ReadFileToBase64(file);
          if (this.isDestroyed || sessionSeq !== this.sendSessionSeq || !this.options.IsOpen) {
            return;
          }
          const newAttachment: InboxAttachmentModel = {
            ID: `att-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            FileName: check.SafeFileName,
            ContentType: check.SafeContentType,
            SizeBytes: file.size,
            ContentBase64: base64,
          };
          this.draft = {
            ...this.draft,
            Attachments: [...this.draft.Attachments, newAttachment],
          };
        } catch (err) {
          if (this.isDestroyed || sessionSeq !== this.sendSessionSeq || !this.options.IsOpen) {
            return;
          }
          const msg = `Failed to read "${safeName}": ${err instanceof Error ? err.message : String(err)}`;
          this.attachmentErrorMessage = msg;
          this.errorMessage = msg;
        }
      }
    } finally {
      const remaining = (this.pendingAttachmentReadsBySession.get(sessionSeq) ?? 1) - 1;
      if (remaining > 0) {
        this.pendingAttachmentReadsBySession.set(sessionSeq, remaining);
      } else {
        this.pendingAttachmentReadsBySession.delete(sessionSeq);
      }
      if (!this.isDestroyed && sessionSeq === this.sendSessionSeq && this.options.IsOpen) {
        this.Render();
      }
    }
  }

  private buildRecipientSection(
    doc: Document,
    role: RecipientRoleKey,
    label: string,
  ): HTMLElement {
    const roleLower = role.toLowerCase();
    const wrapper = CreateEl(doc, 'div', 'mj-inbox-field');
    wrapper.appendChild(CreateEl(doc, 'span', undefined, label));

    const chipsHost = CreateEl(doc, 'div');
    this.recipientChipHosts[role] = chipsHost;
    this.renderRecipientChipsInPlace(doc, role);
    wrapper.appendChild(chipsHost);

    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.dataset['testid'] =
      role === 'To' ? 'inbox-compose-to-input' : `inbox-compose-${roleLower}`;
    input.placeholder =
      role === 'To'
        ? 'Search People/Organizations or type an email and press Enter...'
        : `Search ${role} People/Organizations or type emails...`;
    input.value = this.queries[role];
    input.disabled = this.isSending;
    this.recipientInputs[role] = input;

    const suggestionsHost = CreateEl(doc, 'div');
    this.recipientSuggestionHosts[role] = suggestionsHost;

    this.listeners.Add(input, 'input', () => {
      this.queries[role] = input.value;
      this.autocompleteState[role].IsDismissed = false;
      this.autocompleteState[role].ActiveIndex = 0;
      this.autocompleteState[role].HasExplicitSelection = false;
      this.autocompleteState[role].SelectedAddressKey = null;
      if (this.errorMessage) {
        this.errorMessage = null;
        this.renderErrorInPlace(doc);
      }
      this.renderSuggestionsList(doc, role, suggestionsHost);
      this.triggerRemoteRecipientSearch(doc, role, input.value);
      this.updateSubmitButton();
    });

    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      const listboxId = `mj-inbox-compose-listbox-${roleLower}`;
      const handled = HandleRecipientAutocompleteKeyDown(
        keyEvt,
        this.autocompleteState[role],
        suggestionsHost,
        input,
        listboxId,
        {
          OnSelect: (candidate) => this.selectAutocompleteCandidate(doc, role, suggestionsHost, candidate),
          OnDismiss: () => {
            this.recipientSuggestionListeners[role].Clear();
            ClearEl(suggestionsHost);
          },
        },
      );
      if (handled) {
        return;
      }
      if ((keyEvt.key === 'Enter' || keyEvt.key === ',' || keyEvt.key === ';') && input.value.trim()) {
        keyEvt.preventDefault();
        this.commitTypedRecipients(doc, role, false);
      } else if (keyEvt.key === 'Backspace' && !input.value && this.draft[role].length > 0 && !this.isSending) {
        this.updateRecipients(role, this.draft[role].slice(0, -1));
      }
    });

    this.listeners.Add(input, 'blur', (evt) => {
      const focusEvt = evt as FocusEvent;
      if (focusEvt.relatedTarget instanceof Node && suggestionsHost.contains(focusEvt.relatedTarget)) {
        return;
      }
      if (input.value.trim()) {
        this.commitTypedRecipients(doc, role, true);
      } else {
        ResetRecipientAutocompleteState(
          this.autocompleteState[role],
          input,
          `mj-inbox-compose-listbox-${roleLower}`,
          true,
        );
        this.recipientSuggestionListeners[role].Clear();
        ClearEl(suggestionsHost);
      }
    });

    wrapper.appendChild(input);
    this.renderSuggestionsList(doc, role, suggestionsHost);
    wrapper.appendChild(suggestionsHost);

    return wrapper;
  }

  private renderRecipientChipsInPlace(doc: Document, role: RecipientRoleKey): void {
    const host = this.recipientChipHosts[role];
    if (!host) return;
    this.recipientChipListeners[role].Clear();
    ClearEl(host);

    const existing = this.draft[role];
    if (existing.length === 0) return;

    const roleLower = role.toLowerCase();
    const chipRow = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
    for (const r of existing) {
      const chip = CreateBtn(
        doc,
        r.IsExternal ? 'mj-inbox-chip mj-inbox-chip-ext' : 'mj-inbox-chip mj-inbox-chip-link',
        `${r.Name} <${r.Address}> ×`,
        `inbox-compose-chip-${roleLower}-${r.Address}`,
      );
      chip.dataset['recipientRole'] = role;
      chip.dataset['recipientAddress'] = r.Address.trim().toLowerCase();
      chip.disabled = this.isSending;
      this.recipientChipListeners[role].Add(chip, 'click', () => {
        if (this.isSending) return;
        this.updateRecipients(
          role,
          this.draft[role].filter((x) => x.Address.toLowerCase() !== r.Address.toLowerCase()),
        );
        this.recipientInputs[role]?.focus();
      });
      chipRow.appendChild(chip);
    }
    host.appendChild(chipRow);
  }

  private commitTypedRecipients(
    doc: Document,
    role: RecipientRoleKey,
    requirePlausible: boolean,
  ): boolean {
    if (this.isSending) return false;
    const inputEl = this.recipientInputs[role];
    const raw = (inputEl ? inputEl.value : this.queries[role]).trim();
    if (!raw) return true;
    const parsed = ParseRecipientInput(
      raw,
      role,
      this.options.Governance.EffectivePolicy.InternalDomains,
      this.getSelectedAccountAddress(),
    );
    if (parsed.length === 0) return false;
    if (requirePlausible && !parsed.every((p) => IsPlausibleRecipientAddress(p.Address))) {
      return false;
    }
    const merged = [...this.draft[role]];
    for (const p of parsed) {
      if (!merged.some((x) => x.Address.toLowerCase() === p.Address.toLowerCase())) {
        merged.push(p);
      }
    }
    this.searchSeq[role]++;
    this.queries[role] = '';
    this.remoteSuggestions[role] = [];
    ResetRecipientAutocompleteState(
      this.autocompleteState[role],
      inputEl,
      `mj-inbox-compose-listbox-${role.toLowerCase()}`,
      false,
    );
    if (inputEl) {
      inputEl.value = '';
    }
    const suggestionsHost = this.recipientSuggestionHosts[role];
    if (suggestionsHost) {
      this.recipientSuggestionListeners[role].Clear();
      ClearEl(suggestionsHost);
    }
    this.updateRecipients(role, merged);
    return true;
  }

  private triggerRemoteRecipientSearch(
    doc: Document,
    role: RecipientRoleKey,
    rawQuery: string,
  ): void {
    if (!this.options.OnSearchRecipients) return;
    const trimmed = rawQuery.trim();
    const seq = ++this.searchSeq[role];
    const originRenderGen = this.renderGen;
    const targetAccountId = this.draft.AccountID || null;
    if (trimmed.length < 2) {
      this.remoteSuggestions[role] = [];
      return;
    }
    void this.options
      .OnSearchRecipients(trimmed, targetAccountId)
      .then((results) => {
        if (this.isDestroyed || !this.options.IsOpen) return;
        if (seq !== this.searchSeq[role] || originRenderGen !== this.renderGen) return;
        if (targetAccountId && !InboxIdsEqual(this.draft.AccountID, targetAccountId)) return;
        if (this.queries[role].trim() !== trimmed) return;
        const liveHost = this.recipientSuggestionHosts[role];
        if (!liveHost || !liveHost.isConnected) return;
        this.remoteSuggestions[role] = results;
        this.renderSuggestionsList(doc, role, liveHost);
      })
      .catch(() => {
        // Non-fatal autocomplete search failure falls back to local candidates.
      });
  }

  private selectAutocompleteCandidate(
    doc: Document,
    role: RecipientRoleKey,
    host: HTMLElement,
    candidate: InboxRecipientCandidate,
  ): void {
    const addrLower = candidate.Address.trim().toLowerCase();
    const alreadyPresent = this.draft[role].some(
      (x) => x.Address.trim().toLowerCase() === addrLower,
    );
    this.searchSeq[role]++;
    this.queries[role] = '';
    this.remoteSuggestions[role] = [];
    this.autocompleteState[role] = CreateRecipientAutocompleteState();
    const inputEl = this.recipientInputs[role];
    if (inputEl) {
      inputEl.value = '';
    }
    this.recipientSuggestionListeners[role].Clear();
    ClearEl(host);
    if (!alreadyPresent) {
      this.updateRecipients(role, [
        ...this.draft[role],
        {
          Name: candidate.Name,
          Address: candidate.Address,
          Role: role,
          IsExternal: candidate.IsExternal,
        },
      ]);
    }
    if (inputEl && doc.activeElement !== inputEl) {
      inputEl.focus();
    }
  }

  private renderSuggestionsList(
    doc: Document,
    role: RecipientRoleKey,
    host: HTMLElement,
  ): void {
    const query = this.queries[role].trim();
    if (!query) {
      this.autocompleteState[role].VisibleMatches = [];
      this.autocompleteState[role].ActiveIndex = -1;
      this.recipientSuggestionListeners[role].Clear();
      ClearEl(host);
      return;
    }

    const exclude = [...this.draft.To, ...this.draft.CC, ...this.draft.BCC].map((r) => r.Address);
    const matches = RankAndMergeRecipientCandidates(
      this.options.RecipientCandidates,
      this.remoteSuggestions[role],
      query,
      exclude,
    );
    const roleLower = role.toLowerCase();
    RenderRecipientAutocompleteList({
      Document: doc,
      Host: host,
      InputEl: this.recipientInputs[role],
      Listeners: this.recipientSuggestionListeners[role],
      State: this.autocompleteState[role],
      Matches: matches,
      ListboxId: `mj-inbox-compose-listbox-${roleLower}`,
      ListTestId:
        role === 'To' ? 'inbox-compose-suggestions' : `inbox-compose-suggestions-${roleLower}`,
      BuildItemTestId: (candidate) =>
        role === 'To'
          ? `inbox-compose-suggest-${candidate.ID}`
          : `inbox-compose-suggest-${roleLower}-${candidate.ID}`,
      OnSelect: (candidate) => this.selectAutocompleteCandidate(doc, role, host, candidate),
    });
  }

  private updateRecipients(role: RecipientRoleKey, nextList: InboxComposerDraftState['To']): void {
    // R3-M7: Never clear the in-flight send lock or mutate recipients while a send is active.
    if (this.isSending) {
      return;
    }
    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.draft = {
      ...this.draft,
      [role]: nextList,
      ExternalAcknowledged: false,
      ServerAudienceHash: null,
      ServerRequiresExternalConfirmation: false,
    };
    if (this.container && this.options.IsOpen) {
      const doc = this.container.ownerDocument;
      this.renderRecipientChipsInPlace(doc, role);
      if (this.errorMessage) {
        this.errorMessage = null;
        this.renderErrorInPlace(doc);
      }
      this.syncAudienceAreaInPlace();
    }
    void this.refreshAudiencePreview();
  }

  private async refreshAudiencePreview(): Promise<{ Succeeded: boolean; RosterChanged: boolean }> {
    const seq = ++this.previewSeq;
    if (!this.options.OnPreviewAudience) {
      this.isPreviewingAudience = false;
      return { Succeeded: false, RosterChanged: false };
    }
    const allRecipients = NormalizeRecipientClassification(
      [...this.draft.To, ...this.draft.CC, ...this.draft.BCC],
      this.options.Governance.EffectivePolicy.InternalDomains ?? [],
      this.getSelectedAccountAddress(),
      false,
    );
    if (allRecipients.length === 0 || !this.draft.AccountID.trim()) {
      this.isPreviewingAudience = false;
      this.syncAudienceAreaInPlace();
      return { Succeeded: false, RosterChanged: false };
    }

    const expectedAccount = this.draft.AccountID;
    const requestedKeySignature = buildCanonicalRecipientKeySignature(allRecipients);
    const beforeFullSignature = buildCanonicalRecipientFullSignature([
      ...this.draft.To,
      ...this.draft.CC,
      ...this.draft.BCC,
    ]);
    this.isPreviewingAudience = true;
    this.syncAudienceAreaInPlace();
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: expectedAccount,
        MessageKind: 'Original',
        Recipients: allRecipients,
      });
      if (seq !== this.previewSeq) return { Succeeded: false, RosterChanged: false };
      if (!this.options.IsOpen || !InboxIdsEqual(this.draft.AccountID, expectedAccount)) {
        return { Succeeded: false, RosterChanged: false };
      }
      if (res.Success) {
        // R5-M5 + R5-M6: Strictly validate the server response roster (reject malformed items,
        // non-boolean IsExternal, or 'From'/unknown roles) and compare the full returned roster
        // (Role, Address, IsExternal) + hash against the local draft before preserving consent.
        const rawList: unknown = res.Recipients;
        const validated: InboxParticipantModel[] = [];
        let responseValid = Array.isArray(rawList) && rawList.length > 0;
        if (responseValid) {
          for (const item of rawList as unknown[]) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              responseValid = false;
              break;
            }
            const rec = item as Record<string, unknown>;
            if (typeof rec['Address'] !== 'string' || !rec['Address'].trim()) {
              responseValid = false;
              break;
            }
            if (rec['Name'] !== undefined && typeof rec['Name'] !== 'string') {
              responseValid = false;
              break;
            }
            if (rec['IsExternal'] !== undefined && typeof rec['IsExternal'] !== 'boolean') {
              responseValid = false;
              break;
            }
            const roleRaw = rec['Role'];
            if (roleRaw !== undefined && roleRaw !== 'To' && roleRaw !== 'CC' && roleRaw !== 'BCC') {
              responseValid = false;
              break;
            }
            const addr = rec['Address'].trim();
            const name = typeof rec['Name'] === 'string' && rec['Name'].trim() ? rec['Name'].trim() : addr;
            const role: RecipientRoleKey =
              roleRaw === 'CC' || roleRaw === 'BCC' ? roleRaw : 'To';
            validated.push({
              ...(item as InboxParticipantModel),
              Name: name,
              Address: addr,
              Role: role,
              IsExternal: rec['IsExternal'] === true,
            });
          }
        }
        if (!responseValid) {
          this.draft = {
            ...this.draft,
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
          };
          return { Succeeded: false, RosterChanged: false };
        }

        const currentKeySignature = buildCanonicalRecipientKeySignature([
          ...this.draft.To,
          ...this.draft.CC,
          ...this.draft.BCC,
        ]);
        if (currentKeySignature !== requestedKeySignature) {
          // User edited recipients locally while this preview was in flight -> discard response.
          this.draft = {
            ...this.draft,
            ExternalAcknowledged: false,
            ServerAudienceHash: null,
          };
          return { Succeeded: false, RosterChanged: false };
        }

        const respTo = validated.filter((r) => r.Role === 'To');
        const respCC = validated.filter((r) => r.Role === 'CC');
        const respBCC = validated.filter((r) => r.Role === 'BCC');
        const responseKeySignature = buildCanonicalRecipientKeySignature(validated);
        const responseFullSignature = buildCanonicalRecipientFullSignature(validated);
        const nextHash =
          res.AudienceHash && res.AudienceHash.trim() ? res.AudienceHash.trim() : null;
        const prevHash =
          this.draft.ServerAudienceHash && this.draft.ServerAudienceHash.trim()
            ? this.draft.ServerAudienceHash.trim()
            : null;
        const hashChanged = prevHash !== null && nextHash !== prevHash;
        const rosterChanged =
          responseKeySignature !== requestedKeySignature ||
          responseFullSignature !== beforeFullSignature;
        const audienceChanged = rosterChanged || hashChanged;

        this.draft = {
          ...this.draft,
          To: respTo,
          CC: respCC,
          BCC: respBCC,
          ExternalAcknowledged: audienceChanged ? false : this.draft.ExternalAcknowledged,
          ServerAudienceHash: nextHash,
          ServerRequiresExternalConfirmation:
            res.HasExternalRecipient || validated.some((r) => r.IsExternal)
              ? this.draft.ServerRequiresExternalConfirmation
              : false,
        };
        if (rosterChanged && this.container) {
          const doc = this.container.ownerDocument;
          this.renderRecipientChipsInPlace(doc, 'To');
          this.renderRecipientChipsInPlace(doc, 'CC');
          this.renderRecipientChipsInPlace(doc, 'BCC');
        }
        return { Succeeded: true, RosterChanged: rosterChanged };
      }
      return { Succeeded: false, RosterChanged: false };
    } catch {
      // Fall back to two-step server AudienceHash confirmation on send.
      return { Succeeded: false, RosterChanged: false };
    } finally {
      if (seq === this.previewSeq) {
        this.isPreviewingAudience = false;
        this.syncAudienceAreaInPlace();
      }
    }
  }

  private renderGuardrailInPlace(doc: Document): void {
    const host = this.guardrailHostEl;
    if (!host) return;
    this.guardrailListeners.Clear();
    ClearEl(host);

    const validation = this.validateDraft(this.draft);
    if (!validation.RequiresExternalAck) {
      return;
    }

    const guardrail = CreateEl(doc, 'div', 'mj-inbox-guardrail');
    guardrail.dataset['testid'] = 'inbox-compose-external-guardrail';
    const extList = validation.ExternalRecipients.map((r) => r.Address).filter(Boolean).join(', ');
    guardrail.appendChild(
      CreateEl(
        doc,
        'span',
        undefined,
        extList
          ? `External audience (${extList}). Confirm before queuing.`
          : 'External audience detected. Confirm before queuing.',
      ),
    );
    const ackLabel = CreateEl(doc, 'label', 'mj-inbox-guardrail-ack');
    const ack = doc.createElement('input');
    ack.type = 'checkbox';
    ack.checked = this.draft.ExternalAcknowledged;
    ack.disabled = this.isSending;
    ack.dataset['testid'] = 'inbox-compose-external-ack';
    this.guardrailListeners.Add(ack, 'change', () => {
      if (this.isSending) return;
      this.draft = { ...this.draft, ExternalAcknowledged: ack.checked };
      this.updateSubmitButton();
    });
    ackLabel.append(ack, doc.createTextNode('Acknowledge external audience'));
    guardrail.appendChild(ackLabel);
    host.appendChild(guardrail);
  }

  private syncAudienceAreaInPlace(): void {
    if (!this.container || !this.options.IsOpen) return;
    const doc = this.container.ownerDocument;
    const validation = this.validateDraft(this.draft);

    // Refresh chip external styling in place without rebuilding any input elements
    const roleLists: Record<RecipientRoleKey, InboxComposerDraftState['To']> = {
      To: this.draft.To,
      CC: this.draft.CC,
      BCC: this.draft.BCC,
    };
    const chips = this.container.querySelectorAll<HTMLButtonElement>('[data-recipient-role]');
    for (let i = 0; i < chips.length; i++) {
      const chip = chips[i]!;
      const role = chip.dataset['recipientRole'] as RecipientRoleKey | undefined;
      const addr = chip.dataset['recipientAddress'];
      if (!role || !addr || !roleLists[role]) continue;
      const match = roleLists[role].find((r) => r.Address.trim().toLowerCase() === addr);
      if (match) {
        chip.className = match.IsExternal
          ? 'mj-inbox-chip mj-inbox-chip-ext'
          : 'mj-inbox-chip mj-inbox-chip-link';
      }
    }

    this.renderGuardrailInPlace(doc);

    if (this.audienceHashEl) {
      this.audienceHashEl.textContent = this.formatAudienceHashLabel(validation);
    }
    this.updateSubmitButton();
  }

  private formatAudienceHashLabel(validation: ReturnType<typeof ValidateComposerDraft>): string {
    if (this.isPreviewingAudience) {
      return 'Verifying audience...';
    }
    if (validation.EffectiveAudienceHash) {
      return 'Verified recipients';
    }
    return 'Recipients checked on send';
  }

  private buildFooter(
    doc: Document,
    caps: ResolvedInboxChannelCapabilities,
    modal: HTMLElement,
  ): HTMLElement {
    const validation = this.validateDraft(this.draft);
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    const undoSec = this.getEffectiveUndoSeconds();

    // MJ Convention: Primary action on LEFT, Cancel on RIGHT
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const sendBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSending
        ? undoSec > 0
          ? 'Queueing...'
          : 'Sending...'
        : undoSec > 0
          ? `Send (${undoSec}s Undo)`
          : 'Send',
      'inbox-compose-send-btn',
    );
    sendBtn.disabled = !this.canAttemptSend(validation);
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-compose-cancel-btn');
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    actions.append(sendBtn, cancelBtn);

    if (caps.SupportsRichFormatting) {
      const divider = CreateEl(doc, 'span', 'mj-inbox-footer-divider');
      divider.setAttribute('aria-hidden', 'true');
      const formatBtn = BuildInboxFormatToggleButton(doc, this.listeners, {
        TestId: 'inbox-compose-format-toggle',
        IsOpen: this.showFormattingToolbar,
        ToolbarId: this.editorHandle?.ToolbarId,
        Disabled: this.isSending,
        OnToggle: (nextOpen) => {
          this.showFormattingToolbar = nextOpen;
          modal.dataset['toolbarOpen'] = String(nextOpen);
          this.editorHandle?.SetToolbarVisible(nextOpen);
          this.editorHandle?.Focus();
        },
      });
      actions.append(divider, formatBtn);
    }

    const hashTag = CreateEl(doc, 'span', 'mj-inbox-verified-hint', this.formatAudienceHashLabel(validation));
    hashTag.dataset['testid'] = 'inbox-compose-audience-hash';
    this.audienceHashEl = hashTag;
    footer.append(actions, hashTag);
    return footer;
  }

  private hasUncommittedRecipientText(): boolean {
    const roles = this.getActiveRecipientRoles();
    for (const role of roles) {
      const inputEl = this.recipientInputs[role];
      const raw = (inputEl ? inputEl.value : this.queries[role]).trim();
      if (raw.length > 0) return true;
    }
    return false;
  }

  private canAttemptSend(validation: ReturnType<typeof ValidateComposerDraft>): boolean {
    if (this.isSending || this.hasPendingAttachmentReads) return false;
    if (validation.CanSend) return true;
    const caps = this.getSelectedAccountCapabilities();
    if (!caps.SupportsNewConversation) return false;
    const subjectOk = !caps.SupportsSubjectEditing || this.draft.Subject.trim().length > 0;
    const attachmentsOk =
      (caps.SupportsOutboundAttachments || this.draft.Attachments.length === 0) &&
      this.draft.Attachments.length <= caps.MaxAttachmentCount &&
      this.draft.Attachments.every((a) => a.SizeBytes <= caps.MaxAttachmentSizeBytes);
    const activeRoles = this.getActiveRecipientRoles(caps);
    const hasCommittedRecipients = activeRoles.some((role) => this.draft[role].length > 0);
    return (
      !hasCommittedRecipients &&
      this.hasUncommittedRecipientText() &&
      this.draft.AccountID.trim().length > 0 &&
      subjectOk &&
      attachmentsOk &&
      this.draft.BodyPlainText.trim().length > 0
    );
  }

  private updateSubmitButton(): void {
    const accountSelect = this.container?.querySelector<HTMLSelectElement>(
      '[data-testid="inbox-compose-account-select"]',
    );
    if (accountSelect) {
      accountSelect.disabled = this.isSending || this.hasPendingAttachmentReads;
    }
    const btn = this.container?.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-compose-send-btn"]',
    );
    if (!btn) return;
    const validation = this.validateDraft(this.draft);
    const undoSec = this.getEffectiveUndoSeconds();
    btn.disabled = !this.canAttemptSend(validation);
    btn.textContent = this.isSending
      ? undoSec > 0
        ? 'Queueing...'
        : 'Sending...'
      : undoSec > 0
        ? `Send (${undoSec}s Undo)`
        : 'Send';
  }

  private commitPendingRecipientsBeforeSend(): {
    CommittedAny: boolean;
    UncommittedError: string | null;
  } {
    const doc = this.container?.ownerDocument ?? null;
    const roles = this.getActiveRecipientRoles();
    let committedAny = false;
    const uncommitted: Array<{ Role: RecipientRoleKey; Value: string }> = [];

    for (const role of roles) {
      const inputEl = this.recipientInputs[role];
      const raw = (inputEl ? inputEl.value : this.queries[role]).trim();
      if (!raw) continue;
      const parsed = ParseRecipientInput(
        raw,
        role,
        this.options.Governance.EffectivePolicy.InternalDomains,
        this.getSelectedAccountAddress(),
      );
      const allPlausible =
        parsed.length > 0 && parsed.every((p) => IsPlausibleRecipientAddress(p.Address));
      if (allPlausible) {
        const merged = [...this.draft[role]];
        for (const p of parsed) {
          if (!merged.some((x) => x.Address.toLowerCase() === p.Address.toLowerCase())) {
            merged.push(p);
          }
        }
        this.searchSeq[role]++;
        this.queries[role] = '';
        this.remoteSuggestions[role] = [];
        if (inputEl) {
          inputEl.value = '';
        }
        const suggestionsHost = this.recipientSuggestionHosts[role];
        if (suggestionsHost) {
          this.recipientSuggestionListeners[role].Clear();
          ClearEl(suggestionsHost);
        }
        this.draft = {
          ...this.draft,
          [role]: merged,
          ExternalAcknowledged: false,
          ServerAudienceHash: null,
          ServerRequiresExternalConfirmation: false,
        };
        if (doc) {
          this.renderRecipientChipsInPlace(doc, role);
        }
        committedAny = true;
      } else {
        this.queries[role] = raw;
        uncommitted.push({ Role: role, Value: raw });
      }
    }

    if (committedAny) {
      this.syncAudienceAreaInPlace();
    }

    if (uncommitted.length > 0) {
      const details = uncommitted.map((u) => `${u.Role} ("${u.Value}")`).join(', ');
      return {
        CommittedAny: committedAny,
        UncommittedError: `Uncommitted recipient text in ${details}. Enter a valid email address or clear the field before sending.`,
      };
    }
    return { CommittedAny: committedAny, UncommittedError: null };
  }

  private async handleSend(): Promise<void> {
    if (this.isSending || this.hasPendingAttachmentReads) return;
    const sessionSeq = this.sendSessionSeq;

    // Commit any valid typed recipient addresses and block Send if uncommitted text remains.
    const commitResult = this.commitPendingRecipientsBeforeSend();
    if (commitResult.UncommittedError) {
      this.showValidationBlockingError(commitResult.UncommittedError, commitResult.CommittedAny);
      return;
    }

    let validation = this.validateDraft(this.draft);
    if (!validation.CanSend) {
      this.showValidationBlockingError(validation.BlockingReason, commitResult.CommittedAny);
      return;
    }

    const supersededDraftId = this.sourceDraftMessageId ?? this.draft.SourceDraftMessageID ?? null;
    const sameAccount =
      !this.sourceDraftAccountId || InboxIdsEqual(this.draft.AccountID, this.sourceDraftAccountId);
    const canUseSendDraft = Boolean(supersededDraftId && sameAccount && this.options.OnSendDraft);
    if (!canUseSendDraft) {
      const missingContent = this.draft.Attachments.filter(
        (a) => !a.ContentBase64 || !a.ContentBase64.trim(),
      );
      if (missingContent.length > 0) {
        const names = missingContent.map((a) => `"${a.FileName}"`).join(', ');
        this.showValidationBlockingError(
          `Cannot send attachment ${names} because its file content is stored on the server draft. Remove and re-attach it before sending.`,
          commitResult.CommittedAny,
        );
        return;
      }
    }

    // Lock the send session and disable Send BEFORE awaiting any pre-send audience preview.
    this.sendingSessionSeq = sessionSeq;
    this.errorMessage = null;
    this.Render();

    try {
      if (
        validation.HasExternalRecipients &&
        !validation.EffectiveAudienceHash &&
        this.options.OnPreviewAudience
      ) {
        const previewOutcome = await this.refreshAudiencePreview();
        if (this.isDestroyed || sessionSeq !== this.sendSessionSeq || !this.options.IsOpen) {
          return;
        }
        validation = this.validateDraft(this.draft);
        // R6-10: If pre-send preview discovered different/added recipients or escalated external
        // flags, PAUSE so the user reviews the updated roster instead of sending on the same click!
        if (previewOutcome.RosterChanged) {
          this.errorMessage = validation.RequiresExternalAck
            ? 'Recipients updated by server — check Acknowledge external audience and click Send again.'
            : 'Recipients updated by server — review the current recipients and click Send again.';
          return;
        }
        if (!validation.CanSend) {
          this.errorMessage = validation.BlockingReason;
          return;
        }
      }

      const sendCaps = this.getSelectedAccountCapabilities();
      const capturedDraft: InboxComposerDraftState = {
        ...this.draft,
        BodyHTML: sendCaps.SupportsRichFormatting ? (this.draft.BodyHTML ?? null) : null,
        To: this.draft.To.map((r) => ({ ...r })),
        CC: this.draft.CC.map((r) => ({ ...r })),
        BCC: this.draft.BCC.map((r) => ({ ...r })),
        Attachments: this.draft.Attachments.map((a) => ({ ...a })),
        SourceDraftMessageID: supersededDraftId,
        SourceDraftAccountID: this.draft.AccountID,
      };
      const payload = BuildComposeSubmission(capturedDraft, validation);
      const before = new BeforeSendMessageEventArgs(payload);
      this.options.OnBeforeSendMessage?.(before);
      if (before.Cancel) return;

      const result =
        canUseSendDraft && supersededDraftId && this.options.OnSendDraft
          ? await this.dispatchDraftSubmission(
              BuildSendDraftSubmission(
                { ...capturedDraft, SourceDraftMessageID: supersededDraftId },
                validation,
              ),
            )
          : await this.dispatchComposeSubmission(payload);
      this.clearSendingIfSession(sessionSeq);
      if (this.isDestroyed) return;
      if (result.Success && result.OutboxState === 'Queued') {
        capturedDraft.SourceDraftMessageID = result.MessageID ?? supersededDraftId;
        this.options.OnComposeQueuedDraft?.(capturedDraft, result);
      }
      if (result.Success && supersededDraftId) {
        if (canUseSendDraft) {
          this.options.OnDraftResentInPlace?.(supersededDraftId, result);
        } else {
          const allAttachmentsCarriedOver = capturedDraft.Attachments.every(
            (a) => Boolean(a.ContentBase64 && a.ContentBase64.trim()),
          );
          if (allAttachmentsCarriedOver) {
            this.options.OnSupersededDraftSent?.(supersededDraftId);
          }
        }
      }
      this.options.OnAfterSendMessage?.(new AfterSendMessageEventArgs(payload, result));
      if (sessionSeq !== this.sendSessionSeq) return;
      this.applyComposeSendResult(result);
    } finally {
      const wasCleared = this.clearSendingIfSession(sessionSeq);
      if (wasCleared && !this.isDestroyed && sessionSeq === this.sendSessionSeq && this.options.IsOpen) {
        this.Render();
      }
    }
  }

  private async dispatchDraftSubmission(
    payload: InboxSendDraftSubmission,
  ): Promise<InboxSendResultModel> {
    try {
      return await this.options.OnSendDraft!(payload);
    } catch (err) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private showValidationBlockingError(message: string | null, shouldRefreshPreview: boolean): void {
    this.errorMessage = message;
    if (this.container) {
      this.renderErrorInPlace(this.container.ownerDocument);
    }
    if (shouldRefreshPreview) {
      void this.refreshAudiencePreview();
    }
  }

  private async dispatchComposeSubmission(
    payload: InboxComposeSubmission,
  ): Promise<InboxSendResultModel> {
    try {
      const undoSec = this.getEffectiveUndoSeconds();
      return this.options.OnSendMessage
        ? await this.options.OnSendMessage(payload)
        : undoSec > 0
          ? {
              Success: true,
              MessageID: `compose-${Date.now()}`,
              OutboxState: 'Queued',
              OutboxSendsAt: new Date(Date.now() + undoSec * 1000).toISOString(),
              AudienceHash: payload.ExpectedAudienceHash ?? undefined,
            }
          : {
              Success: true,
              MessageID: `compose-${Date.now()}`,
              OutboxState: 'Sent',
              AudienceHash: payload.ExpectedAudienceHash ?? undefined,
            };
    } catch (err) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private applyComposeSendResult(result: InboxSendResultModel): void {
    if (result.Success) {
      this.resetDraft();
      this.Close();
      return;
    }
    if (IsExternalSendConfirmationError(result)) {
      const errMsg = result.ErrorMessage ?? 'Please confirm the verified external audience';
      const serverDemandsExternalAck = /externalacknowledged/i.test(errMsg);
      this.draft = {
        ...this.draft,
        ServerAudienceHash: result.AudienceHash ?? null,
        ExternalAcknowledged: false,
        ServerRequiresExternalConfirmation:
          serverDemandsExternalAck || Boolean(this.draft.ServerRequiresExternalConfirmation),
      };
      const nextValidation = this.validateDraft(this.draft);
      this.errorMessage = nextValidation.RequiresExternalAck
        ? `${errMsg} — re-check Acknowledge external audience and click Send again.`
        : `${errMsg} — review recipients and click Send again.`;
    } else {
      this.errorMessage = result.ErrorMessage ?? 'Failed to queue message.';
    }
    this.Render();
  }
}

function buildCanonicalRecipientKeySignature(
  recipients: ReadonlyArray<{ Role?: string; Address: string }>,
): string {
  return recipients
    .map((r) => `${(r.Role ?? 'To').toUpperCase()}:${r.Address.trim().toLowerCase()}`)
    .sort()
    .join('|');
}

function buildCanonicalRecipientFullSignature(
  recipients: ReadonlyArray<{ Role?: string; Address: string; IsExternal?: boolean }>,
): string {
  return recipients
    .map(
      (r) =>
        `${(r.Role ?? 'To').toUpperCase()}:${r.Address.trim().toLowerCase()}:${r.IsExternal ? '1' : '0'}`,
    )
    .sort()
    .join('|');
}
