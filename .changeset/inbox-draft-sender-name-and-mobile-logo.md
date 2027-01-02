---
"@memberjunction/core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/mobile-app": minor
---

Pass the logged-in user's real sender identity (`SenderName`, `SenderFirstName`, `SenderEmail`, `SenderTitle`, aligned with connected-account and Org Shared scope rules) into Unified Inbox's `Inbox: Draft Reply` prompt, forbid `[Your Name]`/`[My Name]`/`[Name]`/`[Sender]` placeholders in the prompt template, and add a deterministic post-processing safeguard that replaces or cleanly strips sender placeholders without touching code, links, or recipient greetings. Replace the generic `"M"` sign-in badge in `@memberjunction/mobile-app` with the official MemberJunction bowtie/infinity SVG logo while preserving custom remote logo rendering (on a neutral surface badge for light/dark readability) and white-label monogram fallbacks.
