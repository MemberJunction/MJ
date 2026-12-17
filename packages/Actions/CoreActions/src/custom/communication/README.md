# Communication Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/communication/`)

Covers outbound messaging through the MJ Communication Framework (single messages and audience campaigns), incoming Slack/Microsoft Teams webhooks, and owner-scoped on-demand reading of connected chat workspaces (Microsoft Teams, Slack, and Google Chat).

---

## Sub-Area Deep-Dives

| Area | Documentation | Components |
|---|---|---|
| **Connected Chat (Teams / Slack / Google Chat)** | [Connected Chat Guide](./docs/connected-chat.md) | `ListConnectedChatChannelsAction`, `ReadConnectedChatMessagesAction`, `ConnectedChatService`, `DefaultConnectedChatPreferenceLoader` |
| **Webhooks & MJ Communication Framework** | [Webhooks & Messaging Guide](./docs/webhooks-and-messaging.md) | `SendSingleMessageAction`, `SendToAudienceAction`, `SlackWebhookAction`, `TeamsWebhookAction` |

---

## Action Catalog

| Action Name | Class Name | Key Parameters | Outputs / Result Codes | Notes |
|---|---|---|---|---|
| `__SendSingleMessage` | `SendSingleMessageAction` | `Provider`, `MessageType`, `From`, `To`, `Subject`, `Body` | Returns send status from `CommunicationEngine` | Thin wrapper over MJ Communication Framework |
| `Send To Audience` | `SendToAudienceAction` | Audience source, message/template params, `PreviewOnly` | Outputs: `TotalAudienceSize`, `WillReceiveCount`, `SkippedCount`, `FailedCount`, `SkippedRecords`, `PreviewOnly` | Bulk delivery with preview mode and suppression/skip reporting |
| `Slack Webhook` | `SlackWebhookAction` | `WebhookURL`, `Message` / `Blocks` / `Attachments`, `Username`, `IconEmoji`, `IconURL`, `Channel`, `ThreadTs` | `MESSAGE_SENT`, `MISSING_WEBHOOK_URL`, `INVALID_WEBHOOK_URL`, `MISSING_CONTENT`, `REQUEST_FAILED` | Incoming Slack webhook integration |
| `Teams Webhook` | `TeamsWebhookAction` | `WebhookURL`, `Message` / `Card`, `Title`, `ThemeColor`, `Summary`, `Sections`, `PotentialAction` | `MESSAGE_SENT`, `INVALID_PAYLOAD`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `REQUEST_FAILED` | Incoming Microsoft Teams webhook / Adaptive Card integration |
| `List My Connected Chat Channels` | `ListConnectedChatChannelsAction` | `Provider` (optional), `Limit` | Outputs: `Channels`, `ChannelCount`, `ConnectedProviders`, `Warnings` | Strictly owner-scoped under `ContextUser`; respects DM opt-in & channel exclusions |
| `Read Connected Chat Messages` | `ReadConnectedChatMessagesAction` | `Provider`, `ChannelID`, `ThreadID`, `Limit` | Outputs: `Provider`, `ChannelID`, `Messages`, `MessageCount`, `UntrustedContentEnvelope` | Wraps external chat content in untrusted-content envelope; enforces DM/channel preferences |

> **Looking for personal mailbox/calendar actions?** See [`ai/docs/chief-of-staff-and-oauth.md`](../ai/docs/chief-of-staff-and-oauth.md) for `Manage My Email Inbox and Drafts`, `Manage My Calendar Event`, and `Get My Calendar Events and Availability`.

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Connected Chat Guide](./docs/connected-chat.md)
- [Webhooks & Messaging Guide](./docs/webhooks-and-messaging.md)
