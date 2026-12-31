/**
 * @fileoverview L1 vanilla DOM controller for the 5-Step Admin Turnkey Communications Setup.
 * @module @memberjunction/agent-ux-core/dom
 */

import type {
  CommsTurnkeySetupCallbacks,
  CommsTurnkeySetupState,
  CommsTurnkeyStepKey,
} from "../comms-turnkey-setup.types.js";

export interface MJCommsTurnkeySetupControllerOptions {
  Container: HTMLElement;
  InitialState: CommsTurnkeySetupState;
  Callbacks?: CommsTurnkeySetupCallbacks;
}

const STEP_TEST_IDS: Record<CommsTurnkeyStepKey, string> = {
  notifications: "turnkey-step-notifications",
  agent_email: "turnkey-step-agent-email",
  sender_dkim: "turnkey-step-sender-dkim",
  texting: "turnkey-step-texting",
  org_policies: "turnkey-step-org-policies",
};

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

export class MJCommsTurnkeySetupController {
  private readonly container: HTMLElement;
  private state: CommsTurnkeySetupState;
  private callbacks: CommsTurnkeySetupCallbacks;
  private destroyed = false;

  public constructor(options: MJCommsTurnkeySetupControllerOptions) {
    this.container = options.Container;
    this.state = { ...options.InitialState };
    this.callbacks = options.Callbacks ?? {};
    this.render();
  }

  public SetState(next: CommsTurnkeySetupState): void {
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
    const activeInput =
      document.activeElement instanceof HTMLInputElement && this.container.contains(document.activeElement)
        ? {
            testId: document.activeElement.getAttribute("data-testid"),
            selStart: document.activeElement.selectionStart,
            selEnd: document.activeElement.selectionEnd,
          }
        : null;
    const shell = el("div", "mj-aux-turnkey-shell");
    shell.setAttribute("data-testid", "comms-turnkey-setup");

    const topBar = el("div", "mj-aux-card__header");
    const hWrap = el("div");
    hWrap.append(
      el("h2", "mj-aux-modal__title", "Turnkey Communications & Agent Inbox Setup"),
      el("p", "mj-aux-modal__subtitle", "Verify M365 notifications, SendGrid inbound parse, DKIM/DMARC, Twilio SMS, and org-wide guardrails"),
    );
    const refreshBtn = el(
      "button",
      "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm",
      this.state.IsLoading ? "Refreshing..." : "Refresh Status",
    );
    refreshBtn.type = "button";
    refreshBtn.disabled = this.state.IsLoading;
    refreshBtn.addEventListener("click", () => this.callbacks.OnRefresh?.());
    topBar.append(hWrap, refreshBtn);
    shell.append(topBar);

    if (this.state.BannerText) {
      const banner = el(
        "div",
        `mj-aux-banner ${this.state.BannerStyle === "error" ? "mj-aux-banner--err" : "mj-aux-banner--ok"}`,
        this.state.BannerText,
      );
      shell.append(banner);
    }

    const layout = el("div", "mj-aux-turnkey-layout");
    const nav = el("nav", "mj-aux-turnkey-nav");
    for (const step of this.state.Steps) {
      const isActive = step.StepKey === this.state.ActiveStepKey;
      const btn = el(
        "button",
        `mj-aux-preset-option${isActive ? " mj-aux-preset-option--selected" : ""}`,
      );
      btn.type = "button";
      btn.setAttribute("data-testid", STEP_TEST_IDS[step.StepKey]);
      const row = el("div", "mj-aux-card__header");
      row.append(
        el("span", "mj-aux-preset-option__title", step.Title),
        el(
          "span",
          `mj-aux-pill ${
            step.Status === "configured"
              ? "mj-aux-pill--ok"
              : step.Status === "warning"
                ? "mj-aux-pill--warn"
                : "mj-aux-pill--muted"
          }`,
          step.Status.replace("_", " "),
        ),
      );
      btn.append(row, el("div", "mj-aux-preset-option__subtitle", step.Subtitle));
      btn.addEventListener("click", () => this.callbacks.OnSelectStep?.(step.StepKey));
      nav.append(btn);
    }
    layout.append(nav);

    const detail = el("section", "mj-aux-card");
    const active = this.state.Steps.find((s) => s.StepKey === this.state.ActiveStepKey) ?? this.state.Steps[0];
    if (active) {
      detail.append(
        el("h3", "mj-aux-card__title", active.Title),
        el("p", "mj-aux-card__subtitle", active.StatusDetail),
      );
    }

    if (this.state.ActiveStepKey === "notifications") {
      if (this.state.M365SecretExpiryWarning) {
        const w = el("div", "mj-aux-banner mj-aux-banner--err", this.state.M365SecretExpiryWarning);
        w.setAttribute("data-testid", "m365-secret-expiry-banner");
        detail.append(w);
      }
      if (this.state.M365RbacPropagationNotice) {
        const r = el(
          "div",
          "mj-aux-safety-note",
          "Exchange RBAC for Applications may take up to 30-120 minutes to propagate after role assignment.",
        );
        r.setAttribute("data-testid", "m365-rbac-propagation-banner");
        detail.append(r);
      }
      detail.append(
        el("div", "mj-aux-reach-row", `Shared Mailbox: ${this.state.M365SharedMailbox || "Not configured"}`),
      );
    } else if (this.state.ActiveStepKey === "agent_email") {
      const preflight = el(
        "div",
        "mj-aux-safety-note",
        this.state.SendGridBasicAuthReady
          ? `SendGrid Inbound Parse Basic Auth preflight ready (${this.state.SendGridInboundDomain || "configured domain"}).`
          : "Configure Basic Auth credentials and MX record for SendGrid Inbound Parse before activating agent mailboxes.",
      );
      preflight.setAttribute("data-testid", "sendgrid-basic-auth-preflight");
      detail.append(preflight);
    } else if (this.state.ActiveStepKey === "org_policies") {
      const pauseLbl = el("label", "mj-aux-checkbox-row");
      const pauseChk = el("input");
      pauseChk.type = "checkbox";
      pauseChk.checked = this.state.EmergencyPauseAllAgentInboxes;
      pauseChk.addEventListener("change", () => this.callbacks.OnEmergencyPauseToggle?.(pauseChk.checked));
      pauseLbl.append(pauseChk, document.createTextNode(" Emergency Pause ALL Agent Inboxes (org-wide kill switch)"));
      detail.append(pauseLbl);

      const capRow = el("div", "mj-aux-form-row");
      const capLbl = el("label", "mj-aux-field-label", "Org Daily Spend Cap (USD)");
      const capIn = el("input", "mj-aux-input");
      capIn.type = "number";
      capIn.setAttribute("data-testid", "turnkey-org-daily-cap");
      capIn.min = "0";
      capIn.value = String(this.state.OrgDailySpendCapUSD);
      capIn.addEventListener("input", () => this.callbacks.OnOrgDailySpendCapChange?.(Number(capIn.value) || 0));
      capRow.append(capLbl, capIn);
      detail.append(capRow);

      const senderCapRow = el("div", "mj-aux-form-row");
      const senderCapLbl = el("label", "mj-aux-field-label", "Per-Sender Daily Spend Cap (USD)");
      const senderCapIn = el("input", "mj-aux-input");
      senderCapIn.type = "number";
      senderCapIn.setAttribute("data-testid", "turnkey-sender-daily-cap");
      senderCapIn.min = "0";
      senderCapIn.value = String(this.state.PerSenderDailySpendCapUSD);
      senderCapIn.addEventListener("input", () =>
        this.callbacks.OnPerSenderDailySpendCapChange?.(Number(senderCapIn.value) || 0),
      );
      senderCapRow.append(senderCapLbl, senderCapIn);
      detail.append(senderCapRow);

      const domRow = el("div", "mj-aux-form-row");
      const domLbl = el("label", "mj-aux-field-label", "Configured Colleague Domains (comma-separated, default empty)");
      const domIn = el("input", "mj-aux-input");
      domIn.type = "text";
      domIn.setAttribute("data-testid", "turnkey-colleague-domains");
      domIn.placeholder = "e.g. team.example.org";
      domIn.value = this.state.ColleagueDomainsText;
      domIn.addEventListener("input", () => this.callbacks.OnColleagueDomainsChange?.(domIn.value));
      domRow.append(domLbl, domIn);
      detail.append(domRow);

      const saveBtn = el(
        "button",
        "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm",
        this.state.IsSavingPolicies ? "Saving Policies..." : "Save Org Agent Policies",
      );
      saveBtn.type = "button";
      saveBtn.disabled = this.state.IsSavingPolicies;
      saveBtn.addEventListener("click", () => this.callbacks.OnSaveOrgPolicies?.());
      detail.append(saveBtn);
    }

    layout.append(detail);
    shell.append(layout);
    this.container.replaceChildren(shell);
    if (activeInput?.testId) {
      const restored = this.container.querySelector<HTMLInputElement>(`input[data-testid="${activeInput.testId}"]`);
      if (restored) {
        restored.focus();
        if (restored.type !== "number" && activeInput.selStart !== null && activeInput.selEnd !== null) {
          restored.setSelectionRange(activeInput.selStart, activeInput.selEnd);
        }
      }
    }
  }
}
