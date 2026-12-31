/**
 * @fileoverview L1 vanilla DOM controller for the Scoped Agent Manager Setup Helper panel.
 * @module @memberjunction/agent-ux-core/dom
 */

import type {
  AgentSetupHelperCallbacks,
  AgentSetupHelperState,
} from "../setup-helper.types.js";

export interface MJAgentSetupHelperControllerOptions {
  Container: HTMLElement;
  InitialState: AgentSetupHelperState;
  Callbacks?: AgentSetupHelperCallbacks;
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

export class MJAgentSetupHelperController {
  private readonly container: HTMLElement;
  private state: AgentSetupHelperState;
  private callbacks: AgentSetupHelperCallbacks;
  private destroyed = false;

  public constructor(options: MJAgentSetupHelperControllerOptions) {
    this.container = options.Container;
    this.state = { ...options.InitialState };
    this.callbacks = options.Callbacks ?? {};
    this.render();
  }

  public SetState(next: AgentSetupHelperState): void {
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
      document.activeElement instanceof HTMLInputElement && this.container.contains(document.activeElement)
        ? {
            testId: document.activeElement.getAttribute("data-testid"),
            selStart: document.activeElement.selectionStart,
            selEnd: document.activeElement.selectionEnd,
          }
        : null;
    const panel = el("aside", "mj-aux-drawer");
    panel.setAttribute("data-testid", "scoped-agent-manager-panel");
    panel.setAttribute("aria-label", "Scoped Setup Helper");

    const header = el("header", "mj-aux-drawer__header");
    const hText = el("div");
    hText.append(
      el("h3", "mj-aux-card__title", "Setup Helper"),
      el(
        "span",
        "mj-aux-pill mj-aux-pill--info",
        "Scoped to your agent — zero inbox content access",
      ),
    );
    (hText.lastElementChild as HTMLElement).setAttribute("data-testid", "scoped-panel-lock-badge");

    const closeBtn = el("button", "mj-aux-btn mj-aux-btn--flat mj-aux-btn--sm", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.callbacks.OnClose?.());
    header.append(hText, closeBtn);
    panel.append(header);

    const body = el("div", "mj-aux-drawer__body");
    if (this.state.ErrorMessage) {
      const err = el("div", "mj-aux-banner mj-aux-banner--err", this.state.ErrorMessage);
      err.setAttribute("role", "alert");
      body.append(err);
    }

    if (this.state.QuickPrompts.length > 0 && this.state.Messages.length === 0) {
      const chips = el("div", "mj-aux-email-suggestions");
      for (const prompt of this.state.QuickPrompts) {
        const chip = el("button", "mj-aux-chip-btn", prompt);
        chip.type = "button";
        chip.addEventListener("click", () => this.callbacks.OnSend?.(prompt));
        chips.append(chip);
      }
      body.append(chips);
    }

    const msgList = el("div", "mj-aux-stack");
    for (const msg of this.state.Messages) {
      const bubble = el(
        "div",
        `mj-aux-chat-msg ${msg.Role === "user" ? "mj-aux-chat-msg--user" : "mj-aux-chat-msg--assistant"}`,
      );
      bubble.append(el("p", "mj-aux-chat-msg__text", msg.Text));

      if (msg.DraftProposal) {
        const proposal = msg.DraftProposal;
        const card = el("div", "mj-aux-preset-preview");
        card.setAttribute("data-testid", "setup-helper-draft-card");
        card.append(
          el("div", "mj-aux-preset-preview__eyebrow", "PROPOSED DRAFT CONFIGURATION"),
          el("p", "mj-aux-preset-preview__text", proposal.Summary),
        );
        const applyBtn = el("button", "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm", "Apply Draft");
        applyBtn.type = "button";
        applyBtn.setAttribute("data-testid", "setup-helper-apply-draft");
        applyBtn.addEventListener("click", () => this.callbacks.OnApplyDraft?.(proposal));
        card.append(applyBtn);
        bubble.append(card);
      }
      msgList.append(bubble);
    }
    body.append(msgList);
    panel.append(body);

    const footer = el("form", "mj-aux-drawer__footer");
    const input = el("input", "mj-aux-input");
    input.type = "text";
    input.placeholder = "Ask how to configure rules, spend caps, or handles...";
    input.setAttribute("data-testid", "setup-helper-chat-input");
    input.value = this.state.InputDraft;
    input.addEventListener("input", () => this.callbacks.OnInputChange?.(input.value));

    const sendBtn = el(
      "button",
      "mj-aux-btn mj-aux-btn--primary mj-aux-btn--sm",
      this.state.IsSending ? "Thinking..." : "Send",
    );
    sendBtn.type = "submit";
    sendBtn.disabled = this.state.IsSending || this.state.InputDraft.trim().length === 0;
    footer.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (val && !this.state.IsSending) this.callbacks.OnSend?.(val);
    });
    footer.append(input, sendBtn);
    panel.append(footer);

    this.container.replaceChildren(panel);
    if (activeInput?.testId) {
      const restored = this.container.querySelector<HTMLInputElement>(`input[data-testid="${activeInput.testId}"]`);
      if (restored) {
        restored.focus();
        if (activeInput.selStart !== null && activeInput.selEnd !== null) {
          restored.setSelectionRange(activeInput.selStart, activeInput.selEnd);
        }
      }
    }
  }
}
