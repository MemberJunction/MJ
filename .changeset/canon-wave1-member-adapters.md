---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/integration-test-suite": patch
---

Add pure `BaseCanonMemberAdapter` subclasses for all 11 F1 Canon member entities, `CanonMemberAdapterRegistry` core-override guards, fingerprinted `Stale` detection, and Decision D20 `StaleMemberPolicy` enforcement across `GraphEngine` and `QueryMetadataEdgeProvider`, and refresh server bootstrap class-registration manifests.

- Adapter admission applies in every graph, not only `MJ Canon`; stale members render with their approved snapshot name and a `Stale — update pending review` badge (`FormatGovernedNodeLabel`) in the Canon document.
- Decision D53 (`MJ: Actions`): any action carrying code (`Generated`/`Runtime` type, stored `Code`, or `RuntimeActionConfiguration`) is Canon only when `Active` and `CodeApprovalStatus = 'Approved'`; hand-written `Custom` actions are Canon when `Active`. Field-bag rows missing the approval columns fail closed to `Proposed`.
- `MJActionEntityServer` decides whether an action carries code from both its stored and new values, so flipping `Type` to `Custom` (with or without a `Code` edit) resets approval to `Pending`, and `Custom` actions with code get the same self-approval refusal and server stamping.
- Known limit: actions are not fingerprinted, so an action never reports `Stale`.
- Decision D55: a query, component, user view or dashboard marked Approved with no fingerprint on record (approved before fingerprints existed, or seeded by a migration) evaluates `Approved`. The first time the server evaluates it, `CanonFingerprintRecording` asks the registered `BaseCanonFingerprintRecorder` (`CanonFingerprintRecorderServer` in `@memberjunction/core-entities-server`) to record the fingerprint of the definition as it stands then. The entity's server class (`RecordMissingApprovedFingerprintAsync`) writes it marked `recorded-after-approval:` without touching the approver, the approval time or the status; no schema change. A mismatched fingerprint is still `Stale`, and a row from which field-level security left `ApprovedFingerprint` out fails closed. `ApprovalStateOf` compares a recorded-after fingerprint by its hash.
- IT198 adds the D53 action approval check (U1.3) and the D55 check (U1.4).
