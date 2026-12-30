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
  GetLatestRealInboxMessage,
  IsRealInboxMessage,
} from '../engines/stream-state.engine.js';
import {
  AfterAttachToRecordEventArgs,
  BeforeAttachToRecordEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAttachSubmission,
  InboxMessageModel,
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
  FormatFriendlyEntityName,
  FormatFriendlyPromotionSinkLabel,
  InboxDomListenerBag,
  InboxIdsEqual,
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
  OnSearchTargets?: (query: string) => Promise<InboxPromotionTargetModel[]>;
}

/** Standalone L1 Vanilla DOM Attach-to-Record & Click-to-Redact modal controller. */
export class MJInboxAttachModalController {
  private container: HTMLElement | null = null;
  private options: InboxAttachModalControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private mode: InboxPromotionMode = 'Private Link';
  private selectedTargetKey = '';
  private selectedSinkDriver = '';
  private targetSearchQuery = '';
  private searchedTargets: InboxPromotionTargetModel[] = [];
  private searchSeq = 0;
  private redactions: InboxRedactionSpanModel[] = [];
  private acknowledgeWarnings = false;
  private errorMessage: string | null = null;
  private contentChangedNotice: string | null = null;
  private openedThreadID: string | null = null;
  private targetMessageID: string | null = null;
  private targetMessageBodyNormalized: string | null = null;
  private targetThreadExternalAudience: boolean | null = null;
  private targetMessageUnavailable = false;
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
    const prevThread = this.options.Thread;
    const threadProvided = next.Thread !== undefined;
    this.options = {
      ...this.options,
      ...next,
      Thread: threadProvided ? next.Thread! : this.options.Thread,
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      Sinks: next.Sinks ? [...next.Sinks] : this.options.Sinks,
      Targets: next.Targets ? [...next.Targets] : this.options.Targets,
    };
    if (!wasOpen && this.options.IsOpen) {
      this.resetDefaults();
    } else if (wasOpen && !this.options.IsOpen) {
      this.searchSeq++;
      this.clearPinnedTarget();
    } else if (wasOpen && this.options.IsOpen) {
      if (threadProvided) {
        this.reconcileTargetMessageOnRefresh(prevThread, this.options.Thread);
      }
      if (!this.selectedTargetKey) {
        const firstTarget = this.getAvailableTargets()[0];
        if (firstTarget) {
          this.selectedTargetKey = `${firstTarget.EntityID}:${firstTarget.RecordID}`;
        }
      }
    }
    this.Render();
  }

  public Open(thread: InboxThreadModel): void {
    this.options.Thread = thread;
    this.options.IsOpen = true;
    this.resetDefaults();
    this.Render();
  }

  public Close(): void {
    this.options.IsOpen = false;
    this.searchSeq++;
    this.clearPinnedTarget();
    this.Render();
    this.options.OnClose?.();
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public GetThreadID(): string | null {
    return this.options.Thread?.ID ?? this.openedThreadID;
  }

  public GetTargetMessageID(): string | null {
    return this.targetMessageUnavailable ? null : this.targetMessageID;
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = 'inbox-attach-modal';

    if (!this.options.IsOpen || (!this.options.Thread && !this.targetMessageUnavailable)) {
      this.container.appendChild(backdrop);
      return;
    }

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Attach to Business Record');

    const targetMessage = this.resolveTargetMessage();
    const sourceText = this.getSourceText(targetMessage);
    const candidates = targetMessage ? DetectRedactableCandidates(sourceText) : [];
    const preflight = this.evaluateTargetPreflight(targetMessage);

    modal.append(
      this.buildHeader(doc),
      this.buildBody(doc, targetMessage, sourceText, candidates, preflight),
      this.buildFooter(doc, targetMessage, preflight),
    );
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);
  }

  public Destroy(): void {
    this.searchSeq++;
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
    this.contentChangedNotice = null;
    this.targetSearchQuery = '';
    this.searchedTargets = [];
    this.searchSeq++;
    this.openedThreadID = this.options.Thread?.ID ?? null;
    this.pinTargetMessage(GetLatestRealInboxMessage(this.options.Thread), this.options.Thread);
    const firstTarget = this.getAvailableTargets()[0];
    this.selectedTargetKey = firstTarget ? `${firstTarget.EntityID}:${firstTarget.RecordID}` : '';
    this.selectedSinkDriver = this.options.Sinks[0]?.DriverClass ?? 'CoreInboxSnapshot';
  }

  private clearPinnedTarget(): void {
    this.openedThreadID = null;
    this.targetMessageID = null;
    this.targetMessageBodyNormalized = null;
    this.targetThreadExternalAudience = null;
    this.targetMessageUnavailable = false;
    this.contentChangedNotice = null;
  }

  private pinTargetMessage(
    message: InboxMessageModel | null,
    thread: InboxThreadModel | null,
  ): void {
    if (message && thread) {
      this.targetMessageID = message.ID;
      this.targetMessageBodyNormalized = NormalizeRedactionText(message.BodyPlainText ?? '');
      this.targetThreadExternalAudience = Boolean(thread.IsExternalAudience);
    } else {
      this.targetMessageID = null;
      this.targetMessageBodyNormalized = null;
      this.targetThreadExternalAudience = thread ? Boolean(thread.IsExternalAudience) : null;
    }
    this.targetMessageUnavailable = false;
    this.contentChangedNotice = null;
  }

  private resolveTargetMessage(): InboxMessageModel | null {
    if (this.targetMessageUnavailable || !this.options.Thread || !this.targetMessageID) {
      return null;
    }
    const recorded =
      this.options.Thread.Messages.find((m) => InboxIdsEqual(m.ID, this.targetMessageID)) ?? null;
    if (!recorded || !IsRealInboxMessage(recorded)) {
      return null;
    }
    return recorded;
  }

  private reconcileTargetMessageOnRefresh(
    prevThread: InboxThreadModel | null,
    nextThread: InboxThreadModel | null,
  ): void {
    if (this.targetMessageUnavailable) {
      return;
    }

    if (!this.targetMessageID) {
      const latest = GetLatestRealInboxMessage(nextThread);
      if (latest && nextThread) {
        this.redactions = [];
        this.acknowledgeWarnings = false;
        this.errorMessage = null;
        this.openedThreadID = nextThread.ID;
        this.pinTargetMessage(latest, nextThread);
      } else {
        this.targetThreadExternalAudience = nextThread ? Boolean(nextThread.IsExternalAudience) : null;
      }
      return;
    }

    const threadSwapped = Boolean(
      prevThread && nextThread && !InboxIdsEqual(prevThread.ID, nextThread.ID),
    );
    const recorded =
      !threadSwapped && nextThread
        ? (nextThread.Messages.find((m) => InboxIdsEqual(m.ID, this.targetMessageID)) ?? null)
        : null;

    if (!recorded || !IsRealInboxMessage(recorded)) {
      this.targetMessageUnavailable = true;
      this.redactions = [];
      this.acknowledgeWarnings = false;
      this.contentChangedNotice = null;
      this.errorMessage = null;
      return;
    }

    const nextBody = NormalizeRedactionText(recorded.BodyPlainText ?? '');
    const nextExternal = Boolean(nextThread!.IsExternalAudience);
    const bodyChanged =
      this.targetMessageBodyNormalized !== null && nextBody !== this.targetMessageBodyNormalized;
    const audienceChanged =
      this.targetThreadExternalAudience !== null &&
      nextExternal !== this.targetThreadExternalAudience;

    if (bodyChanged || audienceChanged) {
      this.targetMessageBodyNormalized = nextBody;
      this.targetThreadExternalAudience = nextExternal;
      this.redactions = [];
      this.acknowledgeWarnings = false;
      this.errorMessage = null;
      this.contentChangedNotice = this.buildContentChangedNotice(bodyChanged, audienceChanged);
    }
  }

  private buildContentChangedNotice(bodyChanged: boolean, audienceChanged: boolean): string {
    if (bodyChanged && audienceChanged) {
      return 'This message content and thread audience changed while the dialog was open. Staged redactions and warning acknowledgement were cleared — please review again before sharing.';
    }
    if (bodyChanged) {
      return 'This message content changed while the dialog was open. Staged redactions and warning acknowledgement were cleared — please review again before sharing.';
    }
    return 'The thread audience changed while the dialog was open. Staged redactions and warning acknowledgement were cleared — please review again before sharing.';
  }

  private evaluateTargetPreflight(
    targetMessage: InboxMessageModel | null,
  ): ReturnType<typeof EvaluatePreflightWarnings> {
    if (!targetMessage || !this.options.Thread) {
      return { Warnings: [], HasBlockingWarnings: false };
    }
    const sourceText = this.getSourceText(targetMessage);
    const redactedText = ApplyClientRedactions(sourceText, this.redactions);
    return EvaluatePreflightWarnings(redactedText, this.options.Thread.IsExternalAudience);
  }

  private isConfirmBlockedByPreflight(
    preflight: ReturnType<typeof EvaluatePreflightWarnings>,
  ): boolean {
    return (
      this.mode === 'Shared Snapshot' &&
      (preflight.HasBlockingWarnings || (preflight.Warnings.length > 0 && !this.acknowledgeWarnings))
    );
  }

  private getAvailableTargets(): InboxPromotionTargetModel[] {
    const byKey = new Map<string, InboxPromotionTargetModel>();
    const add = (target: InboxPromotionTargetModel) => {
      if (!target.EntityID || !target.RecordID) return;
      const key = `${target.EntityID.toLowerCase()}:${target.RecordID.toLowerCase()}`;
      if (!byKey.has(key)) {
        byKey.set(key, target);
      }
    };
    if (this.options.Thread) {
      for (const link of this.options.Thread.EntityLinks) {
        if (link.State === 'Dismissed' || link.State === 'Retracted') continue;
        add({
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: link.DisplayName,
        });
      }
    }
    for (const t of this.options.Targets) {
      add(t);
    }
    for (const t of this.searchedTargets) {
      add(t);
    }
    return [...byKey.values()];
  }

  private getSourceText(targetMessage: InboxMessageModel | null): string {
    if (!targetMessage) {
      return '';
    }
    return NormalizeRedactionText(targetMessage.BodyPlainText ?? '');
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'Attach to Business Record'),
      CreateEl(doc, 'p', 'mj-inbox-modal-sub', 'Owner-private by default · Click highlighted spans to redact sensitive details before sharing.'),
    );
    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-attach-close');
    closeBtn.setAttribute('aria-label', 'Close attach dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(
    doc: Document,
    targetMessage: InboxMessageModel | null,
    sourceText: string,
    candidates: ReadonlyArray<InboxRedactableCandidate>,
    preflight: ReturnType<typeof EvaluatePreflightWarnings>,
  ): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');

    if (this.targetMessageUnavailable) {
      const notice = CreateEl(
        doc,
        'div',
        'mj-inbox-preflight',
        'The message you were reviewing is no longer available to attach. Close and reopen this dialog to select a current message.',
      );
      notice.dataset['testid'] = 'inbox-attach-message-unavailable';
      notice.dataset['severity'] = 'Blocking';
      body.appendChild(notice);
    } else if (!targetMessage) {
      const notice = CreateEl(
        doc,
        'div',
        'mj-inbox-preflight',
        'This thread has no sent or received messages yet. Send or receive a message before attaching it to a record.',
      );
      notice.dataset['testid'] = 'inbox-attach-no-real-message';
      notice.dataset['severity'] = 'Warning';
      body.appendChild(notice);
    }

    if (this.contentChangedNotice && targetMessage) {
      const changedNotice = CreateEl(
        doc,
        'div',
        'mj-inbox-preflight',
        this.contentChangedNotice,
      );
      changedNotice.dataset['testid'] = 'inbox-attach-content-changed';
      changedNotice.dataset['severity'] = 'Warning';
      body.appendChild(changedNotice);
    }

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
      'Immutable, click-to-redact snapshot published to the selected share destination.',
      'inbox-attach-mode-shared',
    );
    modeGrid.append(privateCard, sharedCard);
    body.appendChild(modeGrid);

    // Optional provider-scoped record search input
    if (this.options.OnSearchTargets) {
      const searchField = CreateEl(doc, 'label', 'mj-inbox-field', 'Search Records');
      const searchInput = doc.createElement('input');
      searchInput.type = 'search';
      searchInput.className = 'mj-inbox-input';
      searchInput.dataset['testid'] = 'inbox-attach-target-search';
      searchInput.placeholder = 'Search companies, people, users, or records...';
      searchInput.value = this.targetSearchQuery;
      this.listeners.Add(searchInput, 'input', () => {
        this.targetSearchQuery = searchInput.value;
        const seq = ++this.searchSeq;
        const q = this.targetSearchQuery.trim();
        if (q.length < 2) {
          return;
        }
        void this.options.OnSearchTargets?.(q).then((hits) => {
          if (seq !== this.searchSeq || !this.container || !this.options.IsOpen) return;
          this.searchedTargets = hits;
          if (!this.selectedTargetKey && hits[0]) {
            this.selectedTargetKey = `${hits[0].EntityID}:${hits[0].RecordID}`;
          }
          const liveSelect = this.container.querySelector<HTMLSelectElement>(
            '[data-testid="inbox-attach-target-select"]',
          );
          if (liveSelect) {
            this.populateTargetSelect(liveSelect);
          }
          this.updateConfirmDisabled();
        }).catch(() => {
          // Non-fatal search failure keeps existing targets usable.
        });
      });
      searchField.appendChild(searchInput);
      body.appendChild(searchField);
    }

    // Target record + Share destination selectors
    const formGrid = CreateEl(doc, 'div', 'mj-inbox-form-grid');

    const targetField = CreateEl(doc, 'label', 'mj-inbox-field', 'Target Record');
    const targetSelect = doc.createElement('select');
    targetSelect.className = 'mj-inbox-select';
    targetSelect.dataset['testid'] = 'inbox-attach-target-select';
    this.populateTargetSelect(targetSelect);
    this.listeners.Add(targetSelect, 'change', () => {
      this.selectedTargetKey = targetSelect.value;
      this.updateConfirmDisabled();
    });
    targetField.appendChild(targetSelect);

    const sinkField = CreateEl(doc, 'label', 'mj-inbox-field', 'Share Destination');
    const sinkSelect = doc.createElement('select');
    sinkSelect.className = 'mj-inbox-select';
    sinkSelect.dataset['testid'] = 'inbox-attach-sink-select';
    for (const sink of this.options.Sinks) {
      const opt = doc.createElement('option');
      opt.value = sink.DriverClass;
      opt.textContent = FormatFriendlyPromotionSinkLabel(sink);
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
    if (this.mode === 'Shared Snapshot' && targetMessage) {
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
    targetMessage: InboxMessageModel | null,
    preflight: ReturnType<typeof EvaluatePreflightWarnings>,
  ): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    const blockedByPreflight = this.isConfirmBlockedByPreflight(preflight);

    // MJ Convention: Primary LEFT, Cancel RIGHT
    const confirmBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.mode === 'Shared Snapshot' ? 'Publish Shared Snapshot' : 'Save Private Link',
      'inbox-attach-confirm-btn',
    );
    confirmBtn.disabled =
      !targetMessage ||
      this.targetMessageUnavailable ||
      this.isSubmitting ||
      blockedByPreflight ||
      !this.selectedTargetKey;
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

  private populateTargetSelect(select: HTMLSelectElement): void {
    ClearEl(select);
    const doc = select.ownerDocument;
    const targets = this.getAvailableTargets();
    if (targets.length === 0) {
      const opt = doc.createElement('option');
      opt.value = '';
      opt.textContent = this.options.OnSearchTargets
        ? 'Search above to pick a record...'
        : 'No target records available';
      select.appendChild(opt);
      this.selectedTargetKey = '';
      return;
    }
    if (!targets.some((t) => `${t.EntityID}:${t.RecordID}` === this.selectedTargetKey)) {
      this.selectedTargetKey = `${targets[0]!.EntityID}:${targets[0]!.RecordID}`;
    }
    const nameCounts = new Map<string, number>();
    for (const target of targets) {
      const normalized = target.DisplayName.trim().toLowerCase();
      nameCounts.set(normalized, (nameCounts.get(normalized) ?? 0) + 1);
    }
    for (const target of targets) {
      const opt = doc.createElement('option');
      const key = `${target.EntityID}:${target.RecordID}`;
      const displayName = target.DisplayName.trim() || FormatFriendlyEntityName(target.EntityName);
      const isAmbiguous = (nameCounts.get(displayName.toLowerCase()) ?? 0) > 1;
      const friendlyEntity = FormatFriendlyEntityName(target.EntityName);
      opt.value = key;
      opt.textContent =
        isAmbiguous && friendlyEntity.toLowerCase() !== displayName.toLowerCase()
          ? `${displayName} (${friendlyEntity})`
          : displayName;
      opt.selected = key === this.selectedTargetKey;
      select.appendChild(opt);
    }
  }

  private updateConfirmDisabled(): void {
    const btn = this.container?.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]');
    if (!btn) return;
    const targetMessage = this.resolveTargetMessage();
    const preflight = this.evaluateTargetPreflight(targetMessage);
    const blockedByPreflight = this.isConfirmBlockedByPreflight(preflight);
    btn.disabled =
      !targetMessage ||
      this.targetMessageUnavailable ||
      this.isSubmitting ||
      blockedByPreflight ||
      !this.selectedTargetKey;
  }

  private async handleConfirm(): Promise<void> {
    if (this.isSubmitting) return;
    const targetMessage = this.resolveTargetMessage();
    if (!this.options.Thread || !targetMessage || this.targetMessageUnavailable) {
      this.errorMessage = this.targetMessageUnavailable
        ? 'The message you were reviewing is no longer available to attach. Close and reopen this dialog to select a current message.'
        : 'This thread has no sent or received messages yet. Send or receive a message before attaching it to a record.';
      this.Render();
      return;
    }
    const preflight = this.evaluateTargetPreflight(targetMessage);
    if (this.isConfirmBlockedByPreflight(preflight)) {
      this.Render();
      return;
    }
    const target = this.getAvailableTargets().find(
      (t) => `${t.EntityID}:${t.RecordID}` === this.selectedTargetKey,
    );
    if (!target) return;

    const submission: InboxAttachSubmission = {
      ThreadID: this.options.Thread.ID,
      MessageID: targetMessage.ID,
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

    let result: { Success: boolean; ErrorMessage?: string };
    try {
      result = this.options.OnAttachToRecord
        ? await this.options.OnAttachToRecord(submission)
        : { Success: true };
    } catch (err) {
      result = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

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
