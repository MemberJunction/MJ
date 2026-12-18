---
"@memberjunction/scheduling-engine": patch
---

Fix three concurrency bugs in `SchedulingEngine`:

- `skipMissedRuns` now returns without advancing `NextRunAt` when another holder owns the job's lock, holds the acquired lock across `advancePastMissedRuns`, and persists `NextRunAt` through `spSetScheduledJobNextRunAt` instead of full-entity `Save()` so live lock columns are never overwritten.
- `StartPolling` now guards concurrent and re-entrant startup calls (such as `JobsChanged$` emitted by `initializeNextRunTimes`) and clears any existing polling timer before arming a new one, preventing leaked duplicate polling loops.
- `StopPolling({ waitForInflight: true })` now awaits in-progress `DispatchScheduledJobs` passes and in-flight jobs even if `isPolling` was already cleared, and `DispatchScheduledJobs` re-checks `acceptingDispatches` across its `await` points (releasing any newly acquired lock before exiting) so jobs cannot launch after shutdown drain returns.
