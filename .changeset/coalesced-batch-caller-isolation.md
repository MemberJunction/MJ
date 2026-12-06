---
"@memberjunction/core": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/server": patch
---

Coalesced client batches no longer fail every caller when one caller's request fails. The RunViews coalescer and the record-name coalescer now re-run each caller on its own when the merged batch fails as a whole, so a view of an unknown entity, or a record name of a denied entity, fails only the caller that asked for it (#6278). A merged batch counts as failed when it throws, answers the wrong number of results, or answers with every view failed (how MJServer's RunViews resolver and the cache-check transport report a batch they could not run). The merged attempt works on copies of each caller's params, so a caller's own re-run starts from the params it sent. The shared rule lives in the new `SettleCoalescedBatch` helper in `@memberjunction/core`. In the browser, the shared tab kernel no longer caches a failed view result in its worker cache, so a batch that failed as a whole cannot hand its failure to a later tab asking for a healthy view. A record-name batch answer that is missing a lookup now counts as a failed batch instead of resolving that lookup to `undefined`. On the server, `GetEntityRecordNames` keeps refusing the whole batch for a denied entity, exactly as `GetEntityRecordName` refuses one; only its comment changes, to describe that contract.
