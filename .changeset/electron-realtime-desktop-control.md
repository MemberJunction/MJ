---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-conversations": patch
---

Wire opt-in OS desktop control end to end for realtime voice sessions running inside Electron (`app://mj-shell` and external `--url` launches):

- **`@memberjunction/desktop-app`:** Adds `DesktopStandaloneConsentController` (`app://mj-shell/control-consent.html`, reusing `mj-desktop-control-consent-modal`) so external `--url` shells present a native always-on-top consent dialog and deny pending leases fail-closed on close. Allows `ControlRespondConsent` from either the main window or the active consent window while keeping `ControlExecuteAction` strictly main-window only.
- **`@memberjunction/ng-conversations`:** Adds `RealtimeDesktopControlService` (strictly inert in plain browsers without `window.mjDesktopBridge.Control`). Inside Electron, syncs `SetScreenShareState`, registers the `ControlDesktop` realtime tool while a call is active (gating OS input on active screen sharing + approved time-boxed lease; never self-approves), strips raw base64 screenshots from tool replies, and stops active leases when the call ends.
