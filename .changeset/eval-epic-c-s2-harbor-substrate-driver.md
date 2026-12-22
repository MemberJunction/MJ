---
"@memberjunction/core": minor
"@memberjunction/ai-agent-harness": minor
"@memberjunction/testing-harbor": minor
"@memberjunction/testing-engine": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add `HarborTaskDriver` (Contract C/S-2) strictly over `SubstrateSandboxProvider` and register the `Harbor Task` record in `metadata/test-types/`. Enforces fail-closed image digest and CPU/memory template verification in `SubstrateSandboxProvider`, derived template names, rejection of arbitrary `sourceSnapshotTag`, strict host-only Substrate endpoint/atespace/template resolution (rejecting unauthorized `config.substrate` keys), digest-verified bundle storage in `BuildMJTestMapping` with instruction delivery to the agent and `tests/` materialization only into the verifier, bounded path-safe agent-to-verifier output artifact transfer, authoritative reward-file grading (removing stdout fallback and verifying exit codes), empty `targetLogId` for `TestRun.TargetLogID` compatibility, infrastructure classification for null exit codes, faithful `sourceAttribution` provenance, `verifier.TimeoutSec` enforcement, unit regression tests, and deterministic integration bundle `IT249`.
