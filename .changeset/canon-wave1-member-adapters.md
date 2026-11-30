---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/integration-test-suite": patch
---

Add pure `BaseCanonMemberAdapter` subclasses for all 11 F1 Canon member entities, `CanonMemberAdapterRegistry` core-override guards, fingerprinted `Stale` detection, and Decision D20 `StaleMemberPolicy` enforcement across `GraphEngine` and `QueryMetadataEdgeProvider`, and refresh server bootstrap class-registration manifests.

- Adapter admission applies in every graph, not only `MJ Canon`; stale members render with their approved snapshot name and a `Stale — update pending review` badge (`FormatGovernedNodeLabel`) in the Canon document.
- Decision D53 (`MJ: Actions`): any action carrying code (`Generated`/`Runtime` type, stored `Code`, or `RuntimeActionConfiguration`) is Canon only when `Active` and `CodeApprovalStatus = 'Approved'`; hand-written `Custom` actions are Canon when `Active`. Field-bag rows missing the approval columns fail closed to `Proposed`.
- `MJActionEntityServer` decides whether an action carries code from both its stored and new values, so flipping `Type` to `Custom` (with or without a `Code` edit) resets approval to `Pending`, `Custom` actions with code get the same self-approval refusal and server stamping, and actions with no code clear client-sent approval stamps (`CodeApprovedByUserID`, `CodeApprovedAt`).
- Known limit: actions are not fingerprinted, so an action never reports `Stale`.
- Decision D55: a query, component, user view or dashboard marked Approved with no fingerprint on record (approved before fingerprints existed, or seeded by a migration) evaluates `Approved`. The first time the server evaluates it, `CanonFingerprintRecording` asks the registered `BaseCanonFingerprintRecorder` (`CanonFingerprintRecorderServer` in `@memberjunction/core-entities-server`) to record the fingerprint of the definition as it stands then on the server's own provider with bounded concurrency, retrying if a write returns `false` and without caching a missing recorder. The entity's server class (`RecordMissingApprovedFingerprintAsync`) writes it marked `recorded-after-approval:` without touching the approver, the approval time or the status (skipping `MJ: User Views` saves that would mutate `WhereClause` via Smart Filter regeneration); no schema change.
- Non-approving definition edits to an `Approved` row with no stored fingerprint (`MJ: Queries`, `MJ: Query SQLs`, `MJ: Query Parameters` via new `MJQueryParameterEntityServer`, `MJ: Components`, `MJ: User Views`, `MJ: Dashboards`) record the pre-write stored definition's marked fingerprint first so the edited row immediately evaluates `Stale` and leaves `CanonContext`.
- `GenericDatabaseProvider.ValidateQueryApprovalAsync` (`RequireApproved`) invokes and awaits server fingerprint recording for an `Approved` query lacking a fingerprint and re-reads the stored approval before comparing, allowing unedited seeded queries to execute while refusing post-edit runs.
- IT198 (`canon-wave1-u1`) adds U1.3 (D53 action approval), U1.4 (D55 with structural `ChangesJSON` parsing), and U1.5 (Findings 62 and 63).
