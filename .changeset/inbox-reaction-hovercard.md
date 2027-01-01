---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Add Teams/Outlook-style message reaction hover cards ("Who Reacted") to Unified Inbox. Preserves reactor display names, emails, self-identity flags, and reaction timestamps across Teams, Outlook, MJ Collaboration, and the Slack reaction parser, projects viewer self-identity safely for shared and delegated mailboxes, normalizes legacy count-only/ID-only reaction records gracefully, and renders a viewport-safe, keyboard-accessible floating hover card with "You"-first highlighting, avatar initials/photos, multi-emoji tabs with grouped "All" breakdown, and "+N more" truncation using semantic `--mj-*` design tokens.
