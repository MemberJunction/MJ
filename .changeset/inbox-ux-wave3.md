---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Inbox Wave 3 polish and architecture upgrades:

- Inline PDF.js canvas + unsandboxed `%PDF-`-validated blob viewer fixing Chromium sad-page PDF previews.
- Server-side OneDrive/SharePoint Graph Shares API inline preview resolution (including `?format=pdf` for Word/PowerPoint documents and multi-hop allowlisted Microsoft redirects with `Files.Read` fallback messaging).
- Native inline multi-sheet spreadsheet previewer (`.xlsx`, `.xls`, `.csv`, `.tsv`) with sticky headers and semantic design tokens.
- Decluttered thread header with compact `📎 N` attachments popover, zero-chrome Tag icon + searchable tag picker (`L` shortcut), and hidden empty `⚡ Actions` buttons.
- 100% provider-metadata-driven channel capabilities (`ConversationModel`, `SupportedReplyModes`, `SupportsRecipientEditing`, `SupportsSubjectEditing`, `SupportsReactions`, `ReactionPalette`, `SupportsQuoteReply`, `SupportsCalendar`), compact Teams composer with inline expand, and user preferences (`DefaultEmailReplyMode`, `AlwaysShowEmailComposer`, `ReadingPaneWidth`, `BumpOnOwnReply`) persisted via `UserInfoEngine`.
- Teams-style upper-right message hover pill with quick reactions on all messages, `⋯` overflow menu, and unclipped Queued/Draft outbox card bottom borders.
- Authoritative independent per-view sidebar counts (`Inbox.GetViewCounts` + `Inbox.ListThreads` `IncludeViewCounts`), user-scoped `InboxEngine` client cache, background next-page prefetch with seamless `IntersectionObserver` infinite scroll, Teams 1:1 DM & 2/3/4-quadrant composite avatars with `48x48` base64 caching, and accurate outbound `SenderName` resolution.
