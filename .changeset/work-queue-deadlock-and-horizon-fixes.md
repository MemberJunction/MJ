---
"@memberjunction/work-queue-core": patch
"@memberjunction/work-queue-engine": patch
---

Fix three concurrency and reliability bugs in the WorkQueue publish coordinator and delivery execution runtime:

- Acquire the publish-order lock before reserving deduplication keys on non-enlisted Database publishes so enlisted and non-enlisted publishers share one canonical lock order and cannot AB-BA deadlock. A key that is already confirmed returns `Duplicate` without waiting for that lock.
- Prevent `DeliveryExecution.extendLease` from re-arming the lease horizon timer or leaking a cancel drain timer after lease loss, cancellation, or execution shutdown, and anchor renewed lease horizons to the start of the `ExtendLease` call.
- Refuse duplicate deduplication keys within a single cloud `Publish` batch as retryable `DeduplicationPending` rather than sending colliding entries to the broker, and include structured topic, key, and message context when cloud deduplication confirmation returns `false`.
