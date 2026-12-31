---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/record-digests-base": minor
"@memberjunction/record-digests-engine": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/integration-test-suite": minor
---

Enforce `RecordDigestType.BuilderRoleID` and add the generic `@RegisterClass` `BaseRecordDigestBuildDelegate` (keyed by `TargetEntityName`) in `RecordDigestEngine.GetOrBuild` and `RecordDigestRefreshServerOperation`:

- **Access behavior:** Digest types with `BuilderRoleID = NULL` keep Layer 1 open (subject to any registered Layer 2 `BaseRecordDigestBuildDelegate`). Digest types where an administrator already set `BuilderRoleID` now enforce that role on interactive calls and non-System `RecordProcess` runs (including scheduled jobs running as their owner) before creating a document row or starting/joining a build (previously the column had no runtime effect). Refused callers cannot join an in-flight build. Non-forced `GetOrBuild` calls with an authorized cached digest return the stored digest at `$0` with `BuildSkippedReason: 'InsufficientBuilderAuthorization'` (surfaced via `mj-alert` in the Explorer drawer, as `Skipped` in `RecordDigestRecordProcessor`, and as a new `BuildSkippedReason` output param on the `Build Record Digest` action).
- **Typed denial, remote error code & UI handling:** `RecordDigestEngine.GetOrBuild`, `GetStatus`, and `ResolveDisambiguation` now throw `PermissionDeniedError` (`@memberjunction/core`, `DomainName: 'Record Digest Permissions'`, changing the raw error message prefix to `Permission denied: Record Digest Permissions / ...`). `BuildRecordDigestAction` maps `error instanceof PermissionDeniedError` to `ResultCode: 'ACCESS_DENIED'`. The `RecordDigest.GetOrBuild`, `Refresh`, `GetStatus`, and `ResolveDisambiguation` server operations map `PermissionDeniedError` to `RemoteOperationError('FORBIDDEN', ...)` with a plain message (and both `GetOrBuild` and `Refresh` enforce the same active-user `Authorize` guard); the Explorer drawer and Dossier panel display plain permission messages on `FORBIDDEN`.
- **Batch `RecordProcess` behavior:** A standard non-forced `RecordProcess` run where every record is refused ends `Completed` with zero built and N skipped (with `BuildSkippedReason` recorded in each detail row's payload); a forced run fails per record and can trip the process circuit breaker. Note that `QueueProcessRunDispatcher` currently counts skipped items as unchanged (no non-test caller today).
- **Owner check outside the build gate (`NCHAR(15)` safety):** `RecordDigestEngine.Cancel` (both request-ID and digest-ID branches) and `RecordDigestAdvanceEpochServerOperation.Authorize` now check `UserInfo.IsOwner` instead of raw `Type === 'Owner'`. On SQL Server, where `User.Type` can arrive space-padded, an Owner can now cancel another user's build and advance a revocation epoch where the previous comparison refused.
- **Stale-client contract fingerprint change:** Adding optional `BuildSkippedReason?: 'InsufficientBuilderAuthorization' | null` to `RecordDigestBuildOutput` updates the contract fingerprints of `RecordDigest.GetOrBuild` and `RecordDigest.Refresh`; pre-upgrade clients receive `CONTRACT_MISMATCH` until reloaded.

