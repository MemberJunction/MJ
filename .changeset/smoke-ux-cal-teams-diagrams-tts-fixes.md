---
"@memberjunction/ai": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-artifacts": patch
---

Fixes five smoke-test UX and runtime issues across Unified Inbox Calendar, Teams chat threads, MJ Diagrams Studio, and Text-to-Speech voice previews, and ships the Option C Morphing Workspace Switcher Pill for Inbox ↔ Calendar navigation:

- Replaces the redundant static Inbox brand header next to the Calendar toggle with the high-contrast Option C Morphing Workspace Switcher Pill (`Inbox` with unread badge | `Calendar` | optional `Scheduling`) and contextual right-side primary CTA (`+ Compose` in Inbox, `+ New Event` in Calendar).
- Adds an immediate skeleton shimmer grid and `"Loading calendar..."` spinner overlay to Unified Inbox Calendar while events load or date windows change.
- Polishes the New Calendar Event modal to auto-focus Title on open, hide the Calendar dropdown when only one writable calendar exists, display an explicit spinner + `"Saving event..."` indicator while disabling fields during submission, and eliminates redundant account OAuth resolutions and `ListCalendars` round-trips in `InboxCalendarService.CreateEvent`.
- Scopes Teams/chat message hover reaction pills strictly to the message bubble and floating pill (with `pointer-events: inherit` on descendants) rather than empty horizontal row whitespace.
- Unlocks solo/offline editing and keeps the default Stencils shape palette open in `DiagramArtifactViewerComponent` when live Yjs collaboration sync is unavailable without remote collaborators, enforces conflict detection on panel-hosted diagram saves, and reserves edit-pause lockout for active multi-user conflict recovery and access revocation.
- Adds `AI_VENDOR_API_KEY__OPENAILLM` fallback resolution for `OpenAIAudioGenerator` so OpenAI `gpt-4o-mini-tts` voice previews work out of the box when only the shared OpenAI API key is configured.
