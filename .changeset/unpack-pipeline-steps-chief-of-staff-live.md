---
"@memberjunction/integration-test-suite": patch
---

Unpack inner action invocations from `Pipeline` composite run steps in `chief-of-staff-live` (`CollectRunActionRecords`) with `Action Execution Logs` resolution, standalone child-step deduplication, and runtime execution-evidence tracking (`Executed: true | false | 'unknown'`). Expected-tool checks (`COSL1`, `COSL2`, `COSL4`) now require confirmed execution evidence (preventing false passes from `map(0)`, failed `map`/`let`, or pre-execution rejected pipelines with `steps: []`), `COSL3` verifies nested `Pipeline` `map`/`let` email attempts (which omit `actionExecutionLogId`) against `MJ: Action Execution Logs` across the step/run window and fails closed if unverifiable, and `AssertNoForbiddenRawTools` inspects all attempted pipeline actions so forbidden raw SQL/CRUD tools are always caught.
