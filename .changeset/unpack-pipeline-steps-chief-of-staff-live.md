---
"@memberjunction/integration-test-suite": patch
---

Unpack inner action invocations from `Pipeline` composite run steps in `chief-of-staff-live` (`CollectRunActionRecords`) with `Action Execution Logs` resolution and standalone child-step deduplication, preventing false `COSL1` `model-noncompliance` flakes and ensuring `AssertNoForbiddenRawTools` catches raw SQL/CRUD tools nested inside pipelines.
