/**
 * No-op loader stub for unsupported WebSocket+PCM16 realtime voice drivers excluded
 * from the React Native Hermes bundle (ADR-3).
 *
 * `@memberjunction/realtime-runtime`'s `RealtimeSessionRuntime` invokes every driver's
 * `Load*RealtimeClient()` tree-shaking guard at module evaluation time via the
 * `@memberjunction/ai-realtime-client` barrel; exporting no-ops keeps evaluation clean
 * while excluding those heavy driver implementations from the Hermes bundle.
 */
function noop() {}

module.exports = {
  LoadOpenAIRealtimeClient: noop,
  LoadGeminiRealtimeClient: noop,
  LoadGeminiEnterpriseRealtimeClient: noop,
  LoadElevenLabsRealtimeClient: noop,
  LoadAssemblyAIRealtimeClient: noop,
  LoadAssemblyAIVoiceRealtimeClient: noop,
  LoadxAIRealtimeClient: noop,
  LoadElevenRealtimeClient: noop,
  LoadHuggingFaceRealtimeClient: noop,
};
