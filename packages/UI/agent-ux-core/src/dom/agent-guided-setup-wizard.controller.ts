/**
 * @fileoverview L1 vanilla DOM controller for the 4-Step Guided Personal Agent Setup Wizard.
 * @module @memberjunction/agent-ux-core/dom
 */

import { ValidateSimpleEmailLocalPart } from "../simple-overview.engine.js";
import type {
  AgentGuidedSetupCallbacks,
  AgentGuidedSetupState,
} from "../guided-setup.types.js";

export interface MJAgentGuidedSetupWizardControllerOptions {
  Container: HTMLElement;
  InitialState: AgentGuidedSetupState;
  Callbacks?: AgentGuidedSetupCallbacks;
}

const STEP_META: ReadonlyArray<{ Step: 1 | 2 | 3 | 4; Label: string }> = [
  { Step: 1, Label: "Agent" },
  { Step: 2, Label: "Email" },
  { Step: 3, Label: "Phone" },
  { Step: 4, Label: "Starter Rule" },
];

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

export class MJAgentGuidedSetupWizardController {
  private readonly container: HTMLElement;
  private state: AgentGuidedSetupState;
  private callbacks: AgentGuidedSetupCallbacks;
  private destroyed = false;

  public constructor(options: MJAgentGuidedSetupWizardControllerOptions) {
    this.container = options.Container;
    this.state = { ...options.InitialState };
    this.callbacks = options.Callbacks ?? {};
    this.render();
  }

  public SetState(next: AgentGuidedSetupState): void {
    if (this.destroyed) return;
    this.state = { ...next };
    this.render();
  }

  public Destroy(): void {
    this.destroyed = true;
    this.container.replaceChildren();
  }

  private render(): void {
    if (this.destroyed) return;
    if (!this.state.Visible) {
      this.container.replaceChildren();
      return;
    }

    const activeInput =
      document.activeElement instanceof HTMLInputElement &&
      this.container.contains(document.activeElement)
        ? {
            testId: document.activeElement.getAttribute("data-testid"),
            selStart: document.activeElement.selectionStart,
            selEnd: document.activeElement.selectionEnd,
          }
        : null;

    const backdrop = el("div", "mj-aux-modal-backdrop");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Guided Personal Agent Setup");
    backdrop.setAttribute("data-testid", "guided-setup-wizard");

    const dialog = el("div", "mj-aux-modal");

    const header = el("header", "mj-aux-modal__header");
    const headerText = el("div");
    headerText.append(
      el("h2", "mj-aux-modal__title", "Guided Personal Agent Setup"),
      el("p", "mj-aux-modal__subtitle", "Connect email, optional SMS, and a private starter rule in 4 steps"),
    );
    const closeBtn = el("button", "mj-aux-btn mj-aux-btn--flat mj-aux-btn--sm", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.callbacks.OnClose?.());
    header.append(headerText, closeBtn);
    dialog.append(header);

    const stepper = el("nav", "mj-aux-stepper");
    stepper.setAttribute("aria-label", "Setup steps");
    for (const s of STEP_META) {
      const btn = el(
        "button",
        `mj-aux-step-pill${s.Step === this.state.CurrentStep ? " mj-aux-step-pill--active" : ""}`,
        `${s.Step}. ${s.Label}`,
      );
      btn.type = "button";
      btn.addEventListener("click", () => this.callbacks.OnStepChange?.(s.Step));
      stepper.append(btn);
    }
    dialog.append(stepper);

    const body = el("div", "mj-aux-modal__body");
    if (this.state.ErrorMessage) {
      const err = el("div", "mj-aux-banner mj-aux-banner--err", this.state.ErrorMessage);
      err.setAttribute("role", "alert");
      body.append(err);
    }

    if (this.state.CurrentStep === 1) {
      body.append(this.buildStep1());
    } else if (this.state.CurrentStep === 2) {
      body.append(this.buildStep2());
    } else if (this.state.CurrentStep === 3) {
      body.append(this.buildStep3());
    } else {
      body.append(this.buildStep4());
    }
    dialog.append(body);

    const footer = el("footer", "mj-aux-modal__footer");
    if (this.state.CurrentStep > 1) {
      const backBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm", "Back");
      backBtn.type = "button";
      const prevStep = (this.state.CurrentStep - 1) as 1 | 2 | 3 | 4;
      backBtn.addEventListener("click", () => this.callbacks.OnStepChange?.(prevStep));
      footer.append(backBtn);
    } else {
      footer.append(el("span"));
    }

    const rightBtns = el("div", "mj-aux-inline-actions");
    if (this.state.CurrentStep < 4) {
      const nextBtn = el("button", "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm", "Next");
      nextBtn.type = "button";
      const nextStep = (this.state.CurrentStep + 1) as 1 | 2 | 3 | 4;
      nextBtn.addEventListener("click", () => this.callbacks.OnStepChange?.(nextStep));
      rightBtns.append(nextBtn);
    } else {
      const saveBtn = el(
        "button",
        "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm",
        this.state.IsSaving ? "Saving..." : "Save & Finish",
      );
      saveBtn.type = "button";
      saveBtn.setAttribute("data-testid", "wizard-save-finish");
      saveBtn.disabled = this.state.IsSaving;
      saveBtn.addEventListener("click", () => this.callbacks.OnSaveAndFinish?.());
      rightBtns.append(saveBtn);
    }
    footer.append(rightBtns);
    dialog.append(footer);

    backdrop.append(dialog);
    this.container.replaceChildren(backdrop);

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

  private buildStep1(): HTMLElement {
    const sec = el("div", "mj-aux-stack");
    sec.append(el("h3", "mj-aux-section-title", "Choose or create your personal agent"));

    const toggleRow = el("div", "mj-aux-inline-actions");
    const existingBtn = el(
      "button",
      `mj-aux-btn mj-aux-btn--sm ${!this.state.CreateNewMode ? "mj-aux-btn--primary" : "mj-aux-btn--outline"}`,
      "Configure Existing Agent",
    );
    existingBtn.type = "button";
    existingBtn.addEventListener("click", () => this.callbacks.OnToggleCreateNew?.(false));

    const createBtn = el(
      "button",
      `mj-aux-btn mj-aux-btn--sm ${this.state.CreateNewMode ? "mj-aux-btn--primary" : "mj-aux-btn--outline"}`,
      "Create New Personal Agent",
    );
    createBtn.type = "button";
    createBtn.addEventListener("click", () => this.callbacks.OnToggleCreateNew?.(true));
    toggleRow.append(existingBtn, createBtn);
    sec.append(toggleRow);

    if (this.state.CreateNewMode) {
      const nameInput = el("input", "mj-aux-input");
      nameInput.type = "text";
      nameInput.placeholder = "e.g. Pepper";
      nameInput.value = this.state.NewAgentNameDraft;
      nameInput.setAttribute("data-testid", "wizard-new-agent-name");
      nameInput.addEventListener("input", () => this.callbacks.OnNewAgentNameChange?.(nameInput.value));
      sec.append(nameInput);
    } else if (this.state.OwnAgents.length === 0) {
      sec.append(el("div", "mj-aux-empty", "No personal agents yet — switch to Create New Personal Agent above."));
    } else {
      const list = el("div", "mj-aux-preset-list");
      for (const a of this.state.OwnAgents) {
        const normSelected = (this.state.SelectedAgentID ?? "").trim().toLowerCase();
        const selected = normSelected.length > 0 && a.ID.trim().toLowerCase() === normSelected;
        const btn = el(
          "button",
          `mj-aux-preset-option${selected ? " mj-aux-preset-option--selected" : ""}`,
        );
        btn.type = "button";
        btn.append(
          el("div", "mj-aux-preset-option__title", a.Name),
          el("div", "mj-aux-preset-option__subtitle", a.EmailAddress || "No inbox email assigned yet"),
        );
        btn.addEventListener("click", () => this.callbacks.OnSelectAgent?.(a.ID));
        list.append(btn);
      }
      sec.append(list);
    }
    return sec;
  }

  private buildStep2(): HTMLElement {
    const sec = el("div", "mj-aux-stack");
    sec.append(
      el("h3", "mj-aux-section-title", "Pick a direct email address"),
      el("p", "mj-aux-card__subtitle", "Non-enumerating availability check verifies uniqueness before saving."),
    );
    const row = el("div", "mj-aux-email-picker__row");
    const input = el("input", "mj-aux-input");
    input.type = "text";
    input.placeholder = "pepper";
    input.value = this.state.EmailLocalPartDraft;
    input.setAttribute("data-testid", "wizard-email-local-input");
    input.addEventListener("input", () => this.callbacks.OnEmailLocalPartChange?.(input.value));

    const domain = el("span", "mj-aux-email-picker__domain", `@${this.state.EmailDomain}`);
    const checkBtn = el(
      "button",
      "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm",
      this.state.IsCheckingEmail ? "Checking..." : "Check Availability",
    );
    checkBtn.type = "button";
    const localValid = ValidateSimpleEmailLocalPart(this.state.EmailLocalPartDraft);
    checkBtn.disabled = this.state.IsCheckingEmail || !localValid.Valid;
    checkBtn.addEventListener("click", () => this.callbacks.OnCheckEmail?.());
    row.append(input, domain, checkBtn);
    sec.append(row);

    if (this.state.EmailCheckResult) {
      const status = el(
        "div",
        `mj-aux-email-status ${
          this.state.EmailCheckResult.Available ? "mj-aux-email-status--ok" : "mj-aux-email-status--err"
        }`,
        this.state.EmailCheckResult.Message,
      );
      status.setAttribute("data-testid", "wizard-email-status");
      sec.append(status);
      if (!this.state.EmailCheckResult.Available && this.state.EmailCheckResult.Suggestions.length > 0) {
        const sug = el("div", "mj-aux-email-suggestions");
        for (const s of this.state.EmailCheckResult.Suggestions) {
          const chip = el("button", "mj-aux-chip-btn", s);
          chip.type = "button";
          chip.addEventListener("click", () => this.callbacks.OnApplyEmailSuggestion?.(s));
          sug.append(chip);
        }
        sec.append(sug);
      }
    }
    return sec;
  }

  private buildStep3(): HTMLElement {
    const sec = el("div", "mj-aux-stack");
    sec.append(
      el("h3", "mj-aux-section-title", "Optional SMS phone line"),
      el("p", "mj-aux-card__subtitle", "Enter an E.164 verified phone number (optional) for owner SMS wake & challenge-word confirmation."),
    );
    const input = el("input", "mj-aux-input");
    input.type = "tel";
    input.placeholder = "+15555550199";
    input.value = this.state.PhoneDraft;
    input.setAttribute("data-testid", "wizard-phone-input");
    input.addEventListener("input", () => this.callbacks.OnPhoneChange?.(input.value));
    sec.append(input);

    const lbl = el("label", "mj-aux-checkbox-row");
    const chk = el("input");
    chk.type = "checkbox";
    chk.checked = this.state.PhoneVerified;
    chk.addEventListener("change", () => this.callbacks.OnTogglePhoneVerified?.(chk.checked));
    lbl.append(chk, document.createTextNode(" Mark owner phone as verified for SMS wake"));
    sec.append(lbl);
    return sec;
  }

  private buildStep4(): HTMLElement {
    const sec = el("div", "mj-aux-stack");
    sec.append(el("h3", "mj-aux-section-title", "Choose a starter safety rule"));

    const list = el("div", "mj-aux-preset-list");
    let selected = this.state.Presets[0];
    for (const p of this.state.Presets) {
      const isSel = p.Key === this.state.SelectedPresetKey;
      if (isSel) selected = p;
      const btn = el(
        "button",
        `mj-aux-preset-option${isSel ? " mj-aux-preset-option--selected" : ""}`,
      );
      btn.type = "button";
      btn.append(
        el("div", "mj-aux-preset-option__title", p.Title),
        el("div", "mj-aux-preset-option__subtitle", p.Subtitle),
      );
      btn.addEventListener("click", () => this.callbacks.OnSelectPreset?.(p.Key));
      list.append(btn);
    }
    sec.append(list);

    if (selected) {
      const preview = el("div", "mj-aux-preset-preview");
      preview.setAttribute("data-testid", "wizard-plain-english-preview");
      preview.append(
        el("div", "mj-aux-preset-preview__eyebrow", "PLAIN-ENGLISH SAFETY SUMMARY"),
        el("p", "mj-aux-preset-preview__text", selected.PreviewSummary),
      );
      sec.append(preview);
    }
    return sec;
  }
}
