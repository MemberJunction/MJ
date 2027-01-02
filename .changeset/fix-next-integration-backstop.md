---
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Fix deterministic Integration Tier backstop failures on `next`:

- Throw coded `GraphQLError` (`UNAUTHENTICATED` / `FORBIDDEN`) in `NotificationClientConfigResolver` so Apollo's `StripSQLFromGraphQLError` emits explicit auth refusals instead of masking them as `OPERATION_FAILED` (fixing `graphql-resolver-pen-it.GR3` across PostgreSQL and SQL Server client shards), and query `MJ: Messaging App User Conversations` using `Status='Active'` instead of nonexistent `IsActive=1`.
- Update `inbox-management-skill.IMS6` to exercise full `Archive`/`Reopen` on the archive-capable `OutlookGraph` Email thread while asserting fail-closed refusal (`Archiving is not supported by this channel provider.`) on the `TeamsDelegatedChat` conversation thread.
