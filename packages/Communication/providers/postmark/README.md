# @memberjunction/communication-postmark

Postmark transactional email provider for the MemberJunction Communication Framework (`@memberjunction/communication-engine`), implemented as a peer of `@memberjunction/communication-sendgrid`.

## Installation

```bash
pnpm add @memberjunction/communication-postmark
```

The provider self-registers with `ClassFactory` under the key `'Postmark'` via `@RegisterClass(BaseCommunicationProvider, 'Postmark')` and is included in `@memberjunction/server-bootstrap`.

## Capabilities

| Operation | Supported | Notes |
|-----------|-----------|-------|
| `SendSingleMessage` | Yes | `POST /email` with custom headers, first-party tracking disable (`TrackOpens: false`, `TrackLinks: 'None'`), `mj_log_id` metadata correlation, `ProviderMessageID`, custom `MessageStream`, and `DryRun` |
| `CreateSubscription` / `DeleteSubscription` | Yes | Configures / clears `InboundDomain` and `InboundHookUrl` via `PUT /server` |
| `ParseNotification` | Yes | Parses both Postmark Outbound Event Webhooks (`Delivery`, `Bounce`, `SpamComplaint`, `Open`, `Click`, `SubscriptionChange`) and Inbound JSON webhooks |
| `CreateDomainAuthentication` / `VerifyDomainAuthentication` / `DeleteDomainAuthentication` | Yes | Postmark Domains API (`POST /domains`, `PUT /domains/:id/verifyDKIM`, `PUT /domains/:id/verifyReturnPath`, `DELETE /domains/:id`) + `_dmarc.<domain>` TXT DNS check |
| `RemoveSuppression` | Yes | `POST /message-streams/:stream/suppressions/delete` |
| `GetMessages` / `ForwardMessage` / `ReplyToMessage` / `CreateDraft` | No | Transactional email service (no mailbox access) |

## Configuration & Credentials

### Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `COMMUNICATION_VENDOR_API_KEY__POSTMARK` (or `COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK`) | Yes (when no credential is passed) | Postmark Server API token (`X-Postmark-Server-Token`) for sending, inbound webhook management, and suppression removal |
| `COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK` | For Domain Auth | Postmark Account API token (`X-Postmark-Account-Token`) for `/domains` operations |
| `COMMUNICATION_VENDOR_MESSAGE_STREAM__POSTMARK` | No | Default Postmark Message Stream ID (defaults to `'outbound'`) |
| `COMMUNICATION_VENDOR_WEBHOOK_SECRET__POSTMARK` | For global Event Webhooks | Shared secret verified on Postmark Event Webhooks when no per-credential secret is configured |

### `MJ: Credentials` (Postmark Credential Type)

Use the `Postmark` credential type (or `API Key` for send-only usage):

```typescript
import type { PostmarkCredentials } from '@memberjunction/communication-postmark';

const credentials: PostmarkCredentials = {
  serverToken: 'your-postmark-server-token', // or apiKey
  accountToken: 'your-postmark-account-token', // required for Domain Authentication
  messageStream: 'outbound', // optional, defaults to 'outbound'
  webhookSecret: 'your-high-entropy-secret', // or webhookBasicAuthUsername + webhookBasicAuthPassword
};
```

## Sending Email

```typescript
import { CommunicationEngine } from '@memberjunction/communication-engine';

await CommunicationEngine.Instance.SendSingleMessage(
  'Postmark',
  'Email',
  message,
  undefined,
  false,
  { serverToken: 'your-postmark-server-token' }
);
```

- `message.Headers` are forwarded verbatim as Postmark `{ Name, Value }` header entries (never prefixed with `X-`, preserving `List-Unsubscribe` and `List-Unsubscribe-Post`).
- When `message.DisableProviderTracking` is `true`, `TrackOpens: false` and `TrackLinks: 'None'` are set so MJ first-party tracking is not double-wrapped.
- When `message.CorrelationLogID` is set, `Metadata: { mj_log_id }` is attached for webhook correlation (never PII).
- When `message.DryRun` is `true`, credentials are validated and the payload is constructed, then the HTTP call is skipped.

## Webhook Setup

Postmark does not cryptographically sign webhooks. MemberJunction enforces fail-closed authentication on both outbound and inbound webhook routes using constant-time secret comparison (`crypto.timingSafeEqual`).

### 1. Outbound Event Webhooks (`POST /comms/webhooks/postmark/:credentialId`)

Configure a Postmark Webhook on your Message Stream pointing to:

```text
https://<your-mjapi-host>/comms/webhooks/postmark/<credentialId>
```

Enable the event triggers you want (`Delivery`, `Bounce`, `SpamComplaint`, `Open`, `Click`, `SubscriptionChange`) and authenticate using **either**:
- **HTTP Basic Auth (`HttpAuth`)**: Set `Username` and `Password` in Postmark to match `webhookBasicAuthUsername` and `webhookBasicAuthPassword` on the `MJ: Credentials` record (or set `Password` to `webhookSecret`).
- **Custom Header (`HttpHeaders`)**: Add `X-MJ-Webhook-Secret: <webhookSecret>` (or `Authorization: Bearer <webhookSecret>`) in Postmark's webhook custom headers.

Event mapping notes:
- `SubscriptionChange` emits `Unsubscribed` only when `SuppressSending === true`, `SuppressionReason === 'ManualSuppression'`, and `Origin === 'Recipient'` (`HardBounce` / `SpamComplaint` are handled by their dedicated webhooks to prevent duplicate suppressions, and admin/customer suppressions are not recorded as user opt-outs).
- `Bounce` classifies strictly against Postmark's `TypeCode` table: permanent address failures (`HardBounce` / `BadEmailAddress`) map to `Hard Bounce`; `SpamComplaint` (`100001`) maps to `Spam Complaint`; policy/API blocks (`Blocked`, `DMARCPolicy`, `SMTPApiError`, etc.) map to `Dropped`; explicit transient/filter types (`SoftBounce`, `Transient`, `DnsError`, `SpamNotification` `512`, `MailboxFull`) map to `Soft Bounce`; informational NDRs (`AutoResponder`, `Subscribe`, `AddressChange`, `ChallengeVerification`, `Unknown`, etc.) are ignored.
- `Dropped` events (policy/API blocks such as `Blocked`, `ManuallyDeactivated`, `DMARCPolicy`) are recorded on the communication log but carry no `DropReason`, so MJ does **not** create a suppression or change the endpoint's status for them. Postmark already blocks those addresses on its side.

### 2. Inbound Email Webhooks (`POST /comms/inbound/postmark/:credentialId`)

Postmark's Inbound Webhook (`InboundHookUrl`) does **not** support custom HTTP headers; authenticate it with **HTTP Basic Auth embedded in the URL**:

```text
https://postmark:<secret>@<your-mjapi-host>/comms/inbound/postmark/<credentialId>
```

Where `<secret>` matches either the subscription's `ClientStateHash` or the credential's `webhookSecret` / `webhookBasicAuthPassword`.

This URL form is what you paste into the Postmark UI when configuring the hook by hand. When MJ provisions the hook for you (a `MJ: Communication Subscriptions` row), leave the secret **out** of `WebhookCallbackURL` and configure it on the credential; `CreateSubscription` embeds it for you. `CreateSubscription` refuses a URL whose userinfo matches no secret on the credential, because Postmark would then be sending a secret MJ cannot verify and every inbound email would be rejected with 401. Requests with a `:credentialId` never fall back to global environment variables (`disableEnvironmentFallback: true`).

**Sender authentication limitation:** Postmark's Inbound Webhook does not supply a tamper-proof `Authentication-Results` header (any `Authentication-Results` header in `Headers` can be injected by the sender). To prevent sender spoofing, `PostmarkProvider` never hoists `Authentication-Results` from inbound headers, so Postmark inbound messages are always treated as unverified (`SenderAuthVerified = false`). Bodies whose JSON-serialized form exceeds 180,000 UTF-8 bytes are truncated to stay within WorkQueue's 256 KB envelope limit (`RawData.bodyTruncated = true`, with the original size in `RawData.originalBodyBytes`).

## Sending Domain Authentication

Requires `accountToken` (`X-Postmark-Account-Token`). A sending domain linked to a credential uses only that credential's `accountToken`; the `COMMUNICATION_VENDOR_ACCOUNT_TOKEN__POSTMARK` environment token is used only for domains with no credential.

**Domains that already exist in Postmark** are adopted rather than created: `CreateDomainAuthentication` returns their DNS records and a `ProviderDomainID` prefixed with `adopted:`. For an adopted domain, MJ adds a Return-Path only if the domain has none (an existing Return-Path is never changed), and `DeleteDomainAuthentication` does **not** delete the domain from Postmark, since other applications on the account may be using it.

```typescript
const created = await provider.CreateDomainAuthentication({ Domain: 'example.org' }, credentials);
// Publish returned DKIM (TXT) and ReturnPath (CNAME -> pm.mtasv.net) DNS records, plus _dmarc.example.org TXT
const verified = await provider.VerifyDomainAuthentication(
  { ProviderDomainID: created.ProviderDomainID!, Domain: 'example.org' },
  credentials
);
await provider.DeleteDomainAuthentication({ ProviderDomainID: created.ProviderDomainID! }, credentials);
```

## Suppression Removal

```typescript
await provider.RemoveSuppression('person@example.org', 'bounces', credentials);
```

Calls `POST /message-streams/:stream/suppressions/delete` using the configured `messageStream` (defaults to `'outbound'`). Note that Postmark does not allow API deletion of `SpamComplaint` suppressions and returns `Status: 'Failed'`, which surfaces as `{ Success: false, ErrorMessage }`.
