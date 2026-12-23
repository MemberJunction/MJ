---
"@memberjunction/core": minor
"@memberjunction/ai-control-security-core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/desktop-app": minor
"@memberjunction/ng-conversations": minor
---

Add four desktop-control and realtime optimizations: (1) multi-monitor active window auto-relocation onto `SharedDisplayBounds` via native macOS `AXUIElement` (`moveActiveWindowToDisplay`, skipping on-display windows, own Electron HUD/overlay windows, and `SensitiveTargetGuard`-blocked apps, with automatic post-launch and off-display relocation + re-snapshot in the vision planner loop); (2) native `AXSlider` `MinValue`/`MaxValue` exposure and `setElementValue` support across desktop contracts, IPC validation, `DesktopControlHostManager`, macOS Swift `AXUIElement` helper, and Vision Planner prompt/schema, plus extending post-action pixel-diff and 1:1 zoom-crop stuck recovery to `drag`; (3) clearer desktop-control approval/share guidance that asks what the user wants instead of guessing unrequested actions (while preserving normal cross-session memory) and stricter required `operation` schema/descriptions to prevent empty `{}` `ControlDesktop` calls; and (4) rapid duplicate `run_goal` deduplication within an 8-second window (`AlreadyRunning: true`) while preserving immediate preemption for changed goals or new `visualGuidance`.
