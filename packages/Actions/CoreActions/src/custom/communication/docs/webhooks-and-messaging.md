# Webhooks & MJ Communication Framework Actions

> [Core Actions Root](../../../../README.md) / [Communication](../README.md) / **Webhooks & Messaging**

Covers direct single-recipient delivery, audience-wide messaging, and incoming webhook connectors for Slack and Microsoft Teams.

---

## 1. MJ Communication Framework Actions

### `__SendSingleMessage` (`SendSingleMessageAction`)
Thin wrapper around `@memberjunction/communication-engine` for sending a single email, SMS, or provider-supported message.
- **Inputs:** `Provider` (configured `MJ: Communication Providers` name, e.g. `SendGrid`, `Microsoft Graph`, `Gmail`), `MessageType` (e.g. `Email`, `SMS`), `From`, `To`, `Subject`, `Body`.
- **Configuration:** Requires the target provider to be configured and active in `MJ: Communication Providers` with its provider credentials.

### `Send To Audience` (`SendToAudienceAction`)
Dispatches a message across an `AudienceSource` (such as an MJ List or View) with built-in preview support and skip/failure accounting.
- **Outputs:** `TotalAudienceSize`, `WillReceiveCount`, `SkippedCount`, `FailedCount`, `SkippedRecords`, `PreviewOnly`.
- **Tip:** Pair with [`Resolve Audience`](../../lists/README.md) or run with `PreviewOnly = true` first to verify audience size before committing a large send.

---

## 2. Incoming Webhook Connectors

### `Slack Webhook` (`SlackWebhookAction`)
Posts plain text, Block Kit `Blocks`, or `Attachments` to a Slack incoming webhook URL.
- **Inputs:** `WebhookURL` (required), `Message`, `Blocks`, `Attachments`, `Username`, `IconEmoji`, `IconURL`, `Channel`, `ThreadTs`.
- **Result Codes:** `MESSAGE_SENT`, `MISSING_WEBHOOK_URL`, `INVALID_WEBHOOK_URL`, `MISSING_CONTENT`, `REQUEST_FAILED`.

### `Teams Webhook` (`TeamsWebhookAction`)
Posts plain text, MessageCard sections/actions, or Adaptive Cards (`Card`) to a Microsoft Teams incoming webhook URL.
- **Inputs:** `WebhookURL` (required), `Message`, `Card`, `Title`, `ThemeColor`, `Summary`, `Sections`, `PotentialAction`.
- **Result Codes:** `MESSAGE_SENT`, `MISSING_WEBHOOK_URL`, `INVALID_WEBHOOK_URL`, `MISSING_CONTENT`, `INVALID_PAYLOAD`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `UNEXPECTED_RESPONSE`, `REQUEST_FAILED`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

await ActionEngineServer.Instance.RunAction({
    ActionName: 'Slack Webhook',
    Params: [
        { Name: 'WebhookURL', Value: process.env.SLACK_ALERTS_WEBHOOK_URL },
        { Name: 'Message', Value: 'Nightly data sync completed with 0 errors.' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Communication README](../README.md)
- [Connected Chat Guide](./connected-chat.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
