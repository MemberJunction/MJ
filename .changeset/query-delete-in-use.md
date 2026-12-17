---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

A user who doesn't hold `Queries: Approve` can no longer delete a query that an item in another user's data context points at, or that a materialized result is built from. Deleting it would unlink those items and remove the materialized-result links, records that user can't write. Their own data contexts don't stop the delete. `QUERY_DELETE_IN_USE_REFUSAL` now names these cases. New tests cover the delete check reading as the system user, refusing when any of its reads fails, and `UpdateQueryExtended` failing without writing when the stored permission rows can't be read.
