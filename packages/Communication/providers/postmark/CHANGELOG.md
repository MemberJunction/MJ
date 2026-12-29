# @memberjunction/communication-postmark

## 6.3.0-edge.7

### Minor Changes

- 786c6fe: Add the Postmark communication provider (`@memberjunction/communication-postmark`) as a peer of SendGrid, including outbound email sending (`POST /email`), DryRun support, inbound webhook subscription management and inline JSON parsing, outbound event webhook authentication and normalization, sending domain authentication (DKIM, Return-Path, and DMARC verification), suppression removal, MJServer inbound routing, ServerBootstrap registration, dashboard icon/color mappings, and declarative Postmark provider and credential-type metadata.

  Postmark inbound email is always treated as sender-unverified (`SenderAuthVerified = false`): Postmark supplies no tamper-proof `Authentication-Results` header, so none is trusted.

  Cross-provider changes in `@memberjunction/server` that apply to every communication provider, not only Postmark:
  - The inbound (`/comms/inbound/...`) and event-webhook (`/comms/webhooks/...`) routes now answer with the provider's `SuggestedResponseStatus` when it is 2xx instead of a fixed `202` (for example `200` for SendGrid/Twilio inbound, `204` for Gmail push).
  - Sending-domain operations for a domain linked to a credential set `disableEnvironmentFallback: true`, so a credential missing its key fails instead of silently using the deployment-wide environment key.
  - Webhook request headers are no longer stored in `comms.activity` work-queue payloads for dynamically resolved providers.
  - The event-webhook route loads `CommunicationEngine` on first use instead of answering 404 while the engine is cold.

  `@memberjunction/communication-types` adds the optional `CreateDomainAuthParams.ExistingProviderDomainID`.

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [786c6fe]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [ae3ac16]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/network-utils@6.3.0-edge.7
