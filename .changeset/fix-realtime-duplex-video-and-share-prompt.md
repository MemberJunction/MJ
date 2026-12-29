---
"@memberjunction/ai-realtime-client": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
---

Fixes two realtime screen-share issues:

- **Adaptive frame scaling & SCTP-safe pacing for `gemini-live-duplex-1`:** Adds `MaxInboundVideoFrameBytes` on `BaseRealtimeClient` (overridden on `GeminiDuplexClient` from the active/fallback SCTP message limit minus the `AppendVideo` JSON envelope and a safety margin), adds adaptive JPEG quality step-down and dimension downscaling (to a 320 px longer-side floor) in `FrameSampler` via `MaxFrameBytes`, switches `GeminiDuplexClient.SendVideoFrame` to `MinVideoFrameSpacingMs` for jitter headroom, adds a throttled warning when oversize frames are dropped, and configures `RealtimeCaptures` with `1280` px (screen) / `640` px (camera) caps and a live `MaxFrameBytes` getter.
- **Capture consent prompt visibility in compact floating calls:** Adds `HasPendingCapturePrompt` on `RealtimeSessionOverlayComponent` (with zone-safe subscription to active `RealtimeCaptureChannel` view status changes) and drops `.compact-call` while a `ScreenShare` or `Camera` prompt is in the `'asked'` state so the floating call card expands to show the prompt and returns to compact when dismissed.
