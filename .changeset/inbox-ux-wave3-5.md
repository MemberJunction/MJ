---
"@memberjunction/core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-react": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/server": minor
---

Inbox Wave 3.5 pre-build hotfixes:
- Split forked/forwarded email side-branches (`::branch:<hash>`) deterministically across Exchange/Outlook and Gmail so dropped-recipient private forwards never merge with full group threads, while stripping branch suffixes on upstream reply dispatch and isolating branch recipients.
- Add `Files.Read.All` to Microsoft 365 delegated OAuth defaults, allowlist, catalog, and metadata for OneDrive/SharePoint inline previews, updating the fallback prompt and Enterprise Deployment Guide.
- Expand Document Preview Pane (`⤢`) to 100% of the reading workspace with `Back to Split View` (`⤡`) and `Esc` collapse-first behavior.
- Anchor Server Undo toasts bottom-left with zero overlap, add an inline `Undo` button inside Queued message status banners, and cap wide-screen chat streams to a left-aligned 960px reading lane while keeping email full-width.
- Auto-scroll and highlight `⌘K` deep-linked `?thread=<id>` rows in the thread list, fetching off-page threads and clearing conflicting custom/unread filters when needed.
