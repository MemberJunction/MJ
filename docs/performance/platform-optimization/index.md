[Performance](../index.md) / Platform optimization

# Platform optimization waves

The platform series runs from the first core and agent benchmarks through [Wave 7](https://github.com/MemberJunction/MJ/pull/7485), merged in December 2026. **Wave 8 and later are proposals in the roadmap.** The [MJAPI scaling experiments](../mjapi-scaling/index.md) have their own workload and baseline.

## Results by wave

| Wave | Scope and evidence | Selected observation |
| --- | --- | --- |
| 1–2 | [Execution plan and PR list](next-wave-optimization-and-hardening-plan.md) · [21-repository verification](wave-1-and-2-unified-optimization-report.md) · [#5846](https://github.com/MemberJunction/MJ/pull/5846) | In the four-turn Sage test, stored agent step data fell from 179,831 to 52,774 bytes. |
| 3 | [Core, AI and Angular changes in #5943](https://github.com/MemberJunction/MJ/pull/5943) · [Measurements through Wave 4](wave-4-longitudinal-performance-report.md) | The six core CPU checks totaled 66.04 ms at the Wave 3 checkpoint, compared with 337.06 ms before Wave 1. |
| 4 | [Full-system plan](wave-4-full-system-performance-plan.md) · [Longitudinal report](wave-4-longitudinal-performance-report.md) · [Regression checks in #6628](https://github.com/MemberJunction/MJ/pull/6628) | The same six checks totaled 70.23–81.61 ms. The report separates the immediate pre-Wave-4 baseline from cumulative improvements. |
| 5 | [Database, UI, AI and core PRs](#wave-5) | In PB19, skipping unneeded full-record serialization for 500 rows of 32 KB each took 0.07 ms versus 7.10 ms locally. |
| 6 | [Server density, shared tabs and local AI](#wave-6) | A 150-token burst went from 150 WebSocket frames to 2, preserving the concatenated text in order. |
| 7 | [Measured results and open work](wave-7-and-future-performance-roadmap.md) · [#7485](https://github.com/MemberJunction/MJ/pull/7485) | A 100-row `MJ: Entities` read went from 280,415 to 95,248 wire bytes with the columnar format. The decoded rows matched. |

Compare timings within a workload. A change to a single serialization step, a whole-request latency measurement and a payload size measure different costs. Use the original report or PR for the test setup.

## Wave 5

The implementation and measurement notes for this wave are in the merged PRs.

- **Database and row-level security.** [#6646](https://github.com/MemberJunction/MJ/pull/6646) reduced work on change records and eligible count queries. [#6648](https://github.com/MemberJunction/MJ/pull/6648) added PB19 to IT128 and recorded the timing above.
- **Explorer and metadata.** [#6651](https://github.com/MemberJunction/MJ/pull/6651) covered browser bundles and Angular change detection. [#6654](https://github.com/MemberJunction/MJ/pull/6654) covered lazy metadata, IndexedDB and bundle splitting.
- **AI, templates and core.** [#6640](https://github.com/MemberJunction/MJ/pull/6640), [#6665](https://github.com/MemberJunction/MJ/pull/6665) and [#6669](https://github.com/MemberJunction/MJ/pull/6669) reduced repeated work in agents, template rendering and data access.

## Wave 6

- **Server and core.** [#6687](https://github.com/MemberJunction/MJ/pull/6687) measured frozen row projection, provider setup and streaming. The burst test used a 25 ms coalescing window.
- **Shared tabs.** [#6693](https://github.com/MemberJunction/MJ/pull/6693) added cross-tab connection and cache sharing. PB22 tracks duplicate IndexedDB work.
- **Local AI.** [#6694](https://github.com/MemberJunction/MJ/pull/6694) covered agent discovery and semantic search in the browser. PB23 measures local query work.

## Continuing the series

Read the [Wave 8+ backlog](wave-7-and-future-performance-roadmap.md) for proposed work on Explorer bundles, MJAPI startup, caching, writes and hydration. Record a new baseline before implementing an item. Add its PR, measurements and remaining tradeoffs here when results are available.

For regression work, use the [IT128 checks](../../../packages/TestingFramework/integration-test-suite/src/checks/performance-benchmark.checks.ts), [benchmark log guide](../../../packages/TestingFramework/integration-test-suite/benchmark-logs/README.md) and [Wave 4 baseline](../../../packages/TestingFramework/integration-test-suite/benchmark-logs/wave4-baseline.json).
