---
"@memberjunction/ai-agents": patch
"@memberjunction/ng-shared-generic": patch
"@memberjunction/ng-conversations": patch
---

Polish Notetaker Studio Live Call Agent UX, Level 2 HTML cards, live transcript controls, and chained post-call debrief sessions:

- Register `Whiteboard`, `ArtifactWorkspace`, and `InteractiveComponent` as `on-demand` `HostChannels` in `BuildLiveCallAgentStartOptions` (keeping `Cards` `open-on-start`, overriding Whiteboard's default without affecting Chat, and opting in `InteractiveComponent` instead of dropping it as `opt-in-not-included`).
- Add Live Transcript auto-scroll with manual scroll-up pause + floating "Jump to latest" `mjButton`, temporary 2.5s fresh-entry highlight with timer cleanup, default filtering of agent side-channel turns with a "Show agent turns" toggle, instant live transcript preview on stop while batch transcription runs, and an optional mic-only "Use live transcript" finalize fast-path persisted via `UserInfoEngine`.
- Expand `SanitizeRealtimeCardHtml` / `SanitizeRealtimeCardStyleValue` to permit token-only `color-mix(in srgb, ...)`, `linear-gradient()` / `radial-gradient()`, `var(--mj-*, fallback)`, `repeat()` / `minmax()` / `fr` grids, tokenized `box-shadow`, and safe geometric inline `<svg>` visuals while keeping XSS and raw colors blocked; add `:host ::ng-deep .mj-card-html` `.mj-card-*` utilities and update `Cards_ShowCard` tool guidance.
- Walk the forward `LastSessionID` chain in `NotetakerCallAgentTabComponent` (`Live Call` -> `Debrief #1` -> `Debrief #2` ...), chain new debriefs onto the latest session, auto-refresh and select newly completed debriefs, and hide the duplicate inner `Resume session` CTA.
