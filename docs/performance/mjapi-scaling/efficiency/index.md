[Performance](../../index.md) / [MJAPI scaling](../index.md) / Scaling efficiency

# Where MJAPI loses throughput as workers are added

**December 13, 2026** · [Measured source](https://github.com/MemberJunction/MJ/commit/4b60935f23b4ca77e6fbbac18245cca4ff6fae14) · [Interactive report](MJAPI-scaling-efficiency.html) · [Evidence and probes](MJAPI-scaling-efficiency-evidence.zip)

On GitHub choose **Download raw file** and open the HTML locally. It works offline and includes a complexity and benefit map, interactive workload comparisons, nine implementation plans, source links and acceptance tests. The ZIP contains the captured samples, analysis and reproduction instructions. The branch subsequently picked up [a generated bootstrap manifest update](https://github.com/MemberJunction/MJ/pull/7625). The experiments predate that change.

## Implementation follow-up

Open the [offline results dashboard](MJ-performance-results.html) for the current snapshot, complexity map and validation status. See [measured changes, limitations and rollout](implementation.md), [client results](client.md), [telemetry](telemetry.md) and the [implementation evidence kit](MJAPI-implementation-evidence.zip). The original study and its archive below describe the baseline.

## Recommendation

Start with two contained changes. Remove the email prints on the identity path, and fetch the three fields used by the agent picker. In parallel, trace why replicas loading the same result from Redis cannot reuse encoded rows. Test metadata checks with the actual browser filters and independently measure SQL execution, connection acquisition and driver work. Keep the general-purpose row copy unchanged until the slow input shape can be isolated safely.

| Workload | Original efficiency | New efficiency | New speedup | Combined requests/s | Strongest evidence |
| --- | ---: | ---: | ---: | ---: | --- |
| Dataset status | 51.8% | 49.7% | 1.99× | 659 | About 2.00 pool leases per completion after [aligning the sampling intervals](implementation.md#decisions-following-review). Median worker p95 acquisition time went from 6.9 to 25.6 ms. |
| SQL page, cache bypassed | 58.7% | 57.8% | 2.31× | 1,794 | API CPU per request rose from 1.27 to 2.13 ms. Pool hold times also increased. |
| Current user, ID only | 66.8% | 72.0% | 2.88× | 13,936 | No SQL leases in the two four-worker windows. Logging and request setup still ran. |
| Cached page, 100 rows | 54.0% | 80.1% | 3.20× | 3,774 | Fewer than one SQL lease per thousand completions. Advisory telemetry analysis took a measurable share of CPU. |
| Cached wide read, 1,000 rows | 93.1% | 89.3% | 3.57× | 263 | The first reader was slow on the dynamic route and fast on the cache-check route. |

**What the percentage means.** We measured each worker alone and all four together. Efficiency is the combined rate divided by the sum of the four solo rates, pooling both passes. Speedup compares against the average solo worker. The two studies differ in host conditions, code revision, database fixture and timing. Do not interpret the differences between columns as a software gain.

The original study validated 968,021 requests. The new matched baseline validated 590,521 across 50 windows. Across the five live API matrices, 2,033,115 requests completed with no driver-reported errors. This excludes warm-up, the separate equal-work trial, browser and picker tests and synthetic controls. Checks validated GraphQL success and response shape, with a seed response compared across workers. They do not prove capacity for thousands of distinct users.

## What changed our priorities

- **A shared host can distort efficiency.** Four plain Node servers on the same machine reached 65.6% serving tiny JSON responses and 93.7% when each request did fixed JSON work. Host and generator costs can therefore be substantial. These controls cannot be subtracted from MJAPI timings.
- **The first reader matters.** For three result sizes, moving the first reader moved the slowest dynamic worker. On a new cluster, a 1,000-row cache-check test recorded 1,375 memo hits in 1,377 calls on the first reader and none in 2,198 calls across the other workers. Their arrays were frozen and reused. [Redis promotion](../../../../packages/RedisProvider/src/TwoTierCacheStorageProvider.ts#L198) and [the memo eligibility check](../../../../packages/MJServer/src/generic/columnarMemo.ts#L27) use different freeze bookkeeping. Instrument rejection reasons before making any change. A shallow freeze alone cannot establish eligibility.
- **Redis was lightly used on warm reads.** No four-worker baseline window exceeded 48 commands or 37 ms of Redis process CPU, including setup. Write-heavy traffic, cache misses and invalidation remain separate experiments.
- **The real metadata request costs more.** In two pairs, the browser-shaped status query with default filters and additional result fields consumed 46–58% more CPU per request than the unfiltered probe. The request shapes serve different purposes. Keep filters, permissions and freshness intact.
- **Queueing deserves a separate test.** At four versus eight outstanding status reads per worker, aggregate throughput was 794 versus 860 requests/s and p95 was 31 versus 57 ms. Host load varied. Run a fixed-arrival experiment before changing concurrency or pool defaults.

## Build order and decisions

| Proposal | Complexity | Impact | Evidence and decision |
| --- | --- | --- | --- |
| [Agent picker projection](../../../../packages/Angular/Generic/agents/src/lib/components/create-agent-panel.component.ts#L210) | Low | High | HTTP replay of both lists preserved 821 choices. Compressed bytes fell 53.3% and median loopback latency went from 12.15 to 3.97 ms. Audit public entity consumers and test the actual UI. |
| [Identity console output](../../../../packages/MJServer/src/resolvers/UserResolver.ts#L45) | Low | Medium | Omitting the two prints saved a median 15.2% CPU per ID-only request in four local pairs. Preserve audit events. |
| [Advisory telemetry analysis](../../../../packages/MJCore/src/generic/telemetryManager.ts#L1681) | Medium | High | Omitting the analysis pass saved 5–24% CPU on cached reads. Test incremental counters with identical insights. |
| Peer reuse of encoded rows | Medium | High | Trace the 0/2,198 peer-hit result. Require full immutability proof, correct invalidation, permission parity and a memory plateau. |
| [Wide result mapping](../../../../packages/MJServer/src/generic/ResolverBase.ts#L2022) | Medium | High | The experimental key loop improved p95 in three pairs but reduced throughput in two. Reject a global replacement. |
| [Metadata overlap](../../../../packages/GraphQLDataProvider/src/graphQLDataProvider.ts#L4026) | Medium | High | Count same-caller overlapping reads first. A 25% safe duplicate rate would eliminate 25% of requests. Production overlap is unknown. |
| Concurrency experiment | Low | High | Find the best rate at a fixed latency target without shifting queues to the client. |
| [First useful collection block](../../../../packages/Angular/Generic/conversations/src/lib/components/library/library-full-view.component.ts#L412) | Medium | Medium | A separate wide-row fixture used 95% fewer initial body bytes for 50 versus 1,000 rows. Test real tree navigation, total bytes and access semantics. |
| Independent-host scaling | High | High | Test 1, 2, 4 and 8 replicas with isolated generator and database compute, varied identities and a mixed workload. |

**What counts as near-linear.** For cache-heavy independent reads, propose at least 3.6× at four workers and 6.8× at eight while meeting an agreed latency objective. These are experiment targets. Shared SQL reads have no demonstrated path to those numbers yet. The previous 1,000 requests/s mixed pilot with 4,000 subscribers missed its timing goal. Repeat it after each change and count only correct work delivered on time.

## Verify

Extract the ZIP and run the following from its root with Node.js 24. The verifier checks the recorded data without connecting to any service.

```sh
shasum -a 256 -c SHA256SUMS.txt
node validate.cjs
```

See the archive’s `README.md` for lab setup and provenance. The experiments used disposable process instrumentation and read-only fixture requests. The study above describes the documentation-only baseline from commit `291006cbcc`. Subsequent implementation results are tracked separately.
