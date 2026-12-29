---
"@memberjunction/core-entities": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/integration-test-suite": minor
---

Fix four P0 RLS, security, and integration defects:
- Read minimal authorization routing metadata (`ID`, `UserID`, `DelegateEntityID`, `DelegateRecordID`) and direct artifact permission grants via `SystemUser` on database providers in `ArtifactPermissionEngine` so active native RLS on `MJ: Artifacts` and `MJ: Artifact Permissions` does not blind delegate denial reasons or shared-artifact resolution (`IT170.DSL3`, `IT185.DSG4/DSG5`), and use an active `UI`-role peer in `docs-semantic-graph` tests.
- Mark the intentional startup unstamped RLS health probe in `VerifyRLSEnforcementRuntimeHealth` as `'clear-only'` and scope intentional negative unstamped probes in `IT217`/`IT220` via `RunIntentionalUnstampedProbe` so `rls-stamping-census` does not report false positives while still firing on genuine unstamped paths (`IT217`, `IT218`, `IT220`).
- Add `LinkOperation` to `PolymorphicAttachmentFilterSpec` and set `LinkOperation: 'Read'` on `CONVERSATION_ALIAS_WRITE` (regenerating `.sensitive-entity-rls-filters.json` and `conversation-rls-targets.mjs`) so writable anchored comments/conversations require `CanUpdate` on direct conversation shares while permitting replies on `CanRead`-accessible anchored targets such as `MJ: Users` (`IT216.CRH10`).
- Add `OnlyEntities` scoping to `ReconcileRLSEnforcement`, scope `PrepareWave3ArtifactRlsReconcile` to the three artifact entities with `ReconcileDeclarativeTriggers: false`, and set `MaxExecutionTimeMS: 300000` on `IT211` so `canon-wave3-access-control.W3A6` does not exhaust the test timeout on 4-core CI runners.
