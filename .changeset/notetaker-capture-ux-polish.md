---
"@memberjunction/core": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/realtime-runtime": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-base-application": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
---

Notetaker Studio & Live Call Agent UX polish and bug fixes:
- Compact chip-first Live Call Agent picker (collapsed by default with `+ Add agent` on-demand drawer, `Done`/`Escape` close, fixed-width `24px × 24px` icon slots with `fa-robot` fallback) and Font Awesome `fa-solid fa-book-open` icon for Betty in core agent metadata.
- Persist Note Template, Disclosure Method, and custom Disclosure Notice Text via `UserInfoEngine.Instance`, and tighten Mandatory Participant Disclosure and New Meeting Capture layout.
- Embed a `Call Agent` review & interactive debrief tab (`<mj-notetaker-call-agent-tab>`) on completed Notetaker sessions with saved Cards channel review in `<mj-realtime-session-overlay>`.
- Harden the Ask Agent input against password-manager overlays, show immediate Ask thinking feedback with live elapsed timer, and activate the Working indicator during internal realtime thinking (`response.created`/`response.done`, `SendText`, and local client tools like `Cards_ShowCard`).
- Streamline live recording into a 2-pane split with a collapsible Pinned Timestamps strip and a `Scratchpad` | `Live Transcript` toggle.
- Enable on-demand `Whiteboard`, `ArtifactWorkspace`, and `InteractiveComponent` channels in Notetaker Live Call Agent (showing channel tabs only when >1 surface channel is active) and flip `Cards` channel `DefaultAvailability` to `all-sessions` (keeping `DisplayPolicy: 'on-demand'`).
- Add a global pulsing `Recording MM:SS · Notetaker` pill in MJ Explorer's header (`NotetakerActiveSessionService` + `<mj-notetaker-recording-pill>`) for 1-click return when navigating away during recording.
- Fix `Notetaker.PublishNoteToArtifact` (`resolveNoteArtifactTypeId`) to prefer MJ's built-in `Markdown Document` artifact type via `ArtifactMetadataEngine` cache with `Generic Text` and `text/markdown` MIME fallback.
