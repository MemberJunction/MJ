---
"@memberjunction/communication-types": minor
"@memberjunction/communication-engine": minor
"@memberjunction/entity-communications-base": minor
"@memberjunction/entity-communications-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/server": minor
"@memberjunction/integration-test-suite": minor
---

Remove version numbers (`V2`/`V1`) from Communication framework source files, exported classes, types, methods, integration test check classes/keys, metadata descriptions, docs, and environment variables before `6.3.0` release:

- Rename files `V2Types.ts` → `DispatchTypes.ts`, `V2Drivers.ts` → `DispatchDrivers.ts`, `V2SendService.ts` → `CommunicationSendService.ts`, `checks/comms-v2-*.ts` → `checks/comms-*.ts`, and `guides/COMMUNICATIONS_V2_GUIDE.md` → `guides/COMMUNICATIONS_GUIDE.md`.
- Rename exported symbols: `V2SendService` → `CommunicationSendService`, `V2DispatchConfig` → `CommunicationDispatchConfig`, `SendV2Result` → `CommunicationSendResult`, `SendV2RecipientOutcome` → `SendRecipientOutcome`, `SendV2OutcomeStatus` → `SendOutcomeStatus`, `ConfigureV2Dispatch` → `ConfigureDispatch`, `CheckV1ComplianceGate` → `CheckComplianceGate`, `CheckV1ComplianceGateBatch` → `CheckComplianceGateBatch`, `EntityCommunicationParams.UseV2` → `EntityCommunicationParams.UseCompliancePipeline`, `ConfigureCommsV2WorkQueue` → `ConfigureCommsWorkQueue`, `CommsV2*Checks` → `Comms*Checks` (`comms-v2-*` → `comms-*`), and `MJ_COMMS_V1_COMPLIANCE_GATE` → `MJ_COMMS_COMPLIANCE_GATE`.
