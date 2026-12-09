---
"@memberjunction/integration-test-suite": patch
---

DSLC14's anchored-conversation step (B3) now runs as a seeded UI-role reader (`it-artifact-ui-reader@integration.test`) instead of the artifact-only grantee, which lacks Read on the conversation stored queries' entities and was refused outright. The step also asserts that its anchored conversation saves instead of silently skipping, adds one message and requires the owner to see it, so the non-owner's 0 rows tests the queries' anchor gate.
