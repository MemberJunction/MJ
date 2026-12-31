---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/record-digests-base": minor
"@memberjunction/record-digests-engine": minor
"@memberjunction/ng-core-entity-forms": minor
---

Enforce `RecordDigestType.BuilderRoleID` and add the generic `@RegisterClass` `BaseRecordDigestBuildDelegate` (keyed by `TargetEntityName`) in `RecordDigestEngine.GetOrBuild` and `RecordDigestRefreshServerOperation`:

- **Access behavior:** Digest types with `BuilderRoleID = NULL` are unchanged. Digest types where an administrator already set `BuilderRoleID` now enforce that role before creating a document row or starting/joining a build (previously the column had no runtime effect). Refused callers cannot join an in-flight build. Non-forced `GetOrBuild` calls with an authorized cached digest return the stored digest at `$0` with `BuildSkippedReason: 'InsufficientBuilderAuthorization'` (surfaced via `mj-alert` in the Explorer drawer, as `Skipped` in `RecordDigestRecordProcessor`, and as a new `BuildSkippedReason` output param on the `Build Record Digest` action).
- **Typed denial & error text change:** `RecordDigestEngine.GetOrBuild` now throws `PermissionDeniedError` (`@memberjunction/core`) for root-record read, `ReaderRoleID`, and build-authorization denials (changing the raw message prefix to `Permission denied: RecordDigest / ...`), and `BuildRecordDigestAction` maps `error instanceof PermissionDeniedError` to `ResultCode: 'ACCESS_DENIED'`.
- **Stale-client contract fingerprint change:** Adding optional `BuildSkippedReason?: 'InsufficientBuilderAuthorization' | null` to `RecordDigestBuildOutput` updates the contract fingerprints of `RecordDigest.GetOrBuild` and `RecordDigest.Refresh`; pre-upgrade clients receive `CONTRACT_MISMATCH` until reloaded.
