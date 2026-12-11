---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
"@memberjunction/entity-communications-base": patch
"@memberjunction/entity-communications-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Remove version numbers (`V2`/`V1`) from Communication framework source files, exported classes, types, methods, and environment variables before `6.3.0` release:

- Rename files `V2Types.ts` → `DispatchTypes.ts`, `V2Drivers.ts` → `DispatchDrivers.ts`, `V2SendService.ts` → `CommunicationSendService.ts`, and `guides/COMMUNICATIONS_V2_GUIDE.md` → `guides/COMMUNICATIONS_GUIDE.md`.
- Rename exported symbols: `V2SendService` → `CommunicationSendService`, `V2DispatchConfig` → `CommunicationDispatchConfig`, `SendV2Result` → `SendResult`, `SendV2RecipientOutcome` → `SendRecipientOutcome`, `SendV2OutcomeStatus` → `SendOutcomeStatus`, `ConfigureV2Dispatch` → `ConfigureDispatch`, `CheckV1ComplianceGate` → `CheckComplianceGate`, `CheckV1ComplianceGateBatch` → `CheckComplianceGateBatch`, `EntityCommunicationParams.UseV2` → `EntityCommunicationParams.UseCompliancePipeline`, `ConfigureCommsV2WorkQueue` → `ConfigureCommsWorkQueue`, and `MJ_COMMS_V1_COMPLIANCE_GATE` → `MJ_COMMS_COMPLIANCE_GATE`.
