---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/split-tests": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
---

Add Contract 1 (`B/S-1`) up-front additive schema and `JSONType` sweep for Unified MJ Testing, Replay, Live AI Canaries, and Harbor Interoperability:

- Add `SplitTestRunObservation` and `SplitTestRunScore` tables with `ServerOperationOnly` write authority, fenced `ClaimToken`/`ClaimedAt` lease columns, `CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL)`, filtered unique and composite query indexes, and dual-dialect RLS filters bound via `MJ: Entity Permissions`.
- Add nullable `EvaluatedDenominator` to `SplitTestSnapshot` and nullable `Configuration` columns to `SplitTestSnapshot`, `SplitTestAssignment`, `TestRun`, `TestRunFeedback`, and `TestRunOutput`, with a matching `pg-migrate-v2` PostgreSQL migration (`migrations-pg/v6/`).
- Extend existing `JSONType` definitions (`ITestConfiguration`, `ISplitTestConfiguration`, `ISplitTestVariantConfiguration`, `ISplitTestGoalConfiguration`) and add the 10 new `JSONType` definitions covering all 14 evaluation and canary entities.
- Add a minimal read-only Run Observations grid section to the custom `MJ: Split Tests` Explorer form.
