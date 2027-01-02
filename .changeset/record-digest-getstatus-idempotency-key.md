---
"@memberjunction/core-entities": minor
"@memberjunction/record-digests-engine": minor
---

Allow `RecordDigest.GetStatus` to resolve a digest run by the caller's own `IdempotencyKey` (in addition to `RecordDigestID`), keeping `AssertDigestReadAccess` and caller-only request scoping intact so callers can inspect status and `ActualCostUSD` after failed or cancelled builds.
