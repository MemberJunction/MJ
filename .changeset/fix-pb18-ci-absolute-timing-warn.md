---
"@memberjunction/integration-test-suite": patch
---

Emit `WARN` (instead of hard `FAIL`) for PB18 aggregate absolute-ms timing rows and aggregate slowness factors on shared CI runners (`isCIProfile && !strictTiming`), matching single-metric absolute timings while keeping structural invariants, paired self-normalized speedup ratios, local/dedicated runs, and `MJ_PERF_STRICT_TIMING=1` strictly hard `FAIL`.
