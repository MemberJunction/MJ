---
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
"@memberjunction/testing-integration": patch
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
---

Add a cross-repo Performance Benchmarking Engine to the MemberJunction Testing Framework: automatic machine capability fingerprinting (`CaptureMachineProfile`, `ComputeMachineProfileKey`) with same-run CPU and optional DB `SELECT 1` calibration, multi-profile `baselines.json` and append-only `history.jsonl` storage (`PerfBaselineStore`) with cross-machine isolation and Layer 1 structural + Layer 2 calibrated latency gating, native `MJ: Test Runs` `ResultDetails` / `RunContextDetails` persistence, and the `mj test benchmark` CLI command.
