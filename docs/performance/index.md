# MemberJunction performance

Start with an epic to find the measurements, the implementation that produced them and the limits of the test. Each epic has its own wave numbers and baseline.

| Epic | What it covers | Where to start |
| --- | --- | --- |
| [CI performance](ci/index.md) | Developer wait time, runner use, build parallelism and test growth | [Run the comparisons](ci/index.md#daily-timing-report) · [Integration replay](ci/index.md#integration-test-distribution) |
| [Chat responsiveness](chat-responsiveness/index.md) | Explorer and embedded chat, first-frame latency, history recovery and text-only read traffic | [Controlled comparison](chat-responsiveness/index.md#controlled-comparison) |
| [MJAPI scaling](mjapi-scaling/index.md) | Reconnects, memory under load, SQL traffic, browser cost and throughput across four MJAPI processes with Redis | [Scaling efficiency and next steps](mjapi-scaling/efficiency/index.md) · [Initial report](mjapi-scaling/MJAPI-scaling.html) · [Initial evidence](mjapi-scaling/MJAPI-scaling-evidence.zip) |
| [Platform optimization](platform-optimization/index.md) | Waves 1–7 across core, databases, caching, AI, Explorer and transport, plus the Wave 8+ backlog | [Waves 1–4 measurements](platform-optimization/wave-4-longitudinal-performance-report.md) · [Wave 7 results and roadmap](platform-optimization/wave-7-and-future-performance-roadmap.md) |

For the interactive report, choose **Download raw file** on GitHub and open the saved HTML in a browser. The charts and data work offline.

## Where to look first

- **Planning a deployment?** Read the [MJAPI workload limits](mjapi-scaling/index.md#capacity-and-rollout) before using a throughput figure for sizing.
- **Investigating a regression?** Start with the [benchmark log format](../../packages/TestingFramework/integration-test-suite/benchmark-logs/README.md) and the [benchmarking guide](../../packages/TestingFramework/testing-integration/docs/perf-benchmarking-guide.md).
- **Looking for older work?** The [Explorer startup audit](../../plans/PERFORMANCE_AUDIT.md) and [June hot-path plan](../../plans/hotspot-perf-optimization.md) predate these epics and use separate baselines.

## Add to this collection

1. Give each new epic a descriptive folder under `docs/performance/` and link its `index.md` in the table above. Add follow-up waves inside that folder.
2. In the epic index, identify the question, baseline and candidate commits, workload, environment, implementation PRs and verdict. Distinguish shipped work, experiments and proposals.
3. Show before and after values with units, sample counts and correctness checks. Include unsuccessful workloads and explain where a result stops applying.
4. Link the reproduction steps and sanitized evidence using relative paths. Preserve earlier measurements when adding a new run. Verify the links, archive checksums and offline instructions from a clean checkout.
