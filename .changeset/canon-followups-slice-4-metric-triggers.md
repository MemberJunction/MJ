---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/integration-test-suite": minor
---

Implement Canon post-merge Slice 4 (metric triggers that tell someone): seed the `Canon Metric Trigger` notification type, enforce Metric-only concepts on create and update in `MJGraphMetricTriggerEntityServer`, forward scheduler `Context.ScheduledJobRunID` into trigger events, dispatch graph-`Read`-gated breach notifications (skipping non-readers and recording notified/skipped recipients and action execution as `RunAsUserID` on event details), confirm `MJ: Record Changes` graph `Read` isolation on trigger events, and expand unit + `IT228` integration coverage across SQL Server and PostgreSQL.
