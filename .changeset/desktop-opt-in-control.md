---
"@memberjunction/ai-control-security-core": patch
"@memberjunction/browser-extension-core": patch
"@memberjunction/browser-extension-host": patch
"@memberjunction/computer-use": patch
"@memberjunction/desktop-app": patch
---

Add full v1 opt-in OS desktop control (ADR-6): extract platform-agnostic 5-tier `SupportPermissionLadder`, MDM `ControlPolicyCascade`, time-boxed `ControlLeaseManager`, browser + OS `SensitiveTargetGuard`, and redacted audit sanitization into L0 `@memberjunction/ai-control-security-core`; refactor `@memberjunction/browser-extension-core` and `@memberjunction/browser-extension-host` to delegate to it; implement DI-backed macOS/Windows/Linux native OS input and accessibility helpers, `DesktopControlHostManager`, frozen `window.mjDesktopBridge.Control` IPC surface, explicit time-boxed opt-in modal, full-monitor click-through safety border overlay, floating Pause/Stop HUD, global `CommandOrControl+Alt+Escape` kill-switch, human mouse-takeover auto-pause, and redacted audit logging with offline buffer in `@memberjunction/desktop-app`; and add optional `IDesktopControlBackend` / `DesktopControlBrowserAdapter` integration in `@memberjunction/computer-use`.
