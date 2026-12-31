---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Implement true two-way read/unread synchronization across Microsoft Teams (`viewpoint.lastMessageReadDateTime` watermark + `markChatReadForUser`/`markChatUnreadForUser` write-back), Outlook, Gmail, and multi-source channels, trigger optimistic `MarkRead` on opening unread threads, establish a crisp native system UI font stack and unlayered heading typography shield in `.mj-inbox-root`, and stretch expanded chat/email composers to full panel height with docked bottom actions.
