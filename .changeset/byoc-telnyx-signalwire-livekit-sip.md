---
"@memberjunction/core": minor
"@memberjunction/communication-types": minor
"@memberjunction/communication-telnyx": minor
"@memberjunction/communication-signalwire": minor
"@memberjunction/communication-engine": minor
"@memberjunction/notifications": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/livekit-room-server": minor
"@memberjunction/ng-dashboards": minor
---

Bring-your-own-carrier SMS and SIP. New `@memberjunction/communication-telnyx` (Messaging API v2, Ed25519 webhook verification with replay window) and `@memberjunction/communication-signalwire` (Compatibility REST API, timing-safe HMAC webhook verification) providers with E.164 normalization, MMS, inline inbound parsing, webhook subscriptions, `Retry-After`-aware retries on 429/503 only, and secret redaction; both are registered in the server bootstrap manifest and seeded as Communication Providers and Credential Types (metadata). Notification SMS is no longer hard-wired to Twilio: `notifications.smsProviders` / `NOTIFICATION_SMS_PROVIDERS` define an ordered fallback chain and `notifications.smsMessageType` / `NOTIFICATION_SMS_MESSAGE_TYPE` the message type, with Twilio kept as the default when nothing is configured. Inbound comms infer SMS for any known SMS carrier and extract MMS media from the normalized `RawData.Media` shape. `LiveKitSipService` adds BYO outbound trunks with carrier presets (Telnyx, SignalWire, Twilio Elastic SIP, custom SBC), dispatch-rule/trunk cleanup, E.164 validation on every number and SIP credential masking/redaction. The Communication dashboard's provider icons, badges and channels come from one provider registry with generic per-channel fallbacks.
