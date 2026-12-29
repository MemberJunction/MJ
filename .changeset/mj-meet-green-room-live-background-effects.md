---
"@memberjunction/livekit-room-core": patch
"@memberjunction/ng-mj-livekit-room": patch
---

Apply real live Blur and Virtual Background processing to the MJ Meet Green Room camera preview. New `LiveKitPreviewBackgroundEffects` wraps the pre-join camera track in a user-provided `LocalVideoTrack`, runs `@livekit/track-processors` on it (serialized, superseding stale requests), and releases MediaPipe/WebGL resources via `stopProcessor(false)` without stopping the host-owned camera. `ApplyBackgroundEffect` now switches an existing `BackgroundProcessor` in place (`switchTo`) and rasterizes SVG data-URI backdrops to PNG before `VirtualBackground` loads them. `MJMeetingLobbyComponent` feeds the processed stream into `<mj-camera-check>`, re-applies on camera switch/saved preference, tears down on Join/Back/destroy/camera-off, and shows a non-blocking hint when background processors are unsupported.
