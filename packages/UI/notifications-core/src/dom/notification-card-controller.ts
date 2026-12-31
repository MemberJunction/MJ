import {
  BuildAgentRequestSubmission,
  ValidateAgentRequestFormValues,
  type AgentRequestFormSubmission,
} from '../agent-request-form-model.js';
import type {
  AgentRequestFormModel,
  AgentRequestFormQuestion,
  NotificationCardAction,
  NotificationCardModel,
} from '../types.js';

const FA_STYLE_PREFIX_PATTERN = /\b(fa-solid|fa-regular|fa-brands|fa-light|fa-thin|fa-duotone|fa-sharp|fas|far|fab|fal|fat|fad)\b/i;

function normalizeFaIconClass(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return 'fa-solid fa-bell';
  }
  if (trimmed.includes('fa-') && !FA_STYLE_PREFIX_PATTERN.test(trimmed)) {
    return `fa-solid ${trimmed}`;
  }
  return trimmed;
}

/** Callbacks emitted by the L1 Vanilla DOM {@link MJAgentRequestFormController}. */
export interface AgentRequestFormCallbacks {
  OnSubmit?: (submission: AgentRequestFormSubmission) => void;
  OnReassignRequested?: (requestId: string) => void;
  OnOpenConversation?: (conversationId: string) => void;
}

/** Callbacks emitted by the L1 Vanilla DOM {@link MJNotificationCardController}. */
export interface NotificationCardCallbacks extends AgentRequestFormCallbacks {
  OnAction?: (action: NotificationCardAction) => void;
}

/**
 * Pure L1 Vanilla DOM controller rendering a compact Agent Request form inside any host
 * (Unified Inbox detail pane, Angular wrapper, React wrapper, or Desktop/Mobile webview).
 * Zero MJ runtime or framework dependencies; semantic `--mj-*` CSS classes only.
 */
export class MJAgentRequestFormController {
  private values: Record<string, unknown> = {};
  private comment = '';
  private errors: Record<string, string> = {};
  private isSaving = false;

  constructor(
    private readonly container: HTMLElement,
    private model: AgentRequestFormModel,
    private readonly callbacks: AgentRequestFormCallbacks = {},
  ) {
    this.seedDefaults(model);
    this.Render();
  }

  public Update(model: AgentRequestFormModel, options?: { IsSaving?: boolean }): void {
    const requestChanged = model.RequestID !== this.model.RequestID;
    this.model = model;
    if (options?.IsSaving !== undefined) {
      this.isSaving = options.IsSaving;
    }
    if (requestChanged) {
      this.values = {};
      this.comment = '';
      this.errors = {};
      this.seedDefaults(model);
    }
    this.Render();
  }

  public SetSaving(saving: boolean): void {
    this.isSaving = saving;
    this.Render();
  }

  public Destroy(): void {
    this.container.replaceChildren();
  }

  public Render(): void {
    const doc = this.container.ownerDocument;
    const root = doc.createElement('div');
    root.className = 'mj-notif-agent-form';
    root.setAttribute('data-mj-ui-layer', 'L1');
    root.setAttribute('data-request-id', this.model.RequestID);
    root.setAttribute('data-request-status', this.model.Status);

    const promptEl = doc.createElement('div');
    promptEl.className = 'mj-notif-agent-prompt';
    promptEl.textContent = this.model.RequestText;
    root.appendChild(promptEl);

    if (!this.model.IsOpen) {
      root.appendChild(this.renderResolvedSummary(doc));
    } else {
      root.appendChild(this.renderInteractiveForm(doc));
    }

    this.container.replaceChildren(root);
  }

  private seedDefaults(model: AgentRequestFormModel): void {
    for (const q of model.Questions) {
      if (q.DefaultValue !== undefined && q.DefaultValue !== null) {
        this.values[q.ID] = q.DefaultValue;
      } else if (q.Kind === 'boolean') {
        this.values[q.ID] = false;
      } else if (q.Kind === 'multiselect') {
        this.values[q.ID] = [];
      }
    }
  }

  private renderResolvedSummary(doc: Document): HTMLElement {
    const box = doc.createElement('div');
    box.className = 'mj-notif-resolved-banner';
    const title = doc.createElement('strong');
    const byPart = this.model.ResponseByName ? ` by ${this.model.ResponseByName}` : '';
    title.textContent = `${this.model.Status}${byPart}`;
    box.appendChild(title);

    if (this.model.ResponseSummary) {
      const summary = doc.createElement('div');
      summary.className = 'mj-notif-resolved-summary';
      summary.textContent = this.model.ResponseSummary;
      box.appendChild(summary);
    }

    if (this.model.FallbackConversationID && this.callbacks.OnOpenConversation) {
      const linkBtn = doc.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'mj-notif-btn mj-notif-btn-ghost';
      linkBtn.textContent = 'View conversation';
      const convId = this.model.FallbackConversationID;
      linkBtn.addEventListener('click', () => this.callbacks.OnOpenConversation?.(convId));
      box.appendChild(linkBtn);
    }
    return box;
  }

  private renderInteractiveForm(doc: Document): HTMLElement {
    const form = doc.createElement('div');
    form.className = 'mj-notif-agent-fields';

    for (const question of this.model.Questions) {
      form.appendChild(this.renderQuestionField(doc, question));
    }

    const commentWrap = doc.createElement('div');
    commentWrap.className = 'mj-notif-field';
    const commentLabel = doc.createElement('label');
    commentLabel.className = 'mj-notif-field-label';
    commentLabel.textContent = this.model.Questions.length > 0 ? 'Additional note (optional)' : 'Response or comment';
    const commentInput = doc.createElement('textarea');
    commentInput.className = 'mj-notif-textarea';
    commentInput.rows = 2;
    commentInput.value = this.comment;
    commentInput.placeholder = 'Add context for the agent...';
    commentInput.disabled = this.isSaving;
    commentInput.addEventListener('input', () => {
      this.comment = commentInput.value;
    });
    commentWrap.appendChild(commentLabel);
    commentWrap.appendChild(commentInput);
    form.appendChild(commentWrap);

    const actions = doc.createElement('div');
    actions.className = 'mj-notif-agent-actions';

    if (this.model.HasApprovalActions) {
      actions.appendChild(this.createDecisionButton(doc, 'Approved', 'Approve', 'mj-notif-btn-primary'));
      actions.appendChild(this.createDecisionButton(doc, 'Rejected', 'Reject', 'mj-notif-btn-danger'));
    } else {
      actions.appendChild(this.createDecisionButton(doc, 'Responded', 'Submit response', 'mj-notif-btn-primary'));
    }

    if (this.model.AllowReassign && this.callbacks.OnReassignRequested) {
      const reassignBtn = doc.createElement('button');
      reassignBtn.type = 'button';
      reassignBtn.className = 'mj-notif-btn mj-notif-btn-ghost';
      reassignBtn.textContent = 'Reassign';
      reassignBtn.disabled = this.isSaving;
      reassignBtn.addEventListener('click', () => this.callbacks.OnReassignRequested?.(this.model.RequestID));
      actions.appendChild(reassignBtn);
    }

    form.appendChild(actions);
    return form;
  }

  private renderQuestionField(doc: Document, q: AgentRequestFormQuestion): HTMLElement {
    const wrap = doc.createElement('div');
    wrap.className = 'mj-notif-field';
    const label = doc.createElement('label');
    label.className = 'mj-notif-field-label';
    label.textContent = q.Required ? `${q.Label} *` : q.Label;
    wrap.appendChild(label);

    if (q.HelpText) {
      const help = doc.createElement('div');
      help.className = 'mj-notif-field-help';
      help.textContent = q.HelpText;
      wrap.appendChild(help);
    }

    wrap.appendChild(this.renderQuestionControl(doc, q));

    if (this.errors[q.ID]) {
      const errEl = doc.createElement('div');
      errEl.className = 'mj-notif-field-error';
      errEl.setAttribute('role', 'alert');
      errEl.textContent = this.errors[q.ID] ?? '';
      wrap.appendChild(errEl);
    }
    return wrap;
  }

  private renderQuestionControl(doc: Document, q: AgentRequestFormQuestion): HTMLElement {
    if (q.Kind === 'textarea') {
      const ta = doc.createElement('textarea');
      ta.className = 'mj-notif-textarea';
      ta.rows = 3;
      ta.value = typeof this.values[q.ID] === 'string' ? (this.values[q.ID] as string) : '';
      ta.placeholder = q.Placeholder ?? '';
      ta.disabled = this.isSaving;
      ta.addEventListener('input', () => {
        this.values[q.ID] = ta.value;
      });
      return ta;
    }

    if (q.Kind === 'boolean') {
      const checkWrap = doc.createElement('label');
      checkWrap.className = 'mj-notif-checkbox-row';
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(this.values[q.ID]);
      cb.disabled = this.isSaving;
      cb.addEventListener('change', () => {
        this.values[q.ID] = cb.checked;
      });
      const text = doc.createElement('span');
      text.textContent = 'Yes';
      checkWrap.appendChild(cb);
      checkWrap.appendChild(text);
      return checkWrap;
    }

    if ((q.Kind === 'select' || q.Kind === 'choice') && q.Options && q.Options.length > 0) {
      if (q.Kind === 'choice') {
        const group = doc.createElement('div');
        group.className = 'mj-notif-choice-group';
        for (const opt of q.Options) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className =
            this.values[q.ID] === opt.Value ? 'mj-notif-choice-btn is-selected' : 'mj-notif-choice-btn';
          btn.textContent = opt.Label;
          btn.disabled = this.isSaving;
          btn.addEventListener('click', () => {
            this.values[q.ID] = opt.Value;
            this.Render();
          });
          group.appendChild(btn);
        }
        return group;
      }

      const sel = doc.createElement('select');
      sel.className = 'mj-notif-select';
      sel.disabled = this.isSaving;
      const blank = doc.createElement('option');
      blank.value = '';
      blank.textContent = q.Placeholder ?? 'Select an option...';
      sel.appendChild(blank);
      for (const opt of q.Options) {
        const o = doc.createElement('option');
        o.value = opt.Value;
        o.textContent = opt.Label;
        o.selected = this.values[q.ID] === opt.Value;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        this.values[q.ID] = sel.value;
      });
      return sel;
    }

    if (q.Kind === 'multiselect' && q.Options && q.Options.length > 0) {
      const box = doc.createElement('div');
      box.className = 'mj-notif-multiselect';
      const selected = new Set<string>(Array.isArray(this.values[q.ID]) ? (this.values[q.ID] as string[]) : []);
      for (const opt of q.Options) {
        const row = doc.createElement('label');
        row.className = 'mj-notif-checkbox-row';
        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selected.has(opt.Value);
        cb.disabled = this.isSaving;
        cb.addEventListener('change', () => {
          if (cb.checked) selected.add(opt.Value);
          else selected.delete(opt.Value);
          this.values[q.ID] = [...selected];
        });
        const span = doc.createElement('span');
        span.textContent = opt.Label;
        row.appendChild(cb);
        row.appendChild(span);
        box.appendChild(row);
      }
      return box;
    }

    const input = doc.createElement('input');
    input.className = 'mj-notif-input';
    input.type = q.Kind === 'number' ? 'number' : q.Kind === 'date' ? 'date' : 'text';
    input.value = this.values[q.ID] !== undefined && this.values[q.ID] !== null ? String(this.values[q.ID]) : '';
    input.placeholder = q.Placeholder ?? '';
    input.disabled = this.isSaving;
    input.addEventListener('input', () => {
      this.values[q.ID] = q.Kind === 'number' && input.value !== '' ? Number(input.value) : input.value;
    });
    return input;
  }

  private createDecisionButton(
    doc: Document,
    decision: 'Approved' | 'Rejected' | 'Responded',
    label: string,
    variantClass: string,
  ): HTMLButtonElement {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = `mj-notif-btn ${variantClass}`;
    btn.textContent = this.isSaving ? 'Saving...' : label;
    btn.disabled = this.isSaving;
    btn.setAttribute('data-decision', decision);
    btn.addEventListener('click', () => this.handleDecision(decision));
    return btn;
  }

  private handleDecision(decision: 'Approved' | 'Rejected' | 'Responded'): void {
    if (decision !== 'Rejected') {
      const validation = ValidateAgentRequestFormValues(this.model, this.values);
      if (!validation.Valid) {
        this.errors = validation.Errors;
        this.Render();
        return;
      }
    }
    this.errors = {};
    const submission = BuildAgentRequestSubmission(decision, this.comment, this.values);
    this.callbacks.OnSubmit?.(submission);
  }
}

/**
 * Pure L1 Vanilla DOM controller rendering any declarative {@link NotificationCardModel}
 * (Standard, Share, Agent Request, or BizApp custom declarative card).
 */
export class MJNotificationCardController {
  private agentFormController: MJAgentRequestFormController | null = null;

  constructor(
    private readonly container: HTMLElement,
    private model: NotificationCardModel,
    private readonly callbacks: NotificationCardCallbacks = {},
  ) {
    this.Render();
  }

  public Update(model: NotificationCardModel, options?: { IsSaving?: boolean }): void {
    this.model = model;
    this.Render(options?.IsSaving);
  }

  public Destroy(): void {
    this.agentFormController?.Destroy();
    this.agentFormController = null;
    this.container.replaceChildren();
  }

  public Render(isSaving?: boolean): void {
    this.agentFormController?.Destroy();
    this.agentFormController = null;

    const doc = this.container.ownerDocument;
    const card = doc.createElement('article');
    card.className = 'mj-notif-card';
    card.setAttribute('data-mj-ui-layer', 'L1');
    card.setAttribute('data-driver-key', this.model.DriverKey);
    card.setAttribute('data-notification-id', this.model.NotificationID);

    // Header
    const header = doc.createElement('header');
    header.className = 'mj-notif-card-header';
    const iconWrap = doc.createElement('span');
    iconWrap.className = 'mj-notif-card-icon';
    const icon = doc.createElement('i');
    icon.className = normalizeFaIconClass(this.model.IconClass);
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);
    header.appendChild(iconWrap);

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'mj-notif-card-title-wrap';
    const h2 = doc.createElement('h2');
    h2.className = 'mj-notif-card-title';
    h2.textContent = this.model.Title;
    titleWrap.appendChild(h2);

    const meta = doc.createElement('div');
    meta.className = 'mj-notif-card-meta';
    meta.textContent = [this.model.Subtitle, this.model.RelativeTime].filter(Boolean).join(' · ');
    titleWrap.appendChild(meta);
    header.appendChild(titleWrap);
    card.appendChild(header);

    // Badges
    if (this.model.Badges.length > 0) {
      const badgeRow = doc.createElement('div');
      badgeRow.className = 'mj-notif-card-badges';
      for (const b of this.model.Badges) {
        const pill = doc.createElement('span');
        pill.className = `mj-notif-badge mj-notif-badge-${b.Tone}`;
        pill.textContent = b.Label;
        badgeRow.appendChild(pill);
      }
      card.appendChild(badgeRow);
    }

    // Resolved / expired banner
    if (this.model.ResolvedBanner) {
      const banner = doc.createElement('div');
      banner.className = 'mj-notif-resolved-banner';
      banner.setAttribute('role', 'status');
      const text = doc.createElement('span');
      const byPart = this.model.ResolvedBanner.ResolvedByName
        ? ` by ${this.model.ResolvedBanner.ResolvedByName}`
        : '';
      text.textContent = `${this.model.ResolvedBanner.Label}${byPart}`;
      banner.appendChild(text);
      card.appendChild(banner);
    }

    // Body
    if (this.model.Body) {
      const body = doc.createElement('div');
      body.className = 'mj-notif-card-body';
      // Text-only safe rendering at L1 (rich HTML/Markdown hosts can layer sanitized renderers)
      body.textContent = this.model.MessageKind === 'html' ? this.model.Preview : this.model.Body;
      card.appendChild(body);
    }

    // Metadata rows
    if (this.model.MetadataRows.length > 0) {
      const dl = doc.createElement('dl');
      dl.className = 'mj-notif-card-kv';
      for (const row of this.model.MetadataRows) {
        const dt = doc.createElement('dt');
        dt.textContent = row.Label;
        const dd = doc.createElement('dd');
        dd.textContent = row.Value;
        dl.appendChild(dt);
        dl.appendChild(dd);
      }
      card.appendChild(dl);
    }

    // Compact Agent Request Form slot
    if (this.model.AgentRequestForm) {
      const formHost = doc.createElement('div');
      formHost.className = 'mj-notif-card-form-host';
      card.appendChild(formHost);
      this.agentFormController = new MJAgentRequestFormController(
        formHost,
        this.model.AgentRequestForm,
        this.callbacks,
      );
      if (isSaving !== undefined) {
        this.agentFormController.SetSaving(isSaving);
      }
    }

    // Actions footer
    const allActions = [
      ...(this.model.PrimaryAction ? [this.model.PrimaryAction] : []),
      ...this.model.SecondaryActions,
    ];
    if (allActions.length > 0) {
      const footer = doc.createElement('footer');
      footer.className = 'mj-notif-card-actions';
      for (const action of allActions) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `mj-notif-btn mj-notif-btn-${action.Variant}`;
        if (action.IconClass) {
          const iconEl = doc.createElement('i');
          iconEl.className = normalizeFaIconClass(action.IconClass);
          iconEl.setAttribute('aria-hidden', 'true');
          btn.appendChild(iconEl);
        }
        const labelSpan = doc.createElement('span');
        labelSpan.textContent = action.Label;
        btn.appendChild(labelSpan);
        btn.disabled = Boolean(action.Disabled);
        btn.setAttribute('data-action-key', action.Key);
        btn.addEventListener('click', () => this.callbacks.OnAction?.(action));
        footer.appendChild(btn);
      }
      card.appendChild(footer);
    }

    this.container.replaceChildren(card);
  }
}
