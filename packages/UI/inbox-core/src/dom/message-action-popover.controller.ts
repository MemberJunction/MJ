/**
 * L1 Vanilla DOM Controller: `MJInboxMessageActionPopoverController`.
 * Single shared generic typed input modal/popover rendered for any Axis 5
 * `BaseInboxMessageAction` offer that declares `InputFields` — zero custom UI
 * required per downstream app.
 *
 * Follows MemberJunction UX conventions:
 * - 100% semantic `--mj-*` / `--mj-inbox-*` design tokens
 * - Dialog button placement: Primary Submit on LEFT, Cancel on RIGHT
 * - Strict client-side validation matching server-side validation
 */

import type {
  InboxActionInputFieldModel,
  InboxExecuteMessageActionResult,
  InboxMessageActionOfferModel,
} from '../types/inbox-models.js';
import { ClearEl, CreateBtn, CreateEl, CreateInboxIconButton, InboxDomListenerBag } from './dom-helpers.js';

/** Configuration passed into {@link MJInboxMessageActionPopoverController}. */
export interface InboxMessageActionPopoverOptions {
  OnSubmit?: (
    offer: InboxMessageActionOfferModel,
    threadID: string,
    messageID: string | null,
    inputs: Record<string, unknown>,
  ) => Promise<InboxExecuteMessageActionResult>;
  OnClose?: () => void;
}

/**
 * Shared generic typed-input popover for Axis 5 contextual message actions.
 */
// mj-ui-layers-allow: mounted internally by MJInboxThreadDetailController inside MJInboxWorkspaceController (hosted in @memberjunction/ng-inbox)
export class MJInboxMessageActionPopoverController {
  private container: HTMLElement | null = null;
  private options: InboxMessageActionPopoverOptions;
  private readonly listeners = new InboxDomListenerBag();
  private isDestroyed = false;

  private activeOffer: InboxMessageActionOfferModel | null = null;
  private activeThreadID: string | null = null;
  private activeMessageID: string | null = null;
  private draftValues: Record<string, unknown> = {};
  private isSubmitting = false;
  private errorMessage: string | null = null;
  private sessionSeq = 0;

  constructor(options: InboxMessageActionPopoverOptions = {}) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxMessageActionPopoverOptions>): void {
    this.options = { ...this.options, ...next };
  }

  public GetIsOpen(): boolean {
    return this.activeOffer !== null;
  }

  public Open(
    offer: InboxMessageActionOfferModel,
    threadID: string,
    messageID: string | null = null,
  ): void {
    this.sessionSeq += 1;
    this.activeOffer = offer;
    this.activeThreadID = threadID;
    this.activeMessageID = messageID;
    this.draftValues = this.buildInitialDraftValues(offer.InputFields ?? []);
    this.isSubmitting = false;
    this.errorMessage = null;
    this.Render();
    this.focusFirstControl();
  }

  public Close(force = false): void {
    if (!this.activeOffer) return;
    if (this.isSubmitting && !force) return;
    this.sessionSeq += 1;
    this.isSubmitting = false;
    this.activeOffer = null;
    this.activeThreadID = null;
    this.activeMessageID = null;
    this.draftValues = {};
    this.errorMessage = null;
    this.Render();
    this.options.OnClose?.();
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.sessionSeq += 1;
    this.listeners.Clear();
    this.activeOffer = null;
    this.activeThreadID = null;
    this.activeMessageID = null;
    this.draftValues = {};
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);
    if (!this.activeOffer) return;

    const doc = this.container.ownerDocument;
    const offer = this.activeOffer;

    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop mj-inbox-action-popover-backdrop');
    backdrop.dataset['open'] = 'true';
    backdrop.dataset['testid'] = 'inbox-message-action-popover-backdrop';
    this.listeners.Add(backdrop, 'click', (evt) => {
      if (evt.target === backdrop) {
        this.Close();
      }
    });

    const dialog = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-action-popover');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', offer.Label);
    dialog.dataset['testid'] = 'inbox-message-action-popover';
    dialog.dataset['offerId'] = offer.OfferID;
    dialog.dataset['actionKey'] = offer.ActionKey;

    dialog.appendChild(this.buildHeader(doc, offer));
    dialog.appendChild(this.buildForm(doc, offer));

    backdrop.appendChild(dialog);
    this.container.appendChild(backdrop);

    this.listeners.Add(doc, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key === 'Escape') {
        evt.preventDefault();
        this.Close();
      }
    });
  }

  private buildInitialDraftValues(
    fields: ReadonlyArray<InboxActionInputFieldModel>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      if (field.DefaultValue !== undefined && field.DefaultValue !== null) {
        out[field.Name] = field.DefaultValue;
      } else if (field.Type === 'checkbox') {
        out[field.Name] = false;
      } else if (field.Type === 'select' && field.Options && field.Options.length > 0) {
        out[field.Name] = field.Options[0]!.Value;
      } else {
        out[field.Name] = '';
      }
    }
    return out;
  }

  private buildHeader(doc: Document, offer: InboxMessageActionOfferModel): HTMLElement {
    const head = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-action-popover-title-wrap');

    const titleRow = CreateEl(doc, 'div', 'mj-inbox-action-popover-title-row');
    const icon = CreateEl(doc, 'i', offer.IconClass || 'fa-solid fa-bolt');
    icon.setAttribute('aria-hidden', 'true');
    const title = CreateEl(doc, 'h3', 'mj-inbox-modal-title', offer.Label);
    const appBadge = CreateEl(doc, 'span', 'mj-inbox-action-app-badge', offer.AppName);
    titleRow.append(icon, title, appBadge);
    titleWrap.appendChild(titleRow);

    if (offer.Subtitle) {
      titleWrap.appendChild(CreateEl(doc, 'div', 'mj-inbox-modal-sub', offer.Subtitle));
    }

    const closeBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-xmark',
      'Close action dialog',
      'inbox-message-action-popover-close',
    );
    closeBtn.disabled = this.isSubmitting;
    this.listeners.Add(closeBtn, 'click', () => this.Close());

    head.append(titleWrap, closeBtn);
    return head;
  }

  private buildForm(doc: Document, offer: InboxMessageActionOfferModel): HTMLFormElement {
    const form = doc.createElement('form');
    form.className = 'mj-inbox-action-popover-form';
    this.listeners.Add(form, 'submit', (evt) => {
      evt.preventDefault();
      void this.handleSubmit();
    });

    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body mj-inbox-action-popover-body');
    if (this.errorMessage) {
      const errBanner = CreateEl(doc, 'div', 'mj-inbox-action-popover-error', this.errorMessage);
      errBanner.setAttribute('role', 'alert');
      errBanner.dataset['testid'] = 'inbox-message-action-popover-error';
      body.appendChild(errBanner);
    }

    for (const field of offer.InputFields ?? []) {
      body.appendChild(this.buildFieldRow(doc, field));
    }

    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer mj-inbox-action-popover-footer');
    // MJ Convention: Primary Submit on LEFT, Cancel on RIGHT.
    const submitBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSubmitting ? 'Running…' : 'Run Action',
      'inbox-message-action-popover-submit',
    );
    submitBtn.type = 'submit';
    submitBtn.disabled = this.isSubmitting;

    const cancelBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Cancel',
      'inbox-message-action-popover-cancel',
    );
    cancelBtn.disabled = this.isSubmitting;
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    footer.append(submitBtn, cancelBtn);
    form.append(body, footer);
    return form;
  }

  private buildFieldRow(doc: Document, field: InboxActionInputFieldModel): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-action-field');
    const controlId = `mj-inbox-action-field-${field.Name}`;

    if (field.Type === 'checkbox') {
      const checkLabel = doc.createElement('label');
      checkLabel.className = 'mj-inbox-action-checkbox-label';
      checkLabel.htmlFor = controlId;
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.id = controlId;
      input.checked = Boolean(this.draftValues[field.Name]);
      input.disabled = this.isSubmitting;
      input.dataset['testid'] = `inbox-action-input-${field.Name}`;
      this.listeners.Add(input, 'change', () => {
        this.draftValues[field.Name] = input.checked;
        if (this.errorMessage) {
          this.errorMessage = null;
        }
      });
      const textSpan = CreateEl(
        doc,
        'span',
        undefined,
        field.Required ? `${field.Label} *` : field.Label,
      );
      checkLabel.append(input, textSpan);
      row.appendChild(checkLabel);
      if (field.HelpText) {
        row.appendChild(CreateEl(doc, 'div', 'mj-inbox-action-field-help', field.HelpText));
      }
      return row;
    }

    const label = doc.createElement('label');
    label.className = 'mj-inbox-action-field-label';
    label.htmlFor = controlId;
    label.textContent = field.Required ? `${field.Label} *` : field.Label;
    row.appendChild(label);

    if (field.Type === 'select') {
      const select = doc.createElement('select');
      select.id = controlId;
      select.className = 'mj-inbox-input mj-inbox-action-select';
      select.disabled = this.isSubmitting;
      select.dataset['testid'] = `inbox-action-input-${field.Name}`;
      const currentVal = String(this.draftValues[field.Name] ?? '');
      for (const opt of field.Options ?? []) {
        const optionEl = doc.createElement('option');
        optionEl.value = opt.Value;
        optionEl.textContent = opt.Subtitle ? `${opt.Label} — ${opt.Subtitle}` : opt.Label;
        if (opt.Value === currentVal) {
          optionEl.selected = true;
        }
        select.appendChild(optionEl);
      }
      this.listeners.Add(select, 'change', () => {
        this.draftValues[field.Name] = select.value;
      });
      row.appendChild(select);
    } else if (field.Type === 'textarea') {
      const textarea = doc.createElement('textarea');
      textarea.id = controlId;
      textarea.className = 'mj-inbox-input mj-inbox-action-textarea';
      textarea.rows = 4;
      textarea.placeholder = field.Placeholder ?? '';
      textarea.value = String(this.draftValues[field.Name] ?? '');
      textarea.disabled = this.isSubmitting;
      textarea.dataset['testid'] = `inbox-action-input-${field.Name}`;
      this.listeners.Add(textarea, 'input', () => {
        this.draftValues[field.Name] = textarea.value;
      });
      row.appendChild(textarea);
    } else {
      const input = doc.createElement('input');
      input.id = controlId;
      input.type = field.Type === 'number' ? 'number' : field.Type === 'date' ? 'date' : 'text';
      input.className = 'mj-inbox-input';
      input.placeholder = field.Placeholder ?? '';
      input.value = String(this.draftValues[field.Name] ?? '');
      input.disabled = this.isSubmitting;
      input.dataset['testid'] = `inbox-action-input-${field.Name}`;
      this.listeners.Add(input, 'input', () => {
        this.draftValues[field.Name] =
          field.Type === 'number' ? (input.value === '' ? '' : Number(input.value)) : input.value;
      });
      row.appendChild(input);
    }

    if (field.HelpText) {
      row.appendChild(CreateEl(doc, 'div', 'mj-inbox-action-field-help', field.HelpText));
    }
    return row;
  }

  private validateClientInputs(offer: InboxMessageActionOfferModel): string | null {
    for (const field of offer.InputFields ?? []) {
      const val = this.draftValues[field.Name];
      if (field.Type === 'checkbox') {
        if (field.Required && !val) {
          return `Please confirm "${field.Label}" before continuing.`;
        }
        continue;
      }
      if (field.Type === 'number') {
        if ((val === '' || val === undefined || val === null) && field.Required) {
          return `"${field.Label}" is required.`;
        }
        if (val !== '' && val !== undefined && val !== null && !Number.isFinite(Number(val))) {
          return `"${field.Label}" must be a valid number.`;
        }
        continue;
      }
      const str = typeof val === 'string' ? val.trim() : '';
      if (field.Required && !str) {
        return `"${field.Label}" is required.`;
      }
    }
    return null;
  }

  private async handleSubmit(): Promise<void> {
    if (!this.activeOffer || !this.activeThreadID || this.isSubmitting) return;
    const offer = this.activeOffer;
    const threadID = this.activeThreadID;
    const messageID = this.activeMessageID;
    const submitSession = this.sessionSeq;
    const validationErr = this.validateClientInputs(offer);
    if (validationErr) {
      this.errorMessage = validationErr;
      this.Render();
      this.focusFirstControl();
      return;
    }

    this.isSubmitting = true;
    this.errorMessage = null;
    this.Render();

    try {
      const result = this.options.OnSubmit
        ? await this.options.OnSubmit(offer, threadID, messageID, { ...this.draftValues })
        : {
            Success: true,
            ActionKey: offer.ActionKey,
            OfferID: offer.OfferID,
            RefreshConnectedRecords: false,
            CreatedLinks: [],
          };
      if (this.isDestroyed || submitSession !== this.sessionSeq) return;
      if (result.Success) {
        this.isSubmitting = false;
        this.activeOffer = null;
        this.activeThreadID = null;
        this.activeMessageID = null;
        this.draftValues = {};
        this.errorMessage = null;
        this.Render();
        this.options.OnClose?.();
      } else {
        this.isSubmitting = false;
        this.errorMessage = result.ErrorMessage?.trim() || 'Unable to execute action.';
        this.Render();
        this.focusFirstControl();
      }
    } catch (err) {
      if (this.isDestroyed || submitSession !== this.sessionSeq) return;
      this.isSubmitting = false;
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.Render();
      this.focusFirstControl();
    }
  }

  private focusFirstControl(): void {
    const firstField = this.container?.querySelector<HTMLElement>(
      '.mj-inbox-action-popover-form input:not([disabled]), .mj-inbox-action-popover-form select:not([disabled]), .mj-inbox-action-popover-form textarea:not([disabled])',
    );
    if (firstField) {
      firstField.focus();
      return;
    }
    const fallbackBtn = this.container?.querySelector<HTMLElement>(
      '.mj-inbox-action-popover-footer button:not([disabled])',
    );
    fallbackBtn?.focus();
  }
}
