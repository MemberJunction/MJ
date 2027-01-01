---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/notifications": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
---

Native OS Notifications PR 1: dual-DB schema (SQL Server + PostgreSQL) and server core for separate Desktop/Browser OS vs Mobile Push channels (A1), widened `UserPushDevice.DeviceToken` (`NVARCHAR(1000)` / `VARCHAR(1000)`) with SHA-256 `TokenHash` unique indexing and per-device privacy mode, lock-screen privacy projection with org minimum floor (A4), quiet hours / pause evaluation, cross-device active-presence smart suppression with 60s High/NeedsAction mobile deferral (A5), enriched `UserNotificationPushBridge` create/read/complete sync, and automatic push-device revocation on user deactivation.
