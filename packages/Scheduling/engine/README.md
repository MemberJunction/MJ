# @memberjunction/scheduling-engine

Server-side execution engine for MemberJunction scheduled jobs. Extends `SchedulingEngineBase` with cron evaluation, plugin-based job execution, distributed locking, notification management, and polling lifecycle control.

## Architecture

```mermaid
graph TD
    subgraph "@memberjunction/scheduling-engine"
        A[SchedulingEngine] --> B[CronExpressionHelper]
        A --> C[NotificationManager]
        A --> D[Plugin System]
        D --> E[BaseScheduledJob]
        E --> F[AgentScheduledJobDriver]
        E --> G[ActionScheduledJobDriver]
    end

    subgraph "Execution Flow"
        H[Polling Timer] --> I{Jobs Due?}
        I -->|Yes| J[Acquire Lock]
        J --> K[Execute Plugin]
        K --> L[Record Run]
        L --> M[Send Notifications]
        M --> N[Update Stats]
        N --> O[Release Lock]
        I -->|No| H
    end

    subgraph "Base Layer"
        P["SchedulingEngineBase<br/>(Metadata Cache)"]
    end

    A -->|extends| P

    style A fill:#2d6a9f,stroke:#1a4971,color:#fff
    style B fill:#7c5295,stroke:#563a6b,color:#fff
    style C fill:#7c5295,stroke:#563a6b,color:#fff
    style E fill:#2d8659,stroke:#1a5c3a,color:#fff
    style F fill:#b8762f,stroke:#8a5722,color:#fff
    style G fill:#b8762f,stroke:#8a5722,color:#fff
    style P fill:#2d6a9f,stroke:#1a4971,color:#fff
```

## Overview

**Server-side only.** This engine handles the complete lifecycle of scheduled job execution:

- **Cron Evaluation**: Parses cron expressions to determine which jobs are due for execution
- **Plugin Architecture**: Each job type has a registered `BaseScheduledJob` driver class
- **Distributed Locking**: Token-based locking for multi-server environments with stale lock detection. Atomic compare-and-swap via dedicated stored procedures (`spAcquireScheduledJobLock`, `spReleaseScheduledJobLockIfTokenMatches`).
- **Concurrency Modes**: `Concurrent`, `Queue`, or `Skip` for overlapping executions
- **Bounded Concurrency**: `MaxConcurrentJobs` (default 5) caps simultaneous in-flight jobs across the engine; configurable via `scheduledJobs.maxConcurrentJobs`
- **Polling Lifecycle**: Adaptive polling interval with `StartPolling()` / `StopPolling()`. As of v5.39 the poll loop dispatches jobs without awaiting completion — a single hung job no longer stalls the scheduler. See [Operational notes](#operational-notes-v539) below.
- **Notifications**: Configurable notifications on success, failure, or both
- **Statistics Tracking**: Automatic update of RunCount, SuccessCount, FailureCount, and timing metrics
- **Built-in Drivers**: `AgentScheduledJobDriver` for AI agents, `ActionScheduledJobDriver` for MJ Actions

## Installation

```bash
npm install @memberjunction/scheduling-engine
```

## Usage

### Starting the Scheduler

```typescript
import { SchedulingEngine } from '@memberjunction/scheduling-engine';

const engine = SchedulingEngine.Instance;
await engine.Config(false, contextUser);

// Start continuous polling (async since v5.39 — must be awaited)
await engine.StartPolling(contextUser);

// Stop polling on server shutdown. Graceful drain waits for currently-dispatched
// jobs to settle, bounded by maxWaitMs so a hung job can't hang shutdown.
await engine.StopPolling({ waitForInflight: true, maxWaitMs: 30_000 });
```

### Manual Job Execution

```typescript
// Execute all due jobs
const runs = await engine.ExecuteScheduledJobs(contextUser);
console.log(`Executed ${runs.length} scheduled jobs`);

// Execute a specific job immediately
const run = await engine.ExecuteJob(jobId, contextUser);
```

### Creating Custom Job Drivers

```typescript
import { BaseScheduledJob, ScheduledJobExecutionContext } from '@memberjunction/scheduling-engine';
import { ScheduledJobResult } from '@memberjunction/scheduling-base-types';
import { RegisterClass } from '@memberjunction/global';

@RegisterClass(BaseScheduledJob, 'ScheduledJobCustom')
export class CustomScheduledJobDriver extends BaseScheduledJob {
    async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.parseConfiguration(context.Schedule);

        // Custom job logic here
        await this.doWork(config);

        return {
            Success: true,
            Details: { processedItems: 42 }
        };
    }
}
```

## Components

### SchedulingEngine

The main singleton engine that extends `SchedulingEngineBase` with execution capabilities.

### BaseScheduledJob

Abstract base class for all job drivers. Provides:
- `Execute()` -- abstract method for job-specific logic
- `parseConfiguration()` -- type-safe configuration parsing from JSON
- `FormatNotification()` -- customizable notification content generation
- `ValidateConfiguration()` -- configuration validation before execution

### Built-in Drivers

| Driver | Job Type | Description |
|--------|----------|-------------|
| `AgentScheduledJobDriver` | Agent | Executes AI agents with configurable conversations and payloads |
| `ActionScheduledJobDriver` | Action | Executes MJ Actions with static or SQL-based parameter values |
| `RecordProcessScheduledJobDriver` | Run Record Process | Runs a `MJ: Record Processes` definition over its scoped record set |
| `IntegrationSyncScheduledJobDriver` | Integration Sync | Runs an integration's sync on a schedule |
| `IntegrationDiscoveryScheduledJobDriver` | Integration Discovery | Discovers new integration entities on a schedule |
| `UserRoutineDispatcherDriver` | User Routine Dispatcher | Dispatches due user routines |
| `AgentRunSweepScheduledJobDriver` | Agent Run Sweep | Force-fails agent runs orphaned by a dead process |
| `ActionLogRetentionScheduledJobDriver` | Action Log Retention | Purges expired `MJ: Action Execution Logs` rows, bounded per run |

#### Action Log Retention

`Action.RetentionPeriod` (days; `NULL` = indefinite) is stamped onto each execution-log row **when the
run starts**, so retention is decided at write time — editing an action's retention changes what is
kept going forward rather than retroactively deleting history written under the previous policy.

This driver enforces it. It is opt-in like the sweep: shipping the job type activates nothing until
someone creates a `MJ: Scheduled Job` of it with a cron expression.

```json
{ "DefaultRetentionDays": 90, "MaxDeletesPerRun": 5000 }
```

Both fields are optional. Omitting `DefaultRetentionDays` means rows with **no** retention are kept
indefinitely — `NULL` is what the schema calls indefinite, and a purge job that invented a lifetime
for it would destroy history with nothing left to notice by. `MaxDeletesPerRun` defaults to 5000 so a
first run against a long-neglected table cannot become an unbounded transaction; the run drains
oldest-first over successive runs and reports `ReachedCap: true` when it stopped at the ceiling rather
than because it was finished.

### CronExpressionHelper

Utility for parsing and evaluating cron expressions using `cron-parser`.

### `RunImmediatelyIfNeverRun` Flag

Each `MJ: Scheduled Jobs` row now has a `RunImmediatelyIfNeverRun` boolean (v5.38). When `true` AND `LastRunAt IS NULL`, `SchedulingEngine.initializeNextRunTimes()` sets `NextRunAt = now()` instead of the next cron tick, so a freshly-seeded job runs on the next polling cycle rather than waiting up to a full cron interval (e.g., 24h for a daily job) for its first run.

Use this for seed metadata that should run as soon as it's installed (data backfills, initial syncs like Entity Vector Sync, etc.). The flag is a no-op once the job has run at least once — subsequent restarts follow the cron schedule normally.

### NotificationManager

Manages notification delivery based on job configuration (on success, failure, or both).

## Operational notes (v5.39+)

The v5.39 release decoupled the poll loop from job execution to fix a bug where a single hung `plugin.Execute()` would stall the entire scheduler until process restart (GH #2736). The design doc for the full rationale is at [`plans/scheduled-job-engine-decoupling.md`](../../../plans/scheduled-job-engine-decoupling.md). The summary below covers what operators and integrators need to know.

### Polling architecture

The poll loop calls `DispatchScheduledJobs(contextUser)`, which:

1. **Sweeps** stale in-flight entries (jobs whose DB lease has expired) — untracks them so their concurrency slot is freed, counts the abandoned run as failed and moves the job to its next occurrence, and fire-and-forget abandons their orphaned `Status='Running'` run records. The sweep is decoupled from `isJobDue` and from the cap; it runs unconditionally at the top of every poll.
2. **Dispatches** each due job under a cap (`MaxConcurrentJobs`, default 5), atomically acquiring its lock via `spAcquireScheduledJobLock`. A job this process is still running is skipped, whatever its entry says (see [Job-list refresh](#job-list-refresh)). Dispatched jobs run in the background; the poll loop returns immediately so the next poll fires on schedule.

Jobs that legitimately fail (throw) still recover via the existing try/catch in `executeJobWithLock`. The lock release uses `spReleaseScheduledJobLockIfTokenMatches` — atomic and token-checked, so a stale holder's late settlement after lease expiry can't clobber a fresh holder's lock.

### Cap and lease semantics

**`MaxConcurrentJobs` is a SOFT cap.** Under concurrent poll bodies overlapping, the cap may be transiently exceeded by a small amount bounded by the overlap count (typically 1–2). This is acceptable because:

- The cap exists to bound order-of-magnitude fan-out, not to enforce an exact integer count.
- The atomic lock sproc guarantees no same-job double-dispatch even under overshoot.
- Steady-state behavior holds at the configured cap.

If you need a hard ceiling, set `MaxConcurrentJobs` slightly below your true limit.

**Tuning guidance:**

- **Raise the cap** when scheduled work backs up despite plenty of headroom — many short, lightweight jobs.
- **Lower the cap** on memory / DB connection / rate-limit pressure, or when each job spawns heavy work (agent runs, LLM calls).
- **Shorten the lease** (`LeaseTimeoutMs` / `LeaseTimeoutMinutes`) to reduce the worst-case starvation window (see below), but never below the maximum runtime of any legitimate job — premature reclaim counts a healthy long job as failed and lets its next occurrence start while it is still running.

Configure via MJServer's `scheduledJobs` config block:

```javascript
// mj.config.cjs
module.exports = {
    scheduledJobs: {
        enabled: true,
        systemUserEmail: 'system@example.com',
        maxConcurrentJobs: 10,           // default 5
        defaultLockTimeout: 5 * 60_000,  // default 600000 (10 min)
        missingDriverGraceMinutes: 720,  // default 360 (6 h); see "Jobs whose driver is missing"
    },
    // ...
};
```

`MJServer/services/ScheduledJobsService` reads these on startup and applies them to the engine via `MaxConcurrentJobs` and `LeaseTimeoutMs` setters.

### Residual starvation window

This fix eliminates the unbounded scheduler stall but does NOT eliminate all starvation scenarios. If **`≥ MaxConcurrentJobs` jobs hang simultaneously** within a single lease window, other scheduled work is starved until at least one lease expires and the sweep reclaims its slot.

With defaults (`MaxConcurrentJobs=5`, lease=10 min), the worst-case starvation is **~10 minutes** — dramatically improved from the original "stalled until process restart," but not zero. Mitigations:

- Raise `MaxConcurrentJobs` so healthy jobs have headroom while zombies hold slots.
- Shorten `LeaseTimeoutMs` to accelerate reclaim (subject to the constraint above).
- **Heartbeat from your plugin** to replace the fixed lease with liveness — see the next section (GH #2749).
- Bound `plugin.Execute()` in your job plugins — the structural cure, tracked as a follow-up.

### Heartbeat-based lease renewal (#2749)

The fixed lease is a blunt instrument: it's an absolute-clock deadline set at acquire time, blind to whether a job is actually making progress. A job that hangs at minute 1 still holds its slot until the lease expires; a healthy long job that legitimately needs longer than the lease gets reclaimed mid-flight.

The cure is **liveness**. A running plugin periodically calls `context.heartbeat()` to push its lock's `ExpectedCompletionAt` forward. A job that *stops* beating becomes reclaimable by the existing sweep shortly after its last beat — regardless of absolute clock time. The sweep itself is unchanged; heartbeating simply keeps a healthy job's `ExpectedCompletionAt` ahead of `now`.

```typescript
async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
    for (const batch of batches) {
        await this.processBatch(batch);
        // Signal forward progress. Safe to call every iteration — it self-throttles.
        await context.heartbeat?.();
    }
    return { Success: true };
}
```

**The contract:**

- **Opt-in.** A plugin that never calls `heartbeat()` keeps today's fixed acquire-time lease behavior. Nothing breaks.
- **Self-throttling.** Call it on every loop iteration / progress tick if you like — an effective DB write happens at most once per ~5 minutes (`HEARTBEAT_INTERVAL_MS`); the rest are cheap no-ops.
- **Never throws.** It swallows and logs its own errors, so `void context.heartbeat?.()` fire-and-forget is safe. A best-effort renewal must never fault the actual job.
- **No-op in `Concurrent` mode** — there's no lock to extend.

**Why the engine does NOT auto-heartbeat.** It would be tempting to renew the lease automatically at every `await` boundary. We deliberately don't: an auto-beat would keep renewing the lease *while a plugin is wedged in `await something()`* — masking exactly the hang we want to detect. Renewal MUST be driven by the plugin's own forward progress.

**Constants & interaction with the sweep.** Each effective beat sets `ExpectedCompletionAt = now + HEARTBEAT_LEASE_MS` (6 min — one minute larger than the 5-min throttle window, so a healthy on-schedule job never lets its lease lapse). The renewal is atomic and token-checked via `spExtendScheduledJobLease`: if another holder has already reclaimed the lease, the beat no-ops (logged as a slot handoff) rather than stomping the fresh holder's lock — the same lost-mutex protection as the release sproc.

**Operator footgun.** Heartbeating deliberately *shortens* the effective reclaim window: `HEARTBEAT_LEASE_MS` (6 min) is independent of and smaller than the default 10-min acquire-time lease. That's intended — a tighter reclaim window in exchange for liveness. If you configure a long `LeaseTimeoutMinutes` *and* the job heartbeats, the effective reclaim window collapses to ~6 min. This is not a bug.

**When to reach for `MaxRuntimeMinutes` instead.** Heartbeating requires a place to beat from — a loop, a progress callback, a per-step boundary. A job whose work is a *single long-running call* (one slow synchronous action, a long external request) has no such boundary and can't beat mid-flight. For those, set the job's `MaxRuntimeMinutes` column: it bumps the acquire-time lease to `max(default, MaxRuntimeMinutes)` (it only ever *extends* the default, never shrinks it) so the sweep doesn't reclaim the slot before the call can finish.

**Built-in driver coverage.** All three shipped drivers opt in: the Agent driver beats per agent step (via `onProgress`), the Integration Sync driver beats per sync batch, and the Action driver beats per parameter prepared plus once right before `RunAction` (a single long action still needs `MaxRuntimeMinutes` — that's the documented caveat above).

### Leaked promise behavior

When the sweep reclaims a hung job's lease:

1. The hung `executeJobWithLock` Promise stays in memory. JavaScript doesn't support Promise cancellation; the executing async function still holds the promise alive via its suspended `await`.
2. Each leaked promise holds: the plugin instance, execution context, run entity, and any closures the plugin captured (typically single-digit MB).
3. Bounded by the count of distinct hanging jobs. Process restart on deploy clears them.
4. **Operational signal**: each sweep emits a `[sweep] Untracking inflight job <name>` log line. A spike in these is a canary for a misbehaving plugin — wire to monitoring if hangs are a concern.
5. **Orphaned run records are NOT leaked.** The sweep marks them `Status='Failed'` with an explanatory message via `abandonOrphanedRunRecords`. The DB litter pattern (phantom `Running` rows accumulating over months) is prevented going forward.
6. **The job moves on.** The swept run counts as a failed run (`RunCount`, `FailureCount`) and the job's `NextRunAt` moves to its next occurrence, so the job is retried at its next scheduled time rather than re-dispatched by the tick that swept it (and every lease interval after). A run is counted once: if the hung execution settles later, its run record is updated as before but its statistics are not counted again, and a run that finished just as the sweep looked is not counted as failed.

`Promise.race([plugin.Execute(), timeout])` does NOT solve the leak — `Promise.race` returns when the timeout wins, but the underlying `plugin.Execute()` promise is still alive. Same heap leak, different surface. Worker-thread isolation would let us terminate a hung plugin's execution context, but that's a multi-week design effort tracked separately.

### Jobs whose driver is missing

Job rows and the code that runs them arrive separately. An upgrade or an Open App install writes a new job type and an Active job to the database, and the server still running the previous build picks the job up before it has the driver class. In a fleet with mixed builds, the same is true of any server that is behind.

A server runs only the jobs it has a driver for. It decides that before it touches the job:

- **It leaves the job alone.** No lock, no run row, no queue record, and `NextRunAt` stays where it is, so a server that has the driver runs the job, and the job's `MissedRunPolicy` decides about the time in between. No manual step is needed after the deploy.
- **It logs the job once**, with the missing `DriverClass` and the classes that are registered.
- **After a grace period it records the problem once.** If the occurrence is still waiting after `scheduledJobs.missingDriverGraceMinutes` (default 6 hours), and no server has started a run for it, one `Failed` run is written with the reason, and the job's normal failure notification is sent. This is how a typo in `DriverClass` or a package missing from the build shows up. The run row is the record, so a restart or a second server does not write another. A job whose `EndAt` passes first is recorded at that point, before it expires.
- **Run Now is refused** with the same reason. `MissingDriverReason(job)` answers the question for other callers.

Known limit: in a fleet where only some servers have the driver, and that driver is work-gated (`NextWorkDueAt`), the job can wait longer than the grace period because it has nothing to do. A server without the driver cannot tell the difference and records it.

### Job-list refresh

The engine loads the job list at `StartPolling` and again on every `MJ: Scheduled Jobs` change it hears about: a save in this process, a cache event from another server, or a message on the `mj-scheduled-jobs-changed` Redis channel. Every process publishes on that channel after a job save or delete commits, so a sleeping scheduler reloads and re-arms its timer at once. If the subscribe or the reload fails, the scheduler retries it after 5 seconds, then at doubling intervals up to 5 minutes. Rows written without an event (raw SQL, a script, another process without Redis) are found by a check that runs on polling ticks, at most every `JobReconcileIntervalMs` (default 5 minutes).

A reload can land in the middle of a run: any `ScheduledJob` save (`advancePastMissedRuns`, `expireFinishedJobs`, a schedule toggle) fires `OnJobChanged` → `Config(true)`, which replaces the job entities with ones read from the database, still carrying the running job's pre-run `NextRunAt`. Two rules keep that from producing a second run. A job this process is still running is never dispatched again by it, whatever its entry says. And when the run finishes, its statistics and new `NextRunAt` are applied to the live `ScheduledJobs` entry as well as to the object the run started with (the stats sproc raises no entity event, so nothing else would correct the entry). If the cron or time zone was edited during the run, a future `NextRunAt` saved with that edit is kept, even when the job was also paused; otherwise the next occurrence of the new schedule is stored. An edited cron that is not valid falls back to the schedule the run started with.

### Graceful shutdown

`StopPolling({ waitForInflight, maxWaitMs })` lets shutdown wait for dispatched jobs to settle:

- `waitForInflight: true` — awaits `Promise.allSettled` on all tracked promises.
- `maxWaitMs` — bounds the wait so a zombie can't block shutdown indefinitely (recommended in production; `ScheduledJobsService.Stop()` uses 30s by default).
- Default (no opts) — preserves the prior fire-and-forget behavior; tasks may continue running in the background while the process exits.

## Dependencies

| Package | Purpose |
|---------|---------|
| `@memberjunction/scheduling-engine-base` | Base engine with metadata caching |
| `@memberjunction/scheduling-base-types` | Shared type definitions |
| `@memberjunction/core` | Metadata, RunView, logging |
| `@memberjunction/core-entities` | Entity types |
| `@memberjunction/global` | Class factory, RegisterClass |
| `@memberjunction/ai-agents` | AI agent execution |
| `@memberjunction/actions` | MJ Action execution |
| `cron-parser` | Cron expression evaluation |

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.

## Related Guides

- [User Routines Guide](../../../guides/USER_ROUTINES_GUIDE.md)
- [Work Queue Consumer Guide](../../../guides/WORK_QUEUE_CONSUMER_GUIDE.md)
