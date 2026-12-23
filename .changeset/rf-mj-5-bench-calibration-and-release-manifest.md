---
"@memberjunction/rubrics": patch
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
---

Add `Inconclusive` verdict classification (HTTP 401/429/5xx, network timeout, missing credentials, model substitution, judge error/malformed output with exit code `2`), empirical variance calibration (`--calibrate <N>`), and shadow/advisory gate mode (`--advisory`) to `mj test benchmark`. Emit typed `BenchmarkDiagnosticInfo` from prompt/agent drivers and judge/rubric oracles (with structured `RubricPromptExecutionError` and malformed-output detection), restrict text fallback to execution errors with explicit HTTP/provider context, and aggregate all `--calibrate <N>` iterations while excluding failed/inconclusive runs from calibration scores. Add immutable SHA-bound `release-manifest.json`, independent completeness verification (`--registry-file`, `DependsOn` graph closure, and per-`AppSlug` `--previous-receipt` coverage ratchet including regression and benchmark suites with explicit waivers), `EstateCertReceipt.ReleaseManifestHash` binding, safe completeness-failure exit handling, and the `mj test estate-certify verify-publish` publish-time lock command.
