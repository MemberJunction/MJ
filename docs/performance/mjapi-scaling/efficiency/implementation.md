[Performance](../../index.md) / [Scaling study](index.md) / Implementation

# Less duplicate work on reads

**Draft findings, 13 December 2026** · [Implementation evidence and scripts](MJAPI-implementation-evidence.zip) · [Shared tabs](client.md) · [Telemetry](telemetry.md)

The largest measured gain is on **concurrent cold reads of the same large key**. A single Node process serving sixteen simultaneous requests now asks Redis for that key once. One cold reader costs about the same. On already-warm clients, avoiding duplicate row copies reduced CPU in both Node and Chrome.

These experiments answer different questions. Neither their percentages nor their time savings add together. Socket bytes, V8 serialization size, JS heap, process CPU, and end-to-end HTTP time are different measures. Each row reports the scope in which it was measured.

## What to try first

| Change | Complexity | Benefit for the stated workload | Measured effect and boundary |
| --- | --- | --- | --- |
| Join overlapping cold reads on one worker | Medium | High | 16 concurrent requests, one Redis read. Median traffic down 93.7%. Different workers still each consult Redis. |
| Reuse columnar bodies on warm peers | Medium | High | 4,573 hits in 4,581 cache-check calls on four workers. Two four-worker pairs improved by 37% and 81% on an earlier experimental build. |
| Reuse normalized rows for ordinary columnar reads | High | High | 7.54 → 0.075 ms warm CPU in a synthetic 1,000 × 81 mapping and encoding step. Cold admission is more expensive. |
| Stop duplicating decoded rows on shared-tab hits | Medium | High | 6.70 → 3.50 ms CPU per 1,000 × 36 warm read in Node. Serialized size down 35%. |
| Ask only for fields the Create Agent picker displays | Low | High | 146,972 → 68,672 Brotli bytes for 821 options. Browser rendering excluded. |
| Select live dataset status columns explicitly | Low | Medium | 11,870 → 8,604 total socket bytes for the definition query. Six repeat pairs, 33 matching rows. |
| Skip unnecessary analysis and history copying | Low to medium | Medium | 68.7% less CPU in initial single-view analyzer pairs. A separate full-history follow-up saved another 28.5% against its own control. |
| Group native failover by receiving tab | Medium | High during reconnects | One retry for three distinct views plus a duplicate after owner loss. Legacy workers can still send one promotion per view. |
| Remove two current-user console messages | Low | Low to medium | Exactly two calls removed per affected lookup. No isolated throughput estimate. |

Benefit is conditional on encountering the path. The SQL, identity and telemetry changes can benefit a single MJAPI. Shared-tab gains require the kernel. Redis promotion and grouped cold reads require the two-tier cache. No production capacity forecast follows from this table.

## Cold Redis reads

A 1,000-row × 36-field Redis hash was read after clearing the local cache before every burst. Each row below pools five alternating pairs for each of three request patterns (single-item methods, batch methods and a mix). Both variants used the same Redis client in the same process. The driver checked content, frozen rows and object identity. CPU covers the Node process reading Redis and decoding the result. Redis INFO includes a small measurement overhead.

| Readers at once | Redis reads before → after | Redis bytes before → after | Node CPU ms per burst before → after |
| ---: | ---: | ---: | ---: |
| 1 | 1 → 1 | 656,158 → 656,158 | 4.296 → 4.104 |
| 8 | 8 → 1 | 5,237,093 → 656,159 | 28.056 → 4.314 |
| 16 | 16 → 1 | 10,472,443 → 656,158 | 57.145 → 4.116 |

All 30 overlapping CPU pairs improved. Nine of 15 solo pairs improved. Across the three trials the small solo effect changed direction. Plan for no benefit on a solitary miss. The table compares `7ba9d55db1` and `16997e0c68` with identical lower-layer code. `redis/confirm.jsonl` contains this repeat. Traffic for different keys remains independent.

**Safety checks.** Readers share a pending generation scoped by category and key. They reuse only admitted, frozen entries with verified lifetime. Over-budget and unverified-lifetime reads do not share a mutable payload. A local write, peer event or clear supersedes outstanding promotions. The hash reader rejects partial snapshots. The writer uses a transaction and a lossless string fallback for colliding row keys. Live Redis 7 covered hash expiry, mixed reads, malformed snapshots and collision fallback. Cluster routing was checked with mocks. During a rolling upgrade a legacy writer can still present a complete hash before applying expiry. Review [RedisProvider requirements](../../../../packages/RedisProvider/README.md) before rollout.

**Peer lifetime and memory.** The after-review run includes tiny-cache evictions during batch reads, shortened and persistent leases, and a shared key evicted while its peer still has a local copy. A writer cannot safely patch a longer-lived local copy without invalidating it. A real Redis regression failed first for both string and hash storage. After the fix the peer dropped both entries and returned a miss after expiry. The L1 estimate now counts **every** dataset table and samples up to nine rows per table or flat result set. It remains an estimate. A single very large unsampled value can still skew it.

## Warm replicas and the cost of keeping a result

- During the investigation, the first-reader control had 1,375 hits in 1,377 cache checks. Its three peers had zero hits in 2,198 checks. They already held frozen rows but lacked the local proof needed by the tuple memo.
- Re-establishing that proof produced 1,145/1,147, 1,133/1,135, 1,137/1,139 and 1,158/1,160 on the four workers. In an early toggle experiment the aggregate rate rose from 415.8 to 570.0 requests/s and from 410.8 to 741.6. Respective p95 fell from 69.7 to 56.1 ms and 70.8 to 32.4 ms. The machine was shared and these short trials predate later expiry and transaction changes.
- Ordinary views also rename fields. A Redis reader can convert ISO strings to dates and allocate a different result array on every call. The new optimization requires an explicit read-only columnar request and a proven immutable source. It leaves regular callers on their existing copy semantics, bypasses custom filtering, binary and encrypted entities, and checks metadata again before serialization. The exact post-filter row array identifies a body. A query string alone can never authorize reuse. Raw and alias-mapped bodies share the existing budget.
- **Historical timing, before the GC fix.** The component test compared four alternating pairs of 24 repeated reads with identical output, then forced collection and retried. At 100 rows the median of warm CPU medians was 0.601 → 0.016 ms. At 1,000 rows it was 7.538 → 0.075 ms. Those medians exclude the first two calls. The first calls include conversion and descriptor checks. Collection cleared the weak reference in all 16 cases, including controls. The subsequent read paid the cost again. This measures collectability under forced GC. It does not establish a lower steady-state RSS.

- **Retained source, after the GC fix.** At both 100 and 1,000 rows, we kept the original cache entry live, yielded to the event loop and forced a collection between reads. Reuse went from zero of seven to **seven of seven** for each size. With the budget disabled, both paths missed all seven. Dropping the source released the original and normalized arrays in all eight runs. A source-keyed weak map shares the existing columnar budget with the wire bodies. Evicting the source or rotating the budget releases eligibility. See `mapped/collection.jsonl`.

## Decisions following review

- The Create Agent picker now uses a stable name and ID order and a provider-scoped paged search for large catalogs. With the same 821 live choices, the response remained 146,972 → 68,672 Brotli bytes and decoding took 3.650 → 0.498 ms. The median loopback time in this repeat was 17.387 → 13.541 ms. All eight search comparisons matched, including page two and literal `%`, `_`, `[` and `!`. This fixture did not itself exceed 1,000 rows. The Angular test covers the large-catalog switch.
- **Keep the client copy.** A prototype saved about half the measured CPU on native ports. A second listener could change returned rows and aggregates in Node and Chrome. The [client investigation](client.md) shows why the remaining copy is required.
- **Keep both live SQL steps.** A prototype let calls on the same provider and principal join only until the definition read was dispatched. It ran all existing per-caller scope checks before grouping identical aggregate batches. Across 24 alternating windows, **5,872 filtered metadata requests** matched with zero errors.

| Concurrent requests | Control leases per sampled call | Grouped | Completed, both variants |
| ---: | ---: | ---: | ---: |
| 1 | 2.221 | 2.187 | 615 |
| 4 | 2.174 | 2.184 | 2,157 |
| 8 | 2.134 | 2.180 | 3,100 |

Each HTTP request generally gets a distinct provider, so the safe queue rarely has a second caller. We removed this candidate. The counts in `sql/status-trial.jsonl` come from sampled intervals within the request windows and include background pool work. The machine averaged over 99% busy. This trial answers whether pool demand collapsed. It cannot resolve small latency differences. Joining an already dispatched query could miss a change committed before a later caller arrived. Building the second query from old item definitions could use a stale predicate. A generated view can also change the row set. All three shortcuts remain outside the patch.

## Verification and rollout

1. Extract the [kit](MJAPI-implementation-evidence.zip). Run `shasum -a 256 -c SHA256SUMS.txt` and `node validate.cjs` there. See the included README for fresh experiments. The earlier [baseline kit](MJAPI-scaling-efficiency-evidence.zip) has a separate verifier.
2. Check content, ordering, permissions, expiry, reconnect behavior and error rates before timings. A stale row, extra field or incorrect recipient invalidates a gain.
3. Compare one worker and multiple workers at the same offered rate, then under increasing load. Capture latency, API CPU per completed request, retained heap, Redis traffic and SQL acquisition and hold times. For matched saturation windows compute efficiency as concurrent throughput divided by the sum of the participating workers' solo rates. Never infer it from a faster component alone.
4. Start rollout with a small group and an unchanged control. Exercise a restart, cache expiry and mixed worker versions. Setting `columnarMemoMB` to zero disables tuple reuse. Roll back the affected package set together if correctness, memory or latency regresses. No change here increases SQL concurrency or pool limits.
