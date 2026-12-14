---
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
---

Scale fixes for MJAPI deployments with hundreds of thousands of users (MJ-125, MJ-126, MJ-127, MJ-128, MJ-130, MJ-132, MJ-133).

- **MJ-133:** `UserCache.FindUser` finds an uncached e-mail through `UQ_User_Email`. It sends the address both as given and lower-cased, and runs a `LOWER()` read only when neither matches. This works on SQL Server and PostgreSQL.
- **MJ-125:** `UserCache` adds keyed lookups: `UsersByEmail`, `UserByID` and `BlankEmailUserIDs`, plus `NoteUsersChanged` and `NoteUserReplaced` for callers that edit `Users` in place. A stale index entry falls back to a scan, so it never hides a cached user. `VerifyUserRecord` no longer filters every cached user on each request.
- **MJ-126:** a save or delete of `MJ: Users` or `MJ: User Roles` reloads only the users it names (`RefreshUsers`), and their IDs go to other servers over Redis on `mj-user-cache-users-changed`. A change that cannot be named, or more than 200 users, still reloads everyone.
  - A full reload keeps any user added or changed while it was reading.
  - The periodic staleness check reloads only the rows changed since its last check.
  - An unknown sign-in reads that one user (`FindUser(..., { IgnoreRecentMiss: true })`) instead of reloading every user.
- **MJ-127:** server processes no longer load every user's notifications, settings, workspaces, applications and favorites into `UserInfoEngine`. On a server, `SetSetting` and `DeleteSetting` read the row from the database.
- **MJ-128:** each server keeps one serialized copy of the unfiltered `MJ_Metadata` dataset. It rechecks the dataset status every 5 s and rebuilds only when that changed.
- **MJ-130:** RunView cache fills from other servers are no longer sent to browsers as invalidations. Only data changes are sent, plus the `MJ_Metadata` dataset slots.
- **MJ-132:** magic-link redemption finds an existing user in the database, not only in this process's cache. It also spends the invite's use only when the account was provisioned, because provisioning and the use now commit in one transaction.

**Rolling upgrades.** A new setting, `cacheSettings.userCacheLegacyStampNotice`, defaults to `true`. With it on, every user change is also announced with the old reload notice, so servers on an earlier 6.2.x release keep reloading during a rolling upgrade. Servers on this release answer that notice by reloading only the users that changed. Once every MJAPI instance runs this release, set it to `false`, so that a user change no longer triggers a check on every server. An instance that is on neither this release nor AGU's 6.2.2 patch does not hear the per-user messages: until every server runs this release, it relies on the reload notice, or on its staleness check (`cacheSettings.userCacheCheckIntervalSeconds`) if that notice is off.
