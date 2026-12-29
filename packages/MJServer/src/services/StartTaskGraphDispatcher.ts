/**
 * @fileoverview Boots the durable task-graph dispatcher inside MJServer.
 *
 * Phase 2 landed the dispatcher and the submission path but never started anything, so a submitted
 * graph persisted correctly and then sat in `Pending` forever. Submission being durable is only
 * half the promise — something has to *pick the work up*.
 *
 * The continuation deliverer is supplied here for the same reason the agent runner is: posting into
 * a conversation is a host concern the package deliberately refuses to know about.
 *
 * Registration of the package's Remote Operations is a separate concern handled by the generated
 * class-registration manifests (`ServerBootstrap` / `ServerBootstrapLite`), which import the
 * subclasses so their `@RegisterClass` decorators run. `LoadTaskGraphOperations` is called here
 * anyway as a cheap guard: a host that starts a dispatcher but never loaded a manifest would accept
 * submissions that route to the CodeGen contract-only base and silently do nothing.
 *
 * @module @memberjunction/server
 */
import { UserInfo } from '@memberjunction/core';
import { ShutdownRegistry } from '@memberjunction/global';
import {
    CombineTaskGraphObservers,
    LoadTaskGraphOperations,
    type ProviderFactory,
    TaskGraphDispatcher,
    WorkflowEnrollmentTaskGraphObserver,
} from '@memberjunction/task-graph';
import { TaskGraphPromptRunner } from './TaskGraphPromptRunner.js';
import sql from 'mssql';
import { DurableEntityActionRegistry } from '@memberjunction/actions-base';
import {
    CreateTaskGraphProviderFactory,
    IsSQLServerConnectionPool,
    type IndependentInstanceProvider,
} from './TaskGraphProviderFactory.js';
import { TaskGraphActionRunner } from './TaskGraphActionRunner.js';
import { TaskGraphAgentRunner } from './TaskGraphAgentRunner.js';
import { randomBytes } from 'node:crypto';
import { DurableEntityActionTaskSubmitter } from './DurableEntityActionTaskSubmitter.js';
import { TaskGraphContinuationDeliverer } from './TaskGraphContinuationDeliverer.js';
import { PubSubManager } from '../generic/PubSubManager.js';
import { TaskGraphFrameBroadcaster } from '../resolvers/TaskGraphFrameResolver.js';
import { CreateDefaultIsolationRunners } from './isolation/index.js';
import { RecoverQueuedGraphCallerNotifications, RegisterTaskGraphWorkQueueBridge } from './TaskGraphWorkQueueService.js';
import { TaskGraphDispatcherOverrides, type TaskGraphDispatcherSettings } from '../backgroundSweepConfigUnits.js';

/**
 * Starts one dispatcher for this process and returns it.
 *
 * The instance ID must be stable for the process lifetime and distinct per instance — it is what
 * lets reconciliation tell "my own orphaned work, reclaim it" from "another live instance's work,
 * leave it alone". `pid` plus hostname satisfies both: stable while the process lives, and never
 * reused by a peer.
 *
 * The dispatcher self-registers with `ShutdownRegistry`, so the caller does not wire teardown.
 */
/**
 * A per-process identity for the claim protocol.
 *
 * Host and pid are kept because they are what a human reads in a log; the random suffix is what
 * makes the value actually unique. Generated once per call, so a restart is a new instance — which
 * is correct: the previous process's claims should expire rather than be inherited.
 */
function defaultInstanceID(): string {
    const host = process.env.HOSTNAME ?? 'mjapi';
    const entropy = randomBytes(4).toString('hex');
    return `${host}-${process.pid}-${entropy}`;
}

function isProviderFactory(
    source: sql.ConnectionPool | IndependentInstanceProvider | ProviderFactory,
): source is ProviderFactory {
    return (
        !IsSQLServerConnectionPool(source) &&
        typeof source === 'object' &&
        source !== null &&
        'CreateProvider' in source &&
        typeof source.CreateProvider === 'function'
    );
}

export async function StartTaskGraphDispatcher(
    poolOrSource: sql.ConnectionPool | IndependentInstanceProvider | ProviderFactory,
    contextUser: UserInfo,
    instanceID?: string,
    settings: TaskGraphDispatcherSettings = {},
): Promise<TaskGraphDispatcher> {
    LoadTaskGraphOperations();

    const providerFactory = isProviderFactory(poolOrSource)
        ? poolOrSource
        : CreateTaskGraphProviderFactory(poolOrSource);
    const pubSub = PubSubManager.Instance.PubSubEngine;
    const dispatcher = new TaskGraphDispatcher(
        providerFactory,
        new TaskGraphAgentRunner(),
        contextUser,
        // A RANDOM SUFFIX, because host+pid is not unique in the deployments this runs in (C2).
        // `HOSTNAME` is not exported to child processes under systemd or pm2, and a containerised
        // process is routinely pid 1 — so two hosts default to the same `mjapi-1`. A shared instance
        // id defeats every `ClaimedBy=@me` guard at once: A's heartbeat renews B's lease, and A's
        // stale terminal write lands over B's live execution. An explicit `instanceID` still wins,
        // for hosts that have a real identity to supply.
        {
            InstanceID: instanceID ?? defaultInstanceID(),
            IsolationRunners: CreateDefaultIsolationRunners(),
            // mj.config `taskGraphDispatcher` / MJ_TASK_GRAPH_IDLE_MAX_BACKOFF_SECONDS. A split
            // api/worker deployment needs this: user actions run on an api replica, so no local wake
            // reaches this dispatcher and the idle-graph cap bounds how late they are seen.
            ...TaskGraphDispatcherOverrides(settings),
        },
        // Without this the dispatcher had nowhere to deliver: a finished graph logged its outcome,
        // marked itself delivered, and said nothing to the conversation that asked for it.
        new TaskGraphContinuationDeliverer(providerFactory, contextUser, pubSub),
        // Live signal. The broadcaster is supplied only when a PubSub engine exists — in a worker or
        // a test there is nobody to publish to. The workflow-enrollment observer is always present:
        // it keeps `MJ: Workflow Enrollments` (current step, Waiting/Active, settled status) in step
        // with the graphs journeys run, and costs nothing for graphs no enrollment owns.
        CombineTaskGraphObservers(
            pubSub ? new TaskGraphFrameBroadcaster(pubSub, true) : undefined,
            new WorkflowEnrollmentTaskGraphObserver(providerFactory, contextUser),
        ),
        // Action nodes — the third execution shape, beside agents and people. Durable After* entity
        // actions land as these.
        new TaskGraphActionRunner(),
        // Prompt nodes. Without this a Flow agent with a Prompt step submits and then
        // stalls on a task nothing can execute — which is why the shipped User Onboarding
        // Flow Agent could not run at all before this seam existed.
        new TaskGraphPromptRunner(),
    );
    // Tie background notification recovery directly to dispatcher shutdown BEFORE `dispatcher.Start()`
    // registers the dispatcher with `ShutdownRegistry`, so `ShutdownAll()`'s snapshot always drains
    // recovery even if shutdown starts while startup or recovery is in flight.
    let resolveRecoveryDone!: () => void;
    const recoveryDonePromise = new Promise<void>((resolve) => {
        resolveRecoveryDone = resolve;
    });
    const unregisterRecoveryParticipant = dispatcher.RegisterShutdownParticipant(() => recoveryDonePromise);

    if (ShutdownRegistry.Instance.IsShuttingDown) {
        unregisterRecoveryParticipant();
        resolveRecoveryDone();
        return dispatcher;
    }

    try {
        await dispatcher.Start();
    } catch (err) {
        unregisterRecoveryParticipant();
        resolveRecoveryDone();
        throw err;
    }
    // If Stop() or ShutdownAll() landed during Start(), do not launch background notification
    // recovery or register a durable submitter against a stopped/shutting-down dispatcher.
    if (!dispatcher.IsRunning || ShutdownRegistry.Instance.IsShuttingDown) {
        unregisterRecoveryParticipant();
        resolveRecoveryDone();
        return dispatcher;
    }
    // Idempotent. Also registered on EVERY node by StartWorkflowEnrollmentLifecycle (server startup),
    // together with the EngagementEvent goal-exit listener — API-only and PostgreSQL hosts accept
    // enrollments and save engagement events too, so neither may depend on this dispatcher booting.
    RegisterTaskGraphWorkQueueBridge();
    void (async () => {
        if (!dispatcher.IsRunning || ShutdownRegistry.Instance.IsShuttingDown) return;
        const recoveryProvider = await providerFactory.CreateProvider();
        try {
            if (!dispatcher.IsRunning || ShutdownRegistry.Instance.IsShuttingDown) return;
            await RecoverQueuedGraphCallerNotifications(recoveryProvider, contextUser);
        } finally {
            try {
                await providerFactory.ReleaseProvider?.(recoveryProvider);
            } catch {
                // Best-effort cleanup
            }
        }
    })().catch((err) => {
        console.warn(`[TaskGraphWorkQueue] Notification recovery skipped: ${err instanceof Error ? err.message : String(err)}`);
    }).finally(() => {
        unregisterRecoveryParticipant();
        resolveRecoveryDone();
    });

    // Registered only AFTER the dispatcher is running, and only here. A submitter without a
    // dispatcher writes Task rows nobody picks up — strictly worse than staying inline, because the
    // work is now both undone and invisible in the place it used to be logged.
    DurableEntityActionRegistry.Instance.Register(new DurableEntityActionTaskSubmitter(providerFactory));

    return dispatcher;
}
