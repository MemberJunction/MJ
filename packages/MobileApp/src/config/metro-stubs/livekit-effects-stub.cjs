/**
 * @fileoverview Metro bundle-diet stub for browser-only LiveKit audio/video effects
 * (`LiveKitRoomCore/dist/livekit-effects.js`) in React Native / Hermes (ADR-3).
 *
 * WebAudio `AudioWorkletNode` RNNoise and browser Canvas/WebGL virtual background blur
 * depend on browser-only processors (`@livekit/krisp-noise-filter`, `@livekit/track-processors`)
 * already stubbed out on mobile; native mobile audio uses OS hardware AEC/NS via LiveKit AudioSession.
 */

const RNNOISE_WORKLET_PROCESSOR_NAME = 'mj-rnnoise-processor';

async function ApplyNoiseFilterWithFallback() {
  return { Applied: false, Backend: 'none' };
}

async function ApplyNoiseFilter() {
  return false;
}

async function ApplyBackgroundEffect() {
  return false;
}

function ResolveBackgroundImageForProcessing() {
  return null;
}

function IsSvgDataUrl(url) {
  return typeof url === 'string' && url.trim().toLowerCase().startsWith('data:image/svg+xml');
}

function IsLiveKitCloudServerUrl() {
  return false;
}

function DetectKrispLicenseAvailable() {
  return false;
}

class RnnoiseAudioWorkletProcessor {
  constructor() {
    this.name = RNNOISE_WORKLET_PROCESSOR_NAME;
  }
  async init() {}
  async restart() {}
  async destroy() {}
  ToTrackProcessor() {
    return {
      name: this.name,
      processedTrack: undefined,
      init: async () => {},
      restart: async () => {},
      destroy: async () => {},
    };
  }
}

async function CreateRnnoiseAudioWorkletProcessor() {
  return new RnnoiseAudioWorkletProcessor().ToTrackProcessor();
}

module.exports = {
  RNNOISE_WORKLET_PROCESSOR_NAME,
  ApplyNoiseFilter,
  applyNoiseFilter: ApplyNoiseFilter,
  ApplyNoiseFilterWithFallback,
  ApplyBackgroundEffect,
  applyBackgroundEffect: ApplyBackgroundEffect,
  ResolveBackgroundImageForProcessing,
  IsSvgDataUrl,
  CreateRnnoiseAudioWorkletProcessor,
  DetectKrispLicenseAvailable,
  IsLiveKitCloudServerUrl,
  RnnoiseAudioWorkletProcessor,
};
