/**
 * L1 Vanilla DOM Controller #6: `MJInboxAttachModalController`.
 * Attach-to-Record modal supporting `Private Link` (owner-only default) vs.
 * click-to-redact `Shared Snapshot` with `TextQuoteAnchor` spans, Pre-Flight warnings,
 * and `BaseInboxPromotionSink` selector.
 */

import {
  ApplyClientRedactions,
  DetectRedactableCandidates,
  EvaluatePreflightWarnings,
  NormalizeRedactionText,
  ToggleRedactionCandidate,
  type InboxRedactableCandidate,
} from '../engines/redaction-preflight.engine.js';
import {
  AfterAttachToRecordEventArgs,
  BeforeAttachToRecordEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAttachSubmission,
  InboxPromotionMode,
  InboxPromotionSinkModel,
  InboxPromotionTargetModel,
  InboxRedactionSpanModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
} from './dom-helpers.js';

/** Configuration passed into {@link MJInboxAttachModalController}. */
export interface InboxAttachModalControllerOptions {
  IsOpen: boolean;
  Thread: InboxThreadModel | null;
  Sinks: InboxPromotionSinkModel[];
  Targets: InboxPromotionTargetModel[];
  OnClose?: () => void;
  OnBeforeAttach?: (args: BeforeAttachToRecordEventArgs) => void;
  OnAfterAttach?: (args: AfterAttachToRecordEventArgs) => void;
  OnAttachToRecord?: (submission: InboxAttachSubmission) => Promise<{ Success: boolean; ErrorMessage?: string }>;
}

/** Standalone L1 Vanilla DOM Attach-to-Record & Click-to-Redact modal controller. */
export class MJInboxAttachModalController {
  private container: HTMLElement | null = null;
  private options: InboxAttachModalControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private mode: InboxPromotionMode = 'Private Link';
  private selectedTargetKey = '';
  private selectedSinkDriver = '';
  private redactions: InboxRedactionSpanModel[] = [];
  private acknowledgeWarnings = false;
  private errorMessage: string | null = null;
  private isSubmitting = false;

  constructor(options: InboxAttachModalControllerOptions) {
    this.options = {
      ...options,
      Sinks: [...options.Sinks],
      Targets: [...options.Targets],
    };
    this.resetDefaults();
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxAttachModalControllerOptions>): void {
    const wasOpen = this.options.IsOpen;
    this.options = {
      ...this.options,
      ...next,
      Sinks: next.Sinks ? [...next.Sinks] : this.options.Sinks,
      Targets: next.Targets ? [...next.Targets] : this.options.Targets,
    };
    if (!wasOpen && this.options.IsOpen) {
      this.resetDefaults();
    }
    this.Render();
  }

  public Open(thread: InboxThreadModel): void {
    this.options.Thread = thread;
    this.resetDefaults();
    this.options.IsOpen = true;
    this.Render();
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
    backdrop.dataset['testid'] = 'inbox-attach-modal';

    if (!this.options.IsOpen || !this.options.Thread) {
      this.container.appendChild(backdrop);
      return;
    }

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Attach to Business Record');

    const sourceText = this.getSourceText(this.options.Thread);
    const candidates = DetectRedactableCandidates(sourceText);
    const redactedText = ApplyClientRedactions(sourceText, this.redactions);
    const preflight = EvaluatePreflightWarnings(redactedText, this.options.Thread.IsExternalAudience);

    modal.append(
      this.buildHeader(doc),
      this.buildBody(doc, sourceText, candidates, preflight),
      this.buildFooter(doc, preflight),
    );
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

  private resetDefaults(): void {
    this.mode = 'Private Link';
    this.redactions = [];
    this.acknowledgeWarnings = false;
    this.errorMessage = null;
    const firstTarget = this.options.Targets[0];
    this.selectedTargetKey = firstTarget ? `${firstTarget.EntityID}:${firstTarget.RecordID}` : '';
    this.selectedSinkDriver = this.options.Sinks[0]?.DriverClass ?? 'CoreInboxSnapshot';
  }

  private getSourceText(thread: InboxThreadModel): string {
    const latest = thread.Messages[thread.Messages.length - 1];
    return NormalizeRedactionText(latest?.BodyPlainText ?? thread.Snippet);
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'Attach to Business Record'),
      CreateEl(doc, 'p', 'mj-inbox-modal-sub', 'Owner-private by default · Explicit TextQuoteAnchor click-to-redact for team snapshots.'),
    );
    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-attach-close');
    closeBtn.setAttribute('aria-label', 'Close attach dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(
    doc: Document,
    sourceText: string,
    candidates: ReadonlyArray<InboxRedactableCandidate>,
    preflight: ReturnType<typeof EvaluatePreflightWarnings>,
  ): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');

    // Mode selection grid
    const modeGrid = CreateEl(doc, 'div', 'mj-inbox-mode-grid');
    const privateCard = this.buildModeCard(
      doc,
      'Private Link',
      'Private Link (Owner-Only)',
      'Visible only to you; never exposed on shared record timelines.',
      'inbox-attach-mode-private',
    );
    const sharedCard = this.buildModeCard(
      doc,
      'Shared Snapshot',
      'Shared Snapshot (Team-Visible)',
      'Immutable, click-to-redact snapshot published via Promotion Sink.',
      'inbox-attach-mode-shared',
    );
    modeGrid.append(privateCard, sharedCard);
    body.appendChild(modeGrid);

    // Target record + Promotion Sink selectors
    const formGrid = CreateEl(doc, 'div', 'mj-inbox-form-grid');

    const targetField = CreateEl(doc, 'label', 'mj-inbox-field', 'Target MJ Record');
    const targetSelect = doc.createElement('select');
    targetSelect.className = 'mj-inbox-select';
    targetSelect.dataset['testid'] = 'inbox-attach-target-select';
    for (const target of this.options.Targets) {
      const opt = doc.createElement('option');
      const key = `${target.EntityID}:${target.RecordID}`;
      opt.value = key;
      opt.textContent = `${target.EntityName}: ${target.DisplayName}`;
      opt.selected = key === this.selectedTargetKey;
      targetSelect.appendChild(opt);
    }
    this.listeners.Add(targetSelect, 'change', () => {
      this.selectedTargetKey = targetSelect.value;
    });
    targetField.appendChild(targetSelect);

    const sinkField = CreateEl(doc, 'label', 'mj-inbox-field', 'Promotion Sink (@RegisterClass)');
    const sinkSelect = doc.createElement('select');
    sinkSelect.className = 'mj-inbox-select';
    sinkSelect.dataset['testid'] = 'inbox-attach-sink-select';
    for (const sink of this.options.Sinks) {
      const opt = doc.createElement('option');
      opt.value = sink.DriverClass;
      opt.textContent = `${sink.DisplayName} (${sink.DriverClass})`;
      opt.selected = sink.DriverClass === this.selectedSinkDriver;
      sinkSelect.appendChild(opt);
    }
    this.listeners.Add(sinkSelect, 'change', () => {
      this.selectedSinkDriver = sinkSelect.value;
    });
    sinkField.appendChild(sinkSelect);

    formGrid.append(targetField, sinkField);
    body.appendChild(formGrid);

    // Click-to-redact preview & Pre-Flight checks when Shared Snapshot is selected
    if (this.mode === 'Shared Snapshot') {
      const pfBox = CreateEl(doc, 'div', 'mj-inbox-preflight');
      pfBox.dataset['testid'] = 'inbox-attach-preflight';
      if (preflight.Warnings.length === 0) {
        pfBox.dataset['clean'] = 'true';
        pfBox.textContent = 'Pre-flight clean: zero blocking or sensitive patterns detected.';
      } else {
        pfBox.dataset['severity'] = preflight.HasBlockingWarnings ? 'Blocking' : 'Warning';
        pfBox.textContent = preflight.Warnings.map((w) => `[${w.Severity}] ${w.Message}`).join(' · ');
      }
      body.appendChild(pfBox);

      body.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Click highlighted spans to redact before sharing'));
      body.appendChild(this.buildRedactPreview(doc, sourceText, candidates));

      if (preflight.Warnings.length > 0 && !preflight.HasBlockingWarnings) {
        const ackLabel = CreateEl(doc, 'label', 'mj-inbox-guardrail-ack');
        const checkbox = doc.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = this.acknowledgeWarnings;
        checkbox.dataset['testid'] = 'inbox-attach-ack-warnings';
        this.listeners.Add(checkbox, 'change', () => {
          this.acknowledgeWarnings = checkbox.checked;
          this.Render();
        });
        ackLabel.append(checkbox, doc.createTextNode('Acknowledge pre-flight warnings and publish snapshot'));
        body.appendChild(ackLabel);
      }
    }

    if (this.errorMessage) {
      body.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', this.errorMessage));
    }

    return body;
  }

  private buildModeCard(
    doc: Document,
    mode: InboxPromotionMode,
    title: string,
    desc: string,
    testId: string,
  ): HTMLButtonElement {
    const card = CreateBtn(doc, 'mj-inbox-mode-card', '', testId);
    card.setAttribute('aria-pressed', String(this.mode === mode));
    card.append(
      CreateEl(doc, 'strong', undefined, title),
      CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', desc),
    );
    this.listeners.Add(card, 'click', () => {
      this.mode = mode;
      this.Render();
    });
    return card;
  }

  private buildRedactPreview(
    doc: Document,
    sourceText: string,
    candidates: ReadonlyArray<InboxRedactableCandidate>,
  ): HTMLElement {
    const preview = CreateEl(doc, 'div', 'mj-inbox-redact-preview');
    preview.dataset['testid'] = 'inbox-redact-preview';

    let cursor = 0;
    for (const candidate of candidates) {
      if (candidate.StartOffset < cursor) continue;
      if (candidate.StartOffset > cursor) {
        preview.appendChild(doc.createTextNode(sourceText.slice(cursor, candidate.StartOffset)));
      }
      const isRedacted = this.redactions.some(
        (r) => r.StartOffset === candidate.StartOffset && r.EndOffset === candidate.EndOffset,
      );
      const tokenBtn = CreateBtn(
        doc,
        'mj-inbox-redact-token',
        isRedacted ? candidate.ReplacementLabel : candidate.Exact,
        `inbox-redact-span-${candidate.ID}`,
      );
      tokenBtn.dataset['redacted'] = String(isRedacted);
      this.listeners.Add(tokenBtn, 'click', () => {
        this.redactions = ToggleRedactionCandidate(this.redactions, candidate);
        this.Render();
      });
      preview.appendChild(tokenBtn);
      cursor = candidate.EndOffset;
    }

    if (cursor < sourceText.length) {
      preview.appendChild(doc.createTextNode(sourceText.slice(cursor)));
    }
    return preview;
  }

  private buildFooter(
    doc: Document,
    preflight: ReturnType<typeof EvaluatePreflightWarnings>,
  ): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    const blockedByPreflight =
      this.mode === 'Shared Snapshot' &&
      (preflight.HasBlockingWarnings || (preflight.Warnings.length > 0 && !this.acknowledgeWarnings));

    // MJ Convention: Primary LEFT, Cancel RIGHT
    const confirmBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.mode === 'Shared Snapshot' ? 'Publish Shared Snapshot' : 'Save Private Link',
      'inbox-attach-confirm-btn',
    );
    confirmBtn.disabled = this.isSubmitting || blockedByPreflight || !this.selectedTargetKey;
    this.listeners.Add(confirmBtn, 'click', () => {
      void this.handleConfirm();
    });

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-attach-cancel-btn');
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    actions.append(confirmBtn, cancelBtn);
    footer.append(
      actions,
      CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', `${this.redactions.length} redaction(s) staged`),
    );
    return footer;
  }

  private async handleConfirm(): Promise<void> {
    if (!this.options.Thread || this.isSubmitting) return;
    const target = this.options.Targets.find(
      (t) => `${t.EntityID}:${t.RecordID}` === this.selectedTargetKey,
    );
    if (!target) return;

    const latestMsg = this.options.Thread.Messages[this.options.Thread.Messages.length - 1];
    const submission: InboxAttachSubmission = {
      ThreadID: this.options.Thread.ID,
      MessageID: latestMsg?.ID ?? null,
      TargetEntityID: target.EntityID,
      TargetEntityName: target.EntityName,
      TargetRecordID: target.RecordID,
      Mode: this.mode,
      SinkDriverClass: this.selectedSinkDriver,
      RedactionSpans: this.mode === 'Shared Snapshot' ? [...this.redactions] : [],
      AcknowledgeWarnings: this.acknowledgeWarnings,
    };

    const before = new BeforeAttachToRecordEventArgs(submission);
    this.options.OnBeforeAttach?.(before);
    if (before.Cancel) return;

    this.isSubmitting = true;
    this.errorMessage = null;
    this.Render();

    const result = this.options.OnAttachToRecord
      ? await this.options.OnAttachToRecord(submission)
      : { Success: true };

    this.isSubmitting = false;
    this.options.OnAfterAttach?.(
      new AfterAttachToRecordEventArgs(submission, result.Success, result.ErrorMessage),
    );
    if (result.Success) {
      this.Close();
    } else {
      this.errorMessage = result.ErrorMessage ?? 'Attachment failed.';
      this.Render();
    }
  }
}
