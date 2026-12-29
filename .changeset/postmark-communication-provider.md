---
"@memberjunction/communication-postmark": minor
"@memberjunction/communication-types": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/ng-dashboards": minor
---

Add the Postmark communication provider (`@memberjunction/communication-postmark`) as a peer of SendGrid, including outbound email sending (`POST /email`), DryRun support, inbound webhook subscription management and inline JSON parsing, outbound event webhook authentication and normalization, sending domain authentication (DKIM, Return-Path, and DMARC verification), suppression removal, MJServer inbound routing, ServerBootstrap registration, dashboard icon/color mappings, and declarative Postmark provider and credential-type metadata.

Postmark inbound email is always treated as sender-unverified (`SenderAuthVerified = false`): Postmark supplies no tamper-proof `Authentication-Results` header, so none is trusted.

Cross-provider changes in `@memberjunction/server` that apply to every communication provider, not only Postmark:

- The inbound (`/comms/inbound/...`) and event-webhook (`/comms/webhooks/...`) routes now answer with the provider's `SuggestedResponseStatus` when it is 2xx instead of a fixed `202` (for example `200` for SendGrid/Twilio inbound, `204` for Gmail push).
- Sending-domain operations for a domain linked to a credential set `disableEnvironmentFallback: true`, so a credential missing its key fails instead of silently using the deployment-wide environment key.
- Webhook request headers are no longer stored in `comms.activity` work-queue payloads for dynamically resolved providers.
- The event-webhook route loads `CommunicationEngine` on first use instead of answering 404 while the engine is cold.

`@memberjunction/communication-types` adds the optional `CreateDomainAuthParams.ExistingProviderDomainID`.
