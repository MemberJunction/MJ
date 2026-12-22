---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/desktop-app": minor
"@memberjunction/ng-conversations": minor
---

Fix macOS/Windows/Linux scroll sign parity and smooth multi-tick macOS scrolling with active-window-center fallback and a post-scroll zero-diff guard; replace slow System Events AppleEvent accessibility traversal on macOS with a fast compiled-on-demand native Swift `AXUIElement` helper (with JXA fallback); improve Gemini Live Duplex 1 with capability-aware in-flight `run_goal`, default `thinking_level: 'low'`, and imperative `EndVoiceCall`/`StopScreenShare` prompt guidance; make the floating Desktop Control HUD and border overlay non-activating (`type: 'panel'` + `showInactive()`); add the startup gallery vision-planner rule; and raise the default supervised desktop-control lease duration from 5 to 15 minutes.
