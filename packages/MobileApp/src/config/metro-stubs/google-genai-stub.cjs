/**
 * Stub for `@google/genai` inside the React Native Hermes bundle (ADR-3).
 *
 * MobileApp explicitly declines WebSocket/PCM16 voice providers including Gemini Live
 * (`src/voice/rn-realtime-driver.ts`), so bundling the 1 MB `@google/genai` SDK is
 * dead weight until LiveKit server-bridged voice replaces direct browser drivers.
 */
class GoogleGenAI {
  constructor() {
    throw new Error(
      'Direct @google/genai WebSocket transport is not bundled in MobileApp. Use a WebRTC or server-bridged realtime provider.',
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
