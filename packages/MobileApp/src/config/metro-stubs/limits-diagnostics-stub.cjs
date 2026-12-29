/**
 * Pass-through mobile stub for `@memberjunction/ai-core-plus/dist/limits-diagnostics.js`.
 *
 * `MJAIAgentRunEntityExtended` imports these helpers for its `LimitsDiagnosticsSnapshot`
 * getter/setter. Exporting safe pass-through functions prevents `TypeError: ... is not a function`
 * on mobile while keeping server-side limits resolution logic out of the Hermes bundle.
 */
function ExtractLimitsDiagnosticsFromRunData() {
  return null;
}

function AttachLimitsDiagnosticsToRunData(existingDataJson) {
  return typeof existingDataJson === 'string' ? existingDataJson : '{}';
}

module.exports = {
  ExtractLimitsDiagnosticsFromRunData,
  AttachLimitsDiagnosticsToRunData,
};
