/**
 * @fileoverview L1 framework-free vanilla DOM controller for the Agent Channel Policy
 * Rule Builder & Live Sample-Message Simulator.
 *
 * Composes MJ's canonical `@memberjunction/filter-core/dom` `MJFilterPillBarController`
 * and `MJFilterBuilderController` directly (zero hand-rolled condition rows!).
 *
 * @module @memberjunction/agent-ux-core/dom
 */

import {
  MJFilterBuilderController,
  MJFilterPillBarController,
} from "@memberjunction/filter-core/dom";
import type {
  AgentRuleBuilderSimulatorCallbacks,
  AgentRuleBuilderSimulatorState,
} from "../rule-builder-simulator.types.js";

export interface MJAgentRuleBuilderSimulatorControllerOptions {
  Container: HTMLElement;
  InitialState: AgentRuleBuilderSimulatorState;
  Callbacks?: AgentRuleBuilderSimulatorCallbacks;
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

export class MJAgentRuleBuilderSimulatorController {
  private readonly container: HTMLElement;
  private state: AgentRuleBuilderSimulatorState;
  private callbacks: AgentRuleBuilderSimulatorCallbacks;
  private pillCtrl: MJFilterPillBarController | null = null;
  private filterCtrl: MJFilterBuilderController | null = null;
  private destroyed = false;

  public constructor(options: MJAgentRuleBuilderSimulatorControllerOptions) {
    this.container = options.Container;
    this.state = { ...options.InitialState };
    this.callbacks = options.Callbacks ?? {};
    this.render();
  }

  public SetState(next: AgentRuleBuilderSimulatorState): void {
    if (this.destroyed) return;
    this.state = { ...next };
    this.render();
  }

  public Destroy(): void {
    this.destroyed = true;
    this.pillCtrl?.Destroy();
    this.filterCtrl?.Destroy();
    this.pillCtrl = null;
    this.filterCtrl = null;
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

    this.pillCtrl?.Destroy();
    this.filterCtrl?.Destroy();
    this.pillCtrl = null;
    this.filterCtrl = null;

    const shell = el("div", "mj-aux-rbs-shell");
    shell.setAttribute("data-testid", "rule-builder-simulator");

    if (this.state.LoadError) {
      const err = el("div", "mj-aux-banner mj-aux-banner--err", this.state.LoadError);
      err.setAttribute("role", "alert");
      shell.append(err);
    }
    if (this.state.SaveBanner) {
      const b = el(
        "div",
        `mj-aux-banner ${this.state.SaveBanner.Style === "error" ? "mj-aux-banner--err" : "mj-aux-banner--ok"}`,
        this.state.SaveBanner.Text,
      );
      shell.append(b);
    }

    const grid = el("div", "mj-aux-rbs-grid");
    grid.append(this.buildLeftRuleBuilderColumn(), this.buildRightSimulatorColumn());
    shell.append(grid);

    this.container.replaceChildren(shell);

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

  private buildLeftRuleBuilderColumn(): HTMLElement {
    const col = el("section", "mj-aux-card");

    const hdr = el("div", "mj-aux-card__header");
    const hText = el("div");
    hText.append(
      el("h3", "mj-aux-card__title", "Visual Channel Policy Rule Builder"),
      el("p", "mj-aux-card__subtitle", "Powered by the standard MJ Filter Builder (CompositeFilterDescriptor)"),
    );
    hdr.append(hText);
    col.append(hdr);

    // Starter preset loader chips
    if (this.state.PresetChips.length > 0) {
      const presetWrap = el("div", "mj-aux-email-suggestions");
      for (const chip of this.state.PresetChips) {
        const btn = el("button", "mj-aux-chip-btn", chip.Title);
        btn.type = "button";
        btn.setAttribute("data-testid", `rbs-load-preset-${chip.PresetKey}`);
        btn.addEventListener("click", () => this.callbacks.OnLoadPreset?.(chip.PresetKey));
        presetWrap.append(btn);
      }
      col.append(presetWrap);
    }

    // Rule name input
    const nameRow = el("div", "mj-aux-form-row");
    nameRow.append(el("label", "mj-aux-field-label", "Rule name"));
    const nameInput = el("input", "mj-aux-input");
    nameInput.type = "text";
    nameInput.value = this.state.DraftName;
    nameInput.placeholder = "e.g. Colleagues — check when I'm free";
    nameInput.setAttribute("data-testid", "rbs-rule-name-input");
    nameInput.addEventListener("input", () => this.callbacks.OnDraftNameChange?.(nameInput.value));
    nameRow.append(nameInput);
    col.append(nameRow);

    // Standard MJ Filter Pill Bar + Standard MJ Filter Builder (ZERO hand-rolled rows!)
    const pillHost = el("div");
    const builderHost = el("div");
    col.append(pillHost, builderHost);

    this.pillCtrl = new MJFilterPillBarController({
      Container: pillHost,
      Fields: this.state.Fields,
      Value: this.state.DraftFilter,
      Disabled: this.state.IsSaving,
      OnChange: (next) => this.callbacks.OnDraftFilterChange?.(next),
    });

    this.filterCtrl = new MJFilterBuilderController({
      Container: builderHost,
      Fields: this.state.Fields,
      Value: this.state.DraftFilter,
      AllowGroups: true,
      MaxDepth: 3,
      Disabled: this.state.IsSaving,
      ShowSummary: true,
      AriaLabel: "Channel policy rule filter conditions",
      OnChange: (next) => this.callbacks.OnDraftFilterChange?.(next),
    });

    // Capability & Isolation Lock box
    const capBox = el("div", "mj-aux-preset-preview");
    capBox.append(el("div", "mj-aux-preset-preview__eyebrow", "CAPABILITY & ISOLATION LOCK"));

    const fbLbl = el("label", "mj-aux-checkbox-row");
    const fbChk = el("input");
    fbChk.type = "checkbox";
    fbChk.checked = this.state.DraftAllowCalendarFreeBusyOnly;
    fbChk.setAttribute("data-testid", "rbs-allow-freebusy-toggle");
    fbChk.addEventListener("change", () => this.callbacks.OnToggleCalendarFreeBusy?.(fbChk.checked));
    fbLbl.append(
      fbChk,
      document.createTextNode(
        " Allow Calendar Free/Busy ONLY (pins Operation = GetFreeBusy via server-enforced BoundActionParams)",
      ),
    );
    capBox.append(fbLbl);

    const apprLbl = el("label", "mj-aux-checkbox-row");
    const apprChk = el("input");
    apprChk.type = "checkbox";
    apprChk.checked = true;
    apprChk.disabled = true;
    apprLbl.append(
      apprChk,
      document.createTextNode(" Require owner approval for external replies (0 auto-send invariant)"),
    );
    capBox.append(apprLbl);

    const twoCol = el("div", "mj-aux-two-col");
    const isoWrap = el("div", "mj-aux-form-row");
    isoWrap.append(el("label", "mj-aux-field-label", "Context isolation"));
    const isoSel = el("select", "mj-flt-select");
    for (const [val, lbl] of [
      ["CleanContext", "Clean Context (no Home Thread / memory)"],
      ["HomeThread", "Home Thread (owner private context)"],
    ] as const) {
      const o = el("option", "", lbl);
      o.value = val;
      if (this.state.DraftIsolationMode === val) o.selected = true;
      isoSel.append(o);
    }
    isoSel.addEventListener("change", () =>
      this.callbacks.OnIsolationModeChange?.(isoSel.value === "HomeThread" ? "HomeThread" : "CleanContext"),
    );
    isoWrap.append(isoSel);

    const capWrap = el("div", "mj-aux-form-row");
    capWrap.append(el("label", "mj-aux-field-label", "Daily cap (USD)"));
    const capIn = el("input", "mj-aux-input");
    capIn.type = "number";
    capIn.min = "0";
    capIn.value = String(this.state.DraftDailyCapUSD);
    capIn.setAttribute("data-testid", "rbs-daily-cap-input");
    capIn.addEventListener("input", () => this.callbacks.OnDailyCapChange?.(Number(capIn.value) || 0));
    capWrap.append(capIn);

    twoCol.append(isoWrap, capWrap);
    capBox.append(twoCol);
    col.append(capBox);

    const saveRow = el("div", "mj-aux-inline-actions");
    const saveBtn = el(
      "button",
      "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm",
      this.state.IsSaving ? "Saving Rule..." : "Save Channel Rule",
    );
    saveBtn.type = "button";
    saveBtn.disabled = this.state.IsSaving;
    saveBtn.setAttribute("data-testid", "rbs-save-rule-btn");
    saveBtn.addEventListener("click", () => this.callbacks.OnSaveRule?.());
    saveRow.append(saveBtn);
    col.append(saveRow);

    // Saved email rules list
    const savedHdr = el("div", "mj-aux-preset-preview__eyebrow", `SAVED EMAIL RULES (${this.state.SavedRules.length})`);
    col.append(savedHdr);
    if (this.state.SavedRules.length === 0) {
      col.append(el("div", "mj-aux-empty", "No saved email rules yet — save the draft above to activate it."));
    } else {
      const list = el("div", "mj-aux-stack");
      for (const r of this.state.SavedRules) {
        const row = el("div", "mj-aux-recent-item");
        const left = el("div", "mj-aux-recent-item__main");
        left.append(
          el("span", "mj-aux-recent-item__subject", r.Name),
          el("span", "mj-aux-recent-item__meta", `${r.IsolationMode} · Cap $${r.DailySpendCapUSD ?? 0}/day`),
        );
        const right = el("div", "mj-aux-inline-actions");
        const editBtn = el("button", "mj-aux-btn mj-aux-btn--outline mj-aux-btn--sm", "Edit");
        editBtn.type = "button";
        editBtn.addEventListener("click", () => this.callbacks.OnEditSavedRule?.(r.ID));

        const toggleBtn = el(
          "button",
          `mj-aux-pill ${r.IsActive ? "mj-aux-pill--ok" : "mj-aux-pill--muted"}`,
          r.IsActive ? "Active" : "Paused",
        );
        toggleBtn.type = "button";
        const normToggling = this.state.TogglingRuleID ? this.state.TogglingRuleID.trim().toLowerCase() : "";
        const normCurrent = r.ID.trim().toLowerCase();
        const isToggling = normToggling.length > 0 && normToggling === normCurrent;
        toggleBtn.disabled = isToggling;
        toggleBtn.addEventListener("click", () => this.callbacks.OnToggleSavedRuleActive?.(r.ID, !r.IsActive));
        right.append(editBtn, toggleBtn);
        row.append(left, right);
        list.append(row);
      }
      col.append(list);
    }

    return col;
  }

  private buildRightSimulatorColumn(): HTMLElement {
    const col = el("section", "mj-aux-card");

    const hdr = el("div", "mj-aux-card__header");
    const hText = el("div");
    hText.append(
      el("h3", "mj-aux-card__title", "Live Sample-Message Simulator"),
      el("p", "mj-aux-card__subtitle", "Test how your rules classify senders, intersect tools, and apply Polite Decline"),
    );
    hdr.append(hText);
    col.append(hdr);

    // Quick scenario chips
    const scenWrap = el("div", "mj-aux-email-suggestions");
    for (const sc of this.state.Scenarios) {
      const isAct = this.state.ActiveScenarioKey === sc.Key;
      const btn = el(
        "button",
        `mj-aux-chip-btn${isAct ? " mj-aux-chip-btn--active" : ""}`,
        sc.Label,
      );
      btn.type = "button";
      btn.setAttribute("data-testid", `rbs-scenario-${sc.Key}`);
      btn.addEventListener("click", () => this.callbacks.OnSelectScenario?.(sc.Key));
      scenWrap.append(btn);
    }
    col.append(scenWrap);

    // Sample inputs
    const twoCol = el("div", "mj-aux-two-col");
    const sRow = el("div", "mj-aux-form-row");
    sRow.append(el("label", "mj-aux-field-label", "Sample sender email"));
    const sIn = el("input", "mj-aux-input");
    sIn.type = "email";
    sIn.value = this.state.SimSenderEmail;
    sIn.setAttribute("data-testid", "rbs-sim-sender");
    sIn.addEventListener("input", () => this.callbacks.OnSimFieldChange?.({ SimSenderEmail: sIn.value }));
    sRow.append(sIn);

    const dRow = el("div", "mj-aux-form-row");
    const orgLabel =
      this.state.ConfiguredColleagueDomains.length > 0
        ? `Colleague domains override (Org: ${this.state.ConfiguredColleagueDomains.join(", ")})`
        : "Colleague domains override (Org: none configured)";
    dRow.append(el("label", "mj-aux-field-label", orgLabel));
    const dIn = el("input", "mj-aux-input");
    dIn.type = "text";
    dIn.placeholder = "e.g. team.example.org";
    dIn.value = this.state.SimColleagueDomainsOverride;
    dIn.setAttribute("data-testid", "rbs-sim-colleague-domains");
    dIn.addEventListener("input", () =>
      this.callbacks.OnSimFieldChange?.({ SimColleagueDomainsOverride: dIn.value }),
    );
    dRow.append(dIn);
    twoCol.append(sRow, dRow);
    col.append(twoCol);

    const checks = el("div", "mj-aux-check-grid");
    const addChk = (label: string, checked: boolean, onToggle: (v: boolean) => void) => {
      const l = el("label", "mj-aux-checkbox-row");
      const c = el("input");
      c.type = "checkbox";
      c.checked = checked;
      c.addEventListener("change", () => onToggle(c.checked));
      l.append(c, document.createTextNode(` ${label}`));
      checks.append(l);
    };
    addChk("DKIM/SPF Verified", this.state.SimIsAuthenticated, (v) =>
      this.callbacks.OnSimFieldChange?.({ SimIsAuthenticated: v }),
    );
    addChk("Owner + Agent Only", this.state.SimIsOwnerAndAgentOnly, (v) =>
      this.callbacks.OnSimFieldChange?.({ SimIsOwnerAndAgentOnly: v }),
    );
    addChk("External Participants", this.state.SimHasExternalParticipants, (v) =>
      this.callbacks.OnSimFieldChange?.({ SimHasExternalParticipants: v }),
    );
    addChk("Quoted / Forwarded", this.state.SimHasQuotedOrForwarded, (v) =>
      this.callbacks.OnSimFieldChange?.({ SimHasQuotedOrForwarded: v }),
    );
    addChk("Attachments", this.state.SimHasAttachments, (v) =>
      this.callbacks.OnSimFieldChange?.({ SimHasAttachments: v }),
    );
    col.append(checks);

    const modeRow = el("div", "mj-aux-form-row");
    modeRow.append(el("label", "mj-aux-field-label", "Unmatched external reply mode"));
    const modeSel = el("select", "mj-flt-select");
    for (const [val, lbl] of [
      ["none", "None (silent store only)"],
      ["polite_decline", "Polite Decline (fixed RFC 3834 template, 1/day)"],
    ] as const) {
      const o = el("option", "", lbl);
      o.value = val;
      if (this.state.SimUnmatchedExternalMode === val) o.selected = true;
      modeSel.append(o);
    }
    modeSel.addEventListener("change", () =>
      this.callbacks.OnSimFieldChange?.({
        SimUnmatchedExternalMode: modeSel.value === "polite_decline" ? "polite_decline" : "none",
      }),
    );
    modeRow.append(modeSel);
    col.append(modeRow);

    // Simulation Result Panel
    if (this.state.SimResult) {
      const r = this.state.SimResult;
      const panel = el("div", "mj-aux-rbs-result");
      panel.setAttribute("data-testid", "rbs-sim-result");

      const verdict = el("div", "mj-aux-rbs-verdict", r.VerdictBanner);
      panel.append(verdict);

      const tiles = el("div", "mj-aux-two-col");
      const tile = (eyebrow: string, bodyText: string, pillClass?: string) => {
        const box = el("div", "mj-aux-stat");
        box.append(el("span", "mj-aux-preset-preview__eyebrow", eyebrow));
        if (pillClass) {
          box.append(el("span", `mj-aux-pill ${pillClass}`, bodyText));
        } else {
          box.append(el("span", "mj-aux-reach-row__value", bodyText));
        }
        return box;
      };
      tiles.append(
        tile(
          "CLASSIFIED SENDER",
          `${r.ClassifiedSenderTrustLevel} (${r.IsAuthenticated ? "Authenticated" : "Unverified"})`,
        ),
        tile("ISOLATION MODE", r.IsolationMode, "mj-aux-pill--info"),
        tile(
          "MATCHED RULES",
          r.MatchedRuleNames.length > 0 ? r.MatchedRuleNames.join(", ") : "None (zero tools)",
        ),
        tile(
          "TAINT & APPROVAL",
          r.IsRunTainted ? "Tainted (Approval Forced)" : "Clean (Approval Required)",
          r.IsRunTainted ? "mj-aux-pill--warn" : "mj-aux-pill--ok",
        ),
      );
      panel.append(tiles);

      const envBox = el("div", "mj-aux-preset-preview");
      envBox.append(el("div", "mj-aux-preset-preview__eyebrow", "INTERSECTED CAPABILITY ENVELOPE"));
      if (r.AllowedActionLabels.length === 0) {
        envBox.append(
          el("p", "mj-aux-preset-preview__text", "Zero actions permitted — agent cannot call tools on this message."),
        );
      } else {
        const ul = el("ul", "mj-aux-summary-list");
        for (const a of r.AllowedActionLabels) {
          ul.append(el("li", "", a));
        }
        envBox.append(ul);
      }

      if (r.BoundParamSummaryLines.length > 0) {
        const bound = el("div", "mj-aux-rbs-bound");
        bound.setAttribute("data-testid", "rbs-sim-bound-params");
        bound.append(el("div", "mj-aux-field-label", "Server-bound parameters:"));
        for (const line of r.BoundParamSummaryLines) {
          bound.append(el("div", "", line));
        }
        envBox.append(bound);
      }

      if (r.EligibleForPoliteDecline) {
        const dec = el("div", "mj-aux-rbs-decline");
        dec.setAttribute("data-testid", "rbs-sim-polite-decline");
        dec.append(
          el("div", "mj-aux-field-label", "Eligible for Polite Decline:"),
          el(
            "div",
            "",
            "Fixed RFC 3834 template (max 1/day/sender; suppressed for newsletters, bounces, and auto-replies).",
          ),
        );
        envBox.append(dec);
      }

      panel.append(envBox);
      col.append(panel);
    }

    return col;
  }
}
