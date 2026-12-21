import { createHash, randomUUID } from 'node:crypto';
import { LogError, LogStatus } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { SubstrateSandboxOptions } from '../types.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    MapSnapshotFidelityToWire,
    SubstrateActorState,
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
    LastCheckpointRevision?: number;
    LastCheckpointGeneration?: number;
    LastCheckpointError?: string;
    PendingCleanupError?: string;
}

/** Active exclusive lease held by a run (or idle-maintenance transition) on a Substrate workspace actor. */
export interface SubstrateWorkspaceLease {
    LeaseId: string;
    Atespace: string;
    ActorName: string;
    RunId: string;
    Generation: number;
    AcquiredAt: string;
}

/** Record of an ephemeral/fork actor whose remote `DeleteActor` failed and requires reconciliation. */
export interface SubstratePendingCleanup {
    Atespace: string;
    ActorName: string;
    AteApiAddress: string;
    /** Acquisition generation that created/owned this actor incarnation; reconciliation aborts if generation advanced. */
    Generation: number;
    /** Unique lease/incarnation token identifying the exact acquisition that failed cleanup. */
    IncarnationId: string;
    LastError: string;
    FailedAt: string;
    SourceTagAtespace?: string;
    SourceTagName?: string;
}

interface PendingLeaseWaiter {
    RunId: string;
    Resolve: (lease: SubstrateWorkspaceLease) => void;
    Reject: (error: Error) => void;
    CleanupAbort?: () => void;
}

interface ScheduledIdleTimer {
    Timer: ReturnType<typeof setTimeout>;
    Generation: number;
    OwnerId?: string;
}

interface ParsedCleanupToken {
    atespace: string;
    actorName: string;
    ateApiAddress: string;
    ateRouterAddress?: string;
    actorTemplateName?: string;
    actorTemplateAtespace?: string;
    leaseId?: string;
    runId?: string;
    warmIdleTtlSeconds?: number;
    isFork?: boolean;
    sourceTagAtespace?: string;
    sourceTagName?: string;
    consumedCheckpointTag?: string;
    consumedCheckpointAtespace?: string;
}

/**
 * In-process registry mapping Substrate Actors to active MJ Agent Runs and coordinating
 * exclusive workspace leases, generation-fenced idle-suspend timers, monotonic checkpoint
 * revisions, live-fork tag references, and generation-fenced failed-cleanup reconciliation
 * across all `SubstrateSandboxProvider` instances sharing the registry.
 *
 * Uses MJ's standard {@link BaseSingleton} (`GetGlobalObjectStore()`) so bundler module
 * duplication never splits actor bindings, tag references, or lease coordination.
 *
 * **Scope note:** Coordination is strictly in-process across providers sharing the same registry
 * instance. Multi-host deployments addressing the same durable actor or sharing tag reclamation
 * across processes must configure external distributed locking/tag-reference coordination or
 * isolate actors per host/run.
 */
export class SubstrateActorRegistry extends BaseSingleton<SubstrateActorRegistry> {
    private readonly bindings = new Map<string, SubstrateActorBinding>();
    private readonly activeLeases = new Map<string, SubstrateWorkspaceLease>();
    private readonly leaseWaiters = new Map<string, PendingLeaseWaiter[]>();
    private readonly generations = new Map<string, number>();
    private readonly idleTimers = new Map<string, ScheduledIdleTimer>();
    private readonly pendingCleanups = new Map<string, SubstratePendingCleanup>();
    private readonly checkpointRevisions = new Map<string, number>();
    private readonly tagReferences = new Map<string, Set<string>>();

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
        patch?: Partial<
            Pick<
                SubstrateActorBinding,
                | 'LastCheckpointTag'
                | 'LastCheckpointRevision'
                | 'LastCheckpointGeneration'
                | 'LastCheckpointError'
                | 'PendingCleanupError'
            >
        >,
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

    public NextCheckpointRevision(atespace: string, actorName: string, minPriorRevision = 0): number {
        const key = this.keyOf(atespace, actorName);
        const bindingRev = this.bindings.get(key)?.LastCheckpointRevision ?? 0;
        const current = Math.max(this.checkpointRevisions.get(key) ?? 0, bindingRev, minPriorRevision);
        const next = current + 1;
        this.checkpointRevisions.set(key, next);
        return next;
    }

    public SeedCheckpointRevision(atespace: string, actorName: string, revision: number): void {
        if (!Number.isFinite(revision) || revision <= 0) {
            return;
        }
        const key = this.keyOf(atespace, actorName);
        const current = this.checkpointRevisions.get(key) ?? 0;
        if (revision > current) {
            this.checkpointRevisions.set(key, revision);
        }
    }

    /** Registers a live fork actor reference protecting `tagName` from premature tag reclamation. */
    public AddTagReference(tagAtespace: string, tagName: string, forkActorKey: string): void {
        const tagKey = this.keyOf(tagAtespace, tagName);
        let refs = this.tagReferences.get(tagKey);
        if (!refs) {
            refs = new Set<string>();
            this.tagReferences.set(tagKey, refs);
        }
        refs.add(forkActorKey);
    }

    /** Removes a fork actor reference once the fork actor has been confirmed deleted. */
    public RemoveTagReference(tagAtespace: string, tagName: string, forkActorKey: string): void {
        const tagKey = this.keyOf(tagAtespace, tagName);
        const refs = this.tagReferences.get(tagKey);
        if (!refs) {
            return;
        }
        refs.delete(forkActorKey);
        if (refs.size === 0) {
            this.tagReferences.delete(tagKey);
        }
    }

    /** Returns true when at least one live (or pending-cleanup) fork still depends on `tagName`. */
    public HasActiveTagReferences(tagAtespace: string, tagName: string): boolean {
        const refs = this.tagReferences.get(this.keyOf(tagAtespace, tagName));
        return refs !== undefined && refs.size > 0;
    }

    public Delete(atespace: string, actorName: string): void {
        const key = this.keyOf(atespace, actorName);
        this.bindings.delete(key);
        this.pendingCleanups.delete(key);
    }

    public RecordPendingCleanup(entry: SubstratePendingCleanup): void {
        const key = this.keyOf(entry.Atespace, entry.ActorName);
        this.pendingCleanups.set(key, { ...entry });
        this.UpdateStatus(entry.Atespace, entry.ActorName, 'Failed', {
            PendingCleanupError: entry.LastError,
        });
    }

    public GetPendingCleanups(): SubstratePendingCleanup[] {
        return Array.from(this.pendingCleanups.values()).map((e) => ({ ...e }));
    }

    public ClearPendingCleanup(atespace: string, actorName: string): void {
        this.pendingCleanups.delete(this.keyOf(atespace, actorName));
    }

    public ListAll(): SubstrateActorBinding[] {
        return Array.from(this.bindings.values()).map((b) => ({ ...b }));
    }

    public GetActiveLease(atespace: string, actorName: string): SubstrateWorkspaceLease | undefined {
        const lease = this.activeLeases.get(this.keyOf(atespace, actorName));
        return lease ? { ...lease } : undefined;
    }

    public GetGeneration(atespace: string, actorName: string): number {
        return this.generations.get(this.keyOf(atespace, actorName)) ?? 0;
    }

    public IsLeaseOwner(atespace: string, actorName: string, leaseId?: string): boolean {
        if (!leaseId) {
            return false;
        }
        const active = this.activeLeases.get(this.keyOf(atespace, actorName));
        return active?.LeaseId === leaseId;
    }

    public async AcquireLease(
        atespace: string,
        actorName: string,
        runId: string,
        mode: 'queue' | 'fail',
        signal?: AbortSignal,
    ): Promise<SubstrateWorkspaceLease> {
        const key = this.keyOf(atespace, actorName);
        this.CancelIdleTimer(atespace, actorName);
        const existing = this.activeLeases.get(key);
        if (!existing) {
            const lease = this.createLease(atespace, actorName, runId);
            this.activeLeases.set(key, lease);
            return { ...lease };
        }
        if (mode === 'fail') {
            throw new Error(
                `Substrate workspace ${atespace}/${actorName} is currently locked by run '${existing.RunId}' (Concurrency: 'fail').`,
            );
        }
        if (signal?.aborted) {
            throw new Error(`Substrate workspace acquisition cancelled while queued for ${atespace}/${actorName}.`);
        }
        return new Promise<SubstrateWorkspaceLease>((resolve, reject) => {
            const waiter: PendingLeaseWaiter = { RunId: runId, Resolve: resolve, Reject: reject };
            const queue = this.leaseWaiters.get(key) ?? [];
            queue.push(waiter);
            this.leaseWaiters.set(key, queue);
            if (signal) {
                const onAbort = (): void => {
                    const list = this.leaseWaiters.get(key);
                    if (list) {
                        const idx = list.indexOf(waiter);
                        if (idx >= 0) {
                            list.splice(idx, 1);
                            if (list.length === 0) {
                                this.leaseWaiters.delete(key);
                            }
                        }
                    }
                    reject(new Error(`Substrate workspace acquisition cancelled while queued for ${atespace}/${actorName}.`));
                };
                signal.addEventListener('abort', onAbort, { once: true });
                waiter.CleanupAbort = () => signal.removeEventListener('abort', onAbort);
            }
        });
    }

    public TryAcquireMaintenanceLease(
        atespace: string,
        actorName: string,
        expectedGeneration: number,
    ): SubstrateWorkspaceLease | null {
        const key = this.keyOf(atespace, actorName);
        if (this.activeLeases.has(key)) {
            return null;
        }
        if ((this.generations.get(key) ?? 0) !== expectedGeneration) {
            return null;
        }
        const lease = this.createLease(atespace, actorName, '__idle_suspend__');
        this.activeLeases.set(key, lease);
        return { ...lease };
    }

    public ReleaseLease(atespace: string, actorName: string, leaseId?: string): boolean {
        const key = this.keyOf(atespace, actorName);
        const active = this.activeLeases.get(key);
        if (!active || (leaseId && active.LeaseId !== leaseId)) {
            return false;
        }
        const queue = this.leaseWaiters.get(key);
        const nextWaiter = queue?.shift();
        if (queue && queue.length === 0) {
            this.leaseWaiters.delete(key);
        }
        if (nextWaiter) {
            nextWaiter.CleanupAbort?.();
            const nextLease = this.createLease(atespace, actorName, nextWaiter.RunId);
            this.activeLeases.set(key, nextLease);
            nextWaiter.Resolve({ ...nextLease });
        } else {
            this.activeLeases.delete(key);
        }
        return true;
    }

    public ScheduleIdleTimer(
        atespace: string,
        actorName: string,
        delayMs: number,
        expectedGeneration: number,
        callback: (maintenanceLease: SubstrateWorkspaceLease) => Promise<void>,
        ownerId?: string,
    ): void {
        const key = this.keyOf(atespace, actorName);
        this.CancelIdleTimer(atespace, actorName);
        const timer = setTimeout(() => {
            const current = this.idleTimers.get(key);
            if (!current || current.Generation !== expectedGeneration) {
                return;
            }
            this.idleTimers.delete(key);
            const maintenanceLease = this.TryAcquireMaintenanceLease(atespace, actorName, expectedGeneration);
            if (!maintenanceLease) {
                return;
            }
            void callback(maintenanceLease).finally(() => {
                this.ReleaseLease(atespace, actorName, maintenanceLease.LeaseId);
            });
        }, delayMs);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.idleTimers.set(key, { Timer: timer, Generation: expectedGeneration, OwnerId: ownerId });
    }

    public CancelIdleTimer(atespace: string, actorName: string): void {
        const key = this.keyOf(atespace, actorName);
        const existing = this.idleTimers.get(key);
        if (existing) {
            clearTimeout(existing.Timer);
            this.idleTimers.delete(key);
        }
    }

    public CancelAllIdleTimers(): void {
        for (const entry of this.idleTimers.values()) {
            clearTimeout(entry.Timer);
        }
        this.idleTimers.clear();
    }

    /** Cancels only idle timers scheduled by the specified provider instance `ownerId`. */
    public CancelIdleTimersForOwner(ownerId: string): void {
        for (const [key, entry] of Array.from(this.idleTimers.entries())) {
            if (entry.OwnerId === ownerId) {
                clearTimeout(entry.Timer);
                this.idleTimers.delete(key);
            }
        }
    }

    public Clear(): void {
        this.CancelAllIdleTimers();
        for (const queue of this.leaseWaiters.values()) {
            for (const waiter of queue) {
                waiter.CleanupAbort?.();
                waiter.Reject(new Error('SubstrateActorRegistry cleared while waiting for workspace lease.'));
            }
        }
        this.bindings.clear();
        this.activeLeases.clear();
        this.leaseWaiters.clear();
        this.generations.clear();
        this.pendingCleanups.clear();
        this.checkpointRevisions.clear();
        this.tagReferences.clear();
    }

    private createLease(atespace: string, actorName: string, runId: string): SubstrateWorkspaceLease {
        const key = this.keyOf(atespace, actorName);
        const generation = (this.generations.get(key) ?? 0) + 1;
        this.generations.set(key, generation);
        return {
            LeaseId: randomUUID(),
            Atespace: atespace,
            ActorName: actorName,
            RunId: runId,
            Generation: generation,
            AcquiredAt: new Date().toISOString(),
        };
    }

    private keyOf(atespace: string, actorName: string): string {
        return `${atespace}/${actorName}`;
    }
}

/**
 * Deterministic DNS-1123 actor naming from an MJ {@link WorkspaceKey}.
 * Hashes the complete structured workspace tuple `[Scope, AgentId, UserId, RunId]` so
 * hyphen-boundary pairs like `(a-b, c)` vs `(a, b-c)` and truncated-vs-literal IDs never collide.
 */
export function BuildSubstrateActorName(key: WorkspaceKey): string {
    const structuredIdentity = JSON.stringify([
        key.Scope,
        key.Scope === 'run' ? null : key.AgentId,
        key.Scope === 'agent-user' ? (key.UserId ?? 'anon') : null,
        key.Scope === 'run' ? key.RunId : null,
    ]);
    const digest = shortStableHash(structuredIdentity);

    switch (key.Scope) {
        case 'run':
            return finalizeDnsLabel(`run-${sanitizeSlug(key.RunId, 49)}-${digest}`);
        case 'agent':
            return finalizeDnsLabel(`agent-${sanitizeSlug(key.AgentId, 47)}-${digest}`);
        case 'agent-user':
            return finalizeDnsLabel(
                `au-${sanitizeSlug(key.AgentId, 20)}-${sanitizeSlug(key.UserId ?? 'anon', 20)}-${digest}`,
            );
    }
}

/** Builds a unique, collision-resistant DNS-1123 actor name for a copy-on-write forked branch workspace. */
export function BuildForkedSubstrateActorName(key: WorkspaceKey): string {
    const digest = shortStableHash(JSON.stringify(['fork', key.Scope, key.AgentId, key.UserId ?? null, key.RunId]));
    return finalizeDnsLabel(
        `fork-${sanitizeSlug(key.RunId, 24)}-${sanitizeSlug(key.AgentId, 20)}-${digest}`,
    );
}

/** Builds a run-scoped, collision-resistant DNS-1123 step checkpoint tag name so runs never collide. */
function buildStepCheckpointTagName(runId: string, stepId: string): string {
    return finalizeDnsLabel(`step-${normalizeSegment(runId, 24)}-${normalizeSegment(stepId, 24)}`);
}

function shortStableHash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex').slice(0, 8);
}

function sanitizeSlug(raw: string, maxLen: number): string {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
    const sliced = cleaned.slice(0, maxLen).replace(/-+$/g, '');
    return sliced.length > 0 ? sliced : 'id';
}

function normalizeSegment(raw: string, maxLen: number): string {
    const lowered = raw.toLowerCase();
    const cleaned = lowered
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
    const needsDisambiguation = cleaned !== lowered || cleaned.length > maxLen;
    if (!needsDisambiguation) {
        return cleaned.length > 0 ? cleaned : `default-${shortStableHash(raw)}`;
    }
    const suffix = `-${shortStableHash(raw)}`;
    const prefixBudget = Math.max(1, maxLen - suffix.length);
    const prefix = cleaned.slice(0, prefixBudget).replace(/-+$/g, '');
    return `${prefix.length > 0 ? prefix : 'id'}${suffix}`;
}

function finalizeDnsLabel(label: string): string {
    const trimmed = label.slice(0, 63).replace(/-+$/g, '');
    return trimmed.length > 0 ? trimmed : 'actor';
}

function isActorRunningState(state: SubstrateActorState | undefined): boolean {
    return state === 'ACTOR_STATE_RUNNING' || state === 'RUNNING';
}

function isAlreadyExistsTagError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return /409|already exists/i.test(msg);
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
    private readonly providerInstanceId = randomUUID();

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

    /** Cancels pending warm-idle suspend timers scheduled by this provider instance without disturbing sibling providers. */
    public Dispose(): void {
        this.actorRegistry.CancelIdleTimersForOwner(this.providerInstanceId);
    }

    /** Returns any ephemeral/fork actors whose remote `DeleteActor` previously failed and awaits retry. */
    public GetPendingCleanups(): SubstratePendingCleanup[] {
        return this.actorRegistry.GetPendingCleanups();
    }

    /**
     * Retries remote deletion for pending failed cleanups whose actor incarnation has NOT been
     * reacquired. Coordinates via a generation-fenced maintenance lease so stale compensation
     * records can NEVER delete a recovered or actively leased workspace.
     */
    public async ReconcilePendingCleanups(): Promise<{ Reconciled: number; Remaining: number }> {
        const pending = this.actorRegistry.GetPendingCleanups();
        let reconciled = 0;
        for (const item of pending) {
            const currentGeneration = this.actorRegistry.GetGeneration(item.Atespace, item.ActorName);
            if (currentGeneration > item.Generation) {
                this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                continue;
            }
            const maintLease = this.actorRegistry.TryAcquireMaintenanceLease(
                item.Atespace,
                item.ActorName,
                item.Generation,
            );
            if (!maintLease) {
                if (this.actorRegistry.GetGeneration(item.Atespace, item.ActorName) > item.Generation) {
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                }
                continue;
            }
            try {
                const client = this.getControlClient(item.AteApiAddress);
                await client.DeleteActor(item.Atespace, item.ActorName);
                if (item.SourceTagAtespace && item.SourceTagName) {
                    this.actorRegistry.RemoveTagReference(
                        item.SourceTagAtespace,
                        item.SourceTagName,
                        `${item.Atespace}/${item.ActorName}`,
                    );
                }
                this.actorRegistry.Delete(item.Atespace, item.ActorName);
                reconciled += 1;
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                this.actorRegistry.RecordPendingCleanup({
                    ...item,
                    Generation: maintLease.Generation,
                    LastError: detail,
                    FailedAt: new Date().toISOString(),
                });
            } finally {
                this.actorRegistry.ReleaseLease(item.Atespace, item.ActorName, maintLease.LeaseId);
            }
        }
        return { Reconciled: reconciled, Remaining: this.actorRegistry.GetPendingCleanups().length };
    }

    /**
     * Reclaims a snapshot tag via `Control.DeleteTag` ONLY when no live (or pending-cleanup) fork
     * still references it in this registry (or the global singleton registry). Returns `true` if
     * deleted, `false` if skipped.
     */
    public async ReclaimTag(
        atespace: string,
        tagName: string,
        ateApiAddress?: string,
    ): Promise<boolean> {
        if (
            this.actorRegistry.HasActiveTagReferences(atespace, tagName) ||
            SubstrateActorRegistry.Instance.HasActiveTagReferences(atespace, tagName)
        ) {
            return false;
        }
        const merged = this.mergeOptions();
        const client = this.getControlClient(ateApiAddress ?? merged.ateApiAddress);
        if (!client.DeleteTag) {
            return false;
        }
        await client.DeleteTag(atespace, tagName);
        return true;
    }

    /**
     * Reclaims an abandoned paused workspace safely:
     * - Verifies actor lifetime (`OriginalEphemeral`), current registry binding, and checkpoint
     *   generation BEFORE deleting any actor.
     * - If the actor is durable (`OriginalEphemeral === false`) OR has subsequently advanced past
     *   `checkpoint.TagName` / `checkpoint.Generation`, deletes **ONLY the obsolete tag** and
     *   preserves the live/newer workspace actor untouched.
     */
    public async ReclaimAbandonedCheckpoint(
        checkpoint: SandboxCheckpointResult,
        ateApiAddress?: string,
    ): Promise<{ ActorDeleted: boolean; TagDeleted: boolean }> {
        const merged = this.mergeOptions();
        const effectiveApi = ateApiAddress ?? merged.ateApiAddress;
        const client = this.getControlClient(effectiveApi);
        const currentGenBefore = this.actorRegistry.GetGeneration(checkpoint.Atespace, checkpoint.ActorName);
        const lease = await this.actorRegistry.AcquireLease(
            checkpoint.Atespace,
            checkpoint.ActorName,
            `__reclaim_${checkpoint.TagName}`,
            'fail',
        );
        try {
            const binding = this.actorRegistry.Lookup(checkpoint.Atespace, checkpoint.ActorName);
            const isConfirmedEphemeral = checkpoint.OriginalEphemeral === true;
            const generationMatches =
                checkpoint.Generation === undefined || currentGenBefore === checkpoint.Generation;
            const stillAtExactCheckpoint =
                binding?.Status === 'Suspended' &&
                binding.LastCheckpointTag === checkpoint.TagName &&
                generationMatches;

            let actorDeleted = false;
            if (isConfirmedEphemeral && stillAtExactCheckpoint) {
                await client.DeleteActor(checkpoint.Atespace, checkpoint.ActorName);
                this.actorRegistry.Delete(checkpoint.Atespace, checkpoint.ActorName);
                actorDeleted = true;
            }
            const tagDeleted = await this.ReclaimTag(checkpoint.Atespace, checkpoint.TagName, effectiveApi);
            return { ActorDeleted: actorDeleted, TagDeleted: tagDeleted };
        } finally {
            this.actorRegistry.ReleaseLease(checkpoint.Atespace, checkpoint.ActorName, lease.LeaseId);
        }
    }

    /** @inheritdoc */
    public async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
        const merged = this.mergeOptions(config.substrate);
        const explicitFidelity = config.substrate?.preferredFidelity ?? this.defaults.preferredFidelity;
        this.validateRuntimeOptions(merged);

        const concurrency = config.Concurrency ?? 'queue';
        const isFork = concurrency === 'fork';
        const resumeCheckpoint = !isFork ? config.ResumeCheckpoint : undefined;

        if (isFork && !config.SourceSnapshotTag?.trim()) {
            throw new Error(
                "SubstrateSandboxProvider: Concurrency 'fork' requires a concrete SourceSnapshotTag " +
                    '(use ForkFromHandle() or CheckpointStep() to capture a snapshot tag from the parent workspace first).',
            );
        }

        const atespace = resumeCheckpoint?.Atespace ?? merged.atespace;
        const actorTemplateAtespace = merged.actorTemplateAtespace ?? atespace;
        const actorName = isFork
            ? BuildForkedSubstrateActorName(key)
            : resumeCheckpoint?.ActorName ?? BuildSubstrateActorName(key);
        const concurrencyMode: 'queue' | 'fail' = concurrency === 'fail' ? 'fail' : 'queue';

        // Snapshot generation & binding BEFORE AcquireLease bumps generation so resume verification
        // compares against the exact pre-wake generation.
        const preAcquireGeneration = this.actorRegistry.GetGeneration(atespace, actorName);
        const lease = await this.actorRegistry.AcquireLease(
            atespace,
            actorName,
            key.RunId,
            concurrencyMode,
            config.AbortSignal,
        );

        const client = this.getControlClient(merged.ateApiAddress);
        const startMs = Date.now();
        let coldStartMs: number | undefined;
        let createdInThisAttempt = false;
        let tagRefAdded = false;
        const forkActorKey = `${atespace}/${actorName}`;
        const sourceTagAtespace = atespace;
        const sourceTagName = isFork
            ? config.SourceSnapshotTag!.trim()
            : resumeCheckpoint?.TagName ?? config.SourceSnapshotTag;

        try {
            const priorBinding = this.actorRegistry.Lookup(atespace, actorName);
            if (resumeCheckpoint) {
                this.actorRegistry.SeedCheckpointRevision(atespace, actorName, resumeCheckpoint.Revision);
            }

            if (isFork) {
                this.actorRegistry.AddTagReference(sourceTagAtespace, sourceTagName!, forkActorKey);
                tagRefAdded = true;
                await this.ensureTemplateFidelity(
                    client,
                    actorTemplateAtespace,
                    merged.actorTemplateName,
                    merged.preferredFidelity,
                    explicitFidelity !== undefined,
                    merged.actorTemplateImage,
                );
                await client.CreateActor({
                    atespace,
                    name: actorName,
                    ...(merged.actorTemplateAtespace ? { actorTemplateAtespace: merged.actorTemplateAtespace } : {}),
                    actorTemplateName: merged.actorTemplateName,
                    sourceTagAtespace,
                    sourceTagName: sourceTagName!,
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
            } else {
                const existing = await client.GetActor(atespace, actorName);
                if (!existing) {
                    await this.ensureTemplateFidelity(
                        client,
                        actorTemplateAtespace,
                        merged.actorTemplateName,
                        merged.preferredFidelity,
                        explicitFidelity !== undefined,
                        merged.actorTemplateImage,
                    );
                    await client.CreateActor({
                        atespace,
                        name: actorName,
                        ...(merged.actorTemplateAtespace ? { actorTemplateAtespace: merged.actorTemplateAtespace } : {}),
                        actorTemplateName: merged.actorTemplateName,
                        ...(sourceTagName ? { sourceTagAtespace, sourceTagName } : {}),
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
                } else {
                    if (resumeCheckpoint) {
                        const remoteState = existing.status?.state ?? existing.state;
                        const generationVerified =
                            resumeCheckpoint.Generation === undefined ||
                            preAcquireGeneration === resumeCheckpoint.Generation;
                        const verifiedAtExactCheckpoint =
                            !isActorRunningState(remoteState) &&
                            priorBinding?.Status === 'Suspended' &&
                            priorBinding.LastCheckpointTag === resumeCheckpoint.TagName &&
                            generationVerified;

                        if (!verifiedAtExactCheckpoint) {
                            throw new Error(
                                `Substrate checkpoint divergence for ${atespace}/${actorName}: ` +
                                    `cannot verify existing remote actor matches recorded checkpoint tag '${resumeCheckpoint.TagName}' ` +
                                    `(remoteState=${String(remoteState ?? 'unknown')}, ` +
                                    `localStatus=${String(priorBinding?.Status ?? 'untracked')}, ` +
                                    `localTag=${String(priorBinding?.LastCheckpointTag ?? 'none')}).`,
                            );
                        }
                    }
                    const existingTemplateAtespace = existing.actorTemplate?.atespace ?? actorTemplateAtespace;
                    const existingTemplateName =
                        existing.actorTemplate?.name ?? existing.actorTemplateName ?? merged.actorTemplateName;
                    await this.ensureTemplateFidelity(
                        client,
                        existingTemplateAtespace,
                        existingTemplateName,
                        merged.preferredFidelity,
                        explicitFidelity !== undefined,
                        undefined,
                    );
                }
            }

            const resumeStartMs = Date.now();
            await client.ResumeActor(atespace, actorName);
            const resumeMs = Date.now() - resumeStartMs;

            const executor = this.executorFactory
                ? this.executorFactory(atespace, actorName, merged.ateRouterAddress)
                : new SubstrateExecExecutor({
                      routerBaseUrl: merged.ateRouterAddress,
                      atespace,
                      actorName,
                      defaultWorkingDirectory: SUBSTRATE_WORKSPACE_PATH,
                  });

            // Retire any obsolete failed-cleanup record now that this actor incarnation is healthy.
            this.actorRegistry.ClearPendingCleanup(atespace, actorName);

            // Publish binding ONLY after all provisioning steps (including executor creation) succeed.
            // Note: clear LastCheckpointTag on active running workspaces so any subsequent untagged
            // suspension is never mistaken for an older checkpoint tag!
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
                LastCheckpointTag: undefined,
                LastCheckpointRevision: resumeCheckpoint?.Revision ?? priorBinding?.LastCheckpointRevision,
                LastCheckpointGeneration: undefined,
            });

            LogStatus(
                `Substrate actor ready: ${atespace}/${actorName} (scope=${key.Scope}, fork=${isFork}, ` +
                    `resume=${Boolean(resumeCheckpoint)}, coldMs=${coldStartMs ?? 0}, resumeMs=${resumeMs})`,
            );

            // Preserve original durable actor lifetime even if a continuation run changes WorkspaceKey.Scope.
            const effectiveEphemeral = isFork
                ? true
                : resumeCheckpoint?.OriginalEphemeral !== undefined
                  ? resumeCheckpoint.OriginalEphemeral
                  : key.Scope === 'run';

            const cleanupToken: ParsedCleanupToken = {
                atespace,
                actorName,
                ateApiAddress: merged.ateApiAddress,
                ateRouterAddress: merged.ateRouterAddress,
                actorTemplateName: merged.actorTemplateName,
                actorTemplateAtespace,
                leaseId: lease.LeaseId,
                runId: key.RunId,
                warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
                isFork,
                ...(isFork && sourceTagName ? { sourceTagAtespace, sourceTagName } : {}),
                ...(resumeCheckpoint
                    ? {
                          consumedCheckpointTag: resumeCheckpoint.TagName,
                          consumedCheckpointAtespace: resumeCheckpoint.Atespace,
                      }
                    : {}),
            };

            return {
                Provider: 'substrate',
                WorkspacePath: SUBSTRATE_WORKSPACE_PATH,
                Key: key,
                Ephemeral: effectiveEphemeral,
                CleanupToken: JSON.stringify(cleanupToken),
                Executor: executor,
            };
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await client.DeleteActor(atespace, actorName);
                    if (tagRefAdded && sourceTagName) {
                        this.actorRegistry.RemoveTagReference(sourceTagAtespace, sourceTagName, forkActorKey);
                    }
                    this.actorRegistry.Delete(atespace, actorName);
                } catch (cleanupError) {
                    const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                    this.actorRegistry.RecordPendingCleanup({
                        Atespace: atespace,
                        ActorName: actorName,
                        AteApiAddress: merged.ateApiAddress,
                        Generation: lease.Generation,
                        IncarnationId: lease.LeaseId,
                        LastError: detail,
                        FailedAt: new Date().toISOString(),
                        ...(tagRefAdded && sourceTagName
                            ? { SourceTagAtespace: sourceTagAtespace, SourceTagName: sourceTagName }
                            : {}),
                    });
                    LogError(
                        `Compensating DeleteActor failed for ${atespace}/${actorName} after provisioning error: ${detail}`,
                    );
                }
            } else if (tagRefAdded && sourceTagName) {
                this.actorRegistry.RemoveTagReference(sourceTagAtespace, sourceTagName, forkActorKey);
            }
            this.actorRegistry.ReleaseLease(atespace, actorName, lease.LeaseId);
            throw error;
        }
    }

    /**
     * Suspends the actor and creates a globally unique, monotonic hibernation snapshot tag,
     * stamping exact generation and original lifetime metadata, and reclaiming any superseded
     * earlier hibernation tag when unreferenced.
     */
    public async CreateHibernationCheckpoint(handle: SandboxHandle): Promise<SandboxCheckpointResult> {
        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            throw new Error(
                `Cannot create hibernation checkpoint for ${meta.atespace}/${meta.actorName}: caller no longer owns the active workspace lease.`,
            );
        }

        const client = this.getControlClient(meta.ateApiAddress);
        const runId = meta.runId ?? handle.Key.RunId;
        const revision = this.actorRegistry.NextCheckpointRevision(meta.atespace, meta.actorName);
        const currentGeneration = this.actorRegistry.GetGeneration(meta.atespace, meta.actorName);
        const supersededTag =
            meta.consumedCheckpointTag ?? this.actorRegistry.Lookup(meta.atespace, meta.actorName)?.LastCheckpointTag;
        const supersededAtespace = meta.consumedCheckpointAtespace ?? meta.atespace;
        const runSegment = normalizeSegment(runId, 28);
        const uniqueToken = randomUUID().replace(/-/g, '').slice(0, 8);
        const tagName = finalizeDnsLabel(`await-${runSegment}-v${revision}-${uniqueToken}`);

        try {
            await client.SuspendActor(meta.atespace, meta.actorName, {
                durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
            });
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');

            await client.CreateTag(meta.atespace, meta.actorName, tagName);
            const result: SandboxCheckpointResult = {
                Atespace: meta.atespace,
                ActorName: meta.actorName,
                TagName: tagName,
                Revision: revision,
                CreatedAt: new Date().toISOString(),
                Generation: currentGeneration,
                OriginalEphemeral: handle.Ephemeral,
                OriginalScope: handle.Key.Scope,
            };
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                LastCheckpointTag: tagName,
                LastCheckpointRevision: revision,
                LastCheckpointGeneration: currentGeneration,
                LastCheckpointError: undefined,
            });

            // Reclaim superseded hibernation tag (e.g., from an earlier pause on the same workspace)
            // when no active forks reference it so consecutive pauses never leak obsolete tags.
            if (supersededTag && supersededTag !== tagName) {
                try {
                    await this.ReclaimTag(supersededAtespace, supersededTag, meta.ateApiAddress);
                } catch (reclaimErr) {
                    const detail = reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr);
                    LogError(
                        `Failed to reclaim superseded checkpoint tag ${supersededAtespace}/${supersededTag}: ${detail}`,
                    );
                }
            }

            return result;
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.actorRegistry.RecordCheckpointError(meta.atespace, meta.actorName, detail);
            throw error;
        }
    }

    /**
     * Releases workspace lease ownership without deleting a suspended remote actor.
     */
    public ReleaseLease(handle: SandboxHandle): void {
        const meta = this.parseCleanupToken(handle);
        this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
        this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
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

        const bindingBefore = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
        const alreadySuspendedWithCheckpoint =
            outcome === 'awaiting_feedback' &&
            bindingBefore?.Status === 'Suspended' &&
            Boolean(bindingBefore.LastCheckpointTag) &&
            !bindingBefore.LastCheckpointError;

        let ephemeralDeleted = false;
        let scheduleIdleAfterRelease: { ttlSeconds: number; generation: number } | null = null;
        try {
            const client = this.getControlClient(meta.ateApiAddress);
            if (outcome === 'awaiting_feedback') {
                this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
                if (!alreadySuspendedWithCheckpoint) {
                    await this.CreateHibernationCheckpoint(handle);
                }
                return;
            }

            const runStatus: SubstrateActorRunStatus =
                outcome === 'success' ? 'Completed' : outcome === 'cancelled' ? 'Cancelled' : 'Failed';
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, runStatus);

            if (handle.Ephemeral || meta.isFork) {
                this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
                await client.DeleteActor(meta.atespace, meta.actorName);
                if (meta.isFork && meta.sourceTagAtespace && meta.sourceTagName) {
                    this.actorRegistry.RemoveTagReference(
                        meta.sourceTagAtespace,
                        meta.sourceTagName,
                        `${meta.atespace}/${meta.actorName}`,
                    );
                }
                ephemeralDeleted = true;
                LogStatus(`Substrate actor deleted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else if (outcome === 'cancelled' || outcome === 'failure') {
                this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
                await client.RevertActor(meta.atespace, meta.actorName);
                LogStatus(`Substrate actor reverted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else {
                const warmIdleTtl = meta.warmIdleTtlSeconds ?? 0;
                if (warmIdleTtl > 0) {
                    scheduleIdleAfterRelease = {
                        ttlSeconds: warmIdleTtl,
                        generation: this.actorRegistry.GetGeneration(meta.atespace, meta.actorName),
                    };
                    LogStatus(
                        `Substrate actor kept warm for ${warmIdleTtl}s (${outcome}): ${meta.atespace}/${meta.actorName}`,
                    );
                } else {
                    await client.SuspendActor(meta.atespace, meta.actorName);
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                        LastCheckpointTag: undefined,
                        LastCheckpointGeneration: undefined,
                    });
                    LogStatus(`Substrate actor suspended (${outcome}): ${meta.atespace}/${meta.actorName}`);
                }
            }

            // Reclaim consumed hibernation checkpoint tag once continuation finishes (for BOTH
            // ephemeral AND durable continuations!), if no live forks still depend on it.
            if (meta.consumedCheckpointTag && meta.consumedCheckpointAtespace) {
                try {
                    await this.ReclaimTag(
                        meta.consumedCheckpointAtespace,
                        meta.consumedCheckpointTag,
                        meta.ateApiAddress,
                    );
                } catch (tagErr) {
                    const detail = tagErr instanceof Error ? tagErr.message : String(tagErr);
                    LogError(
                        `Failed to reclaim consumed checkpoint tag ${meta.consumedCheckpointAtespace}/${meta.consumedCheckpointTag}: ${detail}`,
                    );
                }
            }
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            if (outcome === 'awaiting_feedback') {
                throw error;
            }
            if (handle.Ephemeral || meta.isFork) {
                this.actorRegistry.RecordPendingCleanup({
                    Atespace: meta.atespace,
                    ActorName: meta.actorName,
                    AteApiAddress: meta.ateApiAddress,
                    Generation: this.actorRegistry.GetGeneration(meta.atespace, meta.actorName),
                    IncarnationId: meta.leaseId ?? randomUUID(),
                    LastError: detail,
                    FailedAt: new Date().toISOString(),
                    ...(meta.isFork && meta.sourceTagAtespace && meta.sourceTagName
                        ? { SourceTagAtespace: meta.sourceTagAtespace, SourceTagName: meta.sourceTagName }
                        : {}),
                });
            }
            LogError(`Failed to finalize Substrate actor ${meta.atespace}/${meta.actorName}: ${detail}`);
        } finally {
            if ((handle.Ephemeral || meta.isFork) && ephemeralDeleted) {
                this.actorRegistry.Delete(meta.atespace, meta.actorName);
            }
            if (meta.leaseId) {
                this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
            }
            if (scheduleIdleAfterRelease && !this.actorRegistry.GetActiveLease(meta.atespace, meta.actorName)) {
                this.scheduleIdleSuspend(
                    meta.atespace,
                    meta.actorName,
                    meta.ateApiAddress,
                    scheduleIdleAfterRelease.ttlSeconds,
                    scheduleIdleAfterRelease.generation,
                );
            }
        }
    }

    /**
     * Captures a durable run-scoped snapshot Tag at a verified step boundary (`SuspendActor` → `CreateTag`),
     * enforcing lease ownership, making same-step retry idempotent, and recovering actor state on
     * tagging failure when `ResumeAfterCheckpoint !== false`.
     */
    public async CheckpointStep(
        handle: SandboxHandle,
        stepId: string,
        options: { ResumeAfterCheckpoint?: boolean } = {},
    ): Promise<string> {
        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            throw new Error(
                `Cannot checkpoint non-owning handle ${meta.atespace}/${meta.actorName} (run=${meta.runId ?? handle.Key.RunId}).`,
            );
        }
        const client = this.getControlClient(meta.ateApiAddress);
        const runId = meta.runId ?? handle.Key.RunId;
        const tagName = buildStepCheckpointTagName(runId, stepId);
        const shouldResume = options.ResumeAfterCheckpoint !== false;

        // Idempotent retry: if this exact step tag was already confirmed for this workspace, ensure
        // desired running/suspended state without triggering a duplicate CreateTag collision.
        const existingBinding = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
        if (existingBinding?.LastCheckpointTag === tagName && !existingBinding.LastCheckpointError) {
            if (shouldResume && existingBinding.Status === 'Suspended') {
                await client.ResumeActor(meta.atespace, meta.actorName);
                this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                    LastCheckpointTag: tagName,
                    LastCheckpointError: undefined,
                });
            }
            return tagName;
        }

        let suspended = false;
        try {
            await client.SuspendActor(meta.atespace, meta.actorName, {
                durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
            });
            suspended = true;
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');

            try {
                await client.CreateTag(meta.atespace, meta.actorName, tagName);
            } catch (tagError) {
                if (!isAlreadyExistsTagError(tagError)) {
                    throw tagError;
                }
                // Treat 409 / AlreadyExists on our run-scoped step tag as an idempotent retry.
            }

            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                LastCheckpointTag: tagName,
                LastCheckpointError: undefined,
            });

            if (shouldResume) {
                await client.ResumeActor(meta.atespace, meta.actorName);
                this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                    LastCheckpointTag: tagName,
                    LastCheckpointError: undefined,
                });
            }
            return tagName;
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            if (suspended && shouldResume) {
                // Attempt recovery back to Running so a transient CreateTag error does not leave
                // an active turn stranded in Suspended state.
                try {
                    await client.ResumeActor(meta.atespace, meta.actorName);
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                        LastCheckpointError: detail,
                    });
                } catch {
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                        LastCheckpointError: detail,
                    });
                }
            } else {
                this.actorRegistry.RecordCheckpointError(meta.atespace, meta.actorName, detail);
            }
            throw error;
        }
    }

    /** Reverts an Actor to its last durable snapshot, discarding dirty in-memory/rootfs mutations. */
    public async RevertToLastCheckpoint(handle: SandboxHandle): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        const client = this.getControlClient(meta.ateApiAddress);
        await client.RevertActor(meta.atespace, meta.actorName);
    }

    /**
     * Creates a copy-on-write forked workspace from an existing snapshot tag (`sourceTagName`),
     * provisioning an ephemeral branch actor with independent lifetime and cleanup ownership.
     */
    public async ForkFromTag(
        branchKey: WorkspaceKey,
        sourceTagName: string,
        config: Omit<SandboxConfig, 'Concurrency' | 'SourceSnapshotTag'> = {},
    ): Promise<SandboxHandle> {
        return this.Provision(branchKey, {
            ...config,
            Concurrency: 'fork',
            SourceSnapshotTag: sourceTagName,
        });
    }

    /**
     * Captures a fresh snapshot tag from a live parent workspace handle and forks a new
     * copy-on-write branch workspace from it, inheriting the parent's complete effective
     * routing, atespace, control API address, and ActorTemplate configuration.
     */
    public async ForkFromHandle(
        parentHandle: SandboxHandle,
        branchKey: WorkspaceKey,
        config: Omit<SandboxConfig, 'Concurrency' | 'SourceSnapshotTag'> = {},
    ): Promise<{ SourceTagName: string; BranchHandle: SandboxHandle }> {
        const parentToken = this.parseCleanupToken(parentHandle);
        const tagName = await this.CheckpointStep(parentHandle, `fork-${branchKey.RunId}`, {
            ResumeAfterCheckpoint: true,
        });
        const inheritedSubstrate: SubstrateSandboxOptions = {
            atespace: parentToken.atespace,
            ateApiAddress: parentToken.ateApiAddress,
            ...(parentToken.ateRouterAddress ? { ateRouterAddress: parentToken.ateRouterAddress } : {}),
            ...(parentToken.actorTemplateName ? { actorTemplateName: parentToken.actorTemplateName } : {}),
            ...(parentToken.actorTemplateAtespace
                ? { actorTemplateAtespace: parentToken.actorTemplateAtespace }
                : {}),
            ...(config.substrate ?? {}),
        };
        const branchHandle = await this.ForkFromTag(branchKey, tagName, {
            ...config,
            substrate: inheritedSubstrate,
        });
        return { SourceTagName: tagName, BranchHandle: branchHandle };
    }

    private validateRuntimeOptions(
        merged: {
            preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>;
            warmIdleTtlSeconds: number;
        },
    ): void {
        MapSnapshotFidelityToWire(merged.preferredFidelity);
        if (
            typeof merged.warmIdleTtlSeconds !== 'number' ||
            !Number.isFinite(merged.warmIdleTtlSeconds) ||
            merged.warmIdleTtlSeconds < 0
        ) {
            throw new Error(
                `Invalid Substrate warmIdleTtlSeconds: ${String(merged.warmIdleTtlSeconds)}. Must be a finite number >= 0.`,
            );
        }
    }

    private async ensureTemplateFidelity(
        client: ISubstrateControlClient,
        templateAtespace: string,
        templateName: string,
        preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>,
        requireConfirmedFidelity: boolean,
        actorTemplateImage?: string,
    ): Promise<void> {
        const desiredWire = MapSnapshotFidelityToWire(preferredFidelity);
        if (!client.GetActorTemplate) {
            if (requireConfirmedFidelity) {
                throw new Error(
                    `Control client does not implement GetActorTemplate; cannot confirm requested preferredFidelity=${preferredFidelity} (${desiredWire}) for ${templateAtespace}/${templateName}.`,
                );
            }
            return;
        }
        const existingTemplate = await client.GetActorTemplate(templateAtespace, templateName);
        if (existingTemplate) {
            const actualWire = existingTemplate.snapshotConfig?.preferredFidelity;
            if (!actualWire) {
                if (requireConfirmedFidelity || desiredWire !== 'SNAPSHOT_FIDELITY_MEMORY') {
                    throw new Error(
                        `ActorTemplate ${templateAtespace}/${templateName} omits snapshotConfig.preferredFidelity ` +
                            `(control-plane defaults to SNAPSHOT_FIDELITY_MEMORY); cannot confirm requested preferredFidelity=${preferredFidelity} (${desiredWire}).`,
                    );
                }
                return;
            }
            if (actualWire !== desiredWire) {
                throw new Error(
                    `ActorTemplate ${templateAtespace}/${templateName} has preferredFidelity=${actualWire}, ` +
                        `which conflicts with requested preferredFidelity=${preferredFidelity} (${desiredWire}).`,
                );
            }
            return;
        }
        if (actorTemplateImage && client.CreateActorTemplate) {
            await client.CreateActorTemplate({
                atespace: templateAtespace,
                name: templateName,
                image: actorTemplateImage,
                preferredFidelity,
            });
            return;
        }
        if (requireConfirmedFidelity) {
            throw new Error(
                `ActorTemplate ${templateAtespace}/${templateName} was not found and no actorTemplateImage was supplied; ` +
                    `cannot confirm requested preferredFidelity=${preferredFidelity} (${desiredWire}).`,
            );
        }
    }

    private scheduleIdleSuspend(
        atespace: string,
        actorName: string,
        ateApiAddress: string,
        warmIdleTtlSeconds: number,
        expectedGeneration: number,
    ): void {
        this.actorRegistry.ScheduleIdleTimer(
            atespace,
            actorName,
            warmIdleTtlSeconds * 1000,
            expectedGeneration,
            async () => {
                const client = this.getControlClient(ateApiAddress);
                try {
                    await client.SuspendActor(atespace, actorName, {
                        durabilityMode: 'DURABILITY_MODE_ASYNCHRONOUS',
                    });
                    this.actorRegistry.UpdateStatus(atespace, actorName, 'Suspended', {
                        LastCheckpointTag: undefined,
                        LastCheckpointGeneration: undefined,
                    });
                } catch (error) {
                    const detail = error instanceof Error ? error.message : String(error);
                    LogError(`Warm-idle suspend failed for ${atespace}/${actorName}: ${detail}`);
                }
            },
            this.providerInstanceId,
        );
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
                        ateRouterAddress: parsed.ateRouterAddress ?? this.defaults.ateRouterAddress,
                        actorTemplateName: parsed.actorTemplateName,
                        actorTemplateAtespace: parsed.actorTemplateAtespace,
                        leaseId: parsed.leaseId,
                        runId: parsed.runId,
                        warmIdleTtlSeconds: parsed.warmIdleTtlSeconds,
                        isFork: parsed.isFork,
                        sourceTagAtespace: parsed.sourceTagAtespace,
                        sourceTagName: parsed.sourceTagName,
                        consumedCheckpointTag: parsed.consumedCheckpointTag,
                        consumedCheckpointAtespace: parsed.consumedCheckpointAtespace,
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
            ateRouterAddress: merged.ateRouterAddress,
            actorTemplateName: merged.actorTemplateName,
            actorTemplateAtespace: merged.actorTemplateAtespace ?? merged.atespace,
            warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
        };
    }
}
