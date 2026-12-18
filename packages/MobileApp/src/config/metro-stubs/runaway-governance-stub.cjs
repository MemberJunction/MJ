/**
 * Pass-through mobile stub for `@memberjunction/ai-core-plus/dist/runaway-governance.js`.
 *
 * `MJAIAgentRunEntityExtended` imports these helpers for its `RunawayCheckpoint` getter/setter.
 * Exporting safe pass-through functions prevents `TypeError: ... is not a function` on mobile
 * while keeping server-side runaway checkpoint logic out of the Hermes bundle.
 */
function ExtractRunawayCheckpointFromRunData() {
  return null;
}

function AttachRunawayCheckpointToRunData(existingDataJson) {
  return typeof existingDataJson === 'string' ? existingDataJson : '{}';
}

module.exports = {
  ExtractRunawayCheckpointFromRunData,
  AttachRunawayCheckpointToRunData,
};
