import { randomUUID } from 'node:crypto';
import { LogError, LogStatus } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { SubstrateSandboxOptions } from '../types.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    MapSnapshotFidelityToWire,
} from '../substrate/SubstrateControlClient.js';
import {
    ISandboxProvider,
    SandboxCheckpointResult,
    SandboxConfig,
    SandboxFinalizeOutcome,
    SandboxHandle,
    SandboxProviderCapabilities,
    WorkspaceKey,
} from './ISandboxProvider.js';
import { SandboxExecutor } from './SandboxExecutor.js';
import { SubstrateExecExecutor } from './SubstrateExecExecutor.js';

/** Workspace path inside Agent Substrate workload containers. */
const SUBSTRATE_WORKSPACE_PATH = '/workspace';

/** Default Substrate atespace when not configured. */
export const DEFAULT_SUBSTRATE_ATESPACE = 'mj-default';

/** Default Golden Snapshot ActorTemplate for harness workloads. */
export const DEFAULT_SUBSTRATE_ACTOR_TEMPLATE = 'mj-harness-sandbox';

/** Default warm idle TTL budget in seconds (5–10 min Day-1 baseline before suspend). */
export const DEFAULT_SUBSTRATE_WARM_IDLE_TTL_SECONDS = 300; // 5-minute default warm idle TTL budget

/** Active status of an MJ Agent Run bound to a Substrate Actor. */
export type SubstrateActorRunStatus = 'Running' | 'Suspended' | 'Completed' | 'Failed' | 'Cancelled';

/** Record binding a Substrate Actor `(atespace, actorName)` to an MJ Agent Run and User. */
export interface SubstrateActorBinding {
    Atespace: string;
    ActorName: string;
    RunId: string;
    AgentId: string;
    UserId?: string;
    Status: SubstrateActorRunStatus;
    ProvisionedAt: string;
    LastColdStartMs?: number;
    LastResumeMs?: number;
    LastCheckpointTag?: string;
    LastCheckpointError?: string;
}

/** Active exclusive lease held by a run on a Substrate workspace actor. */
export interface SubstrateWorkspaceLease {
    LeaseId: string;
    Atespace: string;
    ActorName: string;
    RunId: string;
    AcquiredAt: string;
}

interface PendingLeaseWaiter {
    RunId: string;
    Resolve: (lease: SubstrateWorkspaceLease) => void;
}

interface ParsedCleanupToken {
    atespace: string;
    actorName: string;
    ateApiAddress: string;
    leaseId?: string;
    runId?: string;
    warmIdleTtlSeconds?: number;
    isFork?: boolean;
}

/**
 * In-process registry mapping Substrate Actors to active MJ Agent Runs and coordinating
 * exclusive workspace leases across concurrent acquisitions.
 *
 * Uses MJ's standard {@link BaseSingleton} (`GetGlobalObjectStore()`) so bundler module
 * duplication never splits actor bindings or lease coordination.
 */
export class SubstrateActorRegistry extends BaseSingleton<SubstrateActorRegistry> {
    private readonly bindings = new Map<string, SubstrateActorBinding>();
    private readonly activeLeases = new Map<string, SubstrateWorkspaceLease>();
    private readonly leaseWaiters = new Map<string, PendingLeaseWaiter[]>();

    public constructor() {
        super();
    }

    public static get Instance(): SubstrateActorRegistry {
        return SubstrateActorRegistry.getInstance<SubstrateActorRegistry>();
    }

    /** Creates an isolated registry instance for deterministic unit tests. */
    public static CreateIsolatedInstance(): SubstrateActorRegistry {
        return new SubstrateActorRegistry();
    }

    public Register(binding: SubstrateActorBinding): void {
        this.bindings.set(this.keyOf(binding.Atespace, binding.ActorName), { ...binding });
    }

    public Lookup(atespace: string, actorName: string): SubstrateActorBinding | undefined {
        const entry = this.bindings.get(this.keyOf(atespace, actorName));
        return entry ? { ...entry } : undefined;
    }

    public UpdateStatus(
        atespace: string,
        actorName: string,
        status: SubstrateActorRunStatus,
        patch?: Partial<Pick<SubstrateActorBinding, 'LastCheckpointTag' | 'LastCheckpointError'>>,
    ): void {
        const key = this.keyOf(atespace, actorName);
        const existing = this.bindings.get(key);
        if (existing) {
            this.bindings.set(key, { ...existing, ...patch, Status: status });
        }
    }

    public RecordCheckpointError(atespace: string, actorName: string, errorMessage: string): void {
        const key = this.keyOf(atespace, actorName);
        const existing = this.bindings.get(key);
        if (existing) {
            this.bindings.set(key, { ...existing, LastCheckpointError: errorMessage });
        }
    }

    public Delete(atespace: string, actorName: string): void {
        this.bindings.delete(this.keyOf(atespace, actorName));
    }

    public GetActiveLease(atespace: string, actorName: string): SubstrateWorkspaceLease | undefined {
        const lease = this.activeLeases.get(this.keyOf(atespace, actorName));
        return lease ? { ...lease } : undefined;
    }

    /**
     * Acquires an exclusive workspace lease for `(atespace, actorName)`.
     * - `concurrency === 'fail'`: immediately throws when another run holds the workspace.
     * - `concurrency === 'queue'`: waits in FIFO order until the active lease releases.
     */
    public async AcquireLease(
        atespace: string,
        actorName: string,
        runId: string,
        concurrency: 'queue' | 'fail',
    ): Promise<SubstrateWorkspaceLease> {
        const key = this.keyOf(atespace, actorName);
        const existing = this.activeLeases.get(key);
        if (!existing) {
            const lease = this.createLease(atespace, actorName, runId);
            this.activeLeases.set(key, lease);
            return { ...lease };
        }
        if (concurrency === 'fail') {
            throw new Error(
                `Substrate workspace ${atespace}/${actorName} is currently locked by run '${existing.RunId}' (Concurrency='fail').`,
            );
        }
        return new Promise<SubstrateWorkspaceLease>((resolve) => {
            const queue = this.leaseWaiters.get(key) ?? [];
            queue.push({ RunId: runId, Resolve: resolve });
            this.leaseWaiters.set(key, queue);
        });
    }

    /** Returns `true` when `leaseId` matches the currently active lease for `(atespace, actorName)`. */
    public IsLeaseOwner(atespace: string, actorName: string, leaseId: string): boolean {
        const active = this.activeLeases.get(this.keyOf(atespace, actorName));
        return active?.LeaseId === leaseId;
    }

    /**
     * Releases the active lease if (and only if) `leaseId` still owns it, handing ownership to
     * the next queued waiter in FIFO order when present.
     */
    public ReleaseLease(atespace: string, actorName: string, leaseId: string): boolean {
        const key = this.keyOf(atespace, actorName);
        const active = this.activeLeases.get(key);
        if (!active || active.LeaseId !== leaseId) {
            return false;
        }
        const queue = this.leaseWaiters.get(key);
        const nextWaiter = queue?.shift();
        if (queue && queue.length === 0) {
            this.leaseWaiters.delete(key);
        }
        if (nextWaiter) {
            const nextLease = this.createLease(atespace, actorName, nextWaiter.RunId);
            this.activeLeases.set(key, nextLease);
            nextWaiter.Resolve({ ...nextLease });
        } else {
            this.activeLeases.delete(key);
        }
        return true;
    }

    public Clear(): void {
        this.bindings.clear();
        this.activeLeases.clear();
        this.leaseWaiters.clear();
    }

    private createLease(atespace: string, actorName: string, runId: string): SubstrateWorkspaceLease {
        return {
            LeaseId: randomUUID(),
            Atespace: atespace,
            ActorName: actorName,
            RunId: runId,
            AcquiredAt: new Date().toISOString(),
        };
    }

    private keyOf(atespace: string, actorName: string): string {
        return `${atespace}/${actorName}`;
    }
}

/**
 * Computes a deterministic, DNS-1123 compliant Substrate Actor name (`<= 63` chars, lowercase
 * alphanumeric + hyphens) from a `WorkspaceKey`.
 */
export function BuildSubstrateActorName(key: WorkspaceKey): string {
    switch (key.Scope) {
        case 'run':
            return finalizeDnsLabel(`run-${normalizeSegment(key.RunId, 48)}`);
        case 'agent':
            return finalizeDnsLabel(`agent-${normalizeSegment(key.AgentId, 48)}`);
        case 'agent-user':
            return finalizeDnsLabel(
                `au-${normalizeSegment(key.AgentId, 24)}-${normalizeSegment(key.UserId ?? 'anon', 24)}`,
            );
    }
}

/** Computes a unique DNS-1123 compliant Substrate Actor name for a copy-on-write forked branch. */
export function BuildForkedSubstrateActorName(key: WorkspaceKey): string {
    return finalizeDnsLabel(
        `fork-${normalizeSegment(key.RunId, 28)}-${normalizeSegment(key.AgentId, 20)}`,
    );
}

function normalizeSegment(raw: string, maxLen: number): string {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
    const sliced = cleaned.slice(0, maxLen).replace(/-+$/g, '');
    return sliced.length > 0 ? sliced : 'default';
}

function finalizeDnsLabel(label: string): string {
    const trimmed = label.slice(0, 63).replace(/-+$/g, '');
    return trimmed.length > 0 ? trimmed : 'actor';
}

/** Constructor options for {@link SubstrateSandboxProvider}. */
export interface SubstrateSandboxProviderOptions {
    defaults?: SubstrateSandboxOptions;
    /** Optional control-plane client seam (for unit tests or custom gRPC transport). */
    controlClient?: ISubstrateControlClient;
    /** Optional executor factory seam (for unit tests). */
    executorFactory?: (atespace: string, actorName: string, routerUrl: string) => SandboxExecutor;
    /** Optional actor registry override (defaults to `SubstrateActorRegistry.Instance`). */
    actorRegistry?: SubstrateActorRegistry;
}

/**
 * Agent Substrate (`agent-substrate/substrate`) implementation of {@link ISandboxProvider}.
 *
 * Lifecycle, checkpointing, and copy-on-write guarantees:
 * - Exclusive per-workspace leases (`queue` / `fail`) with ownership checks on `Finalize`.
 * - Compensating `DeleteActor` rollback on provisioning failure for newly created actors while
 *   preserving pre-existing durable actors.
 * - Confirmed hibernation checkpoints (`CreateHibernationCheckpoint`): versioned tag names
 *   (`await-<run>-v<n>`), synchronous suspend before `CreateTag`, registry updated to `'Suspended'`
 *   ONLY after both RPCs succeed, and explicit error propagation on failure so callers can retry.
 * - Step-boundary checkpoints (`CheckpointStep`): synchronizes registry state accurately and
 *   resumes the actor by default (`ResumeAfterCheckpoint: true`) so the next step executes cleanly.
 * - Copy-on-write forking (`Concurrency: 'fork'`): requires a concrete `SourceSnapshotTag` and
 *   gives forks an independent ephemeral lifetime (`Ephemeral: true`) so abandoned or cancelled
 *   forks are deleted cleanly instead of stranded.
 */
export class SubstrateSandboxProvider implements ISandboxProvider {
    public readonly Name = 'substrate' as const;
    public readonly Capabilities: SandboxProviderCapabilities = {
        SupportsHibernation: true,
        SupportsCheckpoints: true,
        SupportsForking: true,
    };
    private readonly defaults: SubstrateSandboxOptions;
    private readonly controlClientOverride?: ISubstrateControlClient;
    private readonly executorFactory?: (atespace: string, actorName: string, routerUrl: string) => SandboxExecutor;
    private readonly actorRegistry: SubstrateActorRegistry;
    private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly checkpointRevisions = new Map<string, number>();
    private readonly confirmedHandleCheckpoints = new WeakMap<SandboxHandle, SandboxCheckpointResult>();

    public constructor(options?: SubstrateSandboxProviderOptions | SubstrateSandboxOptions) {
        if (options && ('defaults' in options || 'controlClient' in options || 'executorFactory' in options || 'actorRegistry' in options)) {
            const opts = options as SubstrateSandboxProviderOptions;
            this.defaults = opts.defaults ? { ...opts.defaults } : {};
            this.controlClientOverride = opts.controlClient;
            this.executorFactory = opts.executorFactory;
            this.actorRegistry = opts.actorRegistry ?? SubstrateActorRegistry.Instance;
        } else {
            this.defaults = options ? { ...(options as SubstrateSandboxOptions) } : {};
            this.actorRegistry = SubstrateActorRegistry.Instance;
        }
    }

    /** Cancels all pending warm-idle suspend timers managed by this provider instance. */
    public Dispose(): void {
        for (const timer of this.idleTimers.values()) {
            clearTimeout(timer);
        }
        this.idleTimers.clear();
    }

    /** @inheritdoc */
    public async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
        const merged = this.mergeOptions(config.substrate);
        this.validateRuntimeOptions(merged);

        const isFork = config.Concurrency === 'fork';
        const sourceSnapshotTag = config.SourceSnapshotTag?.trim() || undefined;
        if (isFork && !sourceSnapshotTag) {
            throw new Error(
                "Substrate copy-on-write provisioning (Concurrency='fork') requires a concrete SourceSnapshotTag. " +
                    'Capture a checkpoint tag first or use ForkFromTag() / ForkFromHandle().',
            );
        }

        const atespace = merged.atespace;
        const actorName = isFork ? BuildForkedSubstrateActorName(key) : BuildSubstrateActorName(key);
        const concurrencyMode: 'queue' | 'fail' = config.Concurrency === 'fail' ? 'fail' : 'queue';
        const lease = await this.actorRegistry.AcquireLease(atespace, actorName, key.RunId, concurrencyMode);

        this.cancelIdleTimer(atespace, actorName);
        const client = this.getControlClient(merged.ateApiAddress);
        const startMs = Date.now();
        let coldStartMs: number | undefined;
        let createdInThisAttempt = false;

        try {
            const existing = isFork ? null : await client.GetActor(atespace, actorName);
            if (!existing) {
                await this.ensureTemplateFidelity(client, merged);
                await client.CreateActor({
                    atespace,
                    name: actorName,
                    actorTemplateName: merged.actorTemplateName,
                    sourceTagName: sourceSnapshotTag,
                });
                createdInThisAttempt = true;

                const rules = CompileSubstrateEgressRules({
                    networkPolicy: config.NetworkPolicy ?? 'mcp-only',
                    llmVendorHosts: merged.llmVendorHosts,
                    mcpServerHost: merged.mcpServerHost,
                    allowedHosts: [...(merged.allowedHosts ?? []), ...(config.AllowedHosts ?? [])],
                    credentialInjectionRules: config.CredentialInjectionRules,
                });
                await client.CreateActorEgressPolicy(atespace, actorName, rules);
                coldStartMs = Date.now() - startMs;
            }

            const resumeStartMs = Date.now();
            await client.ResumeActor(atespace, actorName);
            const resumeMs = Date.now() - resumeStartMs;

            this.actorRegistry.Register({
                Atespace: atespace,
                ActorName: actorName,
                RunId: key.RunId,
                AgentId: key.AgentId,
                UserId: key.UserId,
                Status: 'Running',
                ProvisionedAt: new Date().toISOString(),
                LastColdStartMs: coldStartMs,
                LastResumeMs: resumeMs,
            });

            LogStatus(
                `Substrate actor ready: ${atespace}/${actorName} ` +
                    `(template=${merged.actorTemplateName}, policy=${config.NetworkPolicy ?? 'mcp-only'}, ` +
                    `${sourceSnapshotTag ? `sourceTag=${sourceSnapshotTag}, ` : ''}` +
                    `${coldStartMs !== undefined ? `coldStart=${coldStartMs}ms, ` : ''}resume=${resumeMs}ms)`,
            );

            const cleanupToken = JSON.stringify({
                provider: 'substrate',
                atespace,
                actorName,
                ateApiAddress: merged.ateApiAddress,
                ateRouterAddress: merged.ateRouterAddress,
                leaseId: lease.LeaseId,
                runId: key.RunId,
                warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
                isFork,
            });

            const executor = this.executorFactory
                ? this.executorFactory(atespace, actorName, merged.ateRouterAddress)
                : new SubstrateExecExecutor({
                      routerBaseUrl: merged.ateRouterAddress,
                      atespace,
                      actorName,
                      defaultWorkingDirectory: SUBSTRATE_WORKSPACE_PATH,
                  });

            // Forks always have an independent ephemeral lifetime so cancelled/abandoned forks
            // are reclaimed via DeleteActor rather than stranded under a parent durable scope.
            return {
                Provider: 'substrate',
                WorkspacePath: SUBSTRATE_WORKSPACE_PATH,
                Key: key,
                Ephemeral: isFork || key.Scope === 'run',
                CleanupToken: cleanupToken,
                Executor: executor,
            };
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await client.DeleteActor(atespace, actorName);
                } catch (cleanupError) {
                    const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                    LogError(
                        `Compensating DeleteActor failed for ${atespace}/${actorName} after provisioning error: ${detail}`,
                    );
                }
            }
            this.actorRegistry.ReleaseLease(atespace, actorName, lease.LeaseId);
            throw error;
        }
    }

    /**
     * Creates a confirmed, versioned hibernation checkpoint (`SuspendActor` synchronous + `CreateTag`)
     * for an `AwaitingFeedback` pause transition.
     *
     * Transitions the actor registry to `'Suspended'` ONLY AFTER both remote RPCs succeed. On failure
     * (e.g. HTTP 503), records `LastCheckpointError` on the registry binding without falsely marking
     * the actor suspended, and throws so callers can surface or retry the checkpoint cleanly.
     */
    public async CreateHibernationCheckpoint(handle: SandboxHandle): Promise<SandboxCheckpointResult> {
        const existingConfirmed = this.confirmedHandleCheckpoints.get(handle);
        if (existingConfirmed) {
            return existingConfirmed;
        }

        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            throw new Error(
                `Cannot create hibernation checkpoint for non-owning handle ${meta.atespace}/${meta.actorName} (run=${meta.runId ?? handle.Key.RunId}).`,
            );
        }

        const revKey = `${meta.atespace}/${meta.actorName}/${handle.Key.RunId}`;
        const nextRevision = (this.checkpointRevisions.get(revKey) ?? 0) + 1;
        const tagName = finalizeDnsLabel(
            `await-${normalizeSegment(handle.Key.RunId, 44)}-v${nextRevision}`,
        );
        const client = this.getControlClient(meta.ateApiAddress);

        try {
            this.cancelIdleTimer(meta.atespace, meta.actorName);
            await client.SuspendActor(meta.atespace, meta.actorName, {
                durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
            });
            await client.CreateTag(meta.atespace, meta.actorName, tagName);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.actorRegistry.RecordCheckpointError(meta.atespace, meta.actorName, detail);
            LogError(
                `Failed to create hibernation checkpoint for ${meta.atespace}/${meta.actorName} (tag=${tagName}): ${detail}`,
            );
            throw error;
        }

        this.checkpointRevisions.set(revKey, nextRevision);
        const result: SandboxCheckpointResult = {
            Atespace: meta.atespace,
            ActorName: meta.actorName,
            TagName: tagName,
            Revision: nextRevision,
            CreatedAt: new Date().toISOString(),
        };
        this.confirmedHandleCheckpoints.set(handle, result);
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
            LastCheckpointTag: tagName,
            LastCheckpointError: undefined,
        });
        LogStatus(
            `Substrate actor hibernated (awaiting_feedback): ${meta.atespace}/${meta.actorName} (tag=${tagName})`,
        );
        return result;
    }

    /** @inheritdoc */
    public async Finalize(
        handle: SandboxHandle,
        outcome: SandboxFinalizeOutcome,
    ): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            LogStatus(
                `Skipping Substrate finalize for stale/non-owning handle ${meta.atespace}/${meta.actorName} (run=${meta.runId ?? handle.Key.RunId}).`,
            );
            return;
        }

        // Durable hibernation path: confirm SuspendActor + CreateTag before releasing the lease,
        // propagating any checkpoint failure so the caller never mistakes a failed pause for success.
        if (outcome === 'awaiting_feedback') {
            await this.CreateHibernationCheckpoint(handle);
            if (meta.leaseId) {
                this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
            }
            return;
        }

        const runStatus = outcome === 'success' ? 'Completed' : outcome === 'cancelled' ? 'Cancelled' : 'Failed';
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, runStatus);

        try {
            const client = this.getControlClient(meta.ateApiAddress);
            if (handle.Ephemeral) {
                this.cancelIdleTimer(meta.atespace, meta.actorName);
                await client.DeleteActor(meta.atespace, meta.actorName);
                LogStatus(`Substrate actor deleted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else if (outcome === 'cancelled' || outcome === 'failure') {
                this.cancelIdleTimer(meta.atespace, meta.actorName);
                await client.RevertActor(meta.atespace, meta.actorName);
                LogStatus(`Substrate actor reverted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else {
                const warmIdleTtl = meta.warmIdleTtlSeconds ?? 0;
                if (warmIdleTtl > 0) {
                    this.scheduleIdleSuspend(meta.atespace, meta.actorName, meta.ateApiAddress, warmIdleTtl);
                    LogStatus(
                        `Substrate actor kept warm for ${warmIdleTtl}s (${outcome}): ${meta.atespace}/${meta.actorName}`,
                    );
                } else {
                    await client.SuspendActor(meta.atespace, meta.actorName);
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');
                    LogStatus(`Substrate actor suspended (${outcome}): ${meta.atespace}/${meta.actorName}`);
                }
            }
        } catch (error) {
            // Never throw from failure/cancel/success teardown — masking the original turn failure loses diagnosis.
            const detail = error instanceof Error ? error.message : String(error);
            LogError(`Failed to finalize Substrate actor ${meta.atespace}/${meta.actorName}: ${detail}`);
        } finally {
            if (handle.Ephemeral) {
                this.actorRegistry.Delete(meta.atespace, meta.actorName);
            }
            if (meta.leaseId) {
                this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
            }
        }
    }

    /**
     * Captures a durable snapshot Tag at a verified step boundary.
     *
     * Synchronizes {@link SubstrateActorRegistry} accurately at each transition:
     * 1. Suspends synchronously -> registry becomes `'Suspended'`.
     * 2. Creates the snapshot Tag (`step-<stepId>`).
     * 3. When `ResumeAfterCheckpoint !== false` (the default for mid-run step checkpoints),
     *    resumes the actor and transitions registry back to `'Running'` so the next step runs cleanly.
     */
    public async CheckpointStep(
        handle: SandboxHandle,
        stepId: string,
        options?: { ResumeAfterCheckpoint?: boolean },
    ): Promise<string> {
        const meta = this.parseCleanupToken(handle);
        const client = this.getControlClient(meta.ateApiAddress);
        const tagName = finalizeDnsLabel(`step-${normalizeSegment(stepId, 50)}`);
        const resumeAfter = options?.ResumeAfterCheckpoint ?? true;

        await client.SuspendActor(meta.atespace, meta.actorName, {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');

        await client.CreateTag(meta.atespace, meta.actorName, tagName);
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
            LastCheckpointTag: tagName,
            LastCheckpointError: undefined,
        });

        if (resumeAfter) {
            await client.ResumeActor(meta.atespace, meta.actorName);
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                LastCheckpointTag: tagName,
            });
        }
        return tagName;
    }

    /** Reverts an Actor to its last durable snapshot, discarding dirty in-memory/rootfs mutations. */
    public async RevertToLastCheckpoint(handle: SandboxHandle): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        const client = this.getControlClient(meta.ateApiAddress);
        await client.RevertActor(meta.atespace, meta.actorName);
    }

    /**
     * Provisions an independent copy-on-write forked Substrate Actor seeded from an existing
     * snapshot `Tag`. Forked actors are ephemeral (`Ephemeral: true`) and reclaimed on `Finalize`.
     */
    public async ForkFromTag(
        key: WorkspaceKey,
        sourceSnapshotTag: string,
        config: Omit<SandboxConfig, 'Concurrency' | 'SourceSnapshotTag'> = {},
    ): Promise<SandboxHandle> {
        return this.Provision(key, {
            ...config,
            Concurrency: 'fork',
            SourceSnapshotTag: sourceSnapshotTag,
        });
    }

    /**
     * Captures a fresh snapshot checkpoint from a live parent workspace handle and forks an
     * independent copy-on-write child workspace from it.
     */
    public async ForkFromHandle(
        parentHandle: SandboxHandle,
        forkKey: WorkspaceKey,
        config: Omit<SandboxConfig, 'Concurrency' | 'SourceSnapshotTag'> = {},
    ): Promise<{ Handle: SandboxHandle; SourceSnapshotTag: string }> {
        const tag = await this.CheckpointStep(parentHandle, `fork-src-${forkKey.RunId}`, {
            ResumeAfterCheckpoint: true,
        });
        const forkHandle = await this.ForkFromTag(forkKey, tag, config);
        return { Handle: forkHandle, SourceSnapshotTag: tag };
    }

    private validateRuntimeOptions(
        merged: {
            preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>;
            warmIdleTtlSeconds: number;
        },
    ): void {
        MapSnapshotFidelityToWire(merged.preferredFidelity);
        if (typeof merged.warmIdleTtlSeconds !== 'number' || !Number.isFinite(merged.warmIdleTtlSeconds) || merged.warmIdleTtlSeconds < 0) {
            throw new Error(
                `Invalid Substrate warmIdleTtlSeconds: ${String(merged.warmIdleTtlSeconds)}. Must be a finite number >= 0.`,
            );
        }
    }

    private async ensureTemplateFidelity(
        client: ISubstrateControlClient,
        merged: {
            atespace: string;
            actorTemplateName: string;
            actorTemplateImage?: string;
            preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>;
        },
    ): Promise<void> {
        const desiredWire = MapSnapshotFidelityToWire(merged.preferredFidelity);
        if (!client.GetActorTemplate) {
            return;
        }
        const existingTemplate = await client.GetActorTemplate(merged.atespace, merged.actorTemplateName);
        if (existingTemplate) {
            const actualWire = existingTemplate.snapshotConfig?.preferredFidelity;
            if (actualWire && actualWire !== desiredWire) {
                throw new Error(
                    `ActorTemplate ${merged.atespace}/${merged.actorTemplateName} has preferredFidelity=${actualWire}, ` +
                        `which conflicts with requested preferredFidelity=${merged.preferredFidelity} (${desiredWire}).`,
                );
            }
            return;
        }
        if (merged.actorTemplateImage && client.CreateActorTemplate) {
            await client.CreateActorTemplate({
                atespace: merged.atespace,
                name: merged.actorTemplateName,
                image: merged.actorTemplateImage,
                preferredFidelity: merged.preferredFidelity,
            });
        }
    }

    private scheduleIdleSuspend(
        atespace: string,
        actorName: string,
        ateApiAddress: string,
        warmIdleTtlSeconds: number,
    ): void {
        const key = `${atespace}/${actorName}`;
        this.cancelIdleTimer(atespace, actorName);
        const timer = setTimeout(() => {
            this.idleTimers.delete(key);
            if (this.actorRegistry.GetActiveLease(atespace, actorName)) {
                return;
            }
            const client = this.getControlClient(ateApiAddress);
            void client
                .SuspendActor(atespace, actorName, {
                    durabilityMode: 'DURABILITY_MODE_ASYNCHRONOUS',
                })
                .then(() => {
                    if (!this.actorRegistry.GetActiveLease(atespace, actorName)) {
                        this.actorRegistry.UpdateStatus(atespace, actorName, 'Suspended');
                    }
                })
                .catch((error: unknown) => {
                    const detail = error instanceof Error ? error.message : String(error);
                    LogError(`Warm-idle suspend failed for ${atespace}/${actorName}: ${detail}`);
                });
        }, warmIdleTtlSeconds * 1000);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.idleTimers.set(key, timer);
    }

    private cancelIdleTimer(atespace: string, actorName: string): void {
        const key = `${atespace}/${actorName}`;
        const existing = this.idleTimers.get(key);
        if (existing) {
            clearTimeout(existing);
            this.idleTimers.delete(key);
        }
    }

    private mergeOptions(override?: SubstrateSandboxOptions): Required<
        Pick<
            SubstrateSandboxOptions,
            | 'atespace'
            | 'actorTemplateName'
            | 'ateApiAddress'
            | 'ateRouterAddress'
            | 'preferredFidelity'
            | 'warmIdleTtlSeconds'
        >
    > &
        SubstrateSandboxOptions {
        return {
            ...this.defaults,
            ...(override ?? {}),
            atespace: override?.atespace ?? this.defaults.atespace ?? process.env.SUBSTRATE_ATESPACE ?? DEFAULT_SUBSTRATE_ATESPACE,
            actorTemplateName:
                override?.actorTemplateName ??
                this.defaults.actorTemplateName ??
                process.env.SUBSTRATE_ACTOR_TEMPLATE ??
                DEFAULT_SUBSTRATE_ACTOR_TEMPLATE,
            ateApiAddress:
                override?.ateApiAddress ??
                this.defaults.ateApiAddress ??
                process.env.SUBSTRATE_ATE_API_URL ??
                'http://127.0.0.1:8080',
            ateRouterAddress:
                override?.ateRouterAddress ??
                this.defaults.ateRouterAddress ??
                process.env.SUBSTRATE_ATE_ROUTER_URL ??
                'http://127.0.0.1:8000',
            preferredFidelity: override?.preferredFidelity ?? this.defaults.preferredFidelity ?? 'DISK',
            warmIdleTtlSeconds:
                override?.warmIdleTtlSeconds ??
                this.defaults.warmIdleTtlSeconds ??
                DEFAULT_SUBSTRATE_WARM_IDLE_TTL_SECONDS,
        };
    }

    private getControlClient(ateApiAddress: string): ISubstrateControlClient {
        if (this.controlClientOverride) {
            return this.controlClientOverride;
        }
        return new HttpSubstrateControlClient({
            baseUrl: ateApiAddress,
            bearerToken: process.env.SUBSTRATE_ATE_API_TOKEN,
        });
    }

    private parseCleanupToken(handle: SandboxHandle): ParsedCleanupToken {
        if (handle.CleanupToken) {
            try {
                const parsed = JSON.parse(handle.CleanupToken) as Partial<ParsedCleanupToken>;
                if (parsed.atespace && parsed.actorName) {
                    return {
                        atespace: parsed.atespace,
                        actorName: parsed.actorName,
                        ateApiAddress:
                            parsed.ateApiAddress ??
                            this.defaults.ateApiAddress ??
                            process.env.SUBSTRATE_ATE_API_URL ??
                            'http://127.0.0.1:8080',
                        leaseId: parsed.leaseId,
                        runId: parsed.runId,
                        warmIdleTtlSeconds: parsed.warmIdleTtlSeconds,
                        isFork: parsed.isFork,
                    };
                }
            } catch {
                // Fall back to deterministic derivation below.
            }
        }
        const merged = this.mergeOptions();
        return {
            atespace: merged.atespace,
            actorName: BuildSubstrateActorName(handle.Key),
            ateApiAddress: merged.ateApiAddress,
            warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
        };
    }
}
