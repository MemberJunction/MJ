---
"@memberjunction/core-entities-server": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/scheduling-engine-base": patch
"@memberjunction/server": patch
---

Add a dedicated `mj-scheduled-jobs-changed` cross-process invalidation channel so scheduled job creates, edits, and deletes from non-scheduler processes wake and reload the scheduler promptly, including saves through GraphQL and transaction groups; retry a failed subscribe or reload; prevent mid-run stale-cron `NextRunAt` overwrites, and expose `scheduledJobs.jobReconcileIntervalMs` in server configuration.
