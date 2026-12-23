---
"@memberjunction/integration-test-suite": patch
"@memberjunction/work-queue-core": patch
"@memberjunction/work-queue-engine": patch
---

Fix three concurrency and reliability bugs in the WorkQueue publish coordinator and delivery execution runtime:

- Acquire the publish-order lock before reserving deduplication keys on every Database publish, so enlisted and independent publishers of one partition and deduplication key wait for each other instead of deadlocking. A key that is already confirmed returns `Duplicate` to an independent publisher without waiting for that lock.
- Run each `Publish` call that passes a `Provider` as one transaction on that provider, also when the provider has no transaction open, and reserve its deduplication keys in sorted order. When the call opened the transaction itself, it is retried after a deadlock. On SQL Server, such a call with a partition key and an `Ordered` subscription no longer fails with "publish-order lock was not acquired".
- Prevent `DeliveryExecution.extendLease` from re-arming the lease horizon timer or leaking a cancel drain timer after lease loss, cancellation, or execution shutdown, and anchor renewed lease horizons to the start of the `ExtendLease` call.
- Refuse duplicate deduplication keys within a single cloud `Publish` batch as retryable `DeduplicationPending` rather than sending colliding entries to the broker, and include structured topic, key, and message context when cloud deduplication confirmation returns `false`.
