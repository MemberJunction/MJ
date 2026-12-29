import { describe, expect, it, vi } from "vitest";
import { ExtensionBrowserAdapter } from "../adapters/ExtensionBrowserAdapter.js";
import type { ChromeDebuggerBrowserAdapter } from "../adapters/ChromeDebuggerBrowserAdapter.js";
import type { IBrowserControlAdapter } from "../types/extension-types.js";

function createFakeAdapter(
    clickImpl: IBrowserControlAdapter["ClickElement"],
    fillImpl: IBrowserControlAdapter["FillInput"]
): IBrowserControlAdapter {
    return {
        BackendMode: "content-script",
        InspectPageState: vi.fn(),
        ClickElement: clickImpl,
        FillInput: fillImpl,
        ScrollPage: vi.fn(),
        ShowCoachMark: vi.fn(),
        ClearCoachMarks: vi.fn(),
        WaitForAction: vi.fn(),
    } as unknown as IBrowserControlAdapter;
}

describe("ExtensionBrowserAdapter · G14 no auto-retry on uncertain write", () => {
    it("refuses to escalate ClickElement to debugger-cdp when content-script reply was lost or uncertain", async () => {
        const csClick = vi.fn(async () => ({
            Success: false,
            BackendUsed: "content-script" as const,
            ErrorCode: "transport_timeout",
            ErrorMessage: "Message channel closed before response was received",
        }));
        const cdpClick = vi.fn(async () => ({
            Success: true,
            BackendUsed: "debugger-cdp" as const,
            Data: { ClickedIndex: 0, Healed: false },
        }));

        const csAdapter = createFakeAdapter(csClick, vi.fn());
        const cdpAdapter = {
            ...createFakeAdapter(cdpClick, vi.fn()),
            DetachDebugger: vi.fn(async () => undefined),
        } as unknown as ChromeDebuggerBrowserAdapter;

        const adapter = new ExtensionBrowserAdapter({
            ContentScriptAdapter: csAdapter,
            DebuggerAdapter: cdpAdapter,
            GetCascadeInput: () => ({ BrandDefaultMode: "auto" }),
        });

        const res = await adapter.ClickElement({ Selector: "#save", TargetLabel: "Save" });
        expect(csClick).toHaveBeenCalledTimes(1);
        expect(cdpClick).toHaveBeenCalledTimes(0);
        expect(res.Success).toBe(false);
    });

    it("refuses to escalate FillInput to debugger-cdp when content-script failure is not a proven pre-dispatch refusal", async () => {
        const csFill = vi.fn(async () => ({
            Success: false,
            BackendUsed: "content-script" as const,
            ErrorCode: "channel_disconnected",
            ErrorMessage: "Port disconnected after dispatch",
        }));
        const cdpFill = vi.fn(async () => ({
            Success: true,
            BackendUsed: "debugger-cdp" as const,
            Data: { FilledIndex: 0, Healed: false },
        }));

        const csAdapter = createFakeAdapter(vi.fn(), csFill);
        const cdpAdapter = {
            ...createFakeAdapter(vi.fn(), cdpFill),
            DetachDebugger: vi.fn(async () => undefined),
        } as unknown as ChromeDebuggerBrowserAdapter;

        const adapter = new ExtensionBrowserAdapter({
            ContentScriptAdapter: csAdapter,
            DebuggerAdapter: cdpAdapter,
            GetCascadeInput: () => ({ BrandDefaultMode: "auto" }),
        });

        const res = await adapter.FillInput({ Selector: "#plan", Value: "Enterprise" });
        expect(csFill).toHaveBeenCalledTimes(1);
        expect(cdpFill).toHaveBeenCalledTimes(0);
        expect(res.Success).toBe(false);
    });
});
