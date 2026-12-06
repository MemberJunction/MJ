---
"@memberjunction/core": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/server": patch
---

Coalesced client batches no longer fail every caller when one caller's request fails. The RunViews coalescer and the record-name coalescer now re-run each caller on its own when the merged batch fails, so a view of an unknown entity, or a record name of a denied entity, fails only the caller that asked for it (#6278). The shared rule lives in the new `SettleCoalescedBatch` helper in `@memberjunction/core`. On the server, `GetEntityRecordNames` now answers a denied or unknown entity with its own failed result instead of failing the whole batch.
