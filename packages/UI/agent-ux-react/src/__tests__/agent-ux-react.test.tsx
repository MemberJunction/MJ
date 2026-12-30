import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { CreateEmptySimpleOverviewState } from "@memberjunction/agent-ux-core";
import { MJAgentSimpleOverview } from "../MJAgentSimpleOverview.js";

describe("@memberjunction/agent-ux-react — MJAgentSimpleOverview", () => {
  it("mounts L1 MJAgentSimpleOverviewController and relays preset editor clicks", () => {
    const onOpenPresetEditor = vi.fn();
    const state = {
      ...CreateEmptySimpleOverviewState(),
      AgentID: "11111111-1111-4111-8111-111111111111",
      AgentName: "Pepper",
      EffectiveEmailAddress: "pepper@agents.example.org",
    };

    const { getByTestId } = render(
      <MJAgentSimpleOverview State={state} Callbacks={{ OnOpenPresetEditor: onOpenPresetEditor }} />,
    );
    expect(getByTestId("agent-simple-email-value").textContent).toBe("pepper@agents.example.org");
    fireEvent.click(getByTestId("agent-simple-edit-who-btn"));
    expect(onOpenPresetEditor).toHaveBeenCalledTimes(1);
  });
});
