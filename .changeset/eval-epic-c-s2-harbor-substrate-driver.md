---
"@memberjunction/testing-engine": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add `HarborTaskDriver` (Contract C/S-2) strictly over `SubstrateSandboxProvider` with fail-closed isolation invariants (`NetworkPolicy: 'none'`, immutable `@sha256` image digest pinning, separate clean verifier sandbox, zero local fallback, zero host mounts/privileged flags, secret stripping, guaranteed `Finalize` cleanup, timeout/output caps, C-S1 `ParseHarborReward` reward parsing, and `ITestRunConfiguration.sandbox` provenance), unit/security negative tests, deterministic integration bundle `IT249`, and refreshed server bootstrap class-registration manifests.
