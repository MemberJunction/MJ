---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
---

Live Call Agent Phase 4B polish:
- Tag 194 strictly read-only core actions in `metadata/actions/` with `Config.sideEffectLevel = 'read'` so delegated research and query sub-agents retain read-only lookup tools under `ToolPolicy: 'read-only'` while mutating and outbound actions remain fail-closed blocked.
- Add an in-progress "Working…" banner with live active agent/tool labels, elapsed counter, and token-compliant pulse/shimmer indicator to `RealtimeCardsSurfaceComponent` and `NotetakerLiveAgentRailComponent`.
- Default Notetaker Studio audio source mode to `'mic-only'` (avoiding unexpected screen/tab-share prompts) and persist user audio source preference via `UserInfoEngine.Instance` (`mj.notetaker.audioSourceMode.v1`).
- Surface a router-free "View Call Agent Session" link and interactive non-listen-only "Debrief with Agent" launch flow on completed Notetaker sessions with a linked `LiveAgentSessionID`.
