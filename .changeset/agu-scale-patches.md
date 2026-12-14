---
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/redis-provider": patch
"@memberjunction/server": patch
---

Scale fixes for MJAPI deployments with hundreds of thousands of users (MJ-125, MJ-126, MJ-127, MJ-128, MJ-130, MJ-132, MJ-133).

- **MJ-133:** `UserCache.FindUser` finds an uncached e-mail through `UQ_User_Email`. It sends the address both as given and lower-cased, and runs a `LOWER()` read only when neither matches. This works on SQL Server and PostgreSQL. It accepts a row only when its trimmed, lower-cased e-mail (or its ID) equals the one asked for, so a collation that matches other forms of an address cannot return another user. New option: `FindUserOptions.ReportReadErrors` rejects when the database read fails instead of answering "not found".
- **MJ-125:** `UserCache`'s email/ID index is now kept up to date at every mutation instead of being rebuilt after each change, and a lookup that misses an up-to-date index is answered without scanning every user (a stale slot still falls back to a scan). `FindUser` reading the database stays the authority for sign-in. New: `NoteUsersChanged` and `NoteUserReplaced` for callers that edit `Users` in place. `UsersByEmail`, `UserByEmail`, `UserByID` and `BlankEmailUserIDs` keep their contracts.
- **MJ-126:** a save or delete of `MJ: Users` or `MJ: User Roles` reloads only the users it names (`RefreshUsers`), and their IDs go to other servers over Redis on `mj-user-cache-users-changed`. A change that cannot be named, or more than 200 users, still reloads everyone. `TwoTierCacheStorageProvider` now passes `IsPubSubEnabled`, `PublishMessageAndWait` and `SubscribeToChannel` through to Redis.
  - A full reload keeps any user added or changed while it was reading.
  - The periodic staleness check reloads only the rows changed since its last check.
  - An unknown sign-in reads that one user (`FindUser(..., { IgnoreRecentMiss: true })`) instead of reloading every user.
  - Overlapping reads are ordered per user: an older read never overwrites what a newer one applied.
  - A rename or delete of an `MJ: Roles` row reloads every user; the staleness check also compares role definitions.
  - New setting `cacheSettings.userCacheReconcileIntervalSeconds` (default 21600, `0` disables): on the staleness check, reload every user at most this often, so a change no check can name does not stay cached. `StartStalenessChecks` takes it as an optional second argument.
- **MJ-127:** server processes no longer load every user's workspaces, applications and favorites into `UserInfoEngine`; `LoadWorkspacesForUser`, `LoadUserApplicationsForUser` and `LoadUserFavoritesForUser` read one user's rows on demand. On a `Database` provider, the synchronous getters and derived accessors now return empty (`[]`, `null`, `undefined`, `false`, or `'not_installed'`):
  - `Workspaces`, `CurrentWorkspace` → use `LoadWorkspacesForUser`
  - `UserApplications`, `ActiveUserApplications`, `AllUserApplications`, `GetUserApplicationsForUser`, `GetUserApplicationByAppId`, `HasApplication`, `HasActiveApplication`, `CheckUserApplicationAccess` → use `LoadUserApplicationsForUser` (and `UserHasApplicationAccess` for role checks)
  - `UserFavorites`, `GetFavoritesForEntity`, `IsRecordFavorite` → use `LoadUserFavoritesForUser`
  On a server, the application install, enable, disable, uninstall and default-creation methods read that user's rows from the database and write nothing when the read fails.
- **MJ-128:** each server keeps one serialized copy of `MJ_Metadata` per database connection, request shape (unfiltered, or the client's canonical `1=0` filter set) and wire format (JSON and columnar). It rechecks the dataset status every 5 s and rebuilds only when that changed. A local save of a member entity, a peer's metadata-change notice, or a newer status read drops the copy. The copy is read as the System user. New setting `cacheSettings.metadataDatasetMemoMB` (default 256, `0` keeps nothing but still shares concurrent builds).
- **MJ-130:** tests pin that RunView cache fills from other servers are not sent to browsers as invalidations.
- **MJ-132:** magic-link redemption finds an existing user in the database, not only in this process's cache. It spends the invite's use only when the account was provisioned, because provisioning and the use commit in one transaction. The invitee lookup runs before the transaction, a failed lookup returns `server_error`, and a double submit that loses the race to create the user (a unique e-mail violation, or on SQL Server the losing insert chosen as a deadlock victim) is retried once as the existing user. `DatabaseProviderBase.ReleaseIndependentInstance` now abandons the instance's entity-event batch even when its reset throws.

**Rolling upgrades.** A new setting, `cacheSettings.userCacheLegacyStampNotice`, defaults to `true`. With it on, every user change is also announced with the old reload notice, so servers on an earlier release keep reloading during a rolling upgrade. Servers on this release answer that notice by reloading only the users that changed. Once every MJAPI instance runs this release, set it to `false`, so that a user change no longer triggers a check on every server. An instance on an earlier release does not hear the per-user messages: until every server runs this release, it relies on the reload notice, or on its staleness check (`cacheSettings.userCacheCheckIntervalSeconds`) if that notice is off.
