/**
 * L1 Vanilla DOM Controller #4: `MJInboxComposeModalController`.
 * Brand-new Compose modal with Connected Account picker, To/CC/BCC People & Organization
 * autocomplete, Subject, Body, External-Audience Guardrail, and 10s Server Undo Outbox.
 */

import {
  BuildComposeSubmission,
  CreateNewComposeDraft,
  FilterRecipientCandidates,
  ParseRecipientInput,
  ValidateComposerDraft,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
import {
  AfterSendMessageEventArgs,
  BeforeSendMessageEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAccountModel,
  InboxComposeSubmission,
  InboxEffectiveGovernanceState,
  InboxRecipientCandidate,
  InboxSendResultModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
  InboxIdsEqual,
} from './dom-helpers.js';

/** Configuration passed into {@link MJInboxComposeModalController}. */
export interface InboxComposeModalControllerOptions {
  IsOpen: boolean;
  Accounts: InboxAccountModel[];
  RecipientCandidates: InboxRecipientCandidate[];
  Governance: InboxEffectiveGovernanceState;
  OnClose?: () => void;
  OnBeforeSendMessage?: (args: BeforeSendMessageEventArgs) => void;
  OnAfterSendMessage?: (args: AfterSendMessageEventArgs) => void;
  OnSendMessage?: (payload: InboxComposeSubmission) => Promise<InboxSendResultModel>;
}

/** Standalone L1 Vanilla DOM New Message Compose Modal controller. */
export class MJInboxComposeModalController {
  private container: HTMLElement | null = null;
  private options: InboxComposeModalControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private draft: InboxComposerDraftState;
  private recipientQuery = '';
  private errorMessage: string | null = null;
  private isSending = false;

  constructor(options: InboxComposeModalControllerOptions) {
    this.options = {
      ...options,
      Accounts: [...options.Accounts],
      RecipientCandidates: [...options.RecipientCandidates],
    };
    this.draft = CreateNewComposeDraft(options.Accounts[0]?.ID ?? '');
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxComposeModalControllerOptions>): void {
    const wasOpen = this.options.IsOpen;
    this.options = {
      ...this.options,
      ...next,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
      RecipientCandidates: next.RecipientCandidates
        ? [...next.RecipientCandidates]
        : this.options.RecipientCandidates,
    };
    if (!wasOpen && this.options.IsOpen) {
      this.draft = CreateNewComposeDraft(this.options.Accounts[0]?.ID ?? '');
      this.recipientQuery = '';
      this.errorMessage = null;
    }
    this.Render();
  }

  public Open(): void {
    this.Update({ IsOpen: true });
  }

  public Close(): void {
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.();
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = 'inbox-compose-modal';

    if (!this.options.IsOpen) {
      this.container.appendChild(backdrop);
      return;
    }

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Compose new message');

    modal.append(this.buildHeader(doc), this.buildBody(doc), this.buildFooter(doc));
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'New Message'),
      CreateEl(doc, 'p', 'mj-inbox-modal-sub', 'Dispatched through your connected account with 10s Server Undo Outbox.'),
    );
    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-compose-close');
    closeBtn.setAttribute('aria-label', 'Close compose dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(doc: Document): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');

    // Account picker
    const accountField = CreateEl(doc, 'label', 'mj-inbox-field', 'From Account');
    const select = doc.createElement('select');
    select.className = 'mj-inbox-select';
    select.dataset['testid'] = 'inbox-compose-account-select';
    for (const acct of this.options.Accounts) {
      const opt = doc.createElement('option');
      opt.value = acct.ID;
      opt.textContent = `${acct.DisplayLabel} (${acct.AddressOrHandle})`;
      opt.selected = InboxIdsEqual(acct.ID, this.draft.AccountID);
      select.appendChild(opt);
    }
    this.listeners.Add(select, 'change', () => {
      this.draft = { ...this.draft, AccountID: select.value };
      this.updateSubmitButton();
    });
    accountField.appendChild(select);
    body.appendChild(accountField);

    // To / People & Org autocomplete
    body.appendChild(this.buildRecipientSection(doc));

    // CC / BCC row
    const ccBccGrid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
    ccBccGrid.append(
      this.buildSimpleAddressField(doc, 'CC', 'inbox-compose-cc', this.draft.CC, (parsed) => {
        this.draft = { ...this.draft, CC: parsed, ExternalAcknowledged: false };
        this.Render();
      }),
      this.buildSimpleAddressField(doc, 'BCC', 'inbox-compose-bcc', this.draft.BCC, (parsed) => {
        this.draft = { ...this.draft, BCC: parsed, ExternalAcknowledged: false };
        this.Render();
      }),
    );
    body.appendChild(ccBccGrid);

    // Subject
    const subjectField = CreateEl(doc, 'label', 'mj-inbox-field', 'Subject');
    const subjectInput = doc.createElement('input');
    subjectInput.type = 'text';
    subjectInput.className = 'mj-inbox-input';
    subjectInput.dataset['testid'] = 'inbox-compose-subject';
    subjectInput.placeholder = 'Subject...';
    subjectInput.value = this.draft.Subject;
    this.listeners.Add(subjectInput, 'input', () => {
      this.draft = { ...this.draft, Subject: subjectInput.value };
      this.updateSubmitButton();
    });
    subjectField.appendChild(subjectInput);
    body.appendChild(subjectField);

    // External guardrail if external recipients exist
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (validation.RequiresExternalAck) {
      const guardrail = CreateEl(doc, 'div', 'mj-inbox-guardrail');
      guardrail.dataset['testid'] = 'inbox-compose-external-guardrail';
      guardrail.appendChild(
        CreateEl(
          doc,
          'span',
          undefined,
          `External audience (${validation.ExternalRecipients.map((r) => r.Address).join(', ')}). Confirm before queuing.`,
        ),
      );
      const ackLabel = CreateEl(doc, 'label', 'mj-inbox-guardrail-ack');
      const ack = doc.createElement('input');
      ack.type = 'checkbox';
      ack.checked = this.draft.ExternalAcknowledged;
      ack.dataset['testid'] = 'inbox-compose-external-ack';
      this.listeners.Add(ack, 'change', () => {
        this.draft = { ...this.draft, ExternalAcknowledged: ack.checked };
        this.updateSubmitButton();
      });
      ackLabel.append(ack, doc.createTextNode('Acknowledge external audience'));
      guardrail.appendChild(ackLabel);
      body.appendChild(guardrail);
    }

    // Message body
    const bodyField = CreateEl(doc, 'label', 'mj-inbox-field', 'Message');
    const textarea = doc.createElement('textarea');
    textarea.className = 'mj-inbox-textarea';
    textarea.dataset['testid'] = 'inbox-compose-body';
    textarea.placeholder = 'Write your message...';
    textarea.value = this.draft.BodyPlainText;
    this.listeners.Add(textarea, 'input', () => {
      this.draft = { ...this.draft, BodyPlainText: textarea.value };
      this.updateSubmitButton();
    });
    bodyField.appendChild(textarea);
    body.appendChild(bodyField);

    if (this.errorMessage) {
      body.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', this.errorMessage));
    }

    return body;
  }

  private buildRecipientSection(doc: Document): HTMLElement {
    const wrapper = CreateEl(doc, 'div', 'mj-inbox-field');
    wrapper.appendChild(CreateEl(doc, 'span', undefined, 'To (People / Organizations)'));

    if (this.draft.To.length > 0) {
      const chipRow = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
      for (const r of this.draft.To) {
        const chip = CreateBtn(
          doc,
          r.IsExternal ? 'mj-inbox-chip mj-inbox-chip-ext' : 'mj-inbox-chip mj-inbox-chip-link',
          `${r.Name} <${r.Address}> ×`,
        );
        this.listeners.Add(chip, 'click', () => {
          this.draft = {
            ...this.draft,
            To: this.draft.To.filter((x) => x.Address !== r.Address),
            ExternalAcknowledged: false,
          };
          this.Render();
        });
        chipRow.appendChild(chip);
      }
      wrapper.appendChild(chipRow);
    }

    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.dataset['testid'] = 'inbox-compose-to-input';
    input.placeholder = 'Search People/Organizations or type an email and press Enter...';
    input.value = this.recipientQuery;
    this.listeners.Add(input, 'input', () => {
      this.recipientQuery = input.value;
      this.renderSuggestionsList(doc, suggestionsHost);
    });
    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Enter' && input.value.trim()) {
        keyEvt.preventDefault();
        const parsed = ParseRecipientInput(
          input.value,
          'To',
          this.options.Governance.EffectivePolicy.InternalDomains,
        );
        const merged = [...this.draft.To];
        for (const p of parsed) {
          if (!merged.some((x) => x.Address === p.Address)) merged.push(p);
        }
        this.draft = { ...this.draft, To: merged, ExternalAcknowledged: false };
        this.recipientQuery = '';
        this.Render();
      }
    });
    wrapper.appendChild(input);

    const suggestionsHost = CreateEl(doc, 'div');
    this.renderSuggestionsList(doc, suggestionsHost);
    wrapper.appendChild(suggestionsHost);

    return wrapper;
  }

  private renderSuggestionsList(doc: Document, host: HTMLElement): void {
    ClearEl(host);
    if (!this.recipientQuery.trim()) return;
    const matches = FilterRecipientCandidates(
      this.options.RecipientCandidates,
      this.recipientQuery,
      this.draft.To.map((r) => r.Address),
    );
    if (matches.length === 0) return;

    const list = CreateEl(doc, 'div', 'mj-inbox-recipient-suggestions');
    list.dataset['testid'] = 'inbox-compose-suggestions';
    for (const candidate of matches) {
      const btn = CreateBtn(
        doc,
        'mj-inbox-suggestion-btn',
        `${candidate.Name} (${candidate.Address})${candidate.Organization ? ` · ${candidate.Organization}` : ''}`,
        `inbox-compose-suggest-${candidate.ID}`,
      );
      this.listeners.Add(btn, 'click', () => {
        this.draft = {
          ...this.draft,
          To: [
            ...this.draft.To,
            {
              Name: candidate.Name,
              Address: candidate.Address,
              Role: 'To',
              IsExternal: candidate.IsExternal,
            },
          ],
          ExternalAcknowledged: false,
        };
        this.recipientQuery = '';
        this.Render();
      });
      list.appendChild(btn);
    }
    host.appendChild(list);
  }

  private buildSimpleAddressField(
    doc: Document,
    label: string,
    testId: string,
    existing: InboxComposerDraftState['CC'],
    onChange: (parsed: InboxComposerDraftState['CC']) => void,
  ): HTMLElement {
    const field = CreateEl(doc, 'label', 'mj-inbox-field', label);
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input';
    input.dataset['testid'] = testId;
    input.placeholder = `${label} emails...`;
    input.value = existing.map((r) => r.Address).join(', ');
    this.listeners.Add(input, 'change', () => {
      onChange(
        ParseRecipientInput(
          input.value,
          label === 'CC' ? 'CC' : 'BCC',
          this.options.Governance.EffectivePolicy.InternalDomains,
        ),
      );
    });
    field.appendChild(input);
    return field;
  }

  private buildFooter(doc: Document): HTMLElement {
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');

    // MJ Convention: Primary action on LEFT, Cancel on RIGHT
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const sendBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSending
        ? 'Queueing...'
        : `Send (${this.options.Governance.EffectivePolicy.UndoWindowSeconds}s Undo)`,
      'inbox-compose-send-btn',
    );
    sendBtn.disabled = this.isSending || !validation.CanSend;
    this.listeners.Add(sendBtn, 'click', () => {
      void this.handleSend();
    });

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-compose-cancel-btn');
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    actions.append(sendBtn, cancelBtn);
    footer.append(
      actions,
      CreateEl(doc, 'span', 'mj-inbox-mono-tag', `AudienceHash: ${validation.EffectiveAudienceHash.slice(0, 12)}`),
    );
    return footer;
  }

  private updateSubmitButton(): void {
    const btn = this.container?.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]');
    if (!btn) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    btn.disabled = this.isSending || !validation.CanSend;
  }

  private async handleSend(): Promise<void> {
    if (this.isSending) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (!validation.CanSend) {
      this.errorMessage = validation.BlockingReason;
      this.Render();
      return;
    }

    const payload = BuildComposeSubmission(this.draft, validation);
    const before = new BeforeSendMessageEventArgs(payload);
    this.options.OnBeforeSendMessage?.(before);
    if (before.Cancel) return;

    this.isSending = true;
    this.errorMessage = null;
    this.Render();

    const result: InboxSendResultModel = this.options.OnSendMessage
      ? await this.options.OnSendMessage(payload)
      : {
          Success: true,
          MessageID: `compose-${Date.now()}`,
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(
            Date.now() + this.options.Governance.EffectivePolicy.UndoWindowSeconds * 1000,
          ).toISOString(),
          AudienceHash: payload.ExpectedAudienceHash,
        };

    this.isSending = false;
    this.options.OnAfterSendMessage?.(new AfterSendMessageEventArgs(payload, result));
    if (result.Success) {
      this.Close();
    } else {
      this.errorMessage = result.ErrorMessage ?? 'Failed to queue message.';
      this.Render();
    }
  }
}
