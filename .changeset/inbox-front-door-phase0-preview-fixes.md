---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Add L0/L1 inline Attachment Preview Modal (provider-abstracted via `Inbox.GetAttachmentContent` with safe image/SVG, sandboxed PDF, TextDecoder text/JSON/code, zero-dep DOCX paragraph extraction, unsupported binary fallback, download, hidden-iframe print, and Escape dismissal) and ship 4 Inbox Front Door Phase 0 fixes: include `From` sender (`SenderAddress`/`SenderName`) in `DeterministicT0Resolver` across all providers, extract Microsoft Graph `from.emailAddress.name` into `SenderName` for Outlook Graph and Shared Mailbox sync, replace naive full-table scans and substring `indexOf` matching in `DeterministicT0Resolver` with targeted batched `IN (...)` `ExtraFilter` queries and word-boundary matching, and auto-clear hidden channel filters back to All (Unified Inbox).
