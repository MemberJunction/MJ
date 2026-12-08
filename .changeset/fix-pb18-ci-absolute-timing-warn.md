---
"@memberjunction/integration-test-suite": patch
---

Replace PB18's runner-speed-sensitive absolute-ms aggregate gates with hard-gated same-run paired calibration ratios (`suite_ms / median(calibration_ms)`) bracketing both the Primitives suite (PB1–PB6, PB13, PB15–PB17) and the Deterministic Agent Framework suite (PB7–PB9) on the active runner and database. Keep absolute-ms rows as informational context while enforcing hard `FAIL` on calibrated ratios, structural invariants, and paired self-normalized speedup ratios on both CI and local runs.
