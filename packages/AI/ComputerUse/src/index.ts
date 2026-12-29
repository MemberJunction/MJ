// @memberjunction/computer-use
// Layer 1: MJ-independent Computer Use engine
// Vision-to-Action framework for driving web browsers via LLM reasoning over screenshots

// ─── Type Exports ──────────────────────────────────────────
export * from './types/browser.js';
export * from './types/tools.js';
export * from './types/errors.js';
export * from './types/judge.js';
export * from './types/auth.js';
export * from './types/params.js';
export * from './types/results.js';
export * from './types/controller.js';
export * from './types/app-profile.js';
export * from './types/trace.js';

// ─── Browser Adapter Exports ───────────────────────────────
export * from './browser/BaseBrowserAdapter.js';
export * from './browser/PlaywrightBrowserAdapter.js';
export * from './browser/SharedContextBrowserAdapter.js';
export * from './browser/HeadlessBrowserEngine.js';
export * from './browser/NavigationGuard.js';
export * from './browser/selector-resolution.js';
export * from './browser/connect-endpoint.js';
export * from './desktop/DesktopControlBackend.js';
export * from './desktop/DesktopControlBrowserAdapter.js';
export {
    ELEMENTATPOINTPROBE,
    INTERACTIVITYPROBE,
    INTERACTIVITY_PROBE,
    MapRawToInteractiveElement,
    ProbeDomInteractiveElements,
    ResolveDomSelector,
    type RawInteractiveElement,
} from './browser-probe/index.js';

// ─── Auth Exports ──────────────────────────────────────────
export * from './auth/AuthHandler.js';

// ─── Judge Exports ─────────────────────────────────────────
export * from './judge/BaseJudge.js';
export * from './judge/HeuristicJudge.js';
export * from './judge/LLMJudge.js';
export * from './judge/HybridJudge.js';

// ─── Prompt Exports ────────────────────────────────────────
export * from './prompts/default-judge.js';
export * from './prompts/default-controller.js';

// ─── Grounding & Safety Exports ────────────────────────────
export * from './grounding/BaseUITreeProvider.js';
export * from './grounding/PlaywrightDomTreeProvider.js';
export * from './grounding/control-synonyms.js';
export * from './grounding/LogprobElementSelector.js';
export * from './grounding/VetoOnlySafetyGate.js';

// ─── Engine Exports ─────────────────────────────────────────
export * from './engine/RunContext.js';
export * from './engine/ResponseParser.js';
export * from './engine/ComputerUseEngine.js';
export * from './engine/trace.js';
export * from './engine/replay.js';
export * from './engine/verdict.js';
export * from './engine/step-control.js';
export * from './engine/perception.js';

// ─── Tool Exports ──────────────────────────────────────────
export * from './tools/ToolProvider.js';

// ─── Utility Exports ───────────────────────────────────────
export * from './utils/perceptual-hash.js';

// ─── Shared Contracts, Controls & Sanitized Diagnostics ────
export * from './contracts/index.js';
export * from './controls/index.js';
export * from './diagnostics/SanitizedTrajectoryWriter.js';
