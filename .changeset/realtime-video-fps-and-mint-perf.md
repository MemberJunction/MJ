---
"@memberjunction/ai-realtime-client": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ng-whiteboard": patch
"@memberjunction/ng-conversations": patch
---

Reduce realtime voice/screen-share token burn and initial mint prompt size:

- Lower `DEFAULT_SCREEN_MAX_DIMENSION` from `1280` to `768` px (~64% fewer pixels per frame; on-demand vision planning remains at `1280` px) and lower the default screen-share sampling rate to `1/3` fps (1 frame every 3 seconds, clamped by provider `InboundVideoRate` and configurable via `ScreenCaptureRate` / `ScreenMaxDimension`).
- Add unchanged-frame deduplication for screen-share captures with a configurable 18s keepalive (`ScreenKeepaliveIntervalMs`), plus `OnFrameSkipped` activity signaling so idle screens do not trip the stall watchdog.
- Expose `CaptureNow()` on `FrameSampler` / `IRealtimeFrameSampler` and `ForceSendScreenFrame()` on `RealtimeCaptures` / `RealtimeSessionRuntime` so callers can push one fresh screen frame immediately after an action completes.
- Tighten redundant prose in `Whiteboard_*`, `browser_*`, and `Media_*` tool definitions and omit empty duplicated parameter descriptions in `RealtimeClientSessionService.mapActionToToolDefinition`, trimming 9,548 serialized JSON chars (~2.4K estimated tokens, 37.2% reduction across those 37 tools) from the session mint payload without removing tools or safety guidance.
