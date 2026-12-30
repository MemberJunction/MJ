---
"@memberjunction/core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/server-bootstrap": minor
---

Add the first-class live Gmail channel driver (`GmailOAuthInboxProvider`, `DriverClass: 'GmailOAuth'`) and declarative `MJ: Inbox Channel Types` metadata seed row with delegated Google OAuth token resolution, incremental `historyId` sync (strictly `INBOX`-only by default), RFC 2822 MIME dispatch with `X-MJ-Thread-ID` / `X-MJ-Message-ID` correlation headers, on-demand attachment downloads, bidirectional `ApplyAction` mutations, Gmail user-label `GetSourceTags` / `SetSourceTags` (auto-creating missing labels while preserving system labels), and declarative `gmail.applyLabels`, `gmail.archive`, and `gmail.star` provider actions.
