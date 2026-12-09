---
"@memberjunction/testing-integration": patch
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
---

Add strict skip-gate mode (`--strict-skip-gate` / `MJ_STRICT_SKIP_GATE=1`) to `mj test suite` and `EvaluateSkipGate` so pre-release gates fail on any skipped integration check, including allowlisted skips.
