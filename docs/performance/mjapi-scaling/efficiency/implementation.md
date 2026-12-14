[Performance](../../index.md) / [Scaling study](index.md) / Implementation

# Less duplicate work on reads

**Draft findings, 13 December 2026** · [Offline results dashboard](MJ-performance-results.html) · [Implementation evidence and scripts](MJAPI-implementation-evidence.zip) · [Shared tabs](client.md) · [Telemetry](telemetry.md)

The largest measured gain is on **concurrent cold reads of the same large key**. A single Node process serving sixteen simultaneous requests now asks Redis for that key once. One cold reader costs about the same. On already-warm clients, avoiding duplicate row copies reduced CPU in both Node and Chrome.

These experiments answer different questions. Neither their percentages nor their time savings add together. Socket bytes, V8 serialization size, JS heap, process CPU, and end-to-end HTTP time are different measures. Each row reports the scope in which it was measured.

## What to try first

| Change | Complexity | Benefit for the stated workload | Measured effect and boundary |
| --- | --- | --- | --- |
| Join overlapping cold reads on one worker | Medium | High | 16 concurrent requests, one Redis read. Median traffic down 93.7%. Different workers still each consult Redis. |
| Reuse columnar bodies on warm peers | Medium | High | 4,573 hits in 4,581 cache-check calls on four workers. Two four-worker pairs improved by 37% and 81% on an earlier experimental build. |
| Reuse normalized rows for ordinary columnar reads | High | High | 7.54 → 0.075 ms warm CPU in a synthetic 1,000 × 81 mapping and encoding step. Cold admission is more expensive. |
| Stop duplicating decoded rows on shared-tab hits | Medium | High | 6.70 → 3.50 ms CPU per 1,000 × 36 warm read in Node. Serialized size down 35%. |
| [Build the catalog once](client.md#catalog-startup-and-snapshot-compatibility) | Medium | High | 114.11 → 88.00 ms thread CPU for a synthetic 160 × 30 catalog at 20% access. Full access saved 9.2%. |
| Scan dataset timestamps numerically | Low | High on large native-date results | 30,000 native timestamps took 22.71 → 2.38 ms of CPU. ISO strings saved 41% in the same isolated scan. |
| Reuse protected dataset rows | Medium | High on repeated eligible downloads | 1,000 × 36 warm body including its JSON wrapper took 3.18 → 0.98 ms. A large table can exceed the allowance and gets no reuse. |
| Ask only for fields the Create Agent picker displays | Low | High | 146,972 → 68,672 Brotli bytes for 821 options. Browser rendering excluded. |
| Select live dataset status columns explicitly | Low | Medium | 11,870 → 8,604 total socket bytes for the definition query. Six repeat pairs, 33 matching rows. |
| Skip unnecessary analysis and history copying | Low to medium | Medium | 68.7% less CPU in initial single-view analyzer pairs. A separate full-history follow-up saved another 28.5% against its own control. |
| Group native failover by receiving tab | Medium | High during reconnects | One retry for three distinct views plus a duplicate after owner loss. Legacy workers can still send one promotion per view. |
| Use short private SQL aggregate names | Low | Medium | A further 2,508 two-way bytes saved across 33 status items. The count and date values matched. |
| Allow local socket checks on dedicated SQL readers | Low | High when checkout validation dominates | 199 bytes and one round trip avoided per validation. This is opt-in. The shared pool keeps query validation. |
| Reuse legacy row JSON within the same budget | Medium | High on repeated wide legacy reads | 10.74 → 2.08 ms CPU for 1,000 × 81 with native dates, including outer JSON. Actual GraphQL execution excluded. |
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
- Ordinary views also rename fields. A Redis reader can convert ISO strings to dates and allocate a different result array on every call. The new optimization requires an explicit read-only wire request and a proven immutable source. It leaves regular callers on their existing copy semantics, bypasses custom filtering, binary and encrypted entities, and checks metadata again before serialization. The exact post-filter row array identifies a body. A query string alone can never authorize reuse. Raw and alias-mapped bodies share the existing budget.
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

## Legacy GraphQL row results

Regular named, ID, dynamic and batched views can reuse the mapped `Data` strings without sharing row wrappers. Primary keys and entity IDs are rebuilt for each caller. A custom single or batch transformation, custom serializer, unsafe alias or binary field keeps the ordinary path. Two regression tests reproduced a custom transformation being skipped before the guard was widened. They pass with the guard.

| Workload | Warm CPU including outer JSON, disabled → 8 MiB | Extra live heap in the fixture |
| --- | ---: | ---: |
| 100 × 12, native dates | 0.386 → 0.078 ms | 0.039 MB |
| 100 × 81, ISO dates | 1.159 → 0.240 ms | 0.272 MB |
| 1,000 × 81, native dates | 10.736 → 2.082 ms | 1.793 MB |
| 1,000 × 81, ISO dates | 10.611 → 1.993 ms | 2.730 MB |

The synthetic replay compared all 800 responses byte for byte, including 160 admission calls excluded from warm timing. Four alternating pairs per shape used real resolver methods and a synthetic provider. All four eviction probes released the source after collection. See `legacy/README.md` in the [kit](MJAPI-implementation-evidence.zip). This measures serialization only. Every response still needs GraphQL work and a network transfer. Both wire formats and normalization share one process allowance. Admitting an encoded body that would evict its own converted rows now skips that body to avoid repeated eviction.

## SQL Server wire and checkout costs

**Aggregate result headers.** The driver sends each alias in the batch text and receives it again in each result header. Across 33 live metadata views, six alternating rounds compared `UpdateDate, TheRowCount` (17,038 total socket bytes), `dt, n` (14,662) and `d, n` (14,530). All 18 batches returned the same ordered counts and dates. Only the private aliases change. Adding the independently measured definition-query difference gives an **estimated** 5,774 fewer SQL bytes per matching status request. This excludes unrelated SQL activity and network framing outside those probes.

**Driver validation.** Each pool checkout normally sends a small validation query. The installed mssql 12.7.0 driver can instead inspect the local socket. The paired experiment toggled the driver on the shared lab pool running read traffic. The deployment setting is intentionally narrower. It affects only the dedicated read-only SQL Server pool.

| Request | Concurrent callers | Median requests/s, query → socket | CPU ms per response | p95 checkout ms |
| --- | ---: | ---: | ---: | ---: |
| SQL page | 1 | 27.6 → 32.5 | 4.50 → 3.98 | 26.57 → 0.07 |
| SQL page | 8 | 144.7 → 223.6 | 2.85 → 2.22 | 43.99 → 0.04 |
| Dataset status | 1 | 14.5 → 21.6 | 4.71 → 3.74 | 29.50 → 0.06 |
| Dataset status | 8 | 81.6 → 123.6 | 3.17 → 2.36 | 39.11 → 0.04 |

Across four alternating pairs per case, the 32 windows had 13,236 successful HTTP completions and zero response errors. Process CPU per completion fell in 16/16 pairs and throughput improved in 15/16. Response p95 fell in 13/16. Of 17,045 sampled driver checks, 7,293 query checks used 199 bytes apiece and 9,752 socket checks used no wire bytes. The host was heavily contended throughout. These rates have high variance and cannot predict production capacity. Lease counts are a separate measure.

**How to deploy.** Leave the default for pools that need end-to-end validation. On one test instance with a dedicated read-only login, set `databaseSettings.connectionPool.readOnlyValidation` to `'socket'` and restart. Compare idle recovery behind the actual proxy, successful reads, error rate, p95 and CPU against a query-mode control. Restore `'query'` or remove the option and restart on any regression. The primary pool, CodeGen and PostgreSQL keep their existing behavior. In four local disconnects per mode, the driver replaced a visibly closed socket and the next read succeeded. This does **not** cover a silent remote disconnect.

## Dataset freshness and serialization

**Where to look.** `GenericDatabaseProvider.computeLatestUpdateDate` runs on both a cache hit and a SQL result. It converted every native date to local text, parsed that text and allocated a Date. A numeric maximum now preserves the previous whole-second behavior of ordinary native dates and the fractional precision of ISO strings. Invalid values, unusual historical dates, extended years and custom text conversions retain their previous behavior. The scan runs on every call. A mutable Date inside a frozen result still changes the next answer.

The six-zone replay matched all 14,832 reference cases. Seven alternating pairs per case gave 28/28 lower thread CPU results. For 30,000 rows the medians were 22.712 → 2.376 ms for native dates and 6.065 → 3.576 ms for strings. These are scan costs. They do not include SQL or a browser.

**Why the old JSON cache missed.** The standard SQL provider includes `Success` on each dataset item. The earlier cache accepted only items without that key. In a downstream BizApps validation request, all 838 protected rows were frozen, but neither of the two successful items could use that cache. The revised path checks the provider’s exact successful shape, serializes only previously protected frozen rows and rebuilds all current item metadata. Extra keys, custom serialization, alternate ordering, projections into ordinary arrays and mutable inputs follow the standard serializer. Only dense scalar rows and plain frozen Dates can be admitted. Changing a Date invalidates reuse. Keying solely by protected array identity keeps different projections separate.

| Synthetic successful item | First call | Second call, including admission | Warm CPU | Warm pairs faster |
| --- | ---: | ---: | ---: | ---: |
| 1,000 × 36, native dates | 3.14 → 3.19 | 3.08 → 4.67 | 3.18 → 0.98 | 7/7 |
| 5,000 × 10, native dates | 5.74 → 5.51 | 6.02 → 7.32 | 6.13 → 1.76 | 7/7 |
| 1,000 × 81, ISO dates | 5.87 → 5.62 | 5.80 → 9.23 | 5.81 → 1.93 | 7/7 |

Values are thread CPU milliseconds including an outer JSON serialization, excluding HTTP. The second read pays for checking properties and tracking Date slots. Across eight shapes, 55/56 warm pairs improved. Single-use or twice-read tables can cost more. The timings used the initial admission policy on individual bodies that fit. The separate mixed test below exercises the revised policy.

**Keep warm views first.** The initial prototype rotated the shared 8 MiB allowance four times while cycling four tables of roughly 2.49 MB each. It achieved just 3 hits in 32 reads. A separate run with a 4.39 MB warm mapped view and two datasets forced seven view re-encodes in eight passes. It failed our acceptance test. Dataset bodies now use only spare space. They yield before a view reservation displaces a hot view. The same streams yielded **18/32 dataset hits with zero rotations**, and **zero view re-encodes**. A newly requested dataset can miss while older ones retain that space. Weak keys release the objects when the source drops, while the estimate remains charged until the space is reclaimed.

**Reality check.** A ten-call, single-reader pilot on a private BizApps snapshot compared the baseline, the date scan and both changes. All responses matched. The 780-entity, 58-application metadata response was 147,465 compressed bytes and 2,224,867 decoded bytes. Both arrays were admitted and reused. The 12,497-field payload was 32.1 MB decoded, and its proposed charge of 59 MB exceeded the existing 8 MiB limit. It correctly bypassed reuse. This pilot used the first admission policy and measures eligibility. Performance comparisons on the revised checkout are separate.

**Reproduce.** Run the `dataset` scripts from the [implementation kit](MJAPI-implementation-evidence.zip). For a rollout, measure third and later hits, admission CPU, pressure on existing view bodies and the largest item per dataset. Keep the existing memory setting during evaluation. Changing it to zero disables these new dataset entries together with the other wire caches.

## One, two, four and eight workers under contention

A short qualification run checked 28,738 completions at two concurrent callers per worker with no response errors or seed mismatches. The host was 97.6–100% occupied across ten windows. For the wide cached view, one worker used 0.89 CPU cores at 127 responses/s and eight workers together received only 2.53 cores at 365 responses/s. Worker CPU cost was almost flat at 7.03 → 6.92 ms per response. The cached page used 1.92 → 1.91 ms. This points to a host limit on **these** reads. A production scaling estimate requires separate machines. Longer per-worker controls and SQL demand measurements are separate. See `scale/verify.jsonl`.

### What the repeated controls reveal

After qualification, **427,568 timed responses over 110 windows** passed GraphQL validation with no errors or cross-worker seed mismatches. Each worker had eight closed-loop callers. A pass includes a solo run for each worker and simultaneous runs on the first two, four and eight processes. Pass two reversed the order. Efficiency equals combined throughput divided by the sum of those exact workers’ solo rates. The percentages below give both passes in order.

| Workload | 2 workers | 4 workers | 8 workers | 8-worker requests/s | 8-worker p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current user ID | 209 / 112% | 72 / 113% | 58 / 53% | 6,336 / 5,499 | 46 / 59 |
| Cached 100-row page | 80 / 53% | 81 / 69% | 51 / 71% | 2,177 / 2,038 | 99 / 114 |
| Cached 1,000 × 81 view | 100 / 119% | 57 / 60% | 41 / 47% | 430 / 493 | 309 / 248 |
| Live dataset status | 46 / 156% | 64 / 107% | 43 / 38% | 333 / 278 | 364 / 369 |
| 100-row SQL page | 64 / 92% | 54 / 79% | 52 / 38% | 1,020 / 715 | 112 / 165 |

**Wide cached reads.** Four workers used 1.88 and 1.99 cores together versus 3.58 and 3.26 summed across solo runs. Their CPU cost per response was 6.19 and 6.41 ms versus 6.72 and 6.30 ms solo. Only 12 pool leases were sampled across both simultaneous windows and Redis consumed at most 31 ms CPU in either. The shortfall tracks CPU time received more closely than work per response. This is an accounting observation. The experiment cannot isolate OS scheduling, generator pressure, memory contention or event-loop stalls.

**Live status.** Four servers delivered 324 requests/s on both passes, eight delivered 333 and 278. The p95 roughly doubled from 160–167 to 364–369 ms, with approximately 2.1 SQL leases per API response and rising CPU cost. Adding more workers here deserves a stop condition. Compare matched throughput and latency at fixed offered load, and capture pool wait and SQL CPU before increasing concurrency.

**Limits.** These are stress observations on a single shared host with overlapping work, 85.5–100% occupied. Cells over 100% expose changes in the available capacity between windows. Each window had a 1.3 s warm-up and 5 s sample. HTTP timing ends at body receipt. The load generator also decompresses, parses and checks each response before issuing the next request. The processes already included peer reuse and compact SQL labels. They predate the final legacy-row safeguards and catalog changes. All view requests in this matrix used columnar data and the SQL pool used query validation. This is neither a capacity forecast nor a controlled before/after result. Repeat on reserved hardware with SQL, Redis and generators isolated. Use `node scale/scale-report.cjs reads data` in the extracted kit for exact rates, CPU, leases, memory and network data.

## Verification and rollout

1. Extract the [kit](MJAPI-implementation-evidence.zip). Run `shasum -a 256 -c SHA256SUMS.txt` and `node validate.cjs` there. See the included README for fresh experiments. The earlier [baseline kit](MJAPI-scaling-efficiency-evidence.zip) has a separate verifier.
2. Check content, ordering, permissions, expiry, reconnect behavior and error rates before timings. A stale row, extra field or incorrect recipient invalidates a gain.
3. Compare one worker and multiple workers at the same offered rate, then under increasing load. Capture latency, API CPU per completed request, retained heap, Redis traffic and SQL acquisition and hold times. For matched saturation windows compute efficiency as concurrent throughput divided by the sum of the participating workers' solo rates. Never infer it from a faster component alone.
4. Start rollout with a small group and an unchanged control. Exercise a restart, cache expiry and mixed worker versions. Setting `columnarMemoMB` to zero disables tuple reuse. Roll back the affected package set together if correctness, memory or latency regresses. No change here increases SQL concurrency or pool limits.
