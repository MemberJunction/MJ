---
"@memberjunction/ai-core-plus": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
---

Extend realtime identity verification (`RealtimeSessionVerificationWorkflow`, `RealtimeSessionVerificationService`, GraphQL verification result, `RealtimeSessionEventHub`, `RealtimeSessionRuntime`, and Angular verification surface/model) with multi-channel SMS support (`ParsePhoneDestination`, `BuildVerificationSms`, `SendSms`, channel-neutral verify pages for opaque tokens), a tenant-neutral pluggable `VerificationChallengeStore` contract (plus exported `InMemoryVerificationChallengeStore` and conformance suite) with time-window-bounded quotas, default per-destination SMS quota limit, `AuthorizeScope`, delivery-safe superseding, recoverable two-phase session updates under `withSessionLock`, central provider-error redaction, and channel-aware handling of `Channel` + masked `VerifiedPhoneLast4` (never emitting or displaying an unproven email on SMS).
