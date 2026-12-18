---
"@memberjunction/scheduling-engine": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/server": patch
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
---

A scheduled job whose driver class is not registered on a server is left alone by that server: no lock, no failed run, no move of `NextRunAt`. It runs as soon as a server with the driver is live. If no server has run it after `scheduledJobs.missingDriverGraceMinutes` (default 6 hours), one failed run and its notification record the missing driver. "Execute Scheduled Job Now" refuses such a job. The deferred-message sweep no longer claims, and so no longer fails, messages whose principal driver is not registered; it checks the principals in the database first, so a change made by a migration counts. A blank principal `DriverClass` now means the default driver, not the last one registered. In addition, the activity worker logs a missing principal driver instead of skipping its hook silently.
