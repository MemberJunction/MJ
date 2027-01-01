/**
 * @fileoverview Framework-free L1 vanilla DOM controller for the Agent Simple Overview surface.
 * Zero MJ runtime, Angular, or React dependencies. Uses XSS-safe DOM construction and semantic `--mj-*` styles.
 * @module @memberjunction/agent-ux-core/dom
 */

import {
  CanSaveSimpleEmailDraft,
  CreateEmptySimpleOverviewState,
  ValidateSimpleEmailLocalPart,
} from "../simple-overview.engine.js";
import type {
  AgentSimpleOverviewCallbacks,
  AgentSimpleOverviewState,
  AgentSimplePresetOption,
} from "../simple-overview.types.js";

export interface MJAgentSimpleOverviewControllerOptions {
  Container: HTMLElement;
  InitialState?: AgentSimpleOverviewState;
  Callbacks?: AgentSimpleOverviewCallbacks;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(faClass: string): HTMLElement {
  const i = document.createElement("i");
  i.className = faClass;
  i.setAttribute("aria-hidden", "true");
  return i;
}

export class MJAgentSimpleOverviewController {
  private readonly container: HTMLElement;
  private state: AgentSimpleOverviewState;
  private callbacks: AgentSimpleOverviewCallbacks;
  private destroyed = false;

  public constructor(options: MJAgentSimpleOverviewControllerOptions) {
    this.container = options.Container;
    this.state = options.InitialState ? { ...options.InitialState } : CreateEmptySimpleOverviewState();
    this.callbacks = options.Callbacks ?? {};
    this.render();
  }

  public SetState(next: AgentSimpleOverviewState): void {
    if (this.destroyed) return;
    this.state = { ...next };
    this.render();
  }

  public SetCallbacks(callbacks: AgentSimpleOverviewCallbacks): void {
    this.callbacks = callbacks;
  }

  public GetState(): AgentSimpleOverviewState {
    return this.state;
  }

  public Destroy(): void {
    this.destroyed = true;
    this.container.replaceChildren();
  }

  private render(): void {
    if (this.destroyed) return;
    const activeInput =
      document.activeElement instanceof HTMLInputElement &&
      this.container.contains(document.activeElement)
        ? {
            testId: document.activeElement.getAttribute("data-testid"),
            selStart: document.activeElement.selectionStart,
            selEnd: document.activeElement.selectionEnd,
          }
        : null;

    const root = el("div", "mj-aux-simple-grid");
    root.setAttribute("data-testid", "agent-simple-view");

    if (this.state.ErrorMessage) {
      const errBanner = el("div", "mj-aux-banner mj-aux-banner--err");
      errBanner.setAttribute("role", "alert");
      errBanner.append(icon("fa-solid fa-triangle-exclamation"), document.createTextNode(` ${this.state.ErrorMessage}`));
      root.append(errBanner);
    }

    root.append(this.buildReachCard(), this.buildWhoCard(), this.buildActivityCard());
    this.container.replaceChildren(root);

    if (activeInput?.testId) {
      const restored = this.container.querySelector<HTMLInputElement>(
        `input[data-testid="${activeInput.testId}"]`,
      );
      if (restored) {
        restored.focus();
        if (activeInput.selStart !== null && activeInput.selEnd !== null) {
          restored.setSelectionRange(activeInput.selStart, activeInput.selEnd);
        }
      }
    }
  }

  private buildReachCard(): HTMLElement {
    const card = el("article", "mj-aux-card");
    card.setAttribute("data-testid", "agent-simple-card-reach");

    const header = el("header", "mj-aux-card__header");
    const titleWrap = el("div", "mj-aux-card__title-wrap");
    const iconBox = el("span", "mj-aux-card__icon");
    iconBox.append(icon("fa-solid fa-inbox"));
    const titleText = el("div");
    titleText.append(
      el("h3", "mj-aux-card__title", "How do people reach it?"),
      el("p", "mj-aux-card__subtitle", "Direct email address and SMS phone line"),
    );
    titleWrap.append(iconBox, titleText);
    header.append(titleWrap);

    if (this.state.IsOwnedDerived && !this.state.EmailEditorOpen) {
      const editBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm");
      editBtn.type = "button";
      editBtn.setAttribute("data-testid", "agent-simple-edit-email-btn");
      editBtn.append(icon("fa-solid fa-pen"), document.createTextNode(" Edit"));
      editBtn.addEventListener("click", () => this.callbacks.OnOpenEmailEditor?.());
      header.append(editBtn);
    }
    card.append(header);

    const body = el("div", "mj-aux-card__body");

    if (!this.state.EmailEditorOpen) {
      const emailRow = el("div", "mj-aux-reach-row");
      const emailLabel = el("span", "mj-aux-reach-row__label");
      emailLabel.append(icon("fa-solid fa-envelope"), document.createTextNode(" Email"));
      const emailValue = el(
        "span",
        this.state.EffectiveEmailAddress ? "mj-aux-reach-row__value" : "mj-aux-reach-row__empty",
        this.state.EffectiveEmailAddress || "Not connected yet",
      );
      emailValue.setAttribute("data-testid", "agent-simple-email-value");
      emailRow.append(emailLabel, emailValue);
      body.append(emailRow);

      const smsRow = el("div", "mj-aux-reach-row");
      const smsLabel = el("span", "mj-aux-reach-row__label");
      smsLabel.append(icon("fa-solid fa-mobile-screen-button"), document.createTextNode(" SMS / Phone"));
      const smsText =
        this.state.PhoneNumbers.length > 0 ? this.state.PhoneNumbers.join(", ") : "Not connected";
      const smsValue = el(
        "span",
        this.state.PhoneNumbers.length > 0 ? "mj-aux-reach-row__value" : "mj-aux-reach-row__empty",
        smsText,
      );
      smsRow.append(smsLabel, smsValue);
      body.append(smsRow);

      if (this.state.AgentInboxAccount) {
        const footerActions = el("div", "mj-aux-card__footer-actions");
        const openBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm");
        openBtn.type = "button";
        openBtn.setAttribute("data-testid", "agent-simple-card-open-inbox-btn");
        openBtn.append(icon("fa-solid fa-arrow-up-right-from-square"), document.createTextNode(" Open Agent Inbox"));
        const acctId = this.state.AgentInboxAccount.ID;
        openBtn.addEventListener("click", () => this.callbacks.OnOpenInbox?.(acctId));
        footerActions.append(openBtn);
        body.append(footerActions);
      }
    } else {
      body.append(this.buildEmailPicker());
    }

    card.append(body);
    return card;
  }

  private buildEmailPicker(): HTMLElement {
    const picker = el("div", "mj-aux-email-picker");
    picker.setAttribute("data-testid", "agent-email-picker");

    const row = el("div", "mj-aux-email-picker__row");
    const input = el("input", "mj-aux-input");
    input.type = "text";
    input.value = this.state.EmailLocalPartDraft;
    input.placeholder = "agent-handle";
    input.setAttribute("aria-label", "Agent email handle");
    input.setAttribute("data-testid", "agent-email-local-input");
    input.addEventListener("input", () => {
      this.callbacks.OnEmailLocalPartChange?.(input.value);
    });

    const domainBadge = el("span", "mj-aux-email-picker__domain", `@${this.state.EmailDomainDraft}`);
    const checkBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm");
    checkBtn.type = "button";
    checkBtn.setAttribute("data-testid", "agent-email-check-btn");
    const localCheck = ValidateSimpleEmailLocalPart(this.state.EmailLocalPartDraft);
    checkBtn.disabled = this.state.IsCheckingEmail || !localCheck.Valid;
    checkBtn.textContent = this.state.IsCheckingEmail ? "Checking..." : "Check";
    checkBtn.addEventListener("click", () => this.callbacks.OnCheckEmailAvailability?.());

    row.append(input, domainBadge, checkBtn);
    picker.append(row);

    if (this.state.EmailLocalPartDraft.trim().length > 0 && !localCheck.Valid && localCheck.Reason) {
      const warn = el("div", "mj-aux-email-status mj-aux-email-status--err", localCheck.Reason);
      warn.setAttribute("data-testid", "agent-email-availability-status");
      picker.append(warn);
    } else if (this.state.EmailCheckResult) {
      const status = el(
        "div",
        `mj-aux-email-status ${
          this.state.EmailCheckResult.Available ? "mj-aux-email-status--ok" : "mj-aux-email-status--err"
        }`,
        this.state.EmailCheckResult.Message,
      );
      status.setAttribute("data-testid", "agent-email-availability-status");
      picker.append(status);

      if (!this.state.EmailCheckResult.Available && this.state.EmailCheckResult.Suggestions.length > 0) {
        const sugWrap = el("div", "mj-aux-email-suggestions");
        sugWrap.setAttribute("data-testid", "agent-email-suggestions");
        for (const sug of this.state.EmailCheckResult.Suggestions) {
          const chip = el("button", "mj-aux-chip-btn", sug);
          chip.type = "button";
          chip.addEventListener("click", () => this.callbacks.OnApplyEmailSuggestion?.(sug));
          sugWrap.append(chip);
        }
        picker.append(sugWrap);
      }
    }

    const actions = el("div", "mj-aux-inline-actions");
    const saveBtn = el("button", "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm");
    saveBtn.type = "button";
    saveBtn.setAttribute("data-testid", "agent-email-save-btn");
    saveBtn.disabled = !CanSaveSimpleEmailDraft({
      IsOwnedDerived: this.state.IsOwnedDerived,
      IsSavingEmail: this.state.IsSavingEmail,
      LocalPartDraft: this.state.EmailLocalPartDraft,
      DomainDraft: this.state.EmailDomainDraft,
      CheckResult: this.state.EmailCheckResult,
    });
    saveBtn.textContent = this.state.IsSavingEmail ? "Saving..." : "Save Address";
    saveBtn.addEventListener("click", () => this.callbacks.OnSaveEmail?.());

    const cancelBtn = el("button", "mj-aux-btn mj-aux-btn--flat mj-aux-btn--sm", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => this.callbacks.OnCloseEmailEditor?.());

    actions.append(saveBtn, cancelBtn);
    picker.append(actions);
    return picker;
  }

  private buildWhoCard(): HTMLElement {
    const card = el("article", "mj-aux-card");
    card.setAttribute("data-testid", "agent-simple-card-who");

    const header = el("header", "mj-aux-card__header");
    const titleWrap = el("div", "mj-aux-card__title-wrap");
    const iconBox = el("span", "mj-aux-card__icon");
    iconBox.append(icon("fa-solid fa-user-shield"));
    const titleText = el("div");
    titleText.append(
      el("h3", "mj-aux-card__title", "Who can ask it to do things?"),
      el("p", "mj-aux-card__subtitle", "Start private with ready-made safety presets"),
    );
    titleWrap.append(iconBox, titleText);
    header.append(titleWrap);

    if (!this.state.PresetEditorOpen) {
      const editBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm");
      editBtn.type = "button";
      editBtn.setAttribute("data-testid", "agent-simple-edit-who-btn");
      editBtn.append(icon("fa-solid fa-sliders"), document.createTextNode(" Edit"));
      editBtn.addEventListener("click", () => this.callbacks.OnOpenPresetEditor?.());
      header.append(editBtn);
    }
    card.append(header);

    const body = el("div", "mj-aux-card__body");
    if (!this.state.PresetEditorOpen) {
      const headline = el("p", "mj-aux-summary-headline", this.state.PlainEnglishSummary.Headline);
      headline.setAttribute("data-testid", "agent-simple-summary-headline");
      body.append(headline);

      if (this.state.PlainEnglishSummary.DetailLines.length > 0) {
        const list = el("ul", "mj-aux-summary-list");
        for (const line of this.state.PlainEnglishSummary.DetailLines) {
          list.append(el("li", "", line));
        }
        body.append(list);
      }

      const safety = el("div", "mj-aux-safety-note");
      safety.append(icon("fa-solid fa-lock"), document.createTextNode(` ${this.state.PlainEnglishSummary.SafetyNote}`));
      body.append(safety);

      const advLink = el("button", "mj-aux-link-btn", "Open visual Rule Builder & Simulator ->");
      advLink.type = "button";
      advLink.setAttribute("data-testid", "agent-simple-open-rules-btn");
      advLink.addEventListener("click", () => this.callbacks.OnOpenAdvancedTab?.("rules-simulator"));
      body.append(advLink);
    } else {
      body.append(this.buildPresetEditor());
    }

    card.append(body);
    return card;
  }

  private buildPresetEditor(): HTMLElement {
    const wrap = el("div", "mj-aux-preset-editor");
    wrap.setAttribute("data-testid", "agent-simple-preset-editor");

    const list = el("div", "mj-aux-preset-list");
    let selected: AgentSimplePresetOption | undefined;
    for (const preset of this.state.Presets) {
      const isSelected = preset.Key === this.state.SelectedPresetKey;
      if (isSelected) selected = preset;
      const btn = el(
        "button",
        `mj-aux-preset-option${isSelected ? " mj-aux-preset-option--selected" : ""}`,
      );
      btn.type = "button";
      btn.setAttribute("data-testid", `agent-preset-option-${preset.Key}`);
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.append(
        el("div", "mj-aux-preset-option__title", preset.Title),
        el("div", "mj-aux-preset-option__subtitle", preset.Subtitle),
      );
      btn.addEventListener("click", () => this.callbacks.OnSelectPreset?.(preset.Key));
      list.append(btn);
    }
    wrap.append(list);

    if (selected) {
      const preview = el("div", "mj-aux-preset-preview");
      preview.setAttribute("data-testid", "agent-preset-preview");
      preview.append(
        el("div", "mj-aux-preset-preview__eyebrow", "PREVIEW BEFORE ENABLING"),
        el("p", "mj-aux-preset-preview__text", selected.PreviewSummary),
      );
      const meta = el("div", "mj-aux-preset-preview__meta");
      meta.append(
        el("span", "", `Audience: ${selected.AudienceSummary}`),
        el("span", "", `External auto-sends: ${selected.ExternalAutoSendsLabel}`),
        el("span", "", `Daily cap: ${selected.DailyCapLabel}`),
      );
      preview.append(meta);
      wrap.append(preview);
    }

    const actions = el("div", "mj-aux-inline-actions");
    const applyBtn = el("button", "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm");
    applyBtn.type = "button";
    applyBtn.setAttribute("data-testid", "agent-preset-apply-btn");
    applyBtn.disabled = this.state.IsApplyingPreset || !selected;
    applyBtn.textContent = this.state.IsApplyingPreset ? "Applying..." : "Apply Preset";
    applyBtn.addEventListener("click", () => {
      if (selected) this.callbacks.OnApplyPreset?.(selected.Key);
    });

    const cancelBtn = el("button", "mj-aux-btn mj-aux-btn--flat mj-aux-btn--sm", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => this.callbacks.OnClosePresetEditor?.());

    actions.append(applyBtn, cancelBtn);
    wrap.append(actions);
    return wrap;
  }

  private buildActivityCard(): HTMLElement {
    const card = el("article", "mj-aux-card mj-aux-card--wide");
    card.setAttribute("data-testid", "agent-simple-card-activity");

    const header = el("header", "mj-aux-card__header");
    const titleWrap = el("div", "mj-aux-card__title-wrap");
    const iconBox = el("span", "mj-aux-card__icon");
    iconBox.append(icon("fa-solid fa-clock-rotate-left"));
    const titleText = el("div");
    titleText.append(
      el("h3", "mj-aux-card__title", "What has it done recently?"),
      el("p", "mj-aux-card__subtitle", "Handled threads, pending approvals, and held untrusted mail"),
    );
    titleWrap.append(iconBox, titleText);
    header.append(titleWrap);

    const viewBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm", "View Approvals");
    viewBtn.type = "button";
    viewBtn.setAttribute("data-testid", "agent-simple-view-approvals-btn");
    viewBtn.addEventListener("click", () => this.callbacks.OnOpenAdvancedTab?.("activity"));
    header.append(viewBtn);
    card.append(header);

    const body = el("div", "mj-aux-card__body");

    const stats = el("div", "mj-aux-activity-stats");
    const makeStat = (label: string, value: number, testId: string, tone: string) => {
      const box = el("div", `mj-aux-stat mj-aux-stat--${tone}`);
      const val = el("span", "mj-aux-stat__value", String(value));
      val.setAttribute("data-testid", testId);
      box.append(val, el("span", "mj-aux-stat__label", label));
      return box;
    };
    stats.append(
      makeStat("Handled", this.state.HandledMessageCount, "agent-stat-handled", "ok"),
      makeStat("Pending Approval", this.state.PendingApprovalCount, "agent-stat-approvals", "warn"),
      makeStat("Held / Quarantined", this.state.HeldMessageCount, "agent-stat-held", "muted"),
    );
    body.append(stats);

    if (this.state.IsLoading) {
      body.append(el("div", "mj-aux-empty", "Loading recent agent inbox activity..."));
    } else if (this.state.RecentActivity.length === 0) {
      body.append(
        el("div", "mj-aux-empty", "No recent inbox messages yet. Messages sent to this agent will appear here."),
      );
    } else {
      const ul = el("ul", "mj-aux-recent-list");
      ul.setAttribute("data-testid", "agent-simple-recent-list");
      for (const item of this.state.RecentActivity) {
        const li = el("li", "mj-aux-recent-item");
        const main = el("div", "mj-aux-recent-item__main");
        main.append(
          el("span", "mj-aux-recent-item__subject", item.Subject || "(No subject)"),
          el("span", "mj-aux-recent-item__meta", `${item.SenderSummary} · ${item.TimestampLabel}`),
        );
        const badge = el("span", `mj-aux-pill mj-aux-pill--${item.StatusTone}`, item.StatusLabel);
        li.append(main, badge);
        ul.append(li);
      }
      body.append(ul);
    }

    card.append(body);
    return card;
  }
}
