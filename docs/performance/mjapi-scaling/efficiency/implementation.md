[Performance](../../index.md) / [Scaling study](index.md) / Implementation

# Less duplicate work on reads

**Draft findings, 14 December 2026** · [Offline results dashboard](MJ-performance-results.html) · [Implementation evidence and scripts](MJAPI-implementation-evidence.zip) · [Shared tabs](client.md) · [Telemetry](telemetry.md)

**Single-worker throughput and replica efficiency moved in different directions.** Repeated, identical wide queries used 68% less CPU and reached 2,685 replies/s under controlled conditions. The full Explorer selection stayed flat. At saturation, eight workers delivered 8,832–9,563 identical direct replies/s, around 35% of their summed solo rates. Start with the [response comparison](#compiled-response-comparison--b65e137f68) and [horizontal study](#matching-eight-faster-workers-to-supplied-demand) before using these figures to plan capacity.

**Cold reads of the same large key** also improved. A single Node process serving sixteen simultaneous requests now asks Redis for that key once. One cold reader costs about the same. On already-warm clients, avoiding duplicate row copies reduced CPU in both Node and Chrome.

These experiments answer different questions. Neither their percentages nor their time savings add together. Socket bytes, V8 serialization size, JS heap, process CPU, and end-to-end HTTP time are different measures. Each row reports the scope in which it was measured.

## What to try first

| Change | Complexity | Benefit for the stated workload | Measured effect and boundary |
| --- | --- | --- | --- |
| Reuse matching GraphQL envelopes and compressed bytes | High | High on repeated direct views | 42.6 → 5.5 ms p95 in a single-worker comparison. Full Explorer selection was flat in this order. |
| Scan the ordered schema without building a string | Medium | Medium | 4.38 → 0.92 µs per matching 81-field read with native dates. |
| Prepare selected grid rows for copying | Low | Medium | 14.1 → 0.91 ms CPU for 5,000 rows, excluding clipboard I/O. |
| Join overlapping cold reads on one worker | Medium | High | 16 concurrent requests, one Redis read. Median traffic down 93.7%. Different workers still each consult Redis. |
| Reuse columnar bodies on warm peers | Medium | High | 4,573 hits in 4,581 cache-check calls on four workers. Two four-worker pairs improved by 37% and 81% on an earlier experimental build. |
| Reuse normalized rows for ordinary columnar reads | High | High | 7.54 → 0.075 ms warm CPU in a synthetic 1,000 × 81 mapping and encoding step. Cold admission is more expensive. |
| Stop duplicating decoded rows on shared-tab hits | Medium | High | 6.70 → 3.50 ms CPU per 1,000 × 36 warm read in Node. Serialized size down 35%. |
| [Build the catalog once](client.md#catalog-startup-and-snapshot-compatibility) | Medium | High | 114.11 → 88.00 ms thread CPU for a synthetic 160 × 30 catalog at 20% access. Full access saved 9.2%. |
| Scan dataset timestamps numerically | Low | High on large native-date results | 30,000 native timestamps took 21.07 → 0.92 ms of CPU. ISO strings saved 43% in the same isolated scan. |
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
| 1 | 1.992 | 2.025 | 615 |
| 4 | 1.989 | 2.034 | 2,157 |
| 8 | 2.018 | 2.014 | 3,100 |

Each HTTP request generally gets a distinct provider, so the safe queue rarely has a second caller. We removed this candidate. **Measurement correction.** SQL samples count releases during the preceding half second. The HTTP counter is cumulative. We originally included the first SQL sample when subtracting the first HTTP reading, so 2.134 versus 2.180 overstated both rates at eight callers. For each worker, we paired the first and last HTTP samples to the nearest pool timestamps, then counted releases strictly after the first boundary through the last. The largest boundary difference in this experiment was 144 ms. The aligned counts were 2,811 / 1,393 and 2,574 / 1,278, including background pool work. See `timing/intervals.jsonl` alongside the original `sql/status-trial.jsonl`. HTTP throughput, latency and CPU are unchanged. The machine averaged over 99% busy. This trial answers whether pool demand collapsed. It cannot resolve small latency differences. Joining an already dispatched query could miss a change committed before a later caller arrived. Building the second query from old item definitions could use a stale predicate. A generated view can also change the row set. All three shortcuts remain outside the patch.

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

**Where to look.** Both the SQL and cache paths use `GenericDatabaseProvider.computeLatestUpdateDate`. The earlier code formatted each Date in the local time zone, parsed it and allocated a Date per row. A numeric maximum keeps the scan linear and allocates one result Date. A repeat scan still observes `setTime` on a Date inside a frozen row.

**Why milliseconds changed.** In `720135c9f5`, matching the previous behavior also preserved an inconsistency. Formatting a native Date discarded its milliseconds, while Redis ISO values kept them. On two real MJAPI workers, the old code lagged SQL by 440 ms for Applications and 950 ms for Entities. Both versions agreed on all 537 entities and 37 applications in the same order. Commit `f103c51751` preserves milliseconds in the definition floor, status SQL result and row scan. Both fixed arms produced identical responses across workers, 1,536,132 bytes decoded and 100,661 bytes transferred, with zero header drift against SQL. The unchanged-data replay does not test cache invalidation after an edit or rolling upgrades.

The updated six-zone replay checked 14,832 cases against an independent millisecond reference. The inputs deliberately stress fractional and historic dates. Of those comparisons, 14,524 differ from the old text conversion. There were 28/28 lower thread CPU measurements in seven alternating pairs per shape. For 30,000 rows the medians were 21.069 → 0.917 ms for native dates and 5.408 → 3.064 ms for strings. These are isolated scan costs.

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

### BizApps timing

On a private downstream database, 30 windows produced 4,019 checked completions. The two changes reduced median p95 latency for a repeated update from 114.8 to 76.6 ms. Throughput rose from 54.8 to 84.7 responses/s. Process CPU per call **increased** from 17.26 to 24.82 ms. The earlier code was the CPU winner in that comparison. Thread CPU for one function cannot establish process-wide savings.

The large field catalog bypassed the allowance on all 43 warm attempts in the combined arm. Its p95 rose from 315 to 456 ms. Host occupancy varied between 55% and 100%. Retest large downloads and steady-state memory separately from small repeated updates. In the extracted kit, run `node apps/verify.cjs` and `node apps/parity-check.cjs`. The first measures the earlier date and body changes. The second isolates the later precision change.

## Repeated native views

**Decision.** Only check the full field layout after the same frozen array has already been admitted by the server encoder. Require an ordinary frozen record and an own data property for every requested date or number name and alias. Keep the shape in the existing memory allowance without evicting a body. Recompute its signature on lookup. Changing the metadata must cause a miss. A changed Date remains a Date, but the encoder must still check its value before reusing JSON.

**Cost.** On a synthetic 1,000 × 81 view, the warm normalization and encoding stage fell from 0.342 to 0.012 ms. Including outer JSON, UTF-8 encoding and SHA-256, CPU fell from 1.645 to 1.389 ms in the median, with 9/11 pairs faster. Read three cost an additional 0.193 ms. The warm saving repaid that cost on the next read for this fixture. ISO and narrow projections are controls. The script `native/read.cjs` replays both arms with identical input and checks tuple equality. The figures exclude the GraphQL pipeline and HTTP.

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

**Live status.** Four servers delivered 324 requests/s on both passes, eight delivered 333 and 278. The p95 roughly doubled from 160–167 to 364–369 ms, with approximately 2.0 SQL leases per API response and rising CPU cost. Adding more workers here deserves a stop condition. Compare matched throughput and latency at fixed offered load, and capture pool wait and SQL CPU before increasing concurrency.

**Limits.** These are stress observations on a single shared host with overlapping work, 85.5–100% occupied. Cells over 100% expose changes in the available capacity between windows. Each window had a 1.3 s warm-up and 5 s sample. HTTP timing ends at body receipt. The load generator also decompresses, parses and checks each response before issuing the next request. The processes already included peer reuse and compact SQL labels. They predate the final legacy-row safeguards and catalog changes. All view requests in this matrix used columnar data and the SQL pool used query validation. This is neither a capacity forecast nor a controlled before/after result. Repeat on reserved hardware with SQL, Redis and generators isolated. Use `node scale/scale-report.cjs reads data` in the extracted kit for exact rates, CPU, leases, memory and network data.

## Repeating the study with more idle CPU

The second run used `f103c51751`, eight MJAPI instances, Redis 7 and a private SQL Server clone. Each window required two consecutive 650 ms samples at least 55% idle **before** starting. CPU utilization **during** the windows ranged from 29.2 to 96.9%. Ten low-concurrency qualification windows passed 126,095 responses. All **1,641,378 measured responses** across a further 110 windows passed the response checks, with zero errors or diverging seed digests. Each request was decoded and checked for success and shape. Digests compare identical initial requests across workers, since SQL paging intentionally varies offsets.

| Workload | 2 workers | 4 workers | 8 workers | 8-worker requests/s | 8-worker p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current user ID | 86 / 70% | 71 / 54% | 59 / 52% | 31,782 / 29,219 | 4.3 / 4.8 |
| Cached 100-row page | 90 / 86% | 80 / 76% | 52 / 56% | 6,071 / 6,675 | 18.8 / 17.3 |
| Cached 1,000 × 81 view | 90 / 108% | 80 / 85% | 62 / 57% | 1,246 / 1,162 | 98.8 / 107.4 |
| Live dataset status | 78 / 70% | 50 / 51% | 26 / 30% | 1,094 / 1,294 | 83.4 / 73.2 |
| 100-row SQL page | 89 / 78% | 63 / 60% | 39 / 43% | 2,619 / 3,236 | 39.5 / 27.6 |

**CPU and throughput.** The earlier four-worker wide-view result tracked CPU allocation closely. On the repeat, eight workers used 9.24 / 7.22 cores and 7.42 / 6.21 ms per call. The cost per call was 69% / 36% higher than the unweighted mean across solo runs. At the same time the driver consumed 3.39 / 3.30 cores decoding, decompressing and validating bodies. No SQL leases were sampled in those windows and combined Redis traffic averaged under seven bytes per request. Code revisions and available CPU both changed. These experiments do not isolate hardware scheduling, compression, memory bandwidth or contention from the client.

**Shared database.** Doubling from four workers to eight raised live status throughput by only 6.4% / 8.6% while p95 rose from 44.7 / 38.8 to 83.4 / 73.2 ms. Aligned samples showed 2.003 pool releases per request at eight workers. Eight servers still used just 2.93 / 3.04 cores on this path. This is the strongest reason to cut SQL demand before adding workers. Compare SQL elapsed time and worker CPU at constant offered traffic with an external load generator. A saturated closed loop cannot measure thousands of independent users.

### Freshness when upgrading replicas

- On `4c4329be9a`, SQL and Redis slots are checked at millisecond precision when a live status is available. Changing either definition timestamp or the projection changes the cache key. Existing slots warm again. Datasets using multiple codes for one entity require a full read because the status has no item code. Unambiguous items in that response still get checked.
- New servers write a whole-second date and an additional precise timestamp for native fractional SQL metadata dates. Readers on the previous version see the expected seconds. Current readers recover milliseconds. ISO and custom dates keep their previous representation. A malformed or stale precision marker is ignored.
- A lagging delta falls back to a full read. A dated, equal-count full response behind status gets one retry, then fails without caching the suspect rows. The client cannot force the server to bypass its storage over the current GraphQL interface. During a mixed rollout, precise status followed twice by legacy data can therefore require another attempt. Keep the last good metadata graph, observe refresh failures and finish upgrading peers before diagnosing persistent lag.
- A maximum timestamp and a row count still cannot detect all possible changes. A change that moves neither value needs explicit invalidation. The precision fix does not turn status into a transactionally consistent snapshot.

### Downstream deployment check

The first five tiers through Sales installed 446 migrations with 884 entities and 40/40 expected server registrations. Across downstream package commands, 26,931 assertions passed and 44 skipped. Six of 107 commands exited with errors. Of 42 browser build targets, 41 passed. The Marketplace harness emitted conflicting Font Awesome assets.

The published More Cheese fixture stopped at batch 51,165 of its third seed file. Its Committees calls use an older procedure signature and refer to four removed procedures. Only 3 of 11 entries were committed. The partial 968-entity database was excluded from performance testing. A separate 442/3 gate run included two missing-history failures, which passed when historical objects were supplied. A teardown parity failure remains. See `downstream/` in the kit for revisions and individual failures.

### Reducing the work of a status check

The 33-view SQL Server trial compared four versions in 12 alternating rounds for each scope. Every variant returned identical timestamps and row counts. The numbers cover the aggregate request and response on one driver connection. They exclude the live definition read, GraphQL and HTTP. Client CPU here means the SQL driver thread.

| Shape | Unfiltered bytes | Nine excluded items, bytes | Filtered CPU, µs | Filtered elapsed, ms |
| --- | ---: | ---: | ---: | ---: |
| Existing short aliases and SQL date literals | 14,530 | 14,710 | 445.5 | 4.13 |
| Apply the definition floor after the query | 7,728 | 7,818 | 446.5 | 4.34 |
| Also omit exact empty items | 7,728 | 5,727 | 422.5 | 4.02 |
| One UNION ALL with ordinals | 7,936 | 5,887 | 407.0 | 3.84 |

**Decision.** Keep the third shape. It saved 47% of unfiltered and 61% of filtered socket bytes. Each view still uses the existing driver batch, preserving the provider's result-set boundaries. The union was a little quicker on this fixture but needs type unification and a single statement across views. The sub-millisecond timing differences need a larger repeat. No throughput improvement is inferred from these bytes.

The server reads current definitions and resolves every scope first. For standard and custom date columns it returns the larger of the live SQL maximum and the definition timestamps. An exact empty filter returns the definition timestamp and count zero at its original position. Comparing the floor after the SQL maximum avoids rounding a definition to a coarser custom date type. Missing or malformed result sets fail the check, even when other items were empty by design. A changed membership forces a full read. Timestamp-only providers retain their existing behavior. Roll back the provider package if scope, order or freshness checks fail.

**Application graph.** In a separate synthetic CPU replay, grouping links and settings once per metadata build reduced the median for 36 applications from 0.831 to 0.318 ms, and for 100 applications from 10.157 to 2.119 ms. Both won seven of seven pairs. Eight applications took 0.031 → 0.027 ms with five wins. The equality checks included order, case-normalized IDs and provider ownership. This isolates construction and excludes rendering.

### Cold dataset reads on Redis peers

**Medium complexity, high impact on cold batches.** The dataset path used to wait for every slot in turn. A single call to `LocalCacheManager.GetRunViewResults` can let the two-tier provider serve its warm entries and pipeline the other reads. One slot still takes the scalar path. The comparison used 24 distinct keys and nine alternating pairs after a warm-up on standalone Redis 7.

| Fixture | Serial, ms | Parallel, ms | Batch, ms | Thread CPU, serial → batch ms | Batch wins vs serial |
|---|---:|---:|---:|---:|---:|
| Cold, uniform | 17.086 | 4.809 | 5.730 | 4.495 → 2.579 | 9/9 |
| Half warm, uniform | 8.212 | 2.693 | 3.062 | 2.148 → 1.361 | 9/9 |
| Cold, one large slot | 54.802 | 40.195 | 41.015 | 18.630 → 16.499 | 9/9 |
| Half warm, large slot warm | 8.757 | 3.256 | 3.964 | 2.391 → 1.640 | 9/9 |
| All warm, uniform | 0.006 | 0.006 | 0.006 | 0.006 → 0.006 | 5/9 |
| All warm, one large slot | 0.005 | 0.005 | 0.006 | 0.005 → 0.006 | 2/9 |

Parallel independent calls had the lowest cold latency. We chose batching for the lower CPU cost and the single call into the backing provider. The batch still executes 24 scripts for 24 cold keys. Redis output was about 507 KB or 4.8 MB respectively in all three arms. These are provider measurements. Network bytes, steady-state memory, application throughput and fleet scaling need separate measurements. The wide fixture has one 4,300 × 50 slot. Uniform slots contain 80 × 12 fields plus ID.

**Review and reproduce**

1. Trace the dataset path in `GenericDatabaseProvider`. Keep per-item scope and fingerprint calculation in the same request. Use returned entries by key, preserve item order and use SQL only for missing or invalid entries.
2. Inspect `LocalCacheManager.GetRunViewResults`. Omit pending transaction keys before dispatch. Recheck eligibility on receipt so an intervening write cannot return old storage. Keep duplicates, misses and counters consistent.
3. Repeat the pending-write and reconciliation tests in MJCore and GenericDatabaseProvider. Retest a Redis timeout. A failed pipeline can increase SQL fallback for the whole missed group. A malformed value should affect only its own key.
4. Run `slot16/compare.cjs` as described in the kit. Recheck throughput, CPU, fallback volume and p95 during a cold-worker deployment before making any capacity decision.

### Tier comparison on a larger catalog

Across five isolated SQL snapshots, two workers returned equal decoded metadata and update timestamps. The 80 timed windows contained **554,589 validated requests** at `f103c51751`. A distinct earlier BizApps experiment contained 4,019. The Sales profile loaded 40 packages in each worker and 884 entities. With eight total callers, its refresh throughput rose from 97.47 to 137.47 requests/s, while p95 fell from 127.26 to 91.29 ms. CPU per request rose from 10.23 to 15.28 ms. See `apps/tier-comparisons.md` in the kit, including workloads that regressed. Fourteen of the 80 windows reached at least 95% host utilization. Single windows are directional and cannot establish an efficiency ceiling. No partial installation contributed requests.

### Cold view lookups across Redis replicas

The cache stage for **52 distinct views** took **22.52 → 4.98 ms** in the 32-row shape. Thread CPU fell **6.62 → 2.78 ms**. This fixture approximates a catalog of parallel startup views. It isolates storage after eligibility and fingerprinting. It excludes the SQL, GraphQL, network to the browser and rendering stages of a real sign-in.

| Shape per cold worker | Prior serial | Parallel calls | Batch with prior pipeline | Batch with early decode | Selected combination | CPU before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 keys × 32 rows | 3.17 | 1.32 | 1.36 | 1.32 | **1.39** | 1.04 → 0.57 |
| 52 keys × 1 row | 17.54 | 1.28 | 1.49 | 1.43 | **1.51** | 4.44 → 0.65 |
| 52 keys × 32 rows | 22.52 | 4.66 | 5.71 | 4.63 | **4.98** | 6.62 → 2.78 |
| 52 keys × 250 wide rows | 93.99 | 55.71 | 74.20 | 62.29 | **59.27** | 35.35 → 29.46 |

All values are milliseconds, medians of nine measured windows per arm. Each of the 36 paired cold windows beat serial reads. One key stayed on the original path. With 52 locally resident 32-row views, the difference was under 0.005 ms. The 585 windows cover all arms, partial residency and warm controls. The previous methods were loaded from `a1e2bda060` with identical runtime dependencies. The final code uses `c4a6887702` and `79d1243e2e`.

**Decision.** Parallel single calls sometimes finished first. On the 32-row shape they spent 3.65 ms of thread CPU and sent 22,350 bytes. Early decode alone cost 2.57 ms and sent the same bytes. The selected pipeline spent 2.78 ms and sent 6,336 bytes. Its small latency cost buys a 72% reduction on the request side, still with one Redis operation per key. Reply traffic stayed around 535 KB. Including both directions, sampled bytes fell about 3% here, 40% on one-row views and 0.14% with 250 wide rows. The wide trial sampled about 42 MB of heap growth in both variants. These are short-lived samples, insufficient to claim a retained-memory gain.

**What to review and repeat**

1. In `GenericDatabaseProvider.readServerCacheSlots`, keep pre-verification and post-verification reads separate. Retain scalar order for repeated fingerprints. Verify rule checks, caller order, pending writes and SQL evictions under two users.
2. On standalone Redis, the first single-key command supplies the script. Later commands use its digest. Decode arriving replies while later chunks are in flight. After a script-cache miss, retry only the affected keys using source. Preserve the original start time for expiration. Cluster and solitary reads keep independent commands.
3. Force a partial response, late reply and short lease. The provider must release decoded rows on timeout and skip late retries. A lease can expire during freezing, including while freezing a different key. Both new expiry regressions failed before the delivery check and passed afterward.
4. Use `redis20/replay.sh` in the kit with a disposable Redis 7. Check the five arms and per-direction counters in `redis20/results.jsonl`. The replay also verifies recovery after clearing that container’s script cache. In deployment, monitor Redis input, SQL fallbacks, cold p95 and CPU per completed request.

### Downstream compatibility follow-up

A separate build with Committees `d91ca92331` got past the original Part 3 failure. Part 5 then failed on duplicate UI data. The next seed also disagrees with the installed Developer role's administration permission. No permissions or seeds were changed. The incomplete snapshot is excluded from performance results. See `downstream/pre-c4/results.md` in the kit for the exact pins, checks and stopping point.

### Applying one transaction on every warm peer

**Medium complexity. High impact on batched changes.** Each subscriber used to rescan all cached rows for every change. A transaction editing 100 records in a 10,000-row slot can require a million row comparisons per warm peer. That cost grows with replica count even when the writer's Redis traffic is unchanged. Query field synchronization and transaction-group saves can produce these batches. We do not know how common they are in production.

| Edits in one event | Single field, ms CPU before → after | Composite, ms CPU before → after |
| ---: | ---: | ---: |
| 1 | 1.158 → 1.160 | 0.630 → 0.652 |
| 2 | 1.895 → 0.548 | 0.948 → 0.565 |
| 10 | 8.139 → 0.576 | 3.256 → 0.583 |
| 100 | **79.721 → 0.679** | **30.448 → 0.744** |

Nine pairs per row, including parse, merge, freeze and accounting on one warm peer. The complete 648-window fixture also includes smaller slots and mixed writes and deletes. It excludes network delivery, the writer, SQL and the cost of a cold refill. At 100 edits, the previous and current L1 byte estimates matched. Median heap growth on the composite input went from 125,040 to 154,544 bytes, far below the initial map prototype's roughly 2 MB. These samples bracket one event. Peak and retained memory require separate measurement.

**How to verify the change in `0a8c5b40d9`**

1. Inspect `mergePeerDelta` in TwoTierCacheStorageProvider. A single mutation keeps the scalar search. A batch indexes only changed identities and compacts a shallow copy of the old array once. New and reinserted keys append in first-write order. Repeated writes keep the last value.
2. The last four ASCII characters of the last key part can rule out a match cheaply. They never establish identity. A possible hit uses every normalized field. Non-ASCII suffixes use full comparison. A touched duplicate, invalid composite separator or count mismatch evicts the slot. Very small batches with common suffixes can still cost more than the old scan.
3. Replay `delta21/parity.cjs`. Of 16,000 deliberately adversarial cases, 2,579 returned a value and 13,421 evicted. All matched the original algorithm including row identity, order and byte estimates. The eviction fraction is by construction.
4. Run RedisProvider tests against disposable Redis 7. The new single and composite fixtures send a writer's event through actual Pub/Sub with a substituted origin ID. A warm peer and a fresh Redis hash read must agree after mixed edits, without a refill. The composite fixture repeats a sequence in different organizations.

## Holding demand constant across workers

The fixed-demand trial kept 32 calls in flight. Each point is the median of two five-second closed-loop windows with 1.3 seconds of warm-up per worker. Work distribution across workers changed with the worker count. Each client lane issued the next request after receiving the previous one. This answers a different question from the earlier eight-callers-per-worker capacity test.

| Workers | Callers each | Cached pages/s | Page p95 | Live status/s | Status p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 32 | 2,585 | 18.2 ms | 879 | 47.7 ms |
| 2 | 16 | 4,479 | 11.6 ms | 1,286 | 35.7 ms |
| 4 | 8 | 5,864 | 10.2 ms | 1,331 | 35.9 ms |
| 8 | 4 | 7,525 | 7.6 ms | 1,276 | 38.4 ms |

**Which limit matters?** A cached page scales to 2.91× its single-worker throughput with fixed concurrency. API CPU per page rises from 0.445 to 1.109 ms. Live status levels out near 1,300/s with two or more workers. This path still needs a shared SQL service and about two checkouts per completion. The current measurements do not separate SQL execution capacity from shared-host CPU and connection queue effects.

**Load generator control.** At eight workers and 64 callers, decoding every wide response used 3.17 client CPU cores. Checking exact compressed bytes against an independently decoded seed used 0.48 cores. The median rate rose 1,197 → 1,444/s and p95 fell 112.5 → 88.1 ms with the same application. At 32 callers the rate rose 1,270 → 1,401/s. This identifies a source of interference. It cannot be credited to MJAPI. Use independent client hosts and fixed offered arrival rates to size a deployment.

**Rejected connection reuse.** Four alternating observations per arm on the same host tested keeping a connection between definition and aggregate reads. CPU per call dropped in four of four load groups. At eight workers with four callers each it saved 0.33 ms of CPU and the median rate rose 1,263 → 1,389/s. At eight callers each the rate fell 1,503 → 1,447/s and p95 rose 57.4 → 66.1 ms. Longer holds consumed pool capacity. There is no new default, setting or shipped connection reuse path from this experiment.

The kit contains 72,625 verification replies, 194,248 connection observations and 463,356 fixed-demand replies across 100 windows. All 730,229 completions passed the driver checks. Each worker compared its seed with peers. Only the stable byte-mode path compares the entire response every time. Recompute aligned checkouts with `timing/intervals.jsonl` and use the `scale24` samples for the new windows.

## Retained bytes in the HTTP cache

A 274-byte response can hold an entire 16 KiB codec buffer alive. An exact-size copy on cache admission keeps the first send on its original buffer and removes the difference for later hits. Public cache callers still get back the buffer they supplied.

| 4,096 small responses | Original backing bytes | Pooled copy | Exact copy |
| --- | ---: | ---: | ---: |
| Brotli, synchronous or asynchronous | 67,108,864 | 16,637,952 | **1,121,125** |
| gzip, synchronous | 67,108,864 | 16,769,024 | **1,617,816** |
| gzip, asynchronous | 16,769,024 | 16,777,216 | **1,617,816** |

Five rounds, four codec paths, three strategies and 245,760 verified decodes. The numbers measure distinct backing stores. In-flight sends, map entries and process memory are separate. Recheck after a runtime or codec upgrade. For regression testing cover exact, sliced, oversized, duplicate and disconnected responses. Verify the first send, independently timed callbacks, ETag, 304 and decompression. The oversized HTTP test now waits for the server callback as well as the client body and isolates callback arrays per listener.

## Startup memory and schema compatibility

Across two warm observations per arm, checked at the closed MJAPI startup gate after forced collections, the combined changes saved **31.6 MiB of JS heap per worker**. A first cold control is retained separately. Only one of the 537 field sets was touched at this point. The transform timing covers the directive and logging pass, excluding schema build and merge. Total startup CPU varied too much to claim a reduction.

| Actual built variant | Live heap, MiB | Transformation phase |
| --- | ---: | ---: |
| Eager fields, public schema copy | 703.4 | 74.3 ms |
| Deferred fields only | 674.6 | 89.3 ms |
| Owned schema only | 700.5 | 8.3 ms |
| Both | **671.8** | **8.7 ms** |

1. Regenerate with the CodeGenLib factory. Schema objects remain regular Zod objects. The shape is memoized behind Zod 3's deferred constructor. Older or newer hosts without the constructor fall back to immediate creation. Standalone schema snippets remain self-contained. The pure marker applies only to generated schema factory calls. See [the browser subset comparison](client.md#consumers-of-generated-schemas).
2. Verify rerunning the generator writes nothing. The previous and regenerated TypeScript declarations were byte-identical. The standards parser saw identical ordered data for all 537 entities, 8,864 fields and 1,306 foreign keys. Every schema matched a digest over names, field types, optionality, nullability, descriptions and parse results in 20 isolated processes.
3. Compare import cost at expected use. Ten alternating pairs measured 52.38 → 25.44 ms median thread CPU for import, 52.49 → 32.31 ms through the first 10% of field sets, and **52.80 → 71.13 ms** through all 537. After full access the heap advantage disappears. A validation-heavy consumer that touches every shape pays a first-use penalty. Each cumulative statistic is computed per process before taking the median.
4. Apply the internal directive installer only to the fresh merged graph, before plugins see it. Public callers still receive a copy. Compare default values including custom scalars and interfaces, original resolver behavior, subscriptions, active and system-user rules, and GraphQL introspection. The nine startup probes matched on introspection, printed schema and field summaries, including 12,860 fields with AST metadata, 53 annotated fields and 12 subscriptions.
5. Keep `mergeSchemas`. Bypassing it saved work but dropped most field AST metadata and changed introspection. A separate in-place merge experiment changed custom scalar defaults. Neither variant ships.

## Open performance guard on SQL Server

IT233 TPG4 still fails on the populated isolated database. With the same one-row result, the ordinary join read **72,387 logical pages**, including a scan of 10,128 detail rows, 30,384 reads against Conversation and 41,044 reads across grant and principal lookups. Recompile, disabling the row goal and forcing join order did not help. A correlated APPLY with ordered OFFSET 0 cost **10 reads** on this fixture. Requiring a matching detail conversation cost 37 but can exclude legitimate links. No query hint, filter rewrite or test relaxation ships.

The exact inner join appears in two diagnostic probes. A separate analogue of active-agent polling read four pages when no run qualified, even for the full view. For one completed run the full view took 2,225 reads, a five-column projection four and the same projection with the detail label ten. Completed runs are excluded from the live poll. These are SQL shape probes under the test principal, excluding actual UI and API costs. Preserve full entities for callers that expose them. Compare uncapped multisets, ordering with ties, hidden and absent details, nullable or distinct conversation links and real plans before considering any rewrite. The files in `sql27` contain only aggregates and plan operator summaries. A populated failure remains visible even if a smaller CI fixture passes.


In an earlier smaller-fixture pass at `59ae36cbc6`, the same probe took 482 reads and 4.5 ms. Repeating on that private database with the pivot build produced 533 reads at 4.5 ms, failing the 500-read limit. The 533 included 174 principal, 156 grant, 164 conversation, 35 detail and four run reads. This is a measured failure, even at low latency. Keep the I/O limit and investigate the access plan on fixed fresh and populated fixtures.

## Verification and rollout

1. Extract the [kit](MJAPI-implementation-evidence.zip). Run `shasum -a 256 -c SHA256SUMS.txt` and `node validate.cjs` there. See the included README for fresh experiments. The earlier [baseline kit](MJAPI-scaling-efficiency-evidence.zip) has a separate verifier.
2. Check content, ordering, permissions, expiry, reconnect behavior and error rates before timings. A stale row, extra field or incorrect recipient invalidates a gain.
3. Compare one worker and multiple workers at the same offered rate, then under increasing load. Capture latency, API CPU per completed request, retained heap, Redis traffic and SQL acquisition and hold times. For matched saturation windows compute efficiency as concurrent throughput divided by the sum of the participating workers' solo rates. Never infer it from a faster component alone.
4. Start rollout with a small group and an unchanged control. Exercise a restart, cache expiry and mixed worker versions. Setting `columnarMemoMB` to zero disables tuple reuse. Roll back the affected package set together if correctness, memory or latency regresses. No change here increases SQL concurrency or pool limits.

## Conversation and agent data boundaries

Commit `84af2781dc` changes three reads. Conversation pages, session expansion and the summary boundary omit unused totals. The separate check for earlier messages remains. Stream recovery still bypasses the cache and uses the original newest-first ordering, but requests one row. Resume validation requests the previous link alone when a payload has already been supplied, or the link and final payload when that first payload is needed. Older links require only the ID. The provider includes the primary key. Run-scoped state, access checks and freshness settings remain in effect.

The direct SQL Server experiment sampled three runs among 448, ordered by payload length, in a private database. It timed 216 reads across three comparisons, three example sizes and twelve paired repetitions. Each query acquired and released one connection. Receive bytes cover the socket while leased. The candidate sends a slightly longer query. Numbers below are medians for the largest row.

| Needed by caller | SQL received, B | SQL sent, B | Thread CPU, ms | Elapsed, ms |
| --- | ---: | ---: | ---: | ---: |
| Older link | 1,926,283 → 135 | 356 → 386 | 6.655 → 1.306 | 20.806 → 3.622 |
| Previous payload and link | 1,926,283 → 1,860,635 | 356 → 416 | 5.883 → 5.683 | 20.038 → 20.287 |
| Caller supplied payload, compared with fetching two fields | 1,860,635 → 135 | 416 → 386 | 5.432 → 1.333 | 13.469 → 3.490 |

The first and middle examples returned 3,221 and 3,423 bytes for a full row and 135 bytes for one link. The largest row illustrates the upper end of this fixture. A required payload still dominates the first hop. The selected sample does not measure how often each case occurs. Other providers and cacheable paths may widen a projection.

A separate authenticated MJAPI replay compared six request shapes over twelve alternating pairs each, then repeated with forced fresh reads. It checked IDs, order and the consumed fields. The five-message window used one SQL checkout instead of two and went from 10.00 to 8.10 ms. A synthetic 30-row page across conversations went from 15.53 to 13.44 ms. The latest sequence query went from 5.19 to 3.43 ms without the summary predicate. Recovery had one matching run in this fixture, so there is no measured saving from limiting that result. The prior payload response shrank from 5,687 to 1,022 bytes and the link alone to 299 bytes. The replay excludes display work, model calls and remote network delay. See `window28` in the evidence archive.

## Explicit projections and the wire encoder

Commit `6ce8f51118` addresses the cost of specifying every column by name. The previous code copied every row even when a caller requested the entire result and promised read-only access. The copied array lost the identity used by the normalizer and encoder. The fix checks the requested names on every call, after both field-protection passes, and verifies every slot before sharing a frozen result. It rejects an accessor, an extra column on a later row or an unexpected prototype. SQL Server attaches two private properties to its array. The first version correctly declined those arrays and achieved no reuse. The revised version shares just the verified rows in a clean container, charged to the existing allowance. Ordinary callers retain editable copies. Output hooks still run per request.

| Request | Responses/s | API CPU, ms/request | p95, ms | Compressed response, B |
| --- | ---: | ---: | ---: | ---: |
| 1,000 × 81 named fields | 80.3 → 311.0 | 14.157 → 3.311 | 182.3 → 45.4 | 139,480 |
| 100 × 81 named fields | 763.3 → 2,397.2 | 1.536 → 0.470 | 18.6 → 5.6 | 8,661 |
| One 1,000-row item in RunViews | 76.5 → 314.8 | 14.944 → 3.215 | 177.6 → 45.1 | 139,293 |
| Two-field control at this revision | 2,712.3 → 2,797.3 | 0.385 → 0.381 | 5.1 → 4.7 | 1,351 |
| All fields implicitly | 313.0 → 309.3 | 3.228 → 3.245 | 45.5 → 45.8 | 139,480 |

One local MJAPI worker, standalone Redis, eight concurrent callers, 1.3 s of warm-up per arm, four pairs of three-second windows per workload. We decoded a seed in each window, required the same digest for that workload, and compared the encoding and exact compressed body for each timed read. All 119,878 replies matched. The implicit read already reused the immutable result. Small differences in either control are inconclusive. This is a warm-cache test. A first use must still prove the shape, and changes in caller permissions can require a new projection.

Measurements preceded the final memory-pressure refinements. An independent tiny-budget reproduction produced five rotations and ten encodes in ten calls. The guarded implementation declines a conversion or encoding when admission would immediately discard its own input. A projected view can reclaim borrowed dataset bytes. Optional native shape hints can use only spare space. Tests cover the 520-byte and 1,024-byte boundaries. See `fields29` in the evidence archive.

## Narrow projections and GraphQL input lookup

Commits `763817bc08` and `64cfaa4a6e` address different costs. We varied them separately and together on one local worker. The input index changes how TypeGraphQL finds definitions. Reuse avoids rebuilding the same protected array on read-only cache hits. The full-field case includes the earlier `6ce8f51118` work in the reuse arm. The baseline bypasses reuse and uses the original ordered search inside the same process. It is a control on the current build, excluding unrelated changes between branches.

| Warm view | Neither, req/s | Input index | Row reuse | Both | CPU, ms per reply | p95, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 rows, ID and Name | 1,862 | 2,357 | 2,915 | **3,517** | 0.632 → 0.309 | 7.67 → 4.29 |
| 1,000 rows, ID and Name | 603 | 615 | 2,022 | **2,386** | 1.677 → 0.436 | 23.61 → 5.82 |
| 1,000 rows, 81 explicit columns | 85 | 86 | 296 | **301** | 11.76 → 3.34 | 168.69 → 47.12 |
| Current user, no view | 10,402 | — | — | 10,624 | 0.121 → 0.115 | 1.63 → 1.41 |

The 56 windows validated **594,249 HTTP responses** including 261,625 view replies. Each used eight callers, 1.3 s warm-up and four measured seconds. Four balanced orders put each variant in each position once. Medians summarize the observed windows. The current-user query served as a control because it skips the view path. The same bodies traveled under all variants, including 1,351, 24,470 and 139,480 compressed bytes per view respectively. Identity replies carried 71 bytes each. Other local processes ran during some measurements. The 1,000-row index-only window that fell to 367 requests/s is included. The index alone is inconclusive on both larger views. The gain from reusing projected rows is much larger.

### Why retain a subset

An exploratory 24-window comparison of the existing path, copying only relevant keys and keeping one verified selection delivered 1,947 / 2,717 / 2,832 requests per second for 100 rows. At 1,000 rows those became 634 / 1,644 / 2,347. All 146,037 reads matched. A separate index prototype matched another 191,862 replies. Those experiments established direction. They used simplified admission checks. The table above uses the guarded compiled implementation.

- The first narrow hit uses the ordinary copy path. Another narrow hit on that source can admit one field set, which need not match the first request. Field names come from the source, case and whitespace normalize as before and order follows the source. A different requested set takes the ordinary path. Every row must have the same ordered keys and every selected cell must be a fixed data property.
- The projected rows, native shape checks, conversions and encoded body all draw from the existing per-process budget. The new projection introduces retained memory compared with recreating it on each read. Its lifetime follows the source and the shared allowance. Neither the cache nor the admission key is indexed by arbitrary user search terms.
- An early implementation assigned each property separately. The resulting dictionary storage exceeded its charge. Five forced-GC repetitions on Node 24.14, 1,000 rows and 86 fields, measured 6.31 MB versus 0.77 MB for projection alone after switching to a reused entry list. With one ISO conversion the live increase went from 7.19 to 1.64 MB. The revised projection was charged 2.89 MB before conversion. At two fields, retained projection heap was approximately 66 KB in either implementation. These are heap deltas with the source explicitly kept live.
- Two stress shapes bypass retention. The numeric key `1000` in a two-field result could retain 3.67 MB across 300 rows under a 58 KB estimate. V8 switched to larger storage above 1,020 named properties in this probe. The guard leaves ordinary request sizes unrestricted and also protects conversion copies. Retest this threshold when changing Node versions.

### Schema and deployment

The TypeGraphQL change extends the existing workspace patch for both ESM and CommonJS. It indexes the first input registration at schema build time. A missing index, append or replaced input list falls back to the normal search. A same-length edit in place requires rebuilding. Each request still resolves field types and constructs its own input objects. A separate fix keeps each field-resolver index local to the schema that built it, preserving first-registration order. Before this correction, two real schema builds could invoke the first resolver twice and duplicate names selected the last registration. Both module formats now match stock behavior in all four execution checks.

The root `pnpm.patchedDependencies` entry applies this change. A consumer installing published packages outside this workspace needs an equivalent patch for the lookup benefit. The pinned version is unchanged. A separate validation-worktree frozen install and both entry points were checked. The measurement archive includes the two exploratory comparisons, final HTTP windows, memory trials and a standalone resolver reproduction.

## Where the eight-worker budget went

At `5e177d392a`, eight independent MJAPI processes shared Redis 7, the same SQL Server and an 18-core Mac with their HTTP load processes. All 508,473 timed replies across 88 windows passed validation. The table shows both passes in order. A range would hide the effect of reversing the order.

| Read | 2-worker efficiency | 4-worker efficiency | 8-worker efficiency | 8-worker requests/s | 8-worker p95 in ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 × 81 named | 94 / 89% | 58 / 90% | 63 / 60% | 1,490 / 1,343 | 75 / 101 |
| 1,000 × 81 implicit | 94 / 93% | 80 / 95% | 62 / 73% | 1,380 / 1,712 | 94 / 66 |
| 100 × 2 page | 81 / 95% | 52 / 55% | 44 / 41% | 9,894 / 9,875 | 11.46 / 11.53 |
| Live metadata status | 102 / 79% | 61 / 49% | 31 / 30% | 1,480 / 1,509 | 60 / 59 |

**How to read this.** Divide aggregate throughput by the sum of the same workers’ solo rates. Equivalently divide the ratio of process CPU cores consumed by the ratio of CPU cost per completed request. Weight the solo CPU cost by throughput, using total solo cores divided by total solo requests/s. Treat small overshoots above 100% as variation. The measurements give an accounting identity. They cannot identify which subsystem caused a change in cost.

* **Page.** Eight workers used 87% / 91% of the sum of their solo cores, yet paid 1.98× / 2.20× as much CPU per reply. Simply provisioning 9% more API CPU would leave most of this gap. Separate core placement, allocator overhead and sustained work from the client load on a dedicated host.
* **Wide.** CPU cost rose to 2.11× / 1.29× with named fields and 1.54× / 0.90× with implicit fields. The first named run served 728 to 761 replies per worker. The first four workers each consumed 1.75–1.79 cores, the other four 1.05–1.07. Similar load distribution hides different costs. Extend each window beyond the transition to steady garbage collection. The results do not establish a winner between equivalent field lists.
* **Live status.** Eight workers used 42% / 50% of their summed solo CPU while the shared machine was 98–99% occupied. Going from four to eight raised throughput 6% / 18% and p95 by 87% / 68%. Repeat with isolated SQL and separate load generation before attributing this to Redis, SQL CPU, connection waits or API scheduling.
* **Scope.** Same identity, repeated reads, eight active callers per process, fixed local ports and direct connections. No load balancer, WAN or multi-user working set. First validate and hash the decoded seed per worker. Compare every subsequent status, content encoding and compressed body to its seed. The older driver performed decoding during each request. Compare revisions under one driver before claiming a gain.

See `scale30` in the evidence archive for the controller inputs, checks, throughput, process and load-generator cores, worker balance, RSS, event-loop delays and wire sizes.

## Normalization and the first mapped encoding

In `59ae36cbc6` a protected, budgeted subset records its exact array in a weak set. A single metadata pass builds the date and number aliases that exist on that verified shape. Ordinary arrays still check every alias, so later-only fields convert. Provider changes are read on each call and budget rotation discards the shape proof. A newly converted Date still uses the existing snapshot and mutation checks.

| Component on synthetic data | Previous → selected median thread CPU | Faster pairs |
| --- | ---: | ---: |
| Warm 1,000 × 2 subset, no numeric or date columns | 0.192 → 0.036 ms | 11/11 |
| Warm 1,000 × 6 subset with numbers and dates | 0.283 → 0.109 ms | 11/11 |
| Warm dense subset | 1.066 → 1.050 ms | 8/11 |
| Encode 100 × 12 with two reserved names | 0.187 → 0.138 ms | 11/11 |
| Encode 1,000 × 81 with two reserved names | 6.484 → 4.234 ms | 11/11 |

For normalization the benchmark includes columnar encoding, JSON, UTF-8 and SHA-256. The separate mapping test uses a one-byte memo budget to force every encode. These costs occur at different stages. Do not sum them or extrapolate to HTTP throughput.

The mapper moves renamed fields to the end of a record. Run it once on source positions, check for lost columns, then validate every row's ordered enumerable keys before reading any cell. Read each value once in its original order and emit it at its mapped position. Keep object spread and per-record mapping on collisions, differing shapes, sparse slots, symbols, custom arrays and unrenamed rows. The raw cache-check representation remains separate. Tests exercise getters, aliases in both orders, late differences, malformed input and partial metadata.

## Where wide-response CPU went after row reuse

After the server stopped rebuilding cached rows, it still encoded their enclosing JSON and allocated UTF-8 buffers. In the diagnostic run, a long-lived MJAPI process used more CPU for the same request as large replies continued to arrive. The main JavaScript thread alone could not account for the increase. This led to a controlled test of serialization, Express validators and allocation pressure.

**What did not ship.** Quoting just the inner JSON with `JSON.rawJSON` left most of the cost. Passing a shared response buffer to Express was fast in a closed experiment but would give a writer access to bytes held for later responses. Recycling the browser decoder's outer array was inconsistent over 459 pairs in three Chrome launches. The archive keeps those experiments separate from the normal code paths.

### Boundaries for response reuse

1. **Finish the read.** Keep the ordinary permission checks, requested fields, projection, resolvers, plugins and mapping. A hint points weakly at an existing mapped row entry. A later unrelated request can make this a miss. The hint identifies a candidate to compare, never a request to answer.
2. **Match what Apollo will send.** Admit only a successful single view or the standard one-element `RunViews` list. Compare the entire row string and every other serialized field in order. Reject custom prototypes, getters, proxies, unusual lists, nested objects, errors and extensions. Any timing, selection or row change takes the ordinary path. Keep Apollo’s newline and caller-supplied serializer override.
3. **Limit retention.** Hold at most one direct and one batch shape per mapped result, charged against the existing columnar allowance. Reserve two bytes per code unit for the signature and text, plus 768 bytes per entry for fixed overhead and validators. This is accounting, not a bound on process RSS. Displace these optional copies before mapped rows or projections. An identity expires with its source or admission. No timer or separate strong index owns the rows.
4. **Check the final send.** Match all of the final text before reusing its validator. Restrict early compressed delivery to eligible GraphQL POSTs with the native Express send, normal weak validator, expected JSON type and untouched output. Check current encoding at send time. Look up compressed bytes by body digest and codec in the existing cache, then copy the compressed bytes for that writer. Conditional requests, custom code, ranges, presets and identity encoding retain ordinary delivery.
5. **Test failure modes.** Exercise bytes and validators with real Apollo and Express, both codecs, late changes to negotiation, interleaved reads, eviction, edited dates, custom headers, arrays with getters, and two query forms on identical rows. Revert the MJServer response change as a unit if any wire or ownership check fails. Do not enlarge the cache to force admission.

### Why the two request forms matter

The normal client can send one `RunView` as a one-item `RunViews` operation. The first candidate kept only the first shape, so whichever caller arrived first won every later collision. Alternating the two shapes on a synthetic 1,000 × 81 result gave these medians over six samples covering both priming orders.

| Allowance | Earlier → selected admissions | Serializer CPU, µs per operation | Additional retained heap, bytes |
| --- | ---: | ---: | ---: |
| 8 MiB | 1 → 2 | 338.6 → 4.5 | 1,046,156 → 2,091,936 |
| 4 MiB | 1 → 1 | 333.8 → 337.4 | 1,046,156 → 1,046,156 |
| 1 MiB | 0 → 0 | 693.9 → 664.6 | No measurable copy |

The extra 1 MiB at the largest allowance is a real tradeoff. The two smaller controls showed no material speed benefit. These are serializer measurements with fixed row strings. They exclude Express, compression, I/O and browser rendering. Every initial response was compared with ordinary JSON. A later change to execution time could not reuse an identity.

### Compiled response comparison · `b65e137f68`

The combined path cut CPU per repeated wide reply by **68%** and p95 by **87%** with an explicit list of 81 fields. The result for the full Explorer document was flat. Keep those outcomes separate when estimating capacity. A shorter document or a microbenchmark can overstate the effect for an interactive client.

One process ran all three variants. The negative control disabled the hint and early send. The middle arm retained text and left compression to the usual middleware. The combined arm ran the compiled candidate with counters. Eight loopback callers held the usual compressed result in a reference buffer and checked every static response against it. The Explorer driver instead decoded and validated every response, including a finite execution time, comparing everything else exactly. It consumed about 0.92 client cores in both arms.

| Operation | Windows per arm | Replies/s | API CPU, ms/reply | Main thread, ms/reply | p95, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Explicit 1,000 × 81, text only | 4 | 330 → 463 | 3.06 → 5.27 | 3.02 → 2.15 | 42.64 → 29.35 |
| Explicit 1,000 × 81, combined | 4 | 330 → 2,685 | 3.06 → 0.99 | 3.02 → 0.37 | 42.64 → 5.52 |
| All fields, 1,000 × 81 | 2 | 331 → 2,761 | 3.05 → 0.97 | 3.02 → 0.36 | 42.73 → 6.15 |
| Small page, 100 × 2 | 2 | 4,418 → 4,669 | 0.263 → 0.232 | 0.225 → 0.213 | 3.19 → 3.12 |
| Explorer, 1,000 × 81 | 2 | 318 → 317 | 3.173 → 3.174 | 3.14 → 3.14 | 39.95 → 40.66 |
| Current user control | 2 | 12,283 → 12,151 | 0.101 → 0.103 | 0.080 → 0.081 | 1.06 → 1.07 |

All 535,920 replies passed in the 32 six-second windows, including four initial conditioning runs excluded from the medians. Process CPU includes background work. The middle arm used **72% more** CPU even though it served more requests. This is why time spent in the JavaScript thread alone would have led to the wrong choice. The Explorer windows had no measured early hits between the first and last sample. The short direct queries had thousands. The current-user control fell 1.1% in this short run. Neither of the small changes establishes a reliable effect.

On the independent 1,000 × 81 retention fixture the wide text occupied about 1.06 MB after collection. An 8 MiB allowance admitted it, while 1 and 2 MiB declined it. All 12 release checks passed. The incremental heap use of a retained string is separate from the total resident working set of a busy Node process. Each worker has its own memory budget. Redis does not share the rendered HTTP text across workers.

### Smaller costs on every request

These are **component CPU** comparisons on compiled packages, with alternate order and no database or HTTP timing. Keep them out of the HTTP percentages above.

| Change | Complexity | Impact | Median before → after | Checks |
| --- | --- | --- | ---: | --- |
| Optional pool search · `7a8f34e6f6` | Low | Low | 1,426 → 4 ns absent, 12.55 → 10.26 ns present | 17/17 pairs each. The strict public call still throws when fallback is disabled. |
| Ordered schema hash · `f9ee87c606` | Medium | Medium | 4.38 → 0.92 µs for 81 date objects, 10.34 → 0.81 µs for date strings | 13/13 matching reads for each representation. 250 fields with strings took 31.79 → 2.48 µs. |
| Provider setup · `0afea78663` | Low | Low | 2.44 → 1.26 µs for 14 entities, 4.54 → 3.07 µs with 10 overrides | 13/13 pairs in both cases, including two copies and cloning the maps. |

1. Use the optional search only on the request path where a separate read-only pool is optional. Keep the strict and fallback APIs for callers that explicitly request them. A wrapper hint needed 15.7 ns for an absent pool and added more state, so it was dropped.
2. Traverse the current ordered names including the original separator and UTF-16 code units. Preserve the low 32 bits of the old hash. Build the modification stamp on writes and mismatches so old workers retain their original timestamp comparisons. Test order changes, Unicode, date strings, equal hashes and mixed-version reads. Revert the hashing commit independently if any fingerprint differs.
3. Compare exactly the same sorted, encoded settings during provider setup. Feed the original bytes and separator to the full validation digest. Preserve independent sets and maps. Dropping one copy was faster but changed the validation marker, so it was rejected. Check identical settings, overrides and changed configuration in the validation tests.

## Matching eight faster workers to supplied demand

**Latest scaling study · `0afea78663`.** Across 88 windows, **1,396,345 replies matched and none failed**. Each of the eight API processes ran alone and in groups against the same Redis 7 and SQL Server, with eight clients per worker. The second pass reversed the entire order. The table compares saturation on one host. The earlier and later studies ran at different times. Use the controlled one-worker comparison above to attribute the improvement.

| At eight workers | Earlier replies/s | New replies/s | New p95 | Share of summed solo rates |
| --- | ---: | ---: | ---: | ---: |
| 1,000 × 81 explicit | 1,343–1,490 | **8,832–9,563** | 11.9–12.8 ms | 34.5–35.1% |
| 1,000 × 81 implicit | 1,380–1,712 | **9,708–9,822** | 11.5–11.6 ms | 31.4–33.4% |
| 100 × 2 page | 9,875–9,894 | **11,126–11,228** | 10.1–10.2 ms | 32.0–32.5% |
| Live metadata status | 1,480–1,509 | **1,626–1,645** | 53.0–53.2 ms | 29.1–29.6% |

**Why efficiency fell while throughput rose.** Single-worker wide reads sped up more than concurrent reads. In the explicit case, eight instances together used 86–94% of their summed solo CPU cores and spent 2.45–2.71× as much CPU per reply. Live metadata pushed host use to 96%, and doubling from four to eight workers gained 6–13%. The load driver checks every compressed reply after decoding the first. A one-user, one-machine study cannot size a production deployment with thousands of distinct users.

For each pass, divide the group's measured CPU cores by the sum of the same workers’ isolated CPU cores. Divide that ratio by the increase in CPU time per response, computed from aggregate CPU divided by aggregate rate. The result is the reported efficiency. This accounting separates the effect of receiving less CPU from the effect of consuming more CPU per request. It cannot on its own distinguish scheduler placement, memory bandwidth, cache pressure, clock changes or garbage collection.

* **Wide traffic.** Explicit reads returned 1.23–1.33 GB/s of compressed bodies over loopback. Each reply contained the same 139,480 bytes as before. At these rates a network carrying the entire stream would need at least 9.86–10.67 Gbit/s before overhead. There is no reduction in bytes per successful wide reply.
* **Small pages.** The same worker count moved only about 15 MB/s. It still took 2.75–2.92 times the solo CPU per reply. Response byte volume cannot explain all the loss.
* **Status.** These requests read live SQL state. API processes together received 49–56% of their summed solo CPU and consumed 1.67–1.92 times the CPU per reply. Measure the database separately before adding more API capacity.

### Scaling with an arrival clock

A test that sends the next request only after a reply slows down automatically when the server stalls. To measure a steady stream, we set a schedule before the window started. Each API had eight client slots and its own load process. We charged backlog to the request that waited. A request had to arrive within 100 ms of schedule and before the end of the window to count as on time. This is a test threshold, not an application service guarantee.

The first 36 five-second windows used one, four and eight workers. Rates per worker were 20% or 50% of the mean of 16 solo observations. Across the two orders, 758,420 requests were scheduled, 643,030 completed during the window, 569 were still in flight at cutoff and 114,821 could not be sent in time. Each completed reply matched. A low error count alone would hide the backlog.

| Workload and per-worker load | Average replies/s with 1 worker | 4 workers | 8 workers | 8 vs 1 | On time at 8, both passes | p95 from schedule at 8, completed only |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Wide · 661/s | 661 | 2,644 | 5,287 | 8.00× | 99.98%, 99.99% | 2.31, 2.23 ms |
| Wide · 1,652/s | 1,652 | 6,595 | 9,336 | 5.65× | 6.22%, 5.89% | 1.91, 1.90 s |
| Page · 867/s | 867 | 3,468 | 6,935 | 8.00× | 99.99%, 99.99% | 2.09, 2.13 ms |
| Page · 2,167/s | 2,167 | 8,207 | 11,301 | 5.21× | 4.19%, 3.38% | 2.09, 2.14 s |
| Status · 139/s | 139 | 555 | 1,109 | 7.99× | 99.75%, 99.75% | 18.20, 23.70 ms |
| Status · 348/s | 348 | 1,386 | 1,647 | 4.74× | 2.35%, 2.25% | 2.00, 1.90 s |

**How to read 8×.** With enough spare resources, throughput kept up with the eightfold rise in demand. This demonstrates a load level the group served promptly. It does **not** establish eightfold maximum capacity. The saturation study above answers the separate peak-rate question. Measure a mixed workload on separate application hosts with a remote generator, multiple identities, working-set churn and a production-like SQL tier before setting a replica count.

### Memory during saturation

Each worker recorded its resident set, JS heap, external memory and array buffers roughly every 500 ms. The eight-worker slices contain 505 earlier and 511 current observations. The final explicit-fields window averaged **2,485 → 2,378 MiB RSS per process** and the median buffer sample fell **53 → 35 MiB**. Yet median JS heap rose **835 → 904 MiB**. The earlier first pass averaged 1,460 MiB RSS, compared with 1,625 MiB on the candidate. The current first all-fields window also averaged 2,244 MiB, up from 1,594 MiB.

The highest single sampled RSS was 3,022 MiB before and 2,680 MiB in this study. These values describe separate runs with different amounts of completed work and different collection histories. They cannot establish a general memory saving or the true peak. RSS includes shared pages, and array buffers are included in external memory. Do not add the columns or treat multiplying peak RSS by the number of replicas as a physical memory measurement. Before changing container limits, replay equal traffic for longer, measure container working set and observe whether it stabilizes after collection.

### Where the queue starts to grow

I added 24 five-second windows between the original two demand levels, holding the eight-worker topology and driver limits constant. Across all 60 windows, **1,625,220** requests were scheduled. We verified **1,451,547** completions in the windows. Another **1,573** finished after cutoff and **172,100** never left the generator. The percentage below counts the last two groups against the deadline. It uses the worse of two visits and includes time waiting for a client slot.

| Operation | Highest tested offered rate with ≥99% within 100 ms on both visits | Worse visit | p95 on the two visits | Next level · worse visit |
| --- | ---: | ---: | ---: | ---: |
| 1,000 × 81 named fields | **7,928/s** | 99.975% | 3.76 / 3.92 ms | 9,248/s · 81.71% |
| 100 × 2 page | **8,672/s** | 99.963% | 4.14 / 3.69 ms | 10,400/s · 98.60% |
| Live status | **1,392/s** | 99.052% | 33.93 / 35.50 ms | 1,672/s · 42.32% |

These are three separate workloads, with any one of them driving the system. Do not add them. The true transition can lie between these levels or shift between runs. Status had very little margin. At about 8,670 pages/s, four workers produced p95 of 604 and 341 ms. Eight brought it to about 4 ms. At 6,608 wide reads/s the four-worker p95 varied from 9.66 to 240 ms. Eight measured 2.53 ms on both passes. At 1,392 status checks/s, adding workers changed p95 only from 41 and 36 ms to 34 and 35 ms. Use those distinctions when picking a capacity test.

### What the machine itself costs

* On the same machine, separate plain Node HTTP processes returned fixed-size copies over loopback. For 139,480-byte bodies the solo and eight-process rates were 27,720 and 68,488/s, or **30.9%** of linear. For 1,351 bytes the rates were 82,886 and 168,191/s, or **25.4%**. The control has no MJAPI, database, auth, Redis or compression. It has a different absolute rate and cannot apportion time between drivers, scheduling, memory, TCP and server. It demonstrates that substantial sublinear scaling is possible here without MJ-specific shared work.
* On the same instrumented MJAPI worker, main-thread CPU per direct wide response rose from 0.260–0.305 ms to 0.762–0.773 ms as peers joined. Other threads rose from 0.024–0.027 to 0.032–0.034 ms. Pages rose from about 0.21 to 0.64 ms on the main thread. A larger SQL pool cannot address this CPU increase. Next, place a fixed driver on a separate host, give each application process equal dedicated CPU and memory, and keep payload, response checks, Redis and SQL constant. Measure the driver, hosts and network at the same time.
* Timing individual setup calls on a separate pass showed two configuration copies around 4 µs each on direct requests. Building the set of 134 protected base table names took 17–18 µs per request. These are candidates for a focused microbenchmark. Preserve mutation isolation, provider overrides, validation markers and all permission checks. The sampling profile alone is too coarse to project the end-to-end benefit.

### Why Explorer missed after the direct query

The 8 MiB allowance held the mapped result and one direct reply at an estimated 6,616,062 bytes. Explorer's single-batch reply asked for 1,774,242 more. The combined estimate was **8,390,304 bytes**, only **1,696 bytes over** the configured budget. This is an admission estimate, separate from process RSS. Switching to Explorer after warming the direct request declined all 1,675 attempted admissions in the diagnostic window. Server CPU was 3.50 ms per reply. With Explorer first on the same allowance it was 0.469–0.492 ms and the direct request instead cost 3.054 ms. Order alone determines the winner in this fixture. Throughput changed much less, about 312 to 365/s, with one busy validating client.

To reproduce, run `scale33/verify-more.cjs` in the evidence archive. Try a change of owner within the current budget before allocating any more memory. Compare sustained reversals, alternating shapes, short bursts and skewed demand. Require byte parity on every hit and fallback, independent encodings, no cross-query reuse and unchanged admission limits.

## Pivot views in Chrome · `fb7f883e0c`

These are method timings in a fresh offline browser, with three launches and 13 paired rounds per launch. We compared the prior source at `0afea78663` with the compiled methods. For aggregation, the intermediate option restricts sets to distinct counts. The final option also avoids reading a field for count. Totals, map entries, subtotals, blank handling, percentages and repeated metric labels must remain consistent.

| Work · 10,000 records or cells | Prior | Intermediate | Selected | Faster rounds |
| --- | ---: | ---: | ---: | ---: |
| 100 × 100 mixed measures and subtotals | 15.2 ms | 8.4 ms | **8.5 ms** | 39/39 |
| 20 × 10 with 50 rows per cell · mixed | 9.9 ms | 4.4 ms | **4.2 ms** | 39/39 |
| Sum only · 100 × 100 | 6.1 ms | 3.2 ms | **3.2 ms** | 39/39 |
| Row count only · 100 × 100 | 4.4 ms | 3.4 ms | **3.1 ms** | 36/39 |
| Distinct count only · 100 × 100 | 4.2 ms | 3.1 ms | **3.2 ms** | 39/39 |
| Active tab · 1,000 × 10 with two metrics | 18.8 ms | 5.4 ms | **1.0 ms** | 39/39 |
| Closed tab · same dimensions | 0.050 ms | 0.0175 ms | **0.0175 ms** | 39/39 |

Selection used to find the row once per metric, making 10,010,000 row comparisons in the active fixture. The template already knows the row and column. The intermediate check uses those once per cell. Omitting display-label lookups when comparing IDs saves the rest. Opening the tab still computes its label. Angular's rendered tests check both metrics, fallback when the requested tab is missing, and canonical IDs.

For a 61-field entity, the monthly predicate went from 10,000 field-type lookups to one per filter call. It took **7.4 → 0.60 ms** for dates and **7.05 → 0.40 ms** for timestamps. An earlier condition that admitted 10% of rows changed **1.95 → 0.40 ms**. Rejecting every row before the date changed **1.20 → 0.30 ms**, with no field-type lookups. All four improved in 39/39 pairs, with matching record IDs. The plain non-date case was small and inconsistent at 0.35 → 0.30 ms, 24/39. Date resolution remains lazy within each call, preserving short-circuit behavior and avoiding stale state when a provider or bucket changes.

The archive contains `pivot40/verify.cjs`, independent source pilots and all six compiled browser runs. These loops exclude Angular change detection, DOM layout and paint. They don't predict the complete time until a view is interactive on a phone.

## Two reply formats on one allowance · `9e26f6aedc`

I modeled changing the owner of one reply slot across 19 traces. Keeping the first entry misses every request after a permanent switch. Always replacing it hit just once in 1,024 alternating requests. Switching after two misses hit twice when requests arrived in pairs. A backoff improved these cases but still required thresholds, and volatile metadata can make a predicted winner ineligible. No ownership algorithm ships.

The source already has a private, ordered copy of the field names. We can compare each selected name with that copy in the same pass that excludes getters and sparse arrays. An omitted list remains absent. A selected matching list retains the position of its key in the signature. A different value, type, casing or order cannot reuse the prior reply. This removes two redundant lists from the budget without relaxing the two-byte string charge or increasing the allowance.

| Alternating request fixture | Previously admitted → now | Thread CPU per call · direct first | Batch first |
| --- | ---: | ---: | ---: |
| 100 × 2, prior allowance fits both | 2 → 2 | 0.735 → 0.747 µs | 0.687 → 0.682 µs |
| 1,000 × 81, both fit | 2 → 2 | 3.81 → 2.99 µs | 3.94 → 3.06 µs |
| 1,000 × 81, 1,696 bytes short | 1 → 2 | **318.7 → 2.89 µs** | **316.6 → 2.87 µs** |
| 1,000 × 81, 8,192 bytes short | 1 → 1 | 313.6 → 311.2 µs | 313.7 → 314.3 µs |
| 1,000 × 160, both fit | 2 → 2 | 6.91 → 5.20 µs | 7.01 → 5.01 µs |

These are compiled component checks. The synthetic wide fixture starts with a different absolute byte estimate than the server. Subtracting the same shortfall reproduces the budget decision. Storing both entries on 81 fields costs **5,483,272 → 5,477,504 bytes** by the memo's estimate. In the shortfall case the process actually admits more text, going from about 3.55 MB to 5.48 MB within the 5,481,576-byte allowance. Trading that spare memory for fewer serializations won 13/13 pairs in both orders. Small and still-constrained controls show no reliable gain. No prediction of end-to-end throughput follows from these numbers alone. See `columns42` in the kit.

## Formatting and map selection in Explorer · `88bac5c14b`

### Reuse the formatter at the same scope as the column

A currency cell can construct two formatters, one to validate its code and one to display it. A single shared slot is inexpensive when every cell uses the same currency. It churns as soon as a row includes alternating metrics. Instead use a weak entry for each live metric or custom grid format. Compare the active settings, including in-place edits, before reuse. No cell values enter the cache. Invalid pivot codes retain the USD fallback, display failures fall back to the localized number, and invalid custom grid formats retain their existing errors. We left dates unchanged to preserve live time zone behavior.

| Chrome operation | Previous | One slot | Per setting | Pairs faster |
| --- | ---: | ---: | ---: | ---: |
| EUR · 10,201 values | 124.1 ms | 1.8 ms | **1.9 ms** | 21/21 |
| Two currencies, compact and decimal · 10,200 | 100.8 ms | 101.3 ms | **2.1 ms** | 21/21 |
| Decimal · 1,600 | 9.8 ms | 0.3 ms | **0.3 ms** | 39/39 |
| Compact · 1,600 | 13.6 ms | 0.3 ms | **0.3 ms** | 39/39 |
| Custom grid · 1,200 | 9.4 ms | 9.4 ms | **0.3 ms** | 39/39 |
| Custom grid · 60 | 0.5 ms | 0.5 ms | **0.1 ms** | 39/39 |
| New grid format each time · 180 | 1.4 ms | 1.4 ms | **1.4 ms** | 16/39 |

For 60 calls, JS constructor counts fell from 120 to two for EUR and 60 to three on three alternating grid columns. Missing and invalid currency controls each measured 14.9 → 0.3 ms for 1,600 values. The unchanged integer branch measured 1.1 ms on both. The percentage control measured 0.4 → 0.5 ms, one timer tick slower. We claim no benefit there. Each timed round includes first use. Three new Chrome processes, alternating arm order, matched text on special values and edits, and output-length checks on the full loops. No Angular rendering or paint in these comparisons.

### Resolve coordinates once per synchronous map scan

On a synthetic 61-field entity with the two virtual coordinates last, reading the field list twice per row caused 20,000 lookups for 10,000 records. The renderer now resolves both names for one scan. It reads the field list twice, never for an empty input, and checks the current overrides and entity on the next call. This applies to health, rectangular selection, lasso and the unmapped drilldown.

| Scan | Matched rows | Before | After |
| --- | ---: | ---: | ---: |
| Geocoded status | 6,667 | 9.98 ms | 0.053 ms |
| Bounds | 2,320 | 9.95 ms | 0.100 ms |
| Polygon | 1,654 | 9.85 ms | 0.134 ms |
| Unmapped | 3,333 | 9.73 ms | 0.091 ms |
| Explicit fields · health | 10,000 | 0.275 ms | 0.088 ms |
| Native fields first · bounds | 6,042 | 0.425 ms | 0.138 ms |

All six improved on 39/39 pairs. For the virtual fields, 100 records took 0.10 → 0.0025 ms on the health check. Empty input was below the timer resolution. Outputs matched by count, health and ordered IDs when a list was returned. The timings include record conversion and spatial predicates but exclude tile access, marker creation, layout and paint. See `client43` for both studies.

## Kanban card creation · `fdeaf91a79`

**Resolve the board once, then map the cards.** On a default 500-card board, the renderer requested the denied field set 3,500 times. Resolving the same seven display choices once per nonempty build cut the total to seven. Creating date and number formatters only when first used during that same build removed most of the remaining work. A subsequent build starts from the current provider, user, metadata and configuration. There is no global user or format cache.

| Chrome card build | Before | Resolve fields once | Also reuse formats | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Default · 60 cards | 3.875 ms | 0.494 ms | 0.109 ms | 39/39 |
| Default · 500 cards | 31.6 ms | 3.7 ms | 0.317 ms | 39/39 |
| Two lanes · 500 cards | 13.3 ms | 8.35 ms | 0.467 ms | 39/39 |
| Explicit fields, EUR · 500 | 5.8 ms | 5.65 ms | 0.30 ms | 39/39 |
| Explicit fields, no formatting · 500 | 0.20 ms | 0.15 ms | 0.133 ms | 26/39 |

The 41-field synthetic fixture used the compiled renderer methods and real default resolution in offline Chrome, with simple record IDs and a denied field. Timings include clearing the record map, creating cards and repopulating the map. Grouping, component layout and paint are outside the interval. Each launch checked the resulting serialized cards. There was little time to save for a fully specified board without formats. For reproduction, use `kanban45` in the evidence kit. The entity viewer passed 725 tests, including all 20 renderer DOM tests.

## Two different grouping rules on maps · `4bb93672ed` and `83c5bbe8bf`

Pixel clustering follows a moving center and chooses the **last** created center in an exact distance tie. Heatmaps use a fixed seed, an inclusive latitude and longitude square and the **first** compatible group, even if another group is closer. Keep the rules separate. A common grid starts at 256 centers and checks neighboring cells. This adds temporary space proportional to group count. Small and dense inputs use the scan. A pilot with four thresholds put the pixel crossover between 160 and 320 separate points. The heatmap pilot showed a penalty for indexing small groups early.

| Dataset | Groups | Before | After | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Pixel · dense | 2 | 0.2 ms | 0.2 ms | 17/39 |
| Pixel · 171 groups | 171 | 1.9 ms | 1.8 ms | 17/39 |
| Pixel · regional | 1,972 | 23.5 ms | 2.6 ms | 39/39 |
| Pixel · all separate | 10,000 | 72.2 ms | 1.4 ms | 39/39 |
| Heatmap · dense | 1 | 0.075 ms | 0.063 ms | 33/39 |
| Heatmap · regional | 384 | 19 ms | 1.5 ms | 39/39 |
| Heatmap · worldwide | 4,191 | 166 ms | 2.5 ms | 39/39 |
| Heatmap · sparse | 9,963 | 239.2 ms | 2.2 ms | 39/39 |
| No projection · 5,000 points | 1,231 | 40.8 ms | 1.3 ms | 39/39 |

Each row uses 10,000 synthetic points unless marked. These are medians across three Chrome launches with 13 alternating pairs each. Density and radius drive the cost. There is no reliable pixel gain at 171 groups. Browser work excludes Leaflet marker construction, popups, tiles, interaction and paint. The two regional fixtures use different units. Do not add the timings.

Without a projection, the map must associate every occurrence of a record with each group containing that same object. A temporary reverse lookup replaces repeated membership scans. It uses linear scratch space. Required output can still grow quadratically when many groups share the same record references. Preserve input order, reference identity and the original summation order.

The `cluster46` and `heat48` comparisons checked 373 inputs with 211,468 points and 388 inputs with 159,608 point visits, respectively. The comparators check exact centers, group order, object identity and point order where returned. Both passed. The JavaScript package passed syntax checking and the consuming map component passed its build, type tests and 27 tests. Review thresholds with the pilot files in the kit.

## Repeated refreshes under the existing memory limit · `77258f00cb`

**Where it helps.** An unchanged screen can still request a full refresh. A checked request with no client baseline returned one `stale` result and the full rows. On a repeated columnar read MJAPI could already reuse the tuples, yet it kept rebuilding the outer JSON, allocating UTF-8 bytes and computing validators. The ordinary compression cache could still hit. It also missed when a caller asked for the same narrow subset again. Fixing these two cases reduced CPU and tail latency considerably. A changing filter, a first read and a fresh status check are different workloads.

| Repeated refresh, 1,000 rows | Workers | Responses/s before → after | API CPU ms/response | p95 ms |
| --- | ---: | ---: | ---: | ---: |
| 81 fields | 1 | 300 → **3,014** | 6.65 → 0.95 | 46.24 → 5.73 |
| 81 fields | 4 | 1,021 → **5,935** | 7.08 → 1.45 | 54.93 → 9.88 |
| 6 fields | 1 | 840 → **3,749** | 1.21 → 0.60 | 15.85 → 4.15 |
| 6 fields | 4 | 2,843 → **7,427** | 1.51 → 0.94 | 18.79 → 7.59 |
| 36 fields | 1 | 347 → **3,607** | 2.97 → 0.67 | 40.50 → 4.21 |
| 36 fields | 4 | 1,195 → **6,955** | 3.43 → 1.07 | 46.75 → 7.99 |

Each number is a median across four five-second windows per arm, eight active callers per worker. The wide study switched the hint for raw checks only. The subset study left that improvement enabled on both sides and switched only the repeated-projection hint. Compare within rows. Shared local SQL Server, Redis and drivers ran on the same host as MJAPI. Other builds and pilots sometimes ran during the studies. No inference about WAN, simultaneous human users or separate machines follows from these short runs.

### Why the four-worker gain is still under 2×

The faster single worker raises the target. Wide reads improved 10.0× on one worker and 5.8× on four. Four times the new single-worker result is 12,056/s. We reached **49.2%** of that. The six- and 36-field workloads reached 49.5% and 48.2%. Capacity and scaling efficiency both matter.

| New path | Main-thread ms/response, 1 → 4 | Aggregate server cores, 1 → 4 | Driver cores, 1 → 4 | Four-worker throughput / one |
| --- | ---: | ---: | ---: | ---: |
| 81 fields | 0.329 → 0.657 | 2.89 → 8.60 | 0.25 → 0.90 | 1.97× |
| 6 fields | 0.263 → 0.525 | 2.26 → 7.01 | 0.18 → 0.80 | 1.98× |
| 36 fields | 0.274 → 0.558 | 2.40 → 7.41 | 0.23 → 0.90 | 1.93× |

The main thread spends about twice the CPU per completed reply with peers. On each primary workload the median ratio of busiest to least busy worker by completions was under 1.06. Every sampled primary send on the new path used the cached compressed buffer. In all 2,251 pool samples for the two studies the pending count was zero. Periodic samples can miss brief waits. Wide reads still recorded 95 major collections over four solo windows and 196 across the corresponding four-worker windows. Collection counts alone cannot explain the difference.

Mixed requests expose another issue. In four windows alternating direct and checked reads on four workers, one worker reused both envelopes every time. The other three each reused about half. On direct-first peers the admission estimate reached 6,613,048 B with just one envelope. The first worker fit both at 7,017,880 B. Redis conversions and two different column orders are the next things to isolate. Keep allocation and CPU measurements separate from increasing the allowance.

### How to inspect the change

1. In `columnarMemo.ts` follow the weak hint from a validated raw or mapped hit into `viewResponseSignature.ts`. The final resolver output must match the allowed signature, row text and current headers. Unexpected shapes, errors, custom accessors, aggregates and differential payloads use the ordinary path.
2. In `providerBase.ts` follow the exact repeat of a frozen field subset into `FrozenViewProjection.NoteRepeatedProjection`. This is evidence of demand only. Keep descriptor checks and date validation in the encoder. Do not trust an arbitrary frozen array.
3. In `columnarMemo.ts` inspect the projected state. It may borrow spare bytes only. With two competing 36-field subsets at 1 MiB, each primer order reached about 50% tuple reuse, zero full response hits and zero rotations. One set of tuples stayed resident. The wide 2 MiB control was flat at 312 → 308/s. The already optimized wide control in the subset study slowed from 3,159 to 3,057/s in two windows per arm.
4. Run `node refresh54/verify.cjs` in the extracted archive. It rechecks the saved counts, digests, per-worker totals and controls. All 561,722 wide-study and 1,009,267 subset-study replies matched.

### Earlier admission claim checked over HTTP

The previous name-list saving of 6,028 B matters only near the budget boundary. With a cleared memo both versions fit. Mixed throughput fell 834 → 805/s and 819 → 746/s across the two primer orders. With 3,095,808 B charged synthetically to reproduce the observed **1,696 B** shortfall, the new two-format total came to **8,384,276 B**. Explorer after a direct request fell from 3.27 to 0.53 ms of server CPU and rose from 307 to 360/s. Its driver decoded and validated every reply. Direct after Explorer fell from 2.99 to 0.31 ms and rose from 336 to 3,805/s. A larger 8,192 B deficit still missed. The two studies covered 317,595 and 165,465 responses, all matched. A synthetic budget reservation tests admission, not actual retained heap.

## Metadata from MJAPI to the client · `be313f2f0f`

**The full provider call fell from 376.8 to 279.6 ms.** The Node GraphQL client made four calls per arm for each of three shapes, including response transfer and decoding. For 8,864 field definitions alone the median fell from 241.1 to 139.2 ms. For 574 entity and application rows it fell from 26.6 to 20.4 ms. The 17,727-row full catalog took 96.2 → 69.9 ms of client thread CPU. All 24 complete results matched by digest within each shape. Six further reads against the earlier server matched with schema fallback. These are local provider calls, excluding UI construction, persistent storage and paint.

| Separate HTTP study | Raw response bytes | Compressed bytes | Warm transfer ms | Client parse and reconstruction ms |
| --- | ---: | ---: | ---: | ---: |
| Field catalog · Brotli | 22,937,163 → 8,118,252 | 967,488 → 833,887 | 141.6 → 57.7 | 42.5 → 35.5 |
| Field catalog · gzip | 22,937,163 → 8,118,252 | 1,331,673 → 1,061,544 | 178.9 → 57.4 | 41.3 → 35.2 |
| Full catalog · Brotli | 34,993,827 → 16,620,467 | 1,825,753 → 1,634,521 | 218.1 → 137.5 | 62.4 → 56.8 |
| Entities and applications · Brotli | 1,536,220 → 555,698 | 100,655 → 99,669 | 8.9 → 7.2 | 2.7 → 2.1 |

For 120 responses the transfer clock stopped at the HTTP response end. Parse timing started after decompression and included the GraphQL wrapper, the dataset JSON and rebuilding ordinary records. The runner delivered the parsed wrapper to the compact provider decoder. A separate 24-call run above exercised the actual client transport. Do not add medians across these experiments. Each HTTP block began with a cleared compression cache. Warm values use calls three through five, four blocks per arm for each field codec and two per arm for the other shapes. The first call in a block can already have a warm dataset or shape proof. This is not a cold process launch.

1. Check `DatasetResolver.ts` first. The argument is optional. Field protection runs before the compact path. A dense item needs a standard successful envelope, a trusted frozen result, ordered own values on every row, supported scalars and no custom JSON behavior. Other items keep the old representation, including inside a mixed response.
2. In the server's `datasetColumnar.ts` the weak set remembers only that a frozen array qualified. Current values, including mutable Date timestamps, are read on each serialization. A stricter prototype rejected dates with SQL driver precision metadata and lost the entire gain. The final guard allows precision metadata and declines overridden Date behavior.
3. In `graphQLDataProvider.ts` trace the two catalog reads and the exact older-schema fallback. Snapshot filters and codes, recheck scope on retries and late responses, and propagate a canceled delta out of the cache wrapper. In the client decoder verify distinct ordinary row objects, valid widths, unique names and literal sentinel values.
4. Keep the earlier compression-capture prototype out of this change. It reduced warm field transfer from 145 to 119 ms with Brotli and 183 to 120 ms with gzip, while retaining extra bytes and leaving the original representation intact. The smaller payload won on both codecs. The smaller field response fits the existing 8 MiB precompression input limit. The full catalog still exceeds it, so its improvement came without compressed replay. No new compression setting is required.

A follow-up in `45c2fb3a57` pins item codes and filter values before the cache wrapper reads storage. A controlled edit while the read was pending previously changed the requested filter from A to B. The new test edits it again during the server call, then verifies the original result is present under A only. All 4,791 Core tests passed.

## Saving a metadata snapshot in Chrome · 5ca139807d

For ordinary field definitions, spread the own properties into a fresh object and visit nested values on that copy. Preserve special objects, conversion through `toJSON` and the recursive isolation of nested values. Continue to use the legacy path for string-only stores. The ordinary copy with `Object.entries` beat the prior walk and the two alternative loops in the parsed Node screening run (18.8 vs 31.0, 24.1 and 24.6 ms). The decision rests on the full browser write.

| Synthetic catalog | Prepare, ms | Full save, ms | Faster saves | Fresh reload, ms |
| --- | ---: | ---: | ---: | ---: |
| 8,864 parsed fields | 26.3 → 18.1 | 46.6 → 37.7 | 21/21 | 19.7 → 19.6 |
| Same with every fifth entity loaded | 23.2 → 14.0 | 43.8 → 33.9 | 21/21 | 19.8 → 20.9 |
| All eagerly loaded | 40.7 → 29.7 | 62.8 → 52.2 | 21/21 | 21.3 → 21.5 |
| 160 parsed fields | 0.5 → 0.4 | 1.3 → 1.2 | 15/21 | 0.6 → 0.7 |

Three offline Chrome launches with real IndexedDB, two priming pairs and seven alternating measured pairs per launch. The large parsed fixture had 81 properties per field and 19,152,711 JSON characters. The full save includes preparation. Compare the snapshot contents and hydrated field IDs on fresh providers. No consistent reload gain. These timings exclude download and Explorer rendering. See `storage55` in the evidence archive.

## Scheduling pending reads · 60b3f643bc

A bounded batch rescanned pending reads after each new slot opened. Most of those keys could never join the active work. Group pending indices by the initial full key, intersect with the active keys, restore slot order and verify eligibility and the current key again before joining. Keep the original scheduler for unsupported providers and transaction states. Revalidate pending work after an await, observe joined failures promptly and propagate the original batch failure. Release all index state when the batch completes.

| Views / distinct | Thread CPU per batch, µs | Faster pairs | Row-filter evaluations |
| --- | ---: | ---: | ---: |
| 52 / 52 | 1,683 → 456 | 33/33 | 1,378 → 103 |
| 52 / 9 | 325 → 215 | 33/33 | 296 → 141 |
| 52 / 1 | 105 → 106 | 9/33 | 103 → 103 |
| 128 / 128 | 7,530 → 963 | 33/33 | 8,256 → 255 |

A prefix check still left most of the scan. A flat candidate list tied the grouped approach at 52 views in the pilot, then cost more at 128. The recorded comparison uses three processes with eleven paired blocks each. It exercises the built provider through SQL generation with simulated execution. Each arm executed exactly one SQL call and one permission check per distinct query in these static fixtures. No more than eight at once. The all-identical control has no gain. A caller changing keys while the batch is running can lose a reuse opportunity and cause an extra read. It must never join a now-incompatible result. These are CPU savings before database execution. They do not predict elapsed SQL time.

The `batch57` harness checks both versions for bounded concurrency, duplicates, errors and transaction behavior. The package finished with 2,545 passed, zero failed and one skipped. See the archive README for replay commands.

## Avoiding unused cache keys · 069be8dcd8

Calculate the existing explicit-write and automatic-write decisions before doing any storage work. Reuse a previously computed fingerprint when available. Compute a missing one only for a writer or a change listener. Resolve storage metadata only for writes. The early exit only advances this loop. Projection, transformation, record handling and hooks run as before.

The new mixed test initially counted five fingerprints instead of two. With the fix it observes one write and a working subscription on a bypassed slot, including dispatch and unsubscribe. All 4,793 Core tests passed. Eight additional comparisons check combinations including missing population maps, failures, partial hits, automatic writes and an uninitialized cache.

| Public RunViews · 16 slots | Median time in µs | Faster pairs |
| --- | ---: | ---: |
| Bypass all | 31.07 → 15.79 | 26/27 |
| Mixed disabled, bypass and count only | 22.59 → 15.27 | 25/27 |
| Provider in client mode | 32.52 → 22.05 | 26/27 |
| Restricted synthetic metadata | 44.65 → 17.02 | 27/27 |
| One write in four | 31.11 → 24.08 | 24/27 |
| Write every slot | 62.29 → 61.92 | 16/27 |

Three processes with nine alternating pairs each, all in Node. `writes61` records separate measurements of the post-processing step. The table includes that step, so the savings overlap. Simulated results and storage isolate the provider overhead. A fully warm return bypasses this loop.

## Scatter plot drawing · 697cb83670

Each point previously searched the entire array for a Z coordinate in multiple bindings. On a flat plot every search reached the end. Read the dimension once at template scope, pass it to existing public drawing helpers and calculate depth once per point for sorting. A new Angular check sees in-place changes. A hover pass also shares its dimension. Stable ties, point identity, styles and original order outside 3D drawing are preserved. Other work such as group color lookup still depends on the number of clusters.

| Angular update in offline Chrome | Prior, ms | Full projection, ms | Shipped, ms | Shipped wins vs prior |
| --- | ---: | ---: | ---: | ---: |
| 64 flat | 0.107 | 0.020 | 0.020 | 39/39 |
| 1,024 flat | 13.35 | 0.20 | 0.20 | 39/39 |
| 2,500 flat | 79.0 | 0.50 | 0.50 | 39/39 |
| 1,024 with only the final Z present | 32.70 | 0.30 | 0.30 | 39/39 |
| 1,024 mixed | 0.70 | 0.30 | 0.35 | 39/39 |
| 1,024 stationary 3D | 0.85 | 0.30 | 0.45 | 39/39 |
| 1,024 rotating | 2.80 | 2.00 | 2.25 | 36/39 |
| 64 rotating | 0.120 | 0.087 | 0.100 | 29/39 |

Full projection stored additional temporary arrays and bypassed custom point styling, so it is retained only in the experiment. Both candidates matched the standard SVG fixtures. The selected version adds temporary sorting data proportional to the number of points in 3D. A flat render retains its original array. The regression tests also exercise callback use with Array.map, a custom radius override, equal depths, a switch between 2D and 3D and a camera change. All 163 package tests passed. Three browser launches with 13 measurements each include change detection and SVG updates, excluding layout and paint. See `scatter60` for the harness and controls.

### Verification checkpoint

The repository run at `be313f2f0f` completed all 732 tasks (443 executed, 289 cached). The 360 test summaries reported 103,248 passed, zero failed and 880 skipped. The clean database deterministic repeat at that revision ended with 206 passed, three failed and one skipped. IT233 passed within its original limit. IT88 passed on a separate clone before IT218. IT192 timed out waiting for asynchronous communication events. IT229 failed the database grant check. The live repeat, comparison against the CI setup, final-source tests and reviewer clearance remain open.

## Graph edge lookup · 1ad7db4fc3

For each SVG edge the previous template independently found the source and target coordinates, including the label midpoint when present. Looking them up once per edge helped. On a dense graph the same node still appeared in many edges. The chosen implementation indexes nodes on demand within the current Angular check and preserves the first match for duplicate IDs. A single edge uses the direct path. Custom coordinate callbacks keep their original invocation order. A new check sees edits to IDs, positions and filters without requiring a new array.

| Chrome, ms per Angular update | Original | Coordinate reuse only | Per-check index | Faster pairs vs original |
| --- | ---: | ---: | ---: | ---: |
| 512 nodes, 1,024 edges | 24.00 | 12.40 | 0.50 | 39/39 |
| Same graph with movement | 26.40 | 14.30 | 2.10 | 39/39 |
| Filtered to 456 edges | 10.70 | 6.70 | 0.50 | 39/39 |
| 128 nodes, 256 edges | 1.625 | 0.950 | 0.150 | 39/39 |
| 512 nodes, four early edges | 0.125 | 0.125 | 0.138 | 12/39 |
| 512 nodes, one dangling edge | 0.138 | 0.125 | 0.125 | 33/39 |
| Eight nodes, five edges | 0.007 | 0.005 | 0.005 | 28/39 |

Three Chrome launches, 13 interleaved comparisons per shape, production Angular compilation. Checks compare SVG output after in-place edits. The four-edge case regressed by about 13 µs. The dense graphs benefit most. This times the Angular check and SVG updates. Grid setup, physics, browser layout and paint are outside the timer. Six component tests passed. See `graph64` in the evidence archive.

## A cache check followed by a direct view · 73d11fffc6

A Redis peer receives ISO strings where a SQL-backed source can have native dates. A cache check can encode those raw strings before a direct request needs typed values. A failed test for native values used to disable conversion reuse for the remaining life of the entry. The direct request repeatedly parsed dates, copied rows and rebuilt the mapped tuples.

1. Record a failed native check separately. The first actual conversion primes the repeat check.
2. On the second conversion, require dense, frozen scalar input, unchanged field rules, exact ISO round trips and space in the same per-process allowance. Keep private mutable reads on the original path.
3. Protect the resident encoding when the converted copy itself cannot fit in the remaining space. Recheck converted date timestamps on hits. Mutation or changes of field shape prevent stale reuse.

| Allowance, cache check first | Prior | Conversion without guard | Chosen | Wins vs prior |
| --- | ---: | ---: | ---: | ---: |
| 2 MiB | 3.381 | 3.449 | 3.326 | 6/15 |
| 4 MiB | 2.965 | 5.987 | 2.998 | 5/15 |
| 6 MiB | 3.003 | 0.709 | 2.993 | 6/15 |
| 7 MiB | 2.998 | 0.711 | 0.713 | 15/15 |
| 8 MiB | 3.117 | 0.357 | 0.361 | 15/15 |
| 11 MiB | 3.049 | 0.034 | 0.034 | 15/15 |

Values are median main-thread CPU ms per call for alternating formats. The 8 MiB case used 88% less CPU, with the charged estimate rising from 3,249,312 to 7,891,924 bytes. With direct reads first, CPU was 0.418 → 0.410 ms, eight of 15 wins. At 4 MiB, allowing admission without the guard repeatedly displaced useful entries and doubled CPU. At 6 MiB, protecting the existing reply also gave up a possible improvement. Both formats fit with their replies at 11 MiB. The byte figures come from cache accounting. Process RSS includes other allocations.

The `normalize65` fixture uses 1,000 × 81 synthetic frozen rows with two dates, three processes and five comparisons per process. Each arm warms for 12 calls then times eight. Every string is checked against ordinary serialization. No SQL, Redis, HTTP or compression cost is in this test. The new regressions failed on the old paths. Core passed 4,795 tests. MJServer passed 4,864 and skipped 67.

### Explorer cleanup when switching entities or saved views

A renderer should keep its scroll position and state while hidden. When the user leaves that context the old renderer and records should be collectible immediately, even if Explorer stays open. `ViewWorkspace.OnViewSelected` reuses the outer viewer. Its subscriptions used to live as long as the viewer did, keeping discarded renderers connected.

The change in `0061d3c4d6` groups output subscriptions by Angular component and removes them on destruction. `ed00285546` also removes the matching cache slot and resets the active pointer if Angular destroys the host independently. A replacement in the same slot remains intact.

| Measure after 12 contexts, with the viewer still open | Previous | Current |
| --- | ---: | ---: |
| Discarded renderer objects reachable after collection | 24 | 0 |
| Synthetic record arrays still reachable | 24 | 0 |
| Notifications delivered after the context closed | 96 | 0 |

All three runs per version agreed. The `client70` replay uses compiled viewer methods, Angular component lifetimes, empty templates and synthetic data. It measures reachability, not tab memory. Returning from B to a cached A still delivers a single event. Two DOM tests cover all eight output names, removal of just the active renderer, a fresh mount and parent destruction. The Angular build, type check and 729 viewer tests passed.

### Mixed reads with Redis and two response formats

The earlier date-conversion finding also holds over HTTP. Each active worker served four direct and four checked lanes on the same frozen rows. Each of 48 windows ran for five measured seconds. All **385,075** responses matched. The table shows four-worker medians. The independently warmed order matters.

| Per-worker allowance | First read | Before /s | After `73d11fffc6` /s | Interpretation |
| --- | --- | ---: | ---: | --- |
| 4 MiB | Checked | 755 | 750 | Preserve the existing entry |
| 6 MiB | Checked | 771 | 737 | Forgoes a conversion when a second form cannot fit |
| 8 MiB | Checked | 734 | 1,839 | All four comparisons improved. Checked p95 fell from 82 to 31 ms and CPU from 6.11 to 3.52 ms per response |
| 8 MiB | Direct | 1,883 | 1,857 | Little change. A noisy first window remains included |
| 11 MiB | Checked | 769 | 5,879 | Both representations fit, two windows per version |
| 11 MiB | Direct | 5,803 | 5,884 | Both versions already fit |

The two formats and supporting entries used **10,057,880 bytes** of estimated space, 1,669,272 bytes above 8 MiB. The 11 MiB run is a diagnostic control. Increasing a process-wide default across replicas needs broader workload evidence. The one-worker windows were on a Redis peer after the multi-worker windows and do not constitute an independent single-server capacity test. See `replicas69/orders65.jsonl`.

### Saved views and the Explorer notification panel

Both changes in `2209a99c23` use existing provider or component state. No new cache survives an Angular check.

| Work | Previous CPU | Current CPU | Repetitions |
| --- | ---: | ---: | ---: |
| Hydrate 10 saved views | 0.490 ms | 0.039 ms | 27/27 faster |
| Hydrate 100 saved views | 5.091 ms | 0.166 ms | 27/27 faster |
| Hydrate 500 saved views | 18.304 ms | 0.433 ms | 27/27 faster |
| 500 views always targeting the first matching entity | 0.251 ms | 0.203 ms | 21/27 faster |
| Update a panel with 40 mixed notifications | 0.535 ms | 0.147 ms | 7/7 faster |
| 250 mixed notifications | 4.020 ms | 0.700 ms | 7/7 faster |
| 250 already ordered | 1.390 ms | 0.525 ms | 7/7 faster |
| Empty inbox | 0.009 ms | 0.009 ms | Essentially unchanged |

**Saved views.** Four code paths in `MJUserViewEntityExtended` scanned the entity list. Use `EntityByID` on the provider bound to that instance. Providers without that method still get a case-insensitive scan. Errors for missing entities and behavior when loading or assigning the target are unchanged. The probe exercises the built hydration path in Node with mixed-case IDs distributed across 884 entities. It includes a yield for queued work and checks every resolved entity. It excludes network, rendering and engine startup.

**Notifications.** The original template read the user's ordered list 15 times per warm update. Sharing just four counts reduced that to five reads and took 1.723 ms in a separate 250-row comparison. Binding a single summary to `@let` brings it to one read. The summary includes total, unread, read, visible count and day groups. Each check queries the permission-scoped list again. The existing filter and grouping invalidation rules still apply. The `client73` probe uses Angular JIT, generated notifications, the user info engine, DOM equality and jsdom. It isolates services, navigation and rich text. Empty, filtered, toggled, replaced and changed-user cases matched. The developer-mode run also checked for changes after rendering. These are CPU costs per update and exclude layout and paint.

Core Entities passed 2,363 tests. Explorer Core passed 1,193, the Angular compiler and type checks in the separate validation checkout. The new DOM assertion counted 15 reads before the change and one afterwards.

### Retained selections and legacy JSON

One hot frozen array can outlive thousands of requests. A weak map keyed by that array (or one of its rows) does not limit how many different field selections it owns. The earlier counter missed those copies. The new implementation keeps a small entry per admitted key and a weak reference on first use. A repeat can retain a compact, immutable copy if it fits. Reuse of unchanged rows across adjacent copy-on-write updates uses a weak index. The budget covers selection entries, retained copies, checked tuples and legacy JSON. Collected entries return their estimates. A complete rotation drops that generation's cleanup registrations so a still-live source cannot accumulate old registrations. These are estimates for deliberate retention, not a hard ceiling on V8 heap, in-flight objects, L1 source rows or compressed responses.

| 1,000-row fixture | Before, incremental heap | Candidate | Behavior |
| --- | ---: | ---: | --- |
| 96 one-off selections | 13.090 MiB | 0.030 MiB | 38.124 → 52.228 ms total for the sweep |
| Four recurring selections after the sweep | 13.610 MiB | 0.555 MiB | 96/96 warm hits on each version. Twelve primer encodes versus eight |
| 86 of 87 numeric fields, 8 MiB allowance | 6.682 MiB | 1.216 MiB | 8/8 warm hits on each version |
| Same wide case at 3 MiB | 6.682 MiB | 0.730 MiB | 8/8 hits → 0/8 after forced collections. Eight reads took 0.137 → 29.263 ms |
| Same wide case at 1 MiB | 6.682 MiB | Near zero | 8/8 hits → 0/8. Eight reads took 0.139 → 65.442 ms |

The earlier baseline kept 6.68 MiB for one field list while charging only 0.97 MiB. A strong first-copy policy recovered hits at low limits but continued that undercount. With a strict budget, smaller deployments serving wide views can trade CPU for memory. Test their width and field variety before lowering the default. Private mutable callers still receive independent results. An escaped field separator distinguishes a single field named `A,B` from requests for `A` and `B`. Twenty object-layout fixtures checked the estimate. It covered the measured median for each of the 15 admitted shapes. Separate checks confirmed 79,920/79,920 possible adjacent row reuses. No discarded result survived forced collection in the 80,000-row denied-copy case. Across 48 replaced sources at each of three limits, every recurring narrow case hit.

**Legacy responses.** Storing a serialized string per retained row could defeat that accounting. The server now charges validated raw JSON separately from mapped rows. It always rebuilds wrappers and primary keys using the current caller's metadata. Binary fields rerun conversion. A changed date invalidates the stored string. A configured zero budget skips reuse. Standalone resolvers without configuration preserve the existing per-row API.

| Five runs per case | Previous | No legacy cache | Charged strings |
| --- | ---: | ---: | ---: |
| 12 selections sharing a 128 KiB text value, 1 MiB limit | 1,573,216 B | 0 B | 393,303 B |
| Same case, CPU per read | 2.13 µs | 62.06 µs | 39.81 µs |
| 1,000 rows with 64 characters, CPU per read | 34.07 µs | 130.97 µs | 34.99 µs |
| 1,000 rows with 768 characters, CPU per read | 57.31 µs | 350.19 µs | 39.56 µs |

The 1 MiB case retained three strings and no caller wrappers. The old cache held twelve wrappers. The test isolates the real serializer methods with synthetic records. The original and alternative models are in `subsets67`. The built projection study, shape estimates, legacy replay and controls are in `checked67`. Baseline and built projection runs were separate, so the heap and identity comparisons carry more weight than small timing differences.

### A second large response under the same allowance

The checked and direct responses in the mixed workload have different observable data and cannot share an envelope. A second candidate can fit by storing its tuple and serialized result as private UTF-8 allocations. Only try this if another reply already occupies space. Budget the exact allocations and overhead, check lossless round trips before changing either value, and skip it if UTF-8 expands or storage still would not fit. Keep the original hot entry. The decoded value has a weak reference, so repeated uses can share it until collection. This can temporarily increase working memory. Final text, ordered fields and timestamps still have to match. An unrelated request can reject by shape and length without decoding either value.

| Primer and share of eight sockets per worker | Prior replies/s | Decode every time | With weak reuse |
| --- | ---: | ---: | ---: |
| Four workers, checked 4/8 | 1,880 | 3,179 | 5,755 |
| Four workers, direct 4/8 | 1,925 | 3,099 | 5,418 |
| Four workers, checked 7/8 | 4,270 | 4,637 | 5,574 |
| Four workers, direct 7/8 | 4,047 | 4,837 | 5,297 |
| Four workers, checked 1/8 | 1,070 | 2,124 | 5,487 |
| Four workers, direct 1/8 | 1,090 | 2,091 | 5,895 |
| One Redis peer, checked 4/8 | 574 | 1,124 | 2,725 |
| One Redis peer, direct 4/8 | 559 | 1,145 | 2,885 |

The `replicas69/compact66.jsonl` prototype ran 72 five-second windows and verified 1,022,016 HTTP replies across all modes. Each balanced four-worker median has four windows per mode, other cells two. The checked-first balanced case used 3.394 → 1.446 ms process CPU per reply. The slower of the two p95s fell from 30.7 to 11.6 ms. The 6 MiB control did not fit, with checked-first throughput 770 → 773 and direct-first 713 → 708. This screening run used an in-process prototype on top of the earlier server. A built synthetic replay in `checked67/dual.mjs` confirmed full equality and reuse on all 100 measured requests per sample in both orders, including a 99/1 split. Treat the HTTP numbers as mechanism tests until the integrated replay. Do not multiply these gains by those of the earlier mixed test.

### Native sends for repeated, compressed GraphQL responses

The most revealing number here is CPU **outside the main API thread**. With four workers, switching from a new buffer per reply to one reusable immutable representation reduced that portion from 0.826 to 0.074 ms per reply. The main thread still needed 0.575 ms, versus 0.267 on a solo peer. Reducing allocation cost improved capacity, but the scaling problem is still open.

The first screen of per-send conversion (`replicas69/transport63.jsonl`, 48 windows and 1,247,547 verified replies) cut process CPU substantially. It also raised median heap for the 81-column single-worker case from about 783 to 1,632 MiB. The large-object space rose from about 101 to 777 MiB. That approach was rejected. Some fixture preparation shared the machine, so a second screen compared three choices directly.

| Real HTTP screening, 1,000 × 81, Brotli | Copy a Buffer | Convert each time | Reuse immutable bytes |
| --- | ---: | ---: | ---: |
| One peer, replies/s | 2,871 | 3,351 | 4,052 |
| One peer, process CPU ms/reply | 0.972 | 0.361 | 0.291 |
| One peer, p95 ms | 5.92 | 4.49 | 3.57 |
| One peer, mean RSS MiB, median across windows | 2,562 | 3,165 | 2,574 |
| Four peers, replies/s | 5,359 | 6,336 | 6,566 |
| Four peers, process CPU ms/reply | 1.522 | 0.744 | 0.655 |
| Four peers, p95 ms | 11.61 | 8.73 | 8.57 |
| Four peers, mean RSS MiB per peer, median across windows | 2,151 | 2,684 | 2,250 |
| Four peers, median large-object space MiB | 96 | 648 | 97 |
| Four peers / (4 × solo) | 46.7% | 47.3% | 40.5% |

The second study (`replicas69/steady69.jsonl`) verified 1,386,161 responses in 36 eight-second windows. One and four workers each have four windows per strategy for the 81-column case. Reuse improved CPU in all eight comparisons and throughput in seven. Four-worker throughput rose about 23% and single-worker throughput rose 41%, so the efficiency percentage fell. RSS rose in six comparisons. Heap remained higher than the original buffer control. Six-column Brotli and wide gzip controls have only two observations per version. The workers shared the machine with the load drivers, prior arms and variable other work. No window was discarded for being slow.

**Decision.** Keep the route and size scope narrow. The prototype used a separate weakly keyed representation. The production candidate replaces an eligible private codec result in the existing LRU. It requires spare space for a conservative two-byte-per-unit charge. The initial codec output and any exposed buffers remain separately owned. The native writer uses one code unit per compressed octet and sends it with binary encoding. No client protocol or codec changes. Cache insertions from ordinary GETs, writes supplied through the public API, wrapped writers, custom validators and conditional requests keep their established paths. Exposing a private entry via public `Get` permanently restores a stable Buffer for that entry. The observed 68–161 kB outputs motivate a 64–256 KiB trial band. Larger transfers still require separate work.

**Checks.** Broader admission caused a repeat allocation on ordinary GETs. A regression test now checks allocation identity with a real gzip member in the same size band. The native case checks both codecs against a real Apollo response, including compressed bytes, decoded body, ETag, Vary, content length and per-request headers. A custom freshness decision returning 304 still yields an empty body. A downstream observer still sees its response and cannot mutate subsequent cache hits.

**Control that failed.** A short arithmetic loop seemed to show the machine slowing by 3×. A separate process with no MJ workload reproduced the shift from 224 to 679 µs around the compilation of the sampler. In a diagnostic run without that compiler tier, the same groups measured 232 and 225 µs. This disqualifies the loop as evidence of a hardware slowdown. No Node runtime flag changed. A separate fixed-input native hash and a driver that validates chunks without concatenating them are the next controls.

### Reuse after the cached rows change

An independent follow-up found that returning the checked copy and tuple charges was insufficient. After the old GraphQL result was collected, its reply still counted against the worker allowance. This was a loss of cache capacity. The heap objects had already been collected.

The `checked67/churn-replies.mjs` probe replaces the protected source seven times. Each generation makes five requests. It verifies every tuple and complete GraphQL string and then checks collection of the source and reuse hint. At 8 MiB the old meter still counted **6,338,304 bytes** after four generations. At 1 MiB it counted 796,720 bytes. Neither limit admitted any of the next three replies. After `91a0d03763` both counters returned to zero after collection, and all seven generations produced three reusable responses in five requests at both limits. The first two calls prime each new selection.

Cleanup follows the lifetime of the private serialized reply. A callback returns both its total cost and the amount available for reclamation. Discarding the reply map retires that generation's registrations even when tuple storage survives. The tests also deliver callbacks out of order and verify that a later generation keeps its full charge. No timely callback is required for correctness.

### How much of throughput is the load generator?

On the same pre-optimization Buffer path, we changed only the driver’s method of comparing the complete compressed response to the verified seed. Twelve six-second windows, three per cell, verified 241,966 responses with no errors. A long period of host contention separated windows 39 and 40. The median effect is large enough to warrant controlling the driver, while the sign and magnitude are uncertain. On the last four-worker pair the direction reversed.

| Buffer path | Join chunks first | Compare chunks in place |
| --- | ---: | ---: |
| 1 worker, replies/s | 1,768 | 2,236 |
| 4 workers, replies/s | 3,820 | 5,029 |
| 1 worker, driver µs/reply | 133 | 123 |
| 4 workers, driver µs/reply | 148 | 148 |

At four workers the driver used about the same CPU time per response in both cases. The driver sends its next request after validation. We cannot assign the whole throughput gap to the extra copy. Keep chunk-by-chunk verification in both arms, keep full decode for the initial body and move the driver to a separate host before extrapolating capacity. The archive includes `replicas69/drivers69.jsonl`. See also the matched primary study above.

### Native POSTs with no reusable GraphQL identity · 2f96e22879

A non-view GraphQL query can return identical data but never issue a columnar identity. It still goes through authorization, body serialization, the digest and the compression cache. After private cache admission was introduced, this path allocated a new compressed buffer on each hit. A public buffer may escape or be modified. Handing out the cache's private buffer would allow instrumentation below the writer to change future sends.

**Implementation.** Distinguish Express delivery from the captured end writer. Permit a binary string for a native GraphQL writer and retain the ordinary Buffer on public and wrapped routes. Use the existing size range, two-byte charge per code unit and spare-space check. Set content length to the byte count and write with binary encoding. The digest and request-specific ETag are still checked on this path.

| Twelve follow-up requests per codec | Before, full-size copies | After | What changed |
| --- | ---: | ---: | --- |
| No columnar identity | 12 | 0 | Private charge doubles on promotion |
| Alternating identity present and absent | 6 | 0 | Reuse the existing immutable member |
| Identity always present | 0 | 0 | Existing fast path |
| Public cache read before the hits | 0 | 0 | Stable Buffer identity |
| Cache filled to 32 MiB | 12 | 12 | No eviction to make room |

The Brotli member was 99,762 bytes and gzip was 99,938 bytes. `native76/repeat.mjs` checks both on real loopback HTTP against a fixed synthetic JSON body. Every repeated member, decoded body, length and ETag matched. This counts whole-buffer copies through `Buffer.from`. Native socket writes, other allocations, real query frequency and total application CPU are outside that count. Two new tests exercise Apollo with the view memo disabled.

### Direct views and one-item batches sharing the same rows · 7527d0beb7

Earlier work helped two different row encodings. A single mapped tuple can also serve two **different** complete GraphQL envelopes. The second used to be declined when the first was already present and there was insufficient room for another full UTF-16 string.

We tried three alternatives. Packing both the shared rows and incoming reply recovered the most capacity. Trying the new reply alone and then packing both recovered the same capacity. Both strategies made an otherwise hot first reply more expensive after collection. The shipped version **packs only the incoming reply when the tuple is shared**. It avoids that penalty and leaves the existing tuple, identity and cleanup charge untouched. If the row storage is independent, both can still be packed as before. Projected tuples with a deferred refund stay excluded.

| Deficit and workload | Prior | Pack both | Prefer reply then both | Reply only on shared rows |
| --- | ---: | ---: | ---: | ---: |
| Fits already, balanced | 68 | 69 | 71 | 72 |
| 1,696 bytes, balanced | 1,579 | 165 | 96 | **108** |
| 8,192 bytes, balanced | 1,556 | 160 | 93 | **104** |
| 8,192 bytes, first reply only after priming | 67 | 138 | 63 | **68** |
| 8,192 bytes, 96% first | 184 | 147 | 70 | **83** |
| 8,192 bytes, 4% first | 2,825 | 163 | 95 | **109** |
| 1 MB, balanced | 1,513 | 168 | 158 | 1,505 |
| 1 MB, first only after priming | 67 | 142 | 135 | **67** |
| 1.9 MB, balanced | 1,556 | 1,489 | 1,522 | 1,473 |

The table gives median main-thread **µs per request** across eight samples per cell. Each sample exercised 50 reads in one of two primer orders. All 19,200 measured strings matched. For both small deficits the balanced case reused 50/50 instead of 25/50. The 8 MiB allowance held synthetic reservations to produce exact deficits. The replay includes signature validation, complete string comparison and two simulated digests on a miss. Collections every eight requests run outside the timer. The comparison excludes the network, SQL and the frequency of these deficits in the field.

**A remaining tradeoff.** At a 1 MB shortfall with 96% demand for the second reply, the shipped path still cost 2,944 µs and the two-stage option cost 168 µs. The same option approximately doubled cost for the first-only path. A traffic-aware policy needs evidence of sustained demand for both formats before changing shared storage. The two-stage prototype is preserved in `paired77/compare.mjs` for investigation.

### Formatting Explorer cards · 63ab465683

**Currency cards fell from 36.4–37.2 to 2.2–2.4 ms** for 500 records across three Chrome locale and time-zone pairs. A separate trial with only date reuse took 5.2–5.3 ms. The complete model exposes all computed field values, even when the template reads only one. We kept those values. A single rebuild now creates at most one formatter for calendar days, one for timestamps and one per requested numeric precision. The next synchronous pass uses fresh settings. The prior scope is restored even if a subclass throws.

| Chrome card model | Before | Date reuse only | Date and number reuse | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| 500 mixed cards, currency | 36.4–37.2 ms | 5.2–5.3 | 2.2–2.4 | 33/33 |
| 500 mixed cards, no metric | 31.9–34.2 | 1.9–2.0 | 1.8–2.1 | 33/33 |
| 500 calendar dates | 5.3–5.6 | 0.3 | 0.3–0.4 | 33/33 |
| 100 amount cards, number metric | 1.50–1.55 | 0.55 | 0.10–0.15 | 33/33 |
| 100 mixed cards, compact metric | 6.25–6.70 | 0.40–0.45 | 0.40–0.45 | 30/33 |

Ranges are per-locale medians in milliseconds. Chicago, Paris and Tokyo contexts each ran 11 interleaved comparisons. The offline harness extracts production methods and uses fixed helper values for keys, colors and thumbnails. It checks all synthetic card values before and after edits, including amounts on both sides of the currency precision threshold, missing values, invalid dates, escaped text and UTC midnight. These timings isolate model creation. They exclude paint, layout, change detection and database time. The package built, the test type check passed and 731 tests passed with no failures or skips. See `cards78/cards.cjs` in the evidence archive.
