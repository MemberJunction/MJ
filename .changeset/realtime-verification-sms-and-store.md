---
"@memberjunction/ai-core-plus": minor
"@memberjunction/server": minor
---

Extend realtime identity verification (`RealtimeSessionVerificationWorkflow` and `@memberjunction/ai-core-plus`) with multi-channel SMS support (`ParsePhoneDestination`, `BuildVerificationSms`, `SendSms`, channel-aware verify pages), a tenant-neutral pluggable `VerificationChallengeStore` contract with time-window-bounded quotas and delivery-safe superseding, core-enforced request-time `AgentSessionID` binding, central provider-error redaction, and privacy-safe `Channel` + masked `VerifiedPhoneLast4` fields on `IdentityVerifiedEventPayload`.
