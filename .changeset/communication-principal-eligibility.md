---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
"@memberjunction/entity-communications-server": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/server": patch
---

Add optional batch hook `BaseCommunicationPrincipal.CheckEligibility(records, context, contextUser)`, `BlockedRecipient.EligibilityErrorKind`, and shared evaluator `EvaluatePrincipalEligibilityBatch` / `AssertNoFatalPrincipalEligibilityError` so principal drivers can declare records ineligible to receive communications (for example inactive, archived, merged, or deceased records) before endpoint creation, consent-bridge reads, or message dispatch.

**Covered principal-aware paths:**
- `CommunicationSendService.EvaluateEligibility` / `CommunicationEngine.EvaluateEligibility` (including `Agent` endpoint `OwnerPrincipal`, hard-blocking with `Reason: 'PrincipalIneligible'` across `Enforce`, `Shadow`, and `Off` modes, and isolating driver errors per entity group under distinct `Reason: 'PrincipalEligibilityError'` with `EligibilityErrorKind` and sanitized `Detail`).
- `CommunicationSendService.Send` (inline & async `comms.dispatch` work-queue chunks) and `TemplatedCommunicationService.RenderAndSend` (inline & async `comms.render` batches): both call `AssertNoFatalPrincipalEligibilityError` to throw `PrincipalEligibilityCheckError` for the batch on driver throws, invalid returns, or direct-principal unregistered drivers so work-queue chunks retry instead of silently dropping recipients (an `Agent` endpoint whose `OwnerPrincipal` driver is unregistered stays `Blocked` fail-closed).
- `CommunicationSendService.ProcessDueScheduledLogs` (marks permanent `PrincipalIneligible` as `Failed` clearing `DeferredPayload`; on driver errors marks the message `Failed`, keeps `DeferredPayload`, and does not retry it, matching any other error thrown during a sweep; leaves unregistered `Agent` owner drivers `Pending` with `ScheduledAt` moved forward so stuck logs never starve later due logs).
- `SendToAudience` (`PreviewOnly`, compliance V2, and classic `SendMessages` paths; skips with `AudienceSkipReason: 'PRINCIPAL_INELIGIBLE'` in `@memberjunction/communication-engine` before loading rows or creating endpoints, propagates `Envelope.MessageClass ?? Message.MessageClass`, and throws `PrincipalEligibilityCheckError` on driver errors).
- `EntityCommunicationsEngine.RunEntityCommunication` (both `UseCompliancePipeline: true` and default `UseCompliancePipeline: false` paths, including `PreviewOnly`).
- Compliance Gate Simulator (`Communications.SimulateComplianceGate` surfaces `PrincipalIneligible`, and returns `Success: false` with a generic error message on driver errors) and Explorer New Message audience preview (`PRINCIPAL_INELIGIBLE` skip-reason label).

**Explicitly out of scope (address-only / system paths with no principal):**
- `CommunicationEngine.SendSingleMessage`, `SendTestMessage`, `NotificationSenderHelper`, Unified Inbox thread replies, auth/verification system emails, agent mailbox sends (`user-scoped-communication.action.ts`), booking emails (`live-scheduling-adapters.ts`), and a `Send` given only an endpoint.

**Known limit & split-deployment note:**
- `CheckEligibility` has no per-call timeout (matching `ResolveEndpoints`; consent bridges time out at 5 seconds).
- Entities without a custom active `MJ: Communication Principals` row use `DefaultCommunicationPrincipal` (always registered, returns empty map — no change). Classic/preview `SendToAudience` and the default `EntityCommunicationsEngine` path previously did not resolve custom principal drivers and now fail closed if an active `MJ: Communication Principals` row names a `DriverClass` not registered in that server process.
