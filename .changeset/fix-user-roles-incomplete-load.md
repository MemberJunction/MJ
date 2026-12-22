---
"@memberjunction/generic-database-provider": patch
---

Fail closed in `UserCache.LoadUsers` and `DatabaseWellKnownUserSource.querySystemUser` when the `vwUserRoles` read returns a non-array (`undefined`/`null`), instead of silently constructing cached `UserInfo` objects with `UserRoles: []`. This prevents transient incomplete role reads during startup or refresh from causing `ValidateRenderedQueryForExecution` to intermittently refuse permitted catalog queries with no denied entities listed (#6173).
