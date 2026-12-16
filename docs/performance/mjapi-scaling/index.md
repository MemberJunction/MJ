[Performance](../index.md) / MJAPI scaling

# MJAPI scaling under load

**December 13, 2026** · [PR #7606](https://github.com/MemberJunction/MJ/pull/7606) · [Measured code through `55f3da6ad8`](https://github.com/MemberJunction/MJ/commit/55f3da6ad8bf1d3150e0e11efa9e6ce1eb295c28)

**Start with reconnects.** A browser could reconnect successfully while the previous server subscription continued listening. After four rounds of 4,000 disconnects the old code retained 16,000 listeners. The fix left zero. An ordered delivery test also received all 100,000 expected notifications without duplicates.

[Downloadable HTML report](MJAPI-scaling.html) · [Evidence ZIP with results, probes and instructions](MJAPI-scaling-evidence.zip) · [Current checks](https://github.com/MemberJunction/MJ/pull/7606/checks)

On GitHub choose **Download raw file**. Share the HTML alone for an offline review, or give the ZIP to an engineer who wants to reproduce the measurements. The ZIP includes the same HTML. Report and test status inside these files describe the captured revisions. Each experiment identifies its own comparison.

## Follow-up studies

[Four-worker scaling efficiency](efficiency/index.md) revisits the 52–67% results, compares individual workers, checks database and browser costs, and ranks the next experiments.

## What changed

| Workload | Before | After | What to watch |
| --- | ---: | ---: | --- |
| Heap retained between disconnect rounds 1 and 4 across four workers | 228–231 MiB | <1 MiB | Check memory after clients leave, as well as during the peak. |
| 64 slow readers downloading 8 MiB files | 856 MiB | 189 MiB | Median peak process RSS across five pairs of trials. |
| Full refresh of a stale 1,000-row page after 8,864 changes | Two redundant change reads | Both skipped | SQL Server sent 90% fewer bytes and the worker used 58% less CPU. With one change the byte saving was below 1%. |
| Repeated cached 1,000-row columnar read | 10.6 ms | 5.7 ms | Median p95 on eligible cache hits without client status. Worker CPU fell 51% with unchanged wire bytes. |
| Add 8,000 rows to a list | 24.9 ms | 1.6 ms | Desktop decode time. Fetching only the key and label also reduced compressed bytes by 78%. |

## Capacity and rollout

Four workers on **one host**, sharing SQL Server and Redis, sustained **93% of the sum of their individual throughputs** for repeated wide reads. Other workloads reached **52–67%**. The load generator used a single service identity. Multi-user correctness was checked separately.

| Mixed traffic on four workers | Observed result |
| --- | --- |
| 500 offered requests/s with live changes | Median HTTP p95 rose from 33.1 ms with 8 subscribers to 37.6 ms with 4,000. Across the paired windows, 64,000 reads and 160,320 notifications validated. |
| 1,000 offered requests/s with 4,000 subscribers | HTTP p95 reached 4.68 seconds. Only 3 of 10 writes finished inside the 16-second window. This trial failed its timing goal. |

Roll out gradually. Track active subscriptions after churn, per-worker RSS, SQL waits, outbound bytes and p95 latency. Repeat the mixed workload with deployment hardware and representative identities before choosing a replica count. An HTTP-only burst cannot establish a production user limit.

## Verify the evidence offline

Extract the ZIP, open a terminal in the folder containing `SHA256SUMS.txt` and run with Node.js 24 and `shasum` installed.

```sh
shasum -a 256 -c SHA256SUMS.txt
node probes/verify-results.cjs
```

The manifest covers 92 files. The verifier recalculates the reported comparisons from captured samples without starting a database, contacting a vendor or installing packages. To collect fresh samples, use the archive’s `README.md` for revisions, prerequisites and commands. Keep new results separate from the original evidence.
