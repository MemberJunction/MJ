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
  InboxAttachmentModel,
  InboxAudiencePreviewRequest,
  InboxAudiencePreviewResult,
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

type RecipientRoleKey = 'To' | 'CC' | 'BCC';

/** Maximum per-file attachment size enforced client-side (matches server 3 MiB limit). */
const MAX_CLIENT_ATTACHMENT_BYTES = 3 * 1024 * 1024; // 3 MiB per-file ceiling matching Graph inline attachment limit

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
  OnPreviewAudience?: (request: InboxAudiencePreviewRequest) => Promise<InboxAudiencePreviewResult>;
  OnSearchRecipients?: (query: string) => Promise<InboxRecipientCandidate[]>;
}

/** Standalone L1 Vanilla DOM New Message Compose Modal controller. */
export class MJInboxComposeModalController {
  private container: HTMLElement | null = null;
  private options: InboxComposeModalControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private draft: InboxComposerDraftState;
  private queries: Record<RecipientRoleKey, string> = { To: '', CC: '', BCC: '' };
  private remoteSuggestions: Record<RecipientRoleKey, InboxRecipientCandidate[]> = {
    To: [],
    CC: [],
    BCC: [],
  };
  private searchSeq: Record<RecipientRoleKey, number> = { To: 0, CC: 0, BCC: 0 };
  private previewSeq = 0;
  private isPreviewingAudience = false;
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
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
      RecipientCandidates: next.RecipientCandidates
        ? [...next.RecipientCandidates]
        : this.options.RecipientCandidates,
    };

    // Only reset draft when opening fresh from closed state — NEVER clobber an open Compose draft!
    if (!wasOpen && this.options.IsOpen) {
      this.resetDraft();
    } else if (!this.draft.AccountID && this.options.Accounts[0]) {
      this.draft = { ...this.draft, AccountID: this.options.Accounts[0].ID };
    }

    // Skip clobbering active text inputs if the modal is already open and caller only updated background data.
    if (wasOpen && this.options.IsOpen && next.IsOpen === undefined) {
      this.updateSubmitButton();
      return;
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

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public GetDraftSnapshot(): InboxComposerDraftState {
    return { ...this.draft };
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

  private resetDraft(): void {
    this.draft = CreateNewComposeDraft(this.options.Accounts[0]?.ID ?? '');
    this.queries = { To: '', CC: '', BCC: '' };
    this.remoteSuggestions = { To: [], CC: [], BCC: [] };
    this.errorMessage = null;
    this.isSending = false;
    this.isPreviewingAudience = false;
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'New Message'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Dispatched through your connected account with Server Undo Outbox.',
      ),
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
      this.draft = {
        ...this.draft,
        AccountID: select.value,
        ServerAudienceHash: null,
        ExternalAcknowledged: false,
      };
      this.Render();
      void this.refreshAudiencePreview();
    });
    accountField.appendChild(select);
    body.appendChild(accountField);

    // To / CC / BCC People & Organization autocomplete
    body.appendChild(this.buildRecipientSection(doc, 'To', 'To (People / Organizations)'));
    const ccBccGrid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
    ccBccGrid.append(
      this.buildRecipientSection(doc, 'CC', 'CC'),
      this.buildRecipientSection(doc, 'BCC', 'BCC'),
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

    // Attachments picker + staged list
    body.appendChild(this.buildAttachmentsSection(doc));

    if (this.errorMessage) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-preflight', this.errorMessage);
      errEl.dataset['testid'] = 'inbox-compose-error';
      body.appendChild(errEl);
    }

    return body;
  }

  private buildAttachmentsSection(doc: Document): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-field');
    wrap.dataset['testid'] = 'inbox-compose-attachments-section';

    const headerRow = CreateEl(doc, 'div', 'mj-inbox-toast-row');
    headerRow.appendChild(CreateEl(doc, 'span', undefined, 'Attachments'));

    const fileInput = doc.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.style.display = 'none';
    fileInput.dataset['testid'] = 'inbox-compose-attachment-input';
    this.listeners.Add(fileInput, 'change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        void this.addSelectedFiles(fileInput.files);
      }
      fileInput.value = '';
    });

    const addBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '+ Attach files', 'inbox-compose-attach-btn');
    this.listeners.Add(addBtn, 'click', () => {
      fileInput.click();
    });

    headerRow.append(addBtn, fileInput);
    wrap.appendChild(headerRow);

    if (this.draft.Attachments.length > 0) {
      const list = CreateEl(doc, 'div', 'mj-inbox-attachments-row');
      list.dataset['testid'] = 'inbox-compose-attachments';
      for (const att of this.draft.Attachments) {
        const kb = Math.max(1, Math.round(att.SizeBytes / 1024));
        const chip = CreateBtn(
          doc,
          'mj-inbox-chip mj-inbox-chip-link',
          `${att.FileName} (${kb} KB) ×`,
          `inbox-compose-remove-att-${att.ID}`,
        );
        chip.setAttribute('aria-label', `Remove attachment ${att.FileName}`);
        this.listeners.Add(chip, 'click', () => {
          this.draft = {
            ...this.draft,
            Attachments: this.draft.Attachments.filter((a) => !InboxIdsEqual(a.ID, att.ID)),
          };
          this.Render();
        });
        list.appendChild(chip);
      }
      wrap.appendChild(list);
    }

    return wrap;
  }

  private async addSelectedFiles(fileList: FileList): Promise<void> {
    const nextAttachments: InboxAttachmentModel[] = [...this.draft.Attachments];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList.item(i);
      if (!file) continue;
      if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
        this.errorMessage = `Attachment "${file.name}" exceeds the 3 MB per-file limit.`;
        this.Render();
        continue;
      }
      try {
        const base64 = await readFileToBase64(file);
        nextAttachments.push({
          ID: `att-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          FileName: file.name,
          ContentType: file.type || 'application/octet-stream',
          SizeBytes: file.size,
          ContentBase64: base64,
        });
      } catch (err) {
        this.errorMessage = `Failed to read "${file.name}": ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    this.draft = { ...this.draft, Attachments: nextAttachments };
    this.Render();
  }

  private buildRecipientSection(
    doc: Document,
    role: RecipientRoleKey,
    label: string,
  ): HTMLElement {
    const roleLower = role.toLowerCase();
    const wrapper = CreateEl(doc, 'div', 'mj-inbox-field');
    wrapper.appendChild(CreateEl(doc, 'span', undefined, label));

    const existing = this.draft[role];
    if (existing.length > 0) {
      const chipRow = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
      for (const r of existing) {
        const chip = CreateBtn(
          doc,
          r.IsExternal ? 'mj-inbox-chip mj-inbox-chip-ext' : 'mj-inbox-chip mj-inbox-chip-link',
          `${r.Name} <${r.Address}> ×`,
          `inbox-compose-chip-${roleLower}-${r.Address}`,
        );
        this.listeners.Add(chip, 'click', () => {
          this.updateRecipients(
            role,
            this.draft[role].filter((x) => x.Address.toLowerCase() !== r.Address.toLowerCase()),
          );
        });
        chipRow.appendChild(chip);
      }
      wrapper.appendChild(chipRow);
    }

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

    const suggestionsHost = CreateEl(doc, 'div');

    this.listeners.Add(input, 'input', () => {
      this.queries[role] = input.value;
      this.renderSuggestionsList(doc, role, suggestionsHost);
      this.triggerRemoteRecipientSearch(doc, role, input.value, suggestionsHost);
    });

    const commitTypedRecipients = () => {
      const raw = input.value.trim();
      if (!raw) return;
      const parsed = ParseRecipientInput(
        raw,
        role,
        this.options.Governance.EffectivePolicy.InternalDomains,
      );
      if (parsed.length === 0) return;
      const merged = [...this.draft[role]];
      for (const p of parsed) {
        if (!merged.some((x) => x.Address.toLowerCase() === p.Address.toLowerCase())) {
          merged.push(p);
        }
      }
      this.queries[role] = '';
      this.remoteSuggestions[role] = [];
      this.updateRecipients(role, merged);
    };

    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Enter' && input.value.trim()) {
        keyEvt.preventDefault();
        commitTypedRecipients();
      }
    });

    this.listeners.Add(input, 'change', () => {
      if (input.value.includes('@')) {
        commitTypedRecipients();
      }
    });

    wrapper.appendChild(input);
    this.renderSuggestionsList(doc, role, suggestionsHost);
    wrapper.appendChild(suggestionsHost);

    return wrapper;
  }

  private triggerRemoteRecipientSearch(
    doc: Document,
    role: RecipientRoleKey,
    rawQuery: string,
    suggestionsHost: HTMLElement,
  ): void {
    if (!this.options.OnSearchRecipients) return;
    const trimmed = rawQuery.trim();
    const seq = ++this.searchSeq[role];
    if (trimmed.length < 2) {
      this.remoteSuggestions[role] = [];
      return;
    }
    void this.options
      .OnSearchRecipients(trimmed)
      .then((results) => {
        if (seq !== this.searchSeq[role]) return;
        this.remoteSuggestions[role] = results;
        this.renderSuggestionsList(doc, role, suggestionsHost);
      })
      .catch(() => {
        // Non-fatal autocomplete search failure falls back to local candidates.
      });
  }

  private renderSuggestionsList(
    doc: Document,
    role: RecipientRoleKey,
    host: HTMLElement,
  ): void {
    ClearEl(host);
    const query = this.queries[role].trim();
    if (!query) return;

    const combined = mergeCandidateLists(this.options.RecipientCandidates, this.remoteSuggestions[role]);
    const exclude = [...this.draft.To, ...this.draft.CC, ...this.draft.BCC].map((r) => r.Address);
    const matches = FilterRecipientCandidates(combined, query, exclude);
    if (matches.length === 0) return;

    const roleLower = role.toLowerCase();
    const list = CreateEl(doc, 'div', 'mj-inbox-recipient-suggestions');
    list.dataset['testid'] =
      role === 'To' ? 'inbox-compose-suggestions' : `inbox-compose-suggestions-${roleLower}`;
    for (const candidate of matches) {
      const meta = [candidate.Organization, candidate.EntityName].filter(Boolean).join(' · ');
      const testId =
        role === 'To'
          ? `inbox-compose-suggest-${candidate.ID}`
          : `inbox-compose-suggest-${roleLower}-${candidate.ID}`;
      const btn = CreateBtn(
        doc,
        'mj-inbox-suggestion-btn',
        `${candidate.Name} (${candidate.Address})${meta ? ` · ${meta}` : ''}`,
        testId,
      );
      this.listeners.Add(btn, 'click', () => {
        this.queries[role] = '';
        this.remoteSuggestions[role] = [];
        this.updateRecipients(role, [
          ...this.draft[role],
          {
            Name: candidate.Name,
            Address: candidate.Address,
            Role: role,
            IsExternal: candidate.IsExternal,
          },
        ]);
      });
      list.appendChild(btn);
    }
    host.appendChild(list);
  }

  private updateRecipients(role: RecipientRoleKey, nextList: InboxComposerDraftState['To']): void {
    this.draft = {
      ...this.draft,
      [role]: nextList,
      ExternalAcknowledged: false,
      ServerAudienceHash: null,
    };
    this.Render();
    void this.refreshAudiencePreview();
  }

  private async refreshAudiencePreview(): Promise<void> {
    if (!this.options.OnPreviewAudience) return;
    const allRecipients = [...this.draft.To, ...this.draft.CC, ...this.draft.BCC];
    if (allRecipients.length === 0 || !this.draft.AccountID.trim()) {
      return;
    }

    const seq = ++this.previewSeq;
    const expectedAccount = this.draft.AccountID;
    this.isPreviewingAudience = true;
    try {
      const res = await this.options.OnPreviewAudience({
        AccountID: expectedAccount,
        MessageKind: 'Original',
        Recipients: allRecipients,
      });
      if (seq !== this.previewSeq) return;
      if (this.draft.AccountID !== expectedAccount) return;
      if (res.Success) {
        this.draft = {
          ...this.draft,
          To: res.Recipients.filter((r) => (r.Role ?? 'To') === 'To'),
          CC: res.Recipients.filter((r) => r.Role === 'CC'),
          BCC: res.Recipients.filter((r) => r.Role === 'BCC'),
          ServerAudienceHash: res.AudienceHash ?? null,
        };
      }
    } catch {
      // Fall back to two-step server AudienceHash confirmation on send.
    } finally {
      if (seq === this.previewSeq) {
        this.isPreviewingAudience = false;
        this.Render();
      }
    }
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
    const hashLabel = this.isPreviewingAudience
      ? 'Verifying audience...'
      : validation.EffectiveAudienceHash
        ? `AudienceHash: ${validation.EffectiveAudienceHash.slice(0, 12)}`
        : 'Audience: verified on send';
    footer.append(actions, CreateEl(doc, 'span', 'mj-inbox-mono-tag', hashLabel));
    return footer;
  }

  private updateSubmitButton(): void {
    const btn = this.container?.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-compose-send-btn"]',
    );
    if (!btn) return;
    const validation = ValidateComposerDraft(this.draft, this.options.Governance);
    btn.disabled = this.isSending || !validation.CanSend;
  }

  private async handleSend(): Promise<void> {
    if (this.isSending) return;
    let validation = ValidateComposerDraft(this.draft, this.options.Governance);
    if (!validation.CanSend) {
      this.errorMessage = validation.BlockingReason;
      this.Render();
      return;
    }

    // Fetch a fresh server HMAC AudienceHash before external sends when none is cached yet.
    if (validation.HasExternalRecipients && !validation.EffectiveAudienceHash && this.options.OnPreviewAudience) {
      await this.refreshAudiencePreview();
      validation = ValidateComposerDraft(this.draft, this.options.Governance);
      if (!validation.CanSend) {
        this.errorMessage = validation.BlockingReason;
        this.Render();
        return;
      }
    }

    const payload = BuildComposeSubmission(this.draft, validation);
    const before = new BeforeSendMessageEventArgs(payload);
    this.options.OnBeforeSendMessage?.(before);
    if (before.Cancel) return;

    this.isSending = true;
    this.errorMessage = null;
    this.Render();

    let result: InboxSendResultModel;
    try {
      result = this.options.OnSendMessage
        ? await this.options.OnSendMessage(payload)
        : {
            Success: true,
            MessageID: `compose-${Date.now()}`,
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
    this.options.OnAfterSendMessage?.(new AfterSendMessageEventArgs(payload, result));
    if (result.Success) {
      this.resetDraft();
      this.Close();
    } else {
      if (result.AudienceHash) {
        this.draft = {
          ...this.draft,
          ServerAudienceHash: result.AudienceHash,
          ExternalAcknowledged: false,
        };
        this.errorMessage = `${result.ErrorMessage ?? 'Please confirm the verified external audience'} — re-check Acknowledge external audience and click Send again.`;
      } else {
        this.errorMessage = result.ErrorMessage ?? 'Failed to queue message.';
      }
      this.Render();
    }
  }
}

function mergeCandidateLists(
  local: ReadonlyArray<InboxRecipientCandidate>,
  remote: ReadonlyArray<InboxRecipientCandidate>,
): InboxRecipientCandidate[] {
  const seen = new Set<string>();
  const out: InboxRecipientCandidate[] = [];
  for (const item of [...remote, ...local]) {
    const key = item.Address.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

async function readFileToBase64(file: File): Promise<string> {
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    if (typeof btoa === 'function') {
      return btoa(binary);
    }
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read attachment file.'));
    reader.readAsDataURL(file);
  });
}
