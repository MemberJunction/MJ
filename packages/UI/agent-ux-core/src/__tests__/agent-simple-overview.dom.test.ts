import { describe, it, expect, vi } from "vitest";
import {
  CanSaveSimpleEmailDraft,
  CreateEmptySimpleOverviewState,
  ValidateSimpleEmailLocalPart,
} from "../simple-overview.engine.js";
import { MJAgentSimpleOverviewController } from "../dom/agent-simple-overview.controller.js";

describe("@memberjunction/agent-ux-core — MJAgentSimpleOverviewController", () => {
  it("validates reserved handles fail-closed and gates email saving on verified availability", () => {
    expect(ValidateSimpleEmailLocalPart("postmaster").Valid).toBe(false);
    expect(ValidateSimpleEmailLocalPart("pepper-alex").Valid).toBe(true);

    expect(
      CanSaveSimpleEmailDraft({
        IsOwnedDerived: true,
        IsSavingEmail: false,
        LocalPartDraft: "pepper-alex",
        DomainDraft: "agents.example.org",
        CheckResult: null,
      }),
    ).toBe(false);

    expect(
      CanSaveSimpleEmailDraft({
        IsOwnedDerived: true,
        IsSavingEmail: false,
        LocalPartDraft: "pepper-alex",
        DomainDraft: "agents.example.org",
        CheckResult: {
          Available: true,
          NormalizedAddress: "pepper-alex@agents.example.org",
          Message: "Available",
          Suggestions: [],
        },
      }),
    ).toBe(true);
  });

  it("renders all 3 simple overview cards and emits typed callbacks on preset apply & inbox open", () => {
    const host = document.createElement("div");
    const onApplyPreset = vi.fn();
    const onOpenInbox = vi.fn();

    const ctrl = new MJAgentSimpleOverviewController({
      Container: host,
      InitialState: {
        ...CreateEmptySimpleOverviewState(),
        AgentID: "11111111-1111-4111-8111-111111111111",
        AgentName: "Pepper",
        EffectiveEmailAddress: "pepper@agents.example.org",
        IsOwnedDerived: true,
        AgentInboxAccount: {
          ID: "22222222-2222-4222-8222-222222222222",
          DisplayLabel: "Pepper Inbox",
          AddressOrHandle: "pepper@agents.example.org",
          IsActive: true,
        },
        PresetEditorOpen: true,
        SelectedPresetKey: "owner-private-tasks",
        Presets: [
          {
            Key: "owner-private-tasks",
            Title: "Only me — simple tasks",
            Subtitle: "When I email this agent alone",
            PreviewSummary: "Drafts external replies for your approval.",
            AudienceSummary: "You only",
            ExternalAutoSendsLabel: "0 (approval required)",
            DailyCapLabel: "$5/day",
          },
        ],
      },
      Callbacks: {
        OnApplyPreset: onApplyPreset,
        OnOpenInbox: onOpenInbox,
      },
    });

    expect(host.querySelector("[data-testid=\"agent-simple-email-value\"]")?.textContent).toBe(
      "pepper@agents.example.org",
    );
    host.querySelector<HTMLButtonElement>("[data-testid=\"agent-simple-card-open-inbox-btn\"]")?.click();
    expect(onOpenInbox).toHaveBeenCalledWith("22222222-2222-4222-8222-222222222222");

    host.querySelector<HTMLButtonElement>("[data-testid=\"agent-preset-apply-btn\"]")?.click();
    expect(onApplyPreset).toHaveBeenCalledWith("owner-private-tasks");

    ctrl.Destroy();
    expect(host.children.length).toBe(0);
  });
});
