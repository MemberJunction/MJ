---
"@memberjunction/core": minor
---

Restore the `spCreateMeetingProvider` stored procedure on SQL Server. Migration `V202612091815` (Meeting Provider Accounts) dropped it without recreating it, so creating an `MJ: Meeting Providers` record, including the seeded Zoom provider during `mj sync push`, failed with "Could not find stored procedure". A follow-up migration recreates the procedure and its grants. PostgreSQL was not affected; its counterpart migration regenerates the same objects and changes nothing.
