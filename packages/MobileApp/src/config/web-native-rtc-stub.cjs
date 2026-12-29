/**
 * @fileoverview Web-only stub for native-only `@livekit/react-native` /
 * `@livekit/react-native-webrtc` modules (`RTCVideoView` calls `requireNativeComponent`,
 * which does not exist on `react-native-web`). Resolved strictly when `platform === 'web'`.
 */

const React = require('react');

function NoopVideoView() {
  return null;
}

module.exports = {
  __esModule: true,
  default: NoopVideoView,
  RTCView: NoopVideoView,
  VideoView: NoopVideoView,
  AudioSession: {
    startAudioSession: async () => undefined,
    stopAudioSession: async () => undefined,
    configureAudio: async () => undefined,
  },
  registerGlobals: () => undefined,
  useIOSAudioManagement: () => undefined,
  useParticipant: () => ({}),
  useRoom: () => ({}),
  isTrackReference: () => false,
  React: React,
};
