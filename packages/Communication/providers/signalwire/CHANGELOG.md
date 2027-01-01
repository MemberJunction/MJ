# @memberjunction/communication-signalwire

## 6.3.0-edge.9

### Minor Changes

- 45830d2: Bring-your-own-carrier SMS and SIP. New `@memberjunction/communication-telnyx` (Messaging API v2, Ed25519 webhook verification with replay window) and `@memberjunction/communication-signalwire` (Compatibility REST API, timing-safe HMAC webhook verification) providers with E.164 normalization, MMS, inline inbound parsing, webhook subscriptions, `Retry-After`-aware retries on 429/503 only, and secret redaction; both are registered in the server bootstrap manifest and seeded as Communication Providers and Credential Types (metadata). Notification SMS is no longer hard-wired to Twilio: `notifications.smsProviders` / `NOTIFICATION_SMS_PROVIDERS` define an ordered fallback chain and `notifications.smsMessageType` / `NOTIFICATION_SMS_MESSAGE_TYPE` the message type, with Twilio alone kept as the default when nothing is configured (only while it is active and can send; other carriers are never auto-discovered as fallbacks, and the chain fails closed on thrown errors and local processing failures, flagged by the new `MessageResult.ProcessingFailed`). Inbound comms infer SMS for any known SMS carrier and extract MMS media from the normalized `RawData.Media` shape. `LiveKitSipService` adds BYO outbound trunks with carrier presets (Telnyx, SignalWire, Twilio Elastic SIP, custom SBC), dispatch-rule/trunk cleanup, E.164 validation on every number and SIP credential masking/redaction. The Communication dashboard's provider icons, badges and channels come from one provider registry with generic per-channel fallbacks. Inbound Telnyx/SignalWire webhooks are signature-only (no shared-secret fallback) and verified only with the route's own credential (no global env-key fallback); pre-auth parsing is bounded and total (SignalWire `NumMedia` clamped to 10, Telnyx hostile JSON shapes coerced, non-finite replay tolerances fail closed).

### Patch Changes

- Updated dependencies [86b37a2]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [45830d2]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [49c0e2c]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [f343fae]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [8cb6ecf]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
