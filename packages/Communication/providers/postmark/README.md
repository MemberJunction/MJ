# @memberjunction/communication-postmark

Postmark transactional email provider for the MemberJunction Communication Framework (`@memberjunction/communication-engine`), implemented as a full peer of `@memberjunction/communication-sendgrid`.

## Capabilities

| Operation | Supported | Notes |
|-----------|-----------|-------|
| `SendSingleMessage` | Yes | `POST /email` with custom headers, first-party tracking disable, `mj_log_id` metadata correlation, `ProviderMessageID`, and `DryRun` |
| `CreateSubscription` / `DeleteSubscription` | Yes | Configures / clears `InboundDomain` and `InboundHookUrl` via `PUT /server` |
| `ParseNotification` | Yes | Parses both Postmark Event Webhooks (`Delivery`, `Bounce`, `SpamComplaint`, `Open`, `Click`, `SubscriptionChange`) and Inbound JSON webhooks |
| `CreateDomainAuthentication` / `VerifyDomainAuthentication` / `DeleteDomainAuthentication` | Yes | Postmark Domains API (`/domains`, `verifyDKIM`, `verifyReturnPath`) + `_dmarc.<domain>` DNS check |
| `RemoveSuppression` | Yes | `POST /message-streams/:stream/suppressions/delete` |
| `GetMessages` / `ForwardMessage` / `ReplyToMessage` / `CreateDraft` | No | Transactional email service (no mailbox access) |

## Environment Variables

- `COMMUNICATION_VENDOR_API_KEY__POSTMARK` (or `COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK`) — Postmark Server API token (`X-Postmark-Server-Token`)
- `COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK` — Postmark Account API token (`X-Postmark-Account-Token`), required for Sending Domain Authentication
- `COMMUNICATION_VENDOR_MESSAGE_STREAM__POSTMARK` — Optional default message stream ID (defaults to `outbound`)
- `COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK` — Shared secret verified on Postmark Event and Inbound webhooks
