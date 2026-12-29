---
"@memberjunction/scheduling-engine": patch
---

Fix concurrency bugs in `SchedulingEngine`:

- `skipMissedRuns` now returns without advancing `NextRunAt` when another holder owns the job's lock, holds the acquired lock across `advancePastMissedRuns`, and persists `NextRunAt` through `spSetScheduledJobNextRunAt` instead of full-entity `Save()` so live lock columns are never overwritten.
- `StartPolling` now guards concurrent and re-entrant startup calls (such as `JobsChanged$` emitted by `initializeNextRunTimes`) and clears any existing polling timer before arming a new one, preventing leaked duplicate polling loops.
- `StopPolling({ waitForInflight: true })` now awaits in-progress `DispatchScheduledJobs` passes and in-flight jobs even if `isPolling` was already cleared, and `DispatchScheduledJobs` re-checks `acceptingDispatches` across its `await` points (releasing any newly acquired lock before exiting) so jobs cannot launch after shutdown drain returns.
- `StopPolling` during startup now cancels that startup completely: a later `StartPolling` begins a fresh one, and the cancelled one neither subscribes to job changes nor writes `NextRunAt`. A job-change notification that is still being handled at shutdown no longer restarts polling.
- `StartPolling` seeds `NextRunAt` for jobs activated while it is starting, so they do not wait for another change to become due.
- Missing-driver records are not written once shutdown has begun.
