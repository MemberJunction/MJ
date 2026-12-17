---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-mj-livekit-room": patch
---

Deliver bundled Electron companion surfaces (Quick Summon spotlight overlay, anchored Tray Popover, Floating Realtime Mini-Bar, and Pinned Widget surface) served over `app://mj-shell` with strict CSP and `window.mjDesktopBridge`, add origin-scoped session media permission handlers, `desktopCapturer` source sanitization with an in-app screen/window picker UI, macOS TCC permission inspection/prompt IPC helpers, and wire LiveKit screen-share pre-flight and Floating Realtime Mini-Bar synchronization.
