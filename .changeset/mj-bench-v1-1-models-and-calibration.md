---
"@memberjunction/ai-agents": patch
"@memberjunction/rubrics": patch
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
"@memberjunction/server": patch
"@memberjunction/ng-dashboards": patch
---

MJ Bench v1.1: add Model, Model-Family, and Blended Config benchmarking (`configKind`, `vendor`, `modelFamily`, `modelsUsed`, zero-boilerplate `--model`/`--models`/`--family` runtime pinning, opt-in Model Family presets under `metadata-optional/mj-bench/`, and Kind/Vendor filter pills & provenance in the Benchmarks UI) and integrate direct `MJBenchEngine` `inconclusive` verdict classification (exit code `2`), empirical variance calibration (`mj test bench calibrate` / `--calibrate N`), and `--advisory` shadow-mode release gating.
