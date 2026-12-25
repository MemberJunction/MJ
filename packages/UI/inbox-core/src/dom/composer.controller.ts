/**
 * L1 Vanilla DOM Controller #3: `MJInboxComposerController`.
 * Inline Reply / Reply All / Forward composer with:
 * - Per-thread unsent draft preservation across refreshes and state updates
 * - Server-authoritative HMAC AudienceHash preview (never client-made hashes) + two-step TOCTOU re-confirm
 * - User-requested `Draft Reply` gated by monotonic governance
 * - External-Audience Guardrail and 10s Server Undo Outbox / Pending Approval handling
 */

import {
  BuildReplySubmission,
  CreateThreadReplyDraft,
  ParseRecipientInput,
  ValidateComposerDraft,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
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
  InboxReplySubmission,
  InboxSendResultModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
  InboxIdsEqual,
} from './dom-helpers.js';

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
  OnPreviewAudience?: (request: InboxAudiencePreviewRequest) => Promise<InboxAudiencePreviewResult>;
  OnBeforeDraftReply?: (args: BeforeDraftReplyEventArgs) => void;
  OnAfterDraftReply?: (args: AfterDraftReplyEventArgs) => void;
  OnDraftReply?: (request: InboxDraftRequestModel) => Promise<InboxDraftResultModel>;
}

/** Standalone L1 Vanilla DOM inline Reply / Reply All / Forward Composer controller. */
export class MJInboxComposerController {
  private container: HTMLElement | null = null;
  private options: InboxComposerControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly draftsByThread = new Map<string, InboxComposerDraftState>();
  private draft: InboxComposerDraftState | null = null;
  private lastThreadId: string | null = null;
  private statusNotice: string | null = null;
  private isSending = false;
  private isPreviewingAudience = false;
  private previewSeq = 0;

  constructor(options: InboxComposerControllerOptions) {
    this.options = { ...options };
    this.syncThread(options.Thread, options.InitialMode ?? 'reply');
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposerControllerOptions>): void {
    const prevThread = this.options.Thread;
    const prevGov = this.options.Governance;
    const prevUserAddress = this.options.CurrentUserAddress ?? null;
    const prevAccountAddress = this.options.AccountAddress ?? null;
    this.options = { ...this.options, ...next };
    const nextThread = next.Thread !== undefined ? next.Thread : this.options.Thread;
    const nextId = nextThread?.ID ?? null;
    const prevKey = this.lastThreadId?.toLowerCase() ?? null;
    const nextKey = nextId?.toLowerCase() ?? null;

    if (nextKey !== prevKey) {
      if (prevKey && this.draft) {
        this.draftsByThread.set(prevKey, this.draft);
      }
      this.syncThread(nextThread, next.InitialMode ?? this.options.InitialMode ?? 'reply');
      this.Render();
      return;
    }

    // Same thread updated (e.g. Starred, Read, Hydrated, Governance or AccountAddress updated):
    // NEVER discard the user's in-progress reply draft!
    if (nextThread && this.draft) {
      const selfAddressesChanged =
        (this.options.CurrentUserAddress ?? null) !== prevUserAddress ||
        (this.options.AccountAddress ?? null) !== prevAccountAddress;
      const hydratedRecipients =
        (this.draft.To.length === 0 &&
          this.draft.CC.length === 0 &&
          this.draft.Mode !== 'forward' &&
          !this.draft.BodyPlainText.trim()) ||
        (selfAddressesChanged &&
          this.draft.Mode !== 'forward' &&
          !this.draft.BodyPlainText.trim());
      if (hydratedRecipients) {
        const fresh = CreateThreadReplyDraft(
          nextThread,
          this.draft.Mode === 'replyAll' ? 'replyAll' : 'reply',
          this.options.CurrentUserAddress,
          this.options.AccountAddress,
        );
        this.draft = {
          ...this.draft,
          To: fresh.To,
          CC: fresh.CC,
          ServerAudienceHash: fresh.ServerAudienceHash,
        };
        this.saveActiveDraft();
        if (this.draft.Mode === 'replyAll' && this.draft.To.length + this.draft.CC.length > 0) {
          void this.refreshAudiencePreview();
        }
        this.Render();
        return;
      }

      // If user had not yet received a Reply hash and thread just hydrated one for unaltered reply mode, adopt it.
      if (
        this.draft.Mode === 'reply' &&
        !this.draft.ServerAudienceHash &&
        nextThread.AudienceHash
      ) {
        this.draft = { ...this.draft, ServerAudienceHash: nextThread.AudienceHash };
      }

      // Preserve focus & typing when only unrelated thread metadata changed (e.g. Star / MarkRead).
      const textarea = this.container?.querySelector<HTMLTextAreaElement>(
        '[data-testid="inbox-composer-textarea"]',
      );
      const isTyping = Boolean(textarea && this.container?.ownerDocument.activeElement === textarea);
      const govChanged =
        prevGov.EffectivePolicy.AllowAgentDrafting !==
          this.options.Governance.EffectivePolicy.AllowAgentDrafting ||
        prevGov.EffectivePolicy.UndoWindowSeconds !==
          this.options.Governance.EffectivePolicy.UndoWindowSeconds;
      if (isTyping && !govChanged && InboxIdsEqual(prevThread?.ID, nextThread.ID)) {
        this.updateSendButtonState();
        return;
      }
      if (govChanged || prevThread?.AudienceHash !== nextThread.AudienceHash) {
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
    if (!this.options.Thread) return;
    this.previewSeq++;
    this.isPreviewingAudience = false;
    const prevBody = this.draft?.BodyPlainText ?? '';
    const nextDraft = CreateThreadReplyDraft(
      this.options.Thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    // Preserve typed user text when switching between reply and replyAll.
    if (prevBody.trim() && mode !== 'forward') {
      nextDraft.BodyPlainText = prevBody;
    }
    // Always clear stale audience hash when switching away from canonical Reply.
    if (mode !== 'reply') {
      nextDraft.ServerAudienceHash = null;
    }
    this.draft = nextDraft;
    this.statusNotice = null;
    this.saveActiveDraft();
    this.Render();
    if (mode === 'replyAll' && nextDraft.To.length + nextDraft.CC.length > 0) {
      void this.refreshAudiencePreview();
    }
  }

  public InsertDraftText(text: string): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, BodyPlainText: text };
    this.saveActiveDraft();
    this.Render();
  }

  public FocusEditor(): void {
    const textarea = this.container?.querySelector('textarea');
    textarea?.focus();
  }

  public GetDraftSnapshot(): InboxComposerDraftState | null {
    return this.draft ? { ...this.draft } : null;
  }

  public Render(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const prevTextarea = this.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="inbox-composer-textarea"]',
    );
    const hadFocus = Boolean(prevTextarea && doc.activeElement === prevTextarea);
    const selStart = prevTextarea?.selectionStart ?? null;
    const selEnd = prevTextarea?.selectionEnd ?? null;

    this.listeners.Clear();
    ClearEl(this.container);

    if (!this.options.Thread || !this.draft) {
      return;
    }

    const draft = this.draft;
    const validation = ValidateComposerDraft(draft, this.options.Governance);
    const card = CreateEl(doc, 'section', 'mj-inbox-composer-card');
    card.setAttribute('aria-label', 'Reply composer');
    card.dataset['testid'] = 'inbox-composer';

    card.appendChild(this.buildRouteBar(doc, draft));

    if (draft.Mode === 'forward') {
      card.appendChild(this.buildForwardRecipientBar(doc, draft));
    }

    if (validation.RequiresExternalAck) {
      card.appendChild(this.buildExternalGuardrail(doc, draft, validation.ExternalRecipients.length));
    }

    const textarea = doc.createElement('textarea');
    textarea.className = 'mj-inbox-textarea';
    textarea.dataset['testid'] = 'inbox-composer-textarea';
    textarea.placeholder = `Write your ${draft.Mode === 'forward' ? 'forward note' : 'reply'}...`;
    textarea.value = draft.BodyPlainText;
    this.listeners.Add(textarea, 'input', () => {
      if (!this.draft) return;
      this.draft = { ...this.draft, BodyPlainText: textarea.value };
      this.saveActiveDraft();
      this.updateSendButtonState();
    });
    card.appendChild(textarea);

    if (this.statusNotice) {
      const notice = CreateEl(doc, 'div', 'mj-inbox-composer-bar', this.statusNotice);
      notice.dataset['testid'] = 'inbox-composer-status';
      card.appendChild(notice);
    }

    card.appendChild(this.buildFooter(doc, validation));
    this.container.appendChild(card);

    if (hadFocus) {
      textarea.focus();
      if (selStart !== null && selEnd !== null) {
        textarea.setSelectionRange(selStart, selEnd);
      }
    }
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private saveActiveDraft(): void {
    if (this.lastThreadId && this.draft) {
      this.draftsByThread.set(this.lastThreadId.toLowerCase(), this.draft);
    }
  }

  private syncThread(thread: InboxThreadModel | null, mode: 'reply' | 'replyAll' | 'forward'): void {
    this.previewSeq++;
    this.isPreviewingAudience = false;
    this.lastThreadId = thread?.ID ?? null;
    this.statusNotice = null;
    if (!thread) {
      this.draft = null;
      return;
    }
    const saved = this.draftsByThread.get(thread.ID.toLowerCase());
    if (saved) {
      this.draft = saved;
      return;
    }
    this.draft = CreateThreadReplyDraft(
      thread,
      mode,
      this.options.CurrentUserAddress,
      this.options.AccountAddress,
    );
    this.saveActiveDraft();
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
      if (this.draft.ThreadID !== targetThreadId || this.draft.Mode !== targetMode) return;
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

  private buildRouteBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar');
    const modeTabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs');
    const modes: ReadonlyArray<{ Key: 'reply' | 'replyAll' | 'forward'; Label: string }> = [
      { Key: 'reply', Label: 'Reply' },
      { Key: 'replyAll', Label: 'Reply All' },
      { Key: 'forward', Label: 'Forward' },
    ];
    for (const m of modes) {
      const btn = CreateBtn(doc, 'mj-inbox-mode-tab', m.Label, `inbox-composer-mode-${m.Key}`);
      btn.setAttribute('aria-pressed', String(draft.Mode === m.Key));
      this.listeners.Add(btn, 'click', () => this.SetMode(m.Key));
      modeTabs.appendChild(btn);
    }

    const recipientsLabel =
      [...draft.To, ...draft.CC].map((r) => r.Address).filter(Boolean).join(', ') ||
      'No recipients yet';
    const dest = CreateEl(doc, 'span', undefined, `To: ${recipientsLabel}`);
    bar.append(modeTabs, dest);
    return bar;
  }

  private buildForwardRecipientBar(doc: Document, draft: InboxComposerDraftState): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-composer-bar');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.style.flex = '1';
    input.placeholder = 'Forward to (comma-separated emails)...';
    input.dataset['testid'] = 'inbox-forward-to-input';
    input.value = draft.To.map((r) => r.Address).join(', ');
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
    bar.append(CreateEl(doc, 'span', undefined, 'Forward To:'), input);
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
        `External audience detected (${externalCount} external recipient${externalCount === 1 ? '' : 's'}). Confirm before sending.`,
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

  private buildFooter(
    doc: Document,
    validation: ReturnType<typeof ValidateComposerDraft>,
  ): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-composer-footer');
    const leftGroup = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    const sendBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSending
        ? 'Queueing...'
        : `Send (${this.options.Governance.EffectivePolicy.UndoWindowSeconds}s Undo)`,
      'inbox-composer-send-btn',
    );
    sendBtn.disabled = this.isSending || !validation.CanSend;
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    const draftBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      this.draft?.IsDraftingAI ? 'Drafting...' : 'Draft Reply',
      'inbox-composer-draft-btn',
    );
    draftBtn.disabled = !validation.CanRequestAIDraft || Boolean(this.draft?.IsDraftingAI);
    if (validation.AIDraftDisabledReason) {
      draftBtn.title = validation.AIDraftDisabledReason;
    }
    this.listeners.Add(draftBtn, 'click', () => {
      void this.handleDraftReply();
    });

    leftGroup.append(sendBtn, draftBtn);

    const hashLabel = this.isPreviewingAudience
      ? 'Verifying audience...'
      : validation.EffectiveAudienceHash
        ? `AudienceHash: ${validation.EffectiveAudienceHash.slice(0, 12)}`
        : 'Audience: verified on send';
    const hint = CreateEl(doc, 'span', 'mj-inbox-mono-tag', hashLabel);

    footer.append(leftGroup, hint);
    return footer;
  }

  private updateSendButtonState(): void {
    if (!this.container || !this.draft) return;
    const sendBtn = this.container.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-composer-send-btn"]',
    );
    if (!sendBtn) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    sendBtn.disabled = this.isSending || !validation.CanSend;
  }

  private async handleDraftReply(): Promise<void> {
    if (!this.draft || !this.draft.ThreadID) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (!validation.CanRequestAIDraft) {
      this.statusNotice = validation.AIDraftDisabledReason;
      this.Render();
      return;
    }

    const messageKind =
      this.draft.Mode === 'replyAll' ? 'Reply All' : this.draft.Mode === 'forward' ? 'Forward' : 'Reply';
    const request: InboxDraftRequestModel = {
      ThreadID: this.draft.ThreadID,
      MessageKind: messageKind,
    };

    const before = new BeforeDraftReplyEventArgs(request);
    this.options.OnBeforeDraftReply?.(before);
    if (before.Cancel) return;

    this.draft = { ...this.draft, IsDraftingAI: true };
    this.statusNotice = 'Generating editable draft for your review...';
    this.Render();

    let result: InboxDraftResultModel;
    try {
      result = this.options.OnDraftReply
        ? await this.options.OnDraftReply(request)
        : {
            Success: true,
            BodyPlainText: `Thanks for the update on "${this.options.Thread?.Subject ?? ''}". I have reviewed the details and will follow up shortly.`,
            Cautions: ['Review recipient list before sending.'],
          };
    } catch (err) {
      result = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

    this.draft = {
      ...this.draft,
      IsDraftingAI: false,
      BodyPlainText: result.Success && result.BodyPlainText ? result.BodyPlainText : this.draft.BodyPlainText,
    };
    this.saveActiveDraft();
    this.statusNotice = result.Success
      ? 'Draft inserted for human review — edit freely before sending.'
      : (result.ErrorMessage ?? 'Unable to generate draft reply.');
    this.Render();
    this.options.OnAfterDraftReply?.(new AfterDraftReplyEventArgs(request, result));
  }

  private async handleSend(): Promise<void> {
    if (!this.draft || this.isSending) return;
    let validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (!validation.CanSend) {
      this.statusNotice = validation.BlockingReason;
      this.Render();
      return;
    }

    // Obtain a server HMAC AudienceHash before external sends when none is cached yet.
    if (validation.HasExternalRecipients && !validation.EffectiveAudienceHash && this.options.OnPreviewAudience) {
      await this.refreshAudiencePreview();
      if (!this.draft) return;
      validation = ValidateComposerDraft(this.draft, this.options.Governance);
      if (!validation.CanSend) {
        this.statusNotice = validation.BlockingReason;
        this.Render();
        return;
      }
    }

    const payload = BuildReplySubmission(this.draft, validation);
    const before = new BeforeReplySendEventArgs(payload);
    this.options.OnBeforeReplySend?.(before);
    if (before.Cancel) return;

    this.isSending = true;
    this.Render();

    let result: InboxSendResultModel;
    try {
      result = this.options.OnSendReply
        ? await this.options.OnSendReply(payload)
        : {
            Success: true,
            ThreadID: payload.ThreadID,
            MessageID: `outbox-${Date.now()}`,
            OutboxState: 'Queued',
            OutboxSendsAt: new Date(
              Date.now() + this.options.Governance.EffectivePolicy.UndoWindowSeconds * 1000,
            ).toISOString(),
            AudienceHash: payload.ExpectedAudienceHash ?? undefined,
          };
    } catch (err) {
      result = {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    this.isSending = false;
    if (result.Success && this.options.Thread) {
      this.draftsByThread.delete(this.options.Thread.ID.toLowerCase());
      this.draft = CreateThreadReplyDraft(
        this.options.Thread,
        'reply',
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
      );
      this.statusNotice =
        result.OutboxState === 'Pending Approval'
          ? 'Queued for human approval (pending review).'
          : result.OutboxState === 'Sent'
            ? 'Reply sent.'
            : 'Queued in Server Undo Outbox.';
    } else if (!result.Success) {
      // Two-step server AudienceHash recovery: adopt returned HMAC hash and require re-confirmation.
      if (result.AudienceHash && this.draft) {
        this.draft = {
          ...this.draft,
          ServerAudienceHash: result.AudienceHash,
          ExternalAcknowledged: false,
        };
        this.saveActiveDraft();
        this.statusNotice = `${result.ErrorMessage ?? 'Please confirm the verified audience'} — check Confirm external send and click Send again.`;
      } else {
        this.statusNotice = result.ErrorMessage ?? 'Send failed.';
      }
    }
    this.Render();
    this.options.OnAfterReplySend?.(new AfterReplySendEventArgs(payload, result));
  }
}
