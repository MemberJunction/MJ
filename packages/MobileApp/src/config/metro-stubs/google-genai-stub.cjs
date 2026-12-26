/**
 * Stub for `@google/genai` inside the React Native Hermes bundle (ADR-2 / ADR-3).
 *
 * MobileApp uses server-bridged LiveKit realtime transport for all voice providers
 * (including Gemini Live), so bundling the 1 MB browser `@google/genai` SDK is unnecessary.
 */
class GoogleGenAI {
  constructor() {
    throw new Error(
      'Direct @google/genai WebSocket transport is not bundled in MobileApp. Use LiveKit server-bridged realtime voice.',
    );
  }
}

const Modality = {
  AUDIO: 'AUDIO',
  TEXT: 'TEXT',
  IMAGE: 'IMAGE',
};

module.exports = {
  GoogleGenAI,
  Modality,
};
