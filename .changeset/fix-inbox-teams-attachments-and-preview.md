---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix two Unified Inbox issues affecting Microsoft Teams and outbound thread previews:

1. **Microsoft Teams file attachments:** Parse `chatMessage.attachments[]` (including SharePoint/OneDrive `contentType: "reference"` links with URL space/apostrophe normalization, Adaptive Cards, code snippets, forwarded messages, and `hostedContents` inline images) during `TeamsDelegatedChatInboxProvider.SyncAccount`, implement `GetAttachmentContent` for hosted images and Graph `/shares/` downloads (with streaming 25 MiB cap, timeout, Microsoft redirect allowlist, and safe `https://` `ExternalUrl` fallback), strip `<attachment>` placeholders and dead `hostedContents` `<img>` tags in linear time without backtracking, backfill pre-existing rows on re-sync, and render semantic-token file attachment cards with safe `target="_blank" rel="noopener noreferrer"` open links.
2. **Middle-rail outbound preview attribution & unread state:** Track `LastMessageDirection`, `LastMessageSenderName`, `LastMessageSenderAddress`, and `LastMessageIsCurrentUser` for the latest committed (`None` / `Sent`) message across `InboxService.ListThreads`, `InboxRemoteDataAdapter`, and `MJInboxThreadListController` so self-sent replies display `"You: <snippet>"` without misattributing `Org Shared` teammate replies or queued/failed drafts, and ensure verified self-sent outbound messages never falsely mark threads unread (while preserving manual "Mark unread" on subsequent syncs and resisting forged `From` headers).
