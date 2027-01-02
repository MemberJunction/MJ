---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-connected-accounts": minor
"@memberjunction/ng-inbox": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-bootstrap": minor
---

Harden group-channel read-state semantics across Teams Channels, Google Chat, and Slack, and introduce `MJ: Inbox Channel Types.Configuration` JSONType with a 2-tier "Open in Native Client" architecture across Web/Angular, Electron, and Mobile:

- **Read-state hardening**:
  - **Microsoft Teams Channels**: Establish per-channel baseline timestamps so initial channel syncs and historical backfills mark pre-baseline messages as read while post-baseline messages from teammates without a later self-authored reply default to unread.
  - **Google Chat**: Integrate native `spaceReadState` and `threadReadState` GET/PATCH endpoints (`chat.users.readstate` / `chat.users.readstate.readonly`), comparing message `createTime` against `max(spaceReadState.lastReadTime, threadReadState.lastReadTime)` with graceful HTTP 403/401 fallback to pre-sync baseline = read.
  - **Slack**: Preserve `LastReadTs` cursor handling and apply pre-sync baseline = read fallback (plus later self-reply = read) when `LastReadTs` is absent on freshly-joined or backfilled channels.
- **`MJ: Inbox Channel Types.Configuration` & 2-tier "Open in Native Client"**:
  - Add nullable `Configuration` column to `InboxChannelType` (SQL Server + PostgreSQL migrations), `InboxChannelTypeConfiguration` JSONType metadata + generated `ConfigurationObject` accessor, and declarative channel-type configs for Outlook, Gmail, Teams Chat, Teams Channels, Slack, and Google Chat.
  - Add pure L0 client-open resolution engine and 5 built-in drivers (`TeamsInboxClientOpenDriver`, `SlackInboxClientOpenDriver`, `OutlookInboxClientOpenDriver`, `GmailInboxClientOpenDriver`, `GoogleChatInboxClientOpenDriver`) with strict URI scheme allowlisting (`https:`, `msteams:`, `slack:`, `ms-outlook:`, `googlegmail:`, `gchat:`) and L3A `ClassFactory` bridge (`MJBaseInboxClientOpenDriver`).
  - Surface provider deep-link metadata (`WebUrl`, `ProviderThreadID`, `ExternalOpenMeta`) and integrate the **"Open in `<Provider>` ▾"** split button & dropdown in Web/Angular, native protocol allowlisting in Electron, and `Linking.openURL` native→web fallback in Mobile.
