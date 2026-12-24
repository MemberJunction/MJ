---
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Harden `PipelineProgressResolver` with server-internal `OwnerUserID` propagation across all publishers (`PipelineProgressResolver`, `AutotagPipelineResolver`, `VectorizeEntityResolver`, `MJDuplicateRunEntityServer`), fail-closed `PipelineProgressFilter`, and per-run owner enforcement on `PublishPipelineProgress`. Add a single-source-of-truth schema-driven GraphQL resolver coverage ratchet (`.github/scripts/lib/graphql-resolver-coverage-core.mjs`, `resolver-coverage-manifest.json`, and thin CLI wrapper `check:resolver-coverage`) covering all 84 `*Resolver.ts` files (382 operations, 12 subscriptions) with explicit `COVERAGE_MANIFEST_CLAIMS` verification, honest uncovered reasons, and shrink-only git merge-base comparison, plus hardened adversarial GraphQL pen-IT check bundles (`IT-MJ-0351`..`IT-MJ-0353`).
