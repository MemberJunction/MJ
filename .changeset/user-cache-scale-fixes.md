---
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/redis-provider": patch
"@memberjunction/server": patch
---

Scale fixes for MJAPI deployments with hundreds of thousands of users (MJ-125, MJ-126, MJ-132, MJ-133).

- **MJ-133:** `UserCache.FindUser` finds an uncached e-mail through `UQ_User_Email`. It sends the address both as given and lower-cased, and runs a `LOWER()` read only when neither matches. This works on SQL Server and PostgreSQL. It accepts a row only when its trimmed, lower-cased e-mail (or its ID) equals the one asked for, so a collation that matches other forms of an address cannot return another user. New option: `FindUserOptions.ReportReadErrors` rejects when the database read fails instead of answering "not found".
- **MJ-125:** `UserCache`'s email/ID index is now kept up to date at every mutation instead of being rebuilt after each change, and a lookup that misses an up-to-date index is answered without scanning every user (a stale slot still falls back to a scan). `FindUser` reading the database stays the authority for sign-in. New: `NoteUsersChanged` and `NoteUserReplaced` for callers that edit `Users` in place. `UsersByEmail`, `UserByEmail`, `UserByID` and `BlankEmailUserIDs` keep their contracts.
- **MJ-126:** a save or delete of `MJ: Users` or `MJ: User Roles` reloads only the users it names (`RefreshUsers`), after its transaction commits (a rolled-back write reads nothing), and their IDs go to other servers over Redis on `mj-user-cache-users-changed`. A change that cannot be named, or more than 200 users, still reloads everyone.
  - A full reload keeps any user added or changed while it was reading.
  - The periodic staleness check reloads only the rows changed since its last check.
  - An unknown sign-in reads that one user (`FindUser(..., { IgnoreRecentMiss: true })`) instead of reloading every user.
  - Overlapping reads are ordered per user: an older read never overwrites what a newer one applied.
  - A rename or delete of an `MJ: Roles` row reloads every user; the staleness check also compares role definitions.
  - A write through a provider without a commit hook whose transaction outlasts the wait is read again once that transaction settles, with or without Redis.
  - The staleness check also runs when `MJ: Roles` declares `TrustServerCacheCompletely = false`.
  - New setting `cacheSettings.userCacheReconcileIntervalSeconds` (default 21600, `0` disables): on the staleness check, reload every user at most this often, so a change no check can name does not stay cached. Each server starts it at its own offset. `StartStalenessChecks` takes it as an optional second argument; `cacheSettings.userCacheCheckIntervalSeconds: 0` turns it off too. `SetReconcileInterval` sets it for a host that checks on demand.
  - MCP server: new setting `mcpServerSettings.userCacheReconcileIntervalSeconds` (default 21600, `0` disables), applied by the check it already runs before authenticating, so an idle server still sends no queries.
- **MJ-132:** magic-link redemption finds an existing user in the database, not only in this process's cache. It spends the invite's use only when the account was provisioned, because provisioning and the use commit in one transaction. The invitee lookup runs before the transaction, a failed lookup returns `server_error`, and a double submit that loses the race to create the user (a unique e-mail violation, or on SQL Server the losing insert chosen as a deadlock victim) is retried once as the existing user. The same retry covers a double submit for an existing user who lacks the role or application. MJAPI now loads the entity-action engine at startup, so the first save after a restart does not load it through the shared pool while a redemption holds a connection. `DatabaseProviderBase.ReleaseIndependentInstance` now abandons the instance's entity-event batch even when its reset throws.

**Rolling upgrades.** A new setting, `cacheSettings.userCacheLegacyStampNotice`, defaults to `true`. With it on, every user change is also announced with the old reload notice, so servers on an earlier release keep reloading during a rolling upgrade. Servers on this release answer that notice by reloading only the users that changed. Once every MJAPI instance runs this release, set it to `false`, so that a user change no longer triggers a check on every server. An instance on an earlier release does not hear the per-user messages: until every server runs this release, it relies on the reload notice, or on its staleness check (`cacheSettings.userCacheCheckIntervalSeconds`) if that notice is off.
