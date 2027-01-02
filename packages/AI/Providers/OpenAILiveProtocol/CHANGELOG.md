# @memberjunction/ai-openai-live-protocol

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [84c62db]
  - @memberjunction/ai@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [7e0a44c]
- Updated dependencies [60cb5c3]
- Updated dependencies [37c534b]
- Updated dependencies [f185101]
- Updated dependencies [4af179c]
- Updated dependencies [5ff32e5]
- Updated dependencies [64b76a9]
- Updated dependencies [0d53669]
  - @memberjunction/ai@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 15b8d88: Implement the remaining GPT-Live 1.2 WebRTC follow-ups:
  - **WebRTC H.264 inbound video / screen sharing (`@memberjunction/ai-realtime-client`):** `OpenAILiveClient` negotiates a `sendonly` video transceiver before `createOffer()` for `gpt-live-1.2` (preferring H.264 via `setCodecPreferences` when available), supports mid-call `SetVideoTrack` / `ReplaceVideoStream` / `StopVideoSharing` via `sender.replaceTrack` with automatic `ended` cleanup, preserves video across reconnects, and emits `session.thinking.append` / `session.instructions.append` context-sync events (deferring sync during standby until `session.resumed`).
  - **Instant Connect pre-negotiated WebRTC tickets (`@memberjunction/ai`, `@memberjunction/ai-openai`, `@memberjunction/ai-realtime-client`, `@memberjunction/server`):** Adds `CreateInstantConnectTicket` (`POST /v1/live/connections`) and `RefreshInstantConnectTicket` (`POST /v1/live/connections/{id}`, handling `200 OK` kept and `201 Created` replaced), opt-in `PrepareInstantConnect` / `RefreshInstantConnect` / `ActivateInstantConnect` on `OpenAILiveClient` (with optional fallback to `POST /v1/live/sessions`), and broker routing with `Cache-Control: private, no-store` while leaving the standard `/v1/live/sessions` flow as the default.
  - **Video surcharge & standby duration pricing (`@memberjunction/ai`, `@memberjunction/ai-engine-base`, `@memberjunction/ai-openai-live-protocol`, `@memberjunction/core-entities-server`, `metadata/`):** Tracks `ActiveVideoSeconds` and `StandbySeconds` (handling `session.paused` / `session.resumed` and nested `event.session.id` on `session.started`), adds `Realtime.Pricing.VideoInput` (`+$0.02/min` video surcharge) and `Realtime.Pricing.Standby` (`$0.02/min` standby rate) to `RealtimePricingSettings` / `IAIConfiguration.ts` and `gpt-live-1.2` metadata, and prices mixed active audio-only (`$0.05/min`), active audio+video (`$0.07/min`), and standby (`$0.02/min`) segments via `PriceLiveDurationBreakdown` and `CalculateOpenAILiveCost`.

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [567e89a]
- Updated dependencies [15b8d88]
- Updated dependencies [f122ec3]
  - @memberjunction/ai@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 23a7a6c: Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

  Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

  Keep an active voice call accessible outside Chat with a movable timer. Expand opens the floating controls. Minimize preserves the call, and ending it restores the usual chat button. Users can also minimize the screen share preview while continuing to share.

  During guided tours, check the current MJ view at each stop and offer screen sharing once when the call supports it. The user chooses what to share.

  Let agents find and open saved views directly from Data Explorer Home, including pinned views. Ask for a choice when multiple accessible views share a name.

  While sharing the current Explorer tab in a supported browser, users can separately allow agent navigation, typing in search and filter fields, and scrolling. Control ends when revoked, when the tab is hidden, or when the share changes or ends.

### Patch Changes

- Updated dependencies [e8f3172]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
  - @memberjunction/ai@6.3.0-edge.6
