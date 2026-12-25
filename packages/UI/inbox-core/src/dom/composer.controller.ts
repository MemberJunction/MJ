/**
 * L1 Vanilla DOM Controller #3: `MJInboxComposerController`.
 * Inline Reply / Reply All / Forward composer with user-requested `Draft Reply`,
 * External-Audience Guardrail (AudienceHash + confirm checkbox), and 10s Server Undo Outbox trigger.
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
} from './dom-helpers.js';

/** Configuration passed into {@link MJInboxComposerController}. */
export interface InboxComposerControllerOptions {
  Thread: InboxThreadModel | null;
  Governance: InboxEffectiveGovernanceState;
  CurrentUserAddress?: string | null;
  InitialMode?: 'reply' | 'replyAll' | 'forward';
  OnBeforeReplySend?: (args: BeforeReplySendEventArgs) => void;
  OnAfterReplySend?: (args: AfterReplySendEventArgs) => void;
  OnSendReply?: (payload: InboxReplySubmission) => Promise<InboxSendResultModel>;
  OnBeforeDraftReply?: (args: BeforeDraftReplyEventArgs) => void;
  OnAfterDraftReply?: (args: AfterDraftReplyEventArgs) => void;
  OnDraftReply?: (request: InboxDraftRequestModel) => Promise<InboxDraftResultModel>;
}

/** Standalone L1 Vanilla DOM inline Reply / Reply All / Forward Composer controller. */
export class MJInboxComposerController {
  private container: HTMLElement | null = null;
  private options: InboxComposerControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private draft: InboxComposerDraftState | null = null;
  private lastThreadId: string | null = null;
  private statusNotice: string | null = null;
  private isSending = false;

  constructor(options: InboxComposerControllerOptions) {
    this.options = { ...options };
    this.syncThread(options.Thread, options.InitialMode ?? 'reply');
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposerControllerOptions>): void {
    this.options = { ...this.options, ...next };
    const nextThread = next.Thread !== undefined ? next.Thread : this.options.Thread;
    if ((nextThread?.ID ?? null) !== this.lastThreadId) {
      this.syncThread(nextThread, next.InitialMode ?? this.options.InitialMode ?? 'reply');
    }
    this.Render();
  }

  public SetMode(mode: 'reply' | 'replyAll' | 'forward'): void {
    if (!this.options.Thread) return;
    this.draft = CreateThreadReplyDraft(this.options.Thread, mode, this.options.CurrentUserAddress);
    this.statusNotice = null;
    this.Render();
  }

  public InsertDraftText(text: string): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, BodyPlainText: text };
    this.Render();
  }

  public FocusEditor(): void {
    const textarea = this.container?.querySelector('textarea');
    textarea?.focus();
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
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
      this.updateSendButtonState();
    });
    card.appendChild(textarea);

    if (this.statusNotice) {
      card.appendChild(CreateEl(doc, 'div', 'mj-inbox-composer-bar', this.statusNotice));
    }

    card.appendChild(this.buildFooter(doc, validation));
    this.container.appendChild(card);
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private syncThread(thread: InboxThreadModel | null, mode: 'reply' | 'replyAll' | 'forward'): void {
    this.lastThreadId = thread?.ID ?? null;
    this.statusNotice = null;
    this.draft = thread ? CreateThreadReplyDraft(thread, mode, this.options.CurrentUserAddress) : null;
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

    const recipientsLabel = [...draft.To, ...draft.CC].map((r) => r.Address).join(', ') || 'No recipients yet';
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
      const parsed = ParseRecipientInput(input.value, 'To', this.options.Governance.EffectivePolicy.InternalDomains);
      this.draft = { ...this.draft, To: parsed, ExternalAcknowledged: false, ServerAudienceHash: null };
      this.Render();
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

    const hint = CreateEl(
      doc,
      'span',
      'mj-inbox-mono-tag',
      `AudienceHash: ${validation.EffectiveAudienceHash.slice(0, 12)}`,
    );

    footer.append(leftGroup, hint);
    return footer;
  }

  private updateSendButtonState(): void {
    if (!this.container || !this.draft) return;
    const sendBtn = this.container.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]');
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

    const result: InboxDraftResultModel = this.options.OnDraftReply
      ? await this.options.OnDraftReply(request)
      : {
          Success: true,
          BodyPlainText: `Thanks for the update on "${this.options.Thread?.Subject ?? ''}". I have reviewed the details and will follow up shortly.`,
          Cautions: ['Review recipient list before sending.'],
        };

    this.draft = {
      ...this.draft,
      IsDraftingAI: false,
      BodyPlainText: result.Success && result.BodyPlainText ? result.BodyPlainText : this.draft.BodyPlainText,
    };
    this.statusNotice = result.Success
      ? 'Draft inserted for human review — edit freely before sending.'
      : (result.ErrorMessage ?? 'Unable to generate draft reply.');
    this.Render();
    this.options.OnAfterDraftReply?.(new AfterDraftReplyEventArgs(request, result));
  }

  private async handleSend(): Promise<void> {
    if (!this.draft || this.isSending) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (!validation.CanSend) {
      this.statusNotice = validation.BlockingReason;
      this.Render();
      return;
    }

    const payload = BuildReplySubmission(this.draft, validation);
    const before = new BeforeReplySendEventArgs(payload);
    this.options.OnBeforeReplySend?.(before);
    if (before.Cancel) return;

    this.isSending = true;
    this.Render();

    const result: InboxSendResultModel = this.options.OnSendReply
      ? await this.options.OnSendReply(payload)
      : {
          Success: true,
          ThreadID: payload.ThreadID,
          MessageID: `outbox-${Date.now()}`,
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(
            Date.now() + this.options.Governance.EffectivePolicy.UndoWindowSeconds * 1000,
          ).toISOString(),
          AudienceHash: payload.ExpectedAudienceHash,
        };

    this.isSending = false;
    if (result.Success && this.options.Thread) {
      this.draft = CreateThreadReplyDraft(this.options.Thread, 'reply', this.options.CurrentUserAddress);
      this.statusNotice = 'Queued in Server Undo Outbox.';
    } else if (!result.Success) {
      this.statusNotice = result.ErrorMessage ?? 'Send failed.';
    }
    this.Render();
    this.options.OnAfterReplySend?.(new AfterReplySendEventArgs(payload, result));
  }
}
