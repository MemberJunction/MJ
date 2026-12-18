---
"@memberjunction/ai-agents": patch
"@memberjunction/desktop-app": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
---

Wire opt-in OS desktop control end to end for realtime voice sessions running inside Electron (`app://mj-shell` and external `--url` launches):

- **`@memberjunction/ai-agents`:** Documents `ControlDesktop` discovery in `REALTIME_APP_CONTROL_GUIDANCE` so realtime agents check `surfaceSnapshot.SessionActions` before stating they cannot control the user's computer (covering transports where mid-call context notes are inert).
- **`@memberjunction/desktop-app`:** Adds `DesktopStandaloneConsentController` (`app://mj-shell/control-consent.html`, reusing `mj-desktop-control-consent-modal`) so external `--url` shells present a native always-on-top consent dialog and deny pending leases fail-closed on close. Allows `ControlRespondConsent` from either the main window or the active consent window while keeping `ControlExecuteAction` strictly main-window only.
- **`@memberjunction/ng-conversations`:** Adds `RealtimeDesktopControlService` (strictly inert in plain browsers without `window.mjDesktopBridge.Control`; injected by both `ConversationsRuntimeBootstrap` and `RealtimeSessionOverlayComponent`). Inside Electron, syncs `SetScreenShareState`, registers the `ControlDesktop` realtime tool while a call is active, announces it via `SendContextNote` when the call enters `listening` (and when screen share turns on), gates OS input on active screen sharing + approved time-boxed lease (never self-approves), strips raw base64 screenshots from tool replies, and stops active leases when the call ends.
