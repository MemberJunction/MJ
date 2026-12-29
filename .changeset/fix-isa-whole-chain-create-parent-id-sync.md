---
"@memberjunction/core": patch
"@memberjunction/graphql-dataprovider": patch
---

Sync server-minted primary keys and server-populated read-only fields back to IS-A ancestor entities during leaf save finalization, invalidating cached `PrimaryKey` values across N-level IS-A chains.
