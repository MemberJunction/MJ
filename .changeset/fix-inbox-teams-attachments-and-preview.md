---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix Microsoft Teams file attachment parsing, rendering, and on-demand download/open, and fix middle-rail outbound reply snippet attribution ("You: ") and read-state clearing.

- Parse Microsoft Graph Teams `chatMessage.attachments[]` (SharePoint/OneDrive `reference` files with extension-based MIME inference, Adaptive Cards, skipping `messageReference`) and `hostedContents` inline images with strict `https://` URL validation (`ValidateSafeHttpsUrl`), stripping `<attachment>` placeholder markup cleanly across sync and UI sanitizers.
- Render crisp semantic-token file attachment cards (`PDF`, `DOC`, `XLS`, `PPT`, `IMG`, `FILE`) with safe `target="_blank" rel="noopener noreferrer"` external open links for cloud references and `TeamsDelegatedChatInboxProvider.GetAttachmentContent` download/fallback support.
- Propagate `LastMessageDirection`, `LastMessageSenderName`, and `LastMessageSenderAddress` from server thread summaries and thread hydration into the middle-rail list so self-sent replies always render with a `"You: "` prefix rather than attributing your own reply to another participant, and ensure outbound replies never mark threads unread and clear stale unread state when newest.
