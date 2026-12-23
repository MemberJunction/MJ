import { describe, expect, it, vi } from "vitest";

vi.mock("@memberjunction/ai-engine-base", () => ({
    AIEngineBase: {
        get Instance() {
            return { Prompts: [], Models: [], Config: vi.fn(async () => undefined) };
        },
    },
}));

import {
    RunDesktopControlGoal,
    type DesktopGoalBridge,
} from "./desktop-control-goal-runner";

function createBridge(): DesktopGoalBridge {
    return {
        GetState: vi.fn(async () => ({
            ActiveLease: { Status: "active" },
            SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
            if (payload["Kind"] === "snapshot") {
                return {
                    Allowed: true,
                    Executed: true,
                    ScreenshotBase64: "AAAA",
                    SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
                };
            }
            if (payload["Kind"] === "getActiveWindowInfo") {
                return { Allowed: true, Executed: true, ActiveWindow: { AppName: "Notes", WindowTitle: "Secret Notes" } };
            }
            return { Allowed: true, Executed: true, AuditId: "audit-1" };
        }),
    };
}

describe("Phase 0A · Desktop goal runner risk containment (G3, G7, G18)", () => {
    it("G3: does NOT accept summaryIndicatesCompletion prose as early success", async () => {
        const bridge = createBridge();
        const executeGql = vi.fn().mockResolvedValue({
            RunAIPrompt: {
                success: true,
                modelName: "Gemini Helium",
                parsedResult: JSON.stringify({
                    action: "click",
                    x: 500,
                    y: 500,
                    summary: "Task is complete and nothing left to do!",
                }),
            },
        });

        const res = await RunDesktopControlGoal({
            Goal: "Save changes",
            Bridge: bridge,
            Provider: { ExecuteGQL: executeGql },
            MaxSteps: 1,
            EgressPolicy: { AllowVisualEgress: true, RequireOmitRunLog: true },
        });
        expect(res.Success).toBe(false);
        expect(res.Status).not.toBe("done");
    });

    it("G7: strips raw typed text and free-form planner prose from logs, Steps, and Summary", async () => {
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        try {
            const bridge = createBridge();
            const executeGql = vi
                .fn()
                .mockResolvedValueOnce({
                    RunAIPrompt: {
                        success: true,
                        modelName: "Gemini Helium",
                        parsedResult: JSON.stringify({
                            action: "type_text",
                            text: "CANARY_TYPED_SECRET_999",
                            summary: "Typing CANARY_PROSE_SECRET_888 into password field",
                        }),
                    },
                })
                .mockResolvedValueOnce({
                    RunAIPrompt: {
                        success: true,
                        modelName: "Gemini Helium",
                        parsedResult: JSON.stringify({
                            action: "needs_user",
                            summary: "Need user because CANARY_PROSE_SECRET_777",
                        }),
                    },
                });

            const res = await RunDesktopControlGoal({
                Goal: "Fill form",
                Bridge: bridge,
                Provider: { ExecuteGQL: executeGql },
                MaxSteps: 3,
                EgressPolicy: { AllowVisualEgress: true, RequireOmitRunLog: true },
            });

            const combined = [
                res.Summary,
                ...res.Steps,
                ...warnSpy.mock.calls.flat().map(String),
            ].join("\n");

            expect(combined).not.toContain("CANARY_TYPED_SECRET_999");
            expect(combined).not.toContain("CANARY_PROSE_SECRET_888");
            expect(combined).not.toContain("CANARY_PROSE_SECRET_777");
        } finally {
            warnSpy.mockRestore();
        }
    });

    it("G18: refuses visual inference when visual egress policy is not approved", async () => {
        const bridge = createBridge();
        const executeGql = vi.fn();

        const res = await RunDesktopControlGoal({
            Goal: "Check display settings",
            Bridge: bridge,
            Provider: { ExecuteGQL: executeGql },
            EgressPolicy: { AllowVisualEgress: false, RequireOmitRunLog: true },
        });

        expect(res.Success).toBe(false);
        expect(res.Status).toBe("stopped");
        expect(executeGql).not.toHaveBeenCalled();
    });
});
