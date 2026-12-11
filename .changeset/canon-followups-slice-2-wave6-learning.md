---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ai-agents": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/actions-content-autotag": minor
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/integration-test-suite": minor
---

Canon Follow-Up Slice 2 (Wave 6 learning — reachable, costed, and through the prompt runner):

- Added first-class MJ Actions (`Build Canon Concept Profiles`, `Propose Canon Usage Measures`, `Run Canon Dreaming Cycle`, `Run Canon Harness Refiner`) with active action metadata and four disabled scheduled jobs.
- Migrated `CanonConceptProfileBuilder`, `CanonDreamingCycleService`, and `CanonHarnessRefinerService` off caller-supplied model callbacks onto managed prompts executed via `AIPromptRunner`, deriving cost and model IDs from `MJ: AI Prompt Runs` and recording `PromptRunIDs` on ledger proposals (`GeneratorMetadata` / `ProposedPayload`).
- Added `canon.learning.maxHarnessRefinerCostUSD` setting and pre-call cost-cap enforcement (with Q6 one-call overshoot semantics and stop reporting) plus D33 same-model refusal when falsifier/judge equals proposer.
- Enforced per-graph `Use` (`Execute`) permission on `CanonConceptProfileBuilder` and `CanonUsageMeasuresProposer` writes, replaced whole-graph `IgnoreMaxRows: true` scans with keyset-paged reads (`AfterKey`), checked `.Success` on every read across all four Wave 6 services and `MemoryToolManager`, and updated `IT225` + added `IT232` live-model verification.
- Fixed `ExecuteActionWithMiddlewareHooks` to construct a real `RunActionParams` on block and inject governing-policy messages once per action per run.
