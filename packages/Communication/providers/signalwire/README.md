# @memberjunction/communication-signalwire

SignalWire SMS/MMS provider for the MemberJunction Communication framework — one of MJ's bring-your-own-carrier (BYOC)
messaging providers alongside Twilio and Telnyx. It uses SignalWire's Twilio-compatible **Compatibility (LaML) REST
API** with plain `fetch` (no SDK) and verifies inbound webhooks with Node's built-in `node:crypto`.

Registered as `@RegisterClass(BaseCommunicationProvider, 'SignalWire')` and included in `@memberjunction/server-bootstrap`.

## Capabilities

| Operation | Behaviour |
|---|---|
| `SendSingleMessage` | `POST /api/laml/2010-04-01/Accounts/{ProjectID}/Messages.json` (form-encoded, Basic auth). E.164 recipients, MMS via repeated `MediaUrl`, honors `DryRun`, returns the message SID as `ProviderMessageID`. |
| `GetMessages` | Lists messages, filtered by recipient (`Identifier`/`ContextData.to`), sender (`ContextData.from`) and day (`ContextData.dateSent`). |
| `ReplyToMessage` / `ForwardMessage` | Re-fetch the original; replies go to the other party from the number that received it. |
| `CreateSubscription` / `DeleteSubscription` | Points (or clears) an incoming number's `SmsUrl`. `Identifier` is an E.164 number (looked up) or the number SID. Idempotent delete. Never expires. |
| `ParseNotification` | Inline: form-encoded cXML parameters (`SmsStatus=received`) → one `message` notification with MMS media in `RawData.Media`. Status callbacks are acknowledged with no notifications. JSON / empty bodies → 400. |

### Webhook verification

`X-SignalWire-Signature` (or the `X-Twilio-Signature` Compatibility deliveries also carry) is checked with a timing-safe
comparison, keyed with the Space's **Signing Key**:

- form-encoded: `base64(HMAC-SHA1(key, publicUrl + sorted name/value pairs))`;
- JSON: `hex(HMAC-SHA1(key, publicUrl + rawBody))`, or `X-SignalWire-SHA256-Signature` with HMAC-SHA256.

The URL must be the exact **public** URL SignalWire called (behind a proxy, MJ's `MJAPI_PUBLIC_URL`-based route), not an
internal one; a default port (`:443`/`:80`) may be present or absent. The JSON / SHA-256 variants follow SignalWire's
documentation and are not live-verified.

### Reliability and secrets

- 429 / 503 responses are retried after `Retry-After` (bounded); nothing else is retried.
- The API token, signing key and the Basic credential are never logged and are redacted from error text; phone
  numbers are masked in log lines.
- The Space URL must be a `*.signalwire.com` host, so credentials can never be sent to another server by a typo.

## Configuration

Per-request credentials (`SignalWireCredentials`, e.g. from the MJ Credential Engine `SignalWire` credential type)
override these environment variables:

| Variable | Purpose |
|---|---|
| `SIGNALWIRE_PROJECT_ID` | Project ID (required) |
| `SIGNALWIRE_API_TOKEN` | API token (secret, required) |
| `SIGNALWIRE_SPACE_URL` | Space host, e.g. `example.signalwire.com` (required) |
| `SIGNALWIRE_PHONE_NUMBER` | Default From number (E.164) |
| `SIGNALWIRE_SIGNING_KEY` | Webhook Signing Key (secret) |
| `SIGNALWIRE_DEFAULT_COUNTRY_CODE` | Calling code for stored numbers without `+` (e.g. `1`) |

To use SignalWire for notification SMS, add it to `notifications.smsProviders` in `mj.config.cjs` (or
`NOTIFICATION_SMS_PROVIDERS`); see `@memberjunction/notifications`.

Note: WhatsApp is not available on SignalWire's Compatibility API; keep Twilio for WhatsApp/Messenger.

## Testing

```bash
pnpm test
```

Unit tests inject `fetch` (`provider.RetryOptions = { FetchImpl, Sleep }`) and compute webhook signatures
independently with `node:crypto` — nothing leaves the process.
