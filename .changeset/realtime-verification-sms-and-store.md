---
"@memberjunction/ai-core-plus": minor
"@memberjunction/server": minor
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
---

Extend realtime identity verification (`RealtimeSessionVerificationWorkflow`, `@memberjunction/ai-core-plus`, `@memberjunction/realtime-runtime`, and `@memberjunction/ng-conversations`) with multi-channel SMS support (`ParsePhoneDestination`, `BuildVerificationSms`, `SendSms`, channel-aware verify pages), a tenant-neutral pluggable `VerificationChallengeStore` contract with time-window-bounded quotas (plus default SMS anti-pumping limit), scope authorization (`AuthorizeScope`), delivery-safe superseding, core-enforced request-time `AgentSessionID` binding with session `Config` & deadline updates on redemption, central provider-error redaction, opaque store-token routing through `RedeemLink`, and channel-aware handling of `Channel` + masked `VerifiedPhoneLast4` on `identity.verified` (never emitting or confirming an unproven email on SMS).
