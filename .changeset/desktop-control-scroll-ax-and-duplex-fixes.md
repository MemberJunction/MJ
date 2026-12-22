---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/desktop-app": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/realtime-runtime": minor
---

Fix macOS/Windows/Linux scroll sign parity and smooth multi-tick macOS scrolling with active-window-center fallback and a post-scroll zero-diff guard; replace slow System Events AppleEvent accessibility traversal on macOS with a fast compiled-on-demand native Swift `AXUIElement` helper (with JXA fallback); improve Gemini Live Duplex 1 with capability-aware in-flight `run_goal`, default `thinking_level: 'low'`, and imperative `EndVoiceCall`/`StopScreenShare` prompt guidance; keep live screen-share frames flowing during `run_goal` with immediate post-step frame pushes, raise default screen-share sampling from `1/3` to `1 fps` (with static-frame deduplication intact), and instruct agents to favor the live visible screen as primary truth; make the floating Desktop Control HUD and border overlay non-activating (`type: 'panel'` + `showInactive()`); warp and align the macOS OS cursor before mouse click/double-click/drag/scroll events and guard `CheckRuntimeSafetyGuards()` against in-flight pointer actions and overlapping cursor polls to eliminate false `mouse-takeover` pauses; add the startup gallery vision-planner rule; and raise the default supervised desktop-control lease duration from 5 to 15 minutes.
