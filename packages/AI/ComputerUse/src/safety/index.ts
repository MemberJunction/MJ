/**
 * @fileoverview Playwright-free, browser-safe veto-only safety gate exports.
 *
 * Contains zero Node.js or Playwright dependencies so MV3 browser extensions
 * (`@memberjunction/browser-extension-core` / `Host`) and browser bundles can
 * import {@link EvaluateVetoOnlySafety} and {@link VetoOnlySafetyGate} cleanly.
 *
 * @module @memberjunction/computer-use/safety
 */

export {
    MAX_SAFETY_TEXT_CHARS,
    MAX_DIALOG_SCAN_CHARS,
    DEFAULT_VETO_LOG_ODDS_THRESHOLD,
    SanitizeSafetyText,
    DetectPromptInjectionAttempt,
    DetectRiskyDialogContext,
    ScoreYesNoLogOdds,
    EvaluateVetoOnlySafety,
    VetoOnlySafetyGate,
} from '../grounding/VetoOnlySafetyGate.js';
export type {
    SafetyDecision,
    VetoSafetyInput,
    VetoOnlySafetyOptions,
    VetoSafetyResult,
    RiskyDialogDetection,
} from '../grounding/VetoOnlySafetyGate.js';
