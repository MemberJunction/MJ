---
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/server": patch
"@memberjunction/integration-engine": patch
"@memberjunction/ng-entity-viewer": patch
---

Keep dataset status checks on their originating provider and combine duplicate requests within a batch. Stream documents as storage delivers them and preserve exact byte ranges.

Batch outbound peer-sync mapping reads before saving the cursor. Limit the built-in Add All to List fetch to record keys and a readable label while preserving full-record events for custom consumers.
