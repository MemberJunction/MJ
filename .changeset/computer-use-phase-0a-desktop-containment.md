---
"@memberjunction/desktop-app": patch
"@memberjunction/ng-conversations": patch
---

Phase 0A desktop control risk containment (PR #7982): revoke active and pending leases synchronously on screen-share end, refuse to arm control when kill-switch registration fails, remove caller-supplied ApprovedByUser authority across IPC/host/backend, require verified whole-screen display binding and session identity for quick picker control, translate shared-display coordinates before sensitive target checks, reject ungrounded scroll/wallpaper targets, scope macOS screen capture to the shared display bounds, remove summary-based early completion, redact typed text and free-form planner prose, and enforce visual egress policy in the desktop goal runner.
