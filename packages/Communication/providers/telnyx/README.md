# @memberjunction/communication-telnyx

Telnyx SMS/MMS provider for the MemberJunction Communication framework — one of MJ's bring-your-own-carrier (BYOC)
messaging providers alongside Twilio and SignalWire. It talks to the Telnyx Messaging API v2 with plain `fetch` (no
SDK) and verifies inbound webhooks with Node's built-in `node:crypto`.

Registered as `@RegisterClass(BaseCommunicationProvider, 'Telnyx')` and included in `@memberjunction/server-bootstrap`.

## Capabilities

| Operation | Behaviour |
|---|---|
| `SendSingleMessage` | `POST /v2/messages`. Recipients are normalized to E.164 (`defaultCountryCode` for stored national numbers). MMS when `ContextData.mediaUrls` holds http(s) URLs. Honors `DryRun`. Returns the Telnyx message id as `ProviderMessageID`. |
| `ReplyToMessage` / `ForwardMessage` | Re-fetch the original (`GET /v2/messages/{id}`); replies go to the other party from the number that received it; forwards carry text and media. |
| `GetMessages` | Telnyx has no message-list API: re-fetches specific messages by `ContextData.MessageIDs` only. |
| `CreateSubscription` / `DeleteSubscription` | Points (or clears) a **messaging profile's** `webhook_url`. `Identifier` is a profile id or an E.164 number (resolved to its profile). Clearing affects every number on the profile. Idempotent delete (404 = success). Never expires. |
| `ParseNotification` | Inline: `message.received` → one `message` notification (text, sender, recipients, MMS media in `RawData.Media`). Other events are acknowledged with no notifications. Unparseable bodies → 400. |

### Webhook verification

`telnyx-signature-ed25519` is verified against `${telnyx-timestamp}|${raw body}` with the account's Ed25519 public key
(base64 raw key as shown in the portal, DER SPKI, or PEM). Deliveries outside the replay window (default 300 s,
`webhookToleranceSeconds`) are rejected. `VerifyTelnyxWebhookSignature` is exported for reuse (e.g. voice webhooks).
As with the other providers, `SignatureValid` is reported and MJ's inbound ingress refuses unverified deliveries.

### Reliability and secrets

- 429 / 503 responses are retried after `Retry-After` (delta-seconds or HTTP-date, bounded); nothing else is retried,
  so an SMS whose outcome is unknown is never sent twice.
- The API key is never logged; error text is redacted and phone numbers are masked in log lines.

## Configuration

Per-request credentials (`TelnyxCredentials`, e.g. from the MJ Credential Engine `Telnyx` credential type) override
these environment variables:

| Variable | Purpose |
|---|---|
| `TELNYX_API_KEY` | API v2 key (secret, required) |
| `TELNYX_PHONE_NUMBER` | Default From number (E.164) |
| `TELNYX_MESSAGING_PROFILE_ID` | Messaging profile to send through / manage webhooks on |
| `TELNYX_PUBLIC_KEY` | Webhook Ed25519 public key |
| `TELNYX_DEFAULT_COUNTRY_CODE` | Calling code for stored numbers without `+` (e.g. `1`) |
| `TELNYX_WEBHOOK_TOLERANCE_SECONDS` | Replay window (default `300`) |
| `TELNYX_API_BASE_URL` | API base (default `https://api.telnyx.com/v2`) |

To use Telnyx for notification SMS, set `notifications.smsProviders: ['Telnyx', ...]` in `mj.config.cjs` (or
`NOTIFICATION_SMS_PROVIDERS=Telnyx,Twilio`); see `@memberjunction/notifications`.

## Testing

```bash
pnpm test
```

Unit tests inject `fetch` (`provider.RetryOptions = { FetchImpl, Sleep }`) and sign webhooks with real, freshly
generated Ed25519 key pairs — nothing leaves the process.
