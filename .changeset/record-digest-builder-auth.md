---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/record-digests-base": minor
"@memberjunction/record-digests-engine": minor
---

Enforce `RecordDigestType.BuilderRoleID` and add the generic `@RegisterClass` `BaseRecordDigestBuildDelegate` (keyed by `TargetEntityName`) in `RecordDigestEngine.GetOrBuild` and `RecordDigestRefreshServerOperation`, returning stale cached digests with `BuildSkippedReason: 'InsufficientBuilderAuthorization'` when non-forced callers lack build authorization.
