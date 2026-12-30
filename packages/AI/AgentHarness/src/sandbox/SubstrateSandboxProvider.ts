import { createHash, randomUUID } from 'node:crypto';
import { LogError, LogStatus } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { SubstrateSandboxOptions } from '../types.js';
import { CompileHierarchicalEgressRules } from '../egress/CompileHierarchicalEgressRules.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    IsSubstrateActorRunning,
    MapSnapshotFidelityToWire,
    NormalizeSubstrateVersion,
    ResumeSubstrateActorOptions,
    SubstrateActorState,
    SubstrateActorTemplate,
    SubstrateDeleteActorOptions,
    SubstrateResourceVersion,
    SubstrateVersionsEqual,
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
    ActorUid?: string;
    ActorVersion?: SubstrateResourceVersion;
    LastColdStartMs?: number;
    LastResumeMs?: number;
    LastCheckpointTag?: string;
    LastStepCheckpointTag?: string;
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
    /** Exact generation observed immediately before this lease was granted (used for atomic rollback). */
    PriorGeneration: number;
    AcquiredAt: string;
}

/** Record of an ephemeral/fork/failed-provision actor whose remote `DeleteActor` failed and requires conditional reconciliation. */
export interface SubstratePendingCleanup {
    Atespace: string;
    ActorName: string;
    AteApiAddress: string;
    /** Acquisition generation that created/owned this actor incarnation; reconciliation aborts if a newer generation successfully recovered the actor. */
    Generation: number;
    /** Unique lease/incarnation token identifying the exact acquisition that failed cleanup. */
    IncarnationId: string;
    /** Authoritative control-plane UID of the actor incarnation to conditionally delete (`DeleteOptions.uid`). */
    ActorUid?: string;
    /** Authoritative control-plane resource version of the actor incarnation (`DeleteOptions.version`). */
    ActorVersion?: SubstrateResourceVersion;
    /** Whether the workspace was ephemeral (`Scope === 'run'`); durable actors require authoritative preconditions before background deletion. */
    IsEphemeral?: boolean;
    /** Process-wide recovery ledger sequence observed when this cleanup was recorded; prevents deleting an actor recovered via idempotent same-version ResumeActor. */
    RecoverySeqAtFailure?: number;
    LastError: string;
    FailedAt: string;
    SourceTagAtespace?: string;
    SourceTagName?: string;
    ForkTagRefId?: string;
}

/**
 * Optional external distributed lock/lease coordinator for multi-host deployments sharing durable
 * Substrate actors across separate processes.
 */
export interface ISubstrateWorkspaceCoordinator {
    Acquire(
        atespace: string,
        actorName: string,
        runId: string,
        concurrency: 'queue' | 'fail',
        signal?: AbortSignal,
    ): Promise<{ LeaseToken: string }>;
    Release(atespace: string, actorName: string, leaseToken: string): Promise<void>;
}

/** Coordination mode for {@link SubstrateSandboxProvider}. */
export type SubstrateCoordinationMode = 'single-host' | 'distributed';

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
    coordinatorLeaseToken?: string;
    runId?: string;
    actorUid?: string;
    actorVersion?: SubstrateResourceVersion;
    warmIdleTtlSeconds?: number;
    isFork?: boolean;
    sourceTagAtespace?: string;
    sourceTagName?: string;
    forkTagRefId?: string;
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
/**
 * Process-wide recovery ownership ledger backed by {@link BaseSingleton} so even independent
 * {@link SubstrateActorRegistry} instances sharing a process coordinate active ownership and
 * idempotent same-version `ResumeActor` recoveries (where upstream `workflow_resume.go` preserves
 * the actor's resource version).
 */
interface ActiveReconciliationTarget {
    token: string;
    uid?: string;
    version?: string;
}

class SubstrateRecoveryLedger extends BaseSingleton<SubstrateRecoveryLedger> {
    private readonly entries = new Map<
        string,
        {
            seq: number;
            activeOwners: Set<string>;
            inFlightProvisions: Set<string>;
            activeReconciliations: Map<string, ActiveReconciliationTarget>;
        }
    >();

    public constructor() {
        super();
    }

    public static get Instance(): SubstrateRecoveryLedger {
        return SubstrateRecoveryLedger.getInstance<SubstrateRecoveryLedger>();
    }

    private getOrCreate(atespace: string, actorName: string) {
        const key = `${atespace}/${actorName}`;
        let entry = this.entries.get(key);
        if (!entry) {
            entry = {
                seq: 0,
                activeOwners: new Set<string>(),
                inFlightProvisions: new Set<string>(),
                activeReconciliations: new Map<string, ActiveReconciliationTarget>(),
            };
            this.entries.set(key, entry);
        }
        return entry;
    }

    public GetSeq(atespace: string, actorName: string): number {
        return this.entries.get(`${atespace}/${actorName}`)?.seq ?? 0;
    }

    public HasActiveOwner(atespace: string, actorName: string): boolean {
        const entry = this.entries.get(`${atespace}/${actorName}`);
        return entry !== undefined && entry.activeOwners.size > 0;
    }

    public IsProvisioning(atespace: string, actorName: string): boolean {
        const entry = this.entries.get(`${atespace}/${actorName}`);
        return entry !== undefined && entry.inFlightProvisions.size > 0;
    }

    public BeginProvisioning(atespace: string, actorName: string, ownerToken: string): void {
        this.getOrCreate(atespace, actorName).inFlightProvisions.add(ownerToken);
    }

    public EndProvisioning(atespace: string, actorName: string, ownerToken: string): void {
        this.entries.get(`${atespace}/${actorName}`)?.inFlightProvisions.delete(ownerToken);
    }

    public BeginReconciliation(
        atespace: string,
        actorName: string,
        token: string,
        uid?: string,
        version?: SubstrateResourceVersion,
    ): void {
        this.getOrCreate(atespace, actorName).activeReconciliations.set(token, {
            token,
            uid,
            version: NormalizeSubstrateVersion(version),
        });
    }

    public EndReconciliation(atespace: string, actorName: string, token: string): void {
        this.entries.get(`${atespace}/${actorName}`)?.activeReconciliations.delete(token);
    }

    public IsReconcilingTarget(
        atespace: string,
        actorName: string,
        uid?: string,
        version?: SubstrateResourceVersion,
    ): boolean {
        const entry = this.entries.get(`${atespace}/${actorName}`);
        if (!entry || entry.activeReconciliations.size === 0) {
            return false;
        }
        const normVer = NormalizeSubstrateVersion(version);
        for (const target of entry.activeReconciliations.values()) {
            const uidMatches = target.uid === undefined || uid === undefined || target.uid === uid;
            const verMatches = target.version === undefined || normVer === undefined || target.version === normVer;
            if (uidMatches && verMatches) {
                return true;
            }
        }
        return false;
    }

    public RecordRecovery(atespace: string, actorName: string, ownerToken: string): number {
        const entry = this.getOrCreate(atespace, actorName);
        entry.inFlightProvisions.delete(ownerToken);
        entry.seq += 1;
        entry.activeOwners.add(ownerToken);
        return entry.seq;
    }

    public ReleaseOwner(atespace: string, actorName: string, ownerToken: string): void {
        const entry = this.entries.get(`${atespace}/${actorName}`);
        if (entry) {
            entry.activeOwners.delete(ownerToken);
            entry.inFlightProvisions.delete(ownerToken);
        }
    }
}

class SubstrateActorRegistrySingleton extends BaseSingleton<SubstrateActorRegistrySingleton> {
    public readonly Registry = new SubstrateActorRegistry();

    public constructor() {
        super();
    }

    public static get Instance(): SubstrateActorRegistrySingleton {
        return SubstrateActorRegistrySingleton.getInstance<SubstrateActorRegistrySingleton>();
    }
}

export class SubstrateActorRegistry {
    private readonly bindings = new Map<string, SubstrateActorBinding>();
    private readonly activeLeases = new Map<string, SubstrateWorkspaceLease>();
    private readonly leaseWaiters = new Map<string, PendingLeaseWaiter[]>();
    private readonly generations = new Map<string, number>();
    private readonly confirmedRecoveryGenerations = new Map<string, number>();
    private readonly idleTimers = new Map<string, ScheduledIdleTimer>();
    private readonly pendingCleanups = new Map<string, SubstratePendingCleanup>();
    private readonly checkpointRevisions = new Map<string, number>();
    private readonly tagReferences = new Map<string, Set<string>>();
    private readonly initiatedDeletions = new Map<string, string>();

    public static get Instance(): SubstrateActorRegistry {
        return SubstrateActorRegistrySingleton.Instance.Registry;
    }

    /** Creates a genuinely isolated registry instance (independent from the global BaseSingleton store) for tests. */
    public static CreateIsolatedInstance(): SubstrateActorRegistry {
        return new SubstrateActorRegistry();
    }

    public Register(binding: SubstrateActorBinding): void {
        const key = this.keyOf(binding.Atespace, binding.ActorName);
        this.bindings.set(key, { ...binding });
        const currentGen = this.generations.get(key) ?? 0;
        const priorConfirmed = this.confirmedRecoveryGenerations.get(key) ?? 0;
        if (currentGen > priorConfirmed) {
            this.confirmedRecoveryGenerations.set(key, currentGen);
        }
    }

    public GetConfirmedRecoveryGeneration(atespace: string, actorName: string): number {
        return this.confirmedRecoveryGenerations.get(this.keyOf(atespace, actorName)) ?? 0;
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
                | 'ActorUid'
                | 'ActorVersion'
                | 'LastCheckpointTag'
                | 'LastStepCheckpointTag'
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

    public MarkInitiatedDeletion(atespace: string, actorName: string, actorUid: string): void {
        this.initiatedDeletions.set(this.keyOf(atespace, actorName), actorUid);
    }

    public HasInitiatedDeletion(atespace: string, actorName: string, actorUid: string): boolean {
        return this.initiatedDeletions.get(this.keyOf(atespace, actorName)) === actorUid;
    }

    public ClearInitiatedDeletion(atespace: string, actorName: string): void {
        this.initiatedDeletions.delete(this.keyOf(atespace, actorName));
    }

    /**
     * Rolls back the generation increment from a failed acquisition attempt that errored BEFORE
     * mutating remote actor state (e.g. transient `GetActor` failure), preserving retry eligibility
     * for unchanged checkpoints.
     */
    public RollbackGeneration(
        atespace: string,
        actorName: string,
        leaseId: string,
        priorGeneration: number,
    ): void {
        const key = this.keyOf(atespace, actorName);
        const active = this.activeLeases.get(key);
        if (active?.LeaseId === leaseId && this.generations.get(key) === active.Generation) {
            this.generations.set(key, priorGeneration);
        }
    }

    public Delete(atespace: string, actorName: string): void {
        const key = this.keyOf(atespace, actorName);
        this.bindings.delete(key);
        this.pendingCleanups.delete(key);
        this.initiatedDeletions.delete(key);
    }

    public RecordPendingCleanup(entry: SubstratePendingCleanup): void {
        const key = this.keyOf(entry.Atespace, entry.ActorName);
        this.pendingCleanups.set(key, { ...entry });
        this.UpdateStatus(entry.Atespace, entry.ActorName, 'Failed', {
            PendingCleanupError: entry.LastError,
        });
    }

    public GetPendingCleanup(atespace: string, actorName: string): SubstratePendingCleanup | undefined {
        const entry = this.pendingCleanups.get(this.keyOf(atespace, actorName));
        return entry ? { ...entry } : undefined;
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
        if (signal?.aborted) {
            throw new Error(`Substrate workspace acquisition aborted before lock for ${atespace}/${actorName}.`);
        }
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

    /**
     * Acquires an exclusive reconciliation lease when no active run lease is held and no newer
     * generation has successfully recovered/registered the actor. Failed reacquisition attempts
     * bump `generations` without advancing `confirmedRecoveryGenerations`, so unresolved cleanups
     * remain reconcilable until either deletion or confirmed recovery succeeds.
     */
    public TryAcquireReconciliationLease(
        atespace: string,
        actorName: string,
        maxConfirmedRecoveryGeneration: number,
    ): SubstrateWorkspaceLease | null {
        const key = this.keyOf(atespace, actorName);
        if (this.activeLeases.has(key)) {
            return null;
        }
        if ((this.confirmedRecoveryGenerations.get(key) ?? 0) > maxConfirmedRecoveryGeneration) {
            return null;
        }
        const lease = this.createLease(atespace, actorName, '__reconcile_cleanup__');
        this.activeLeases.set(key, lease);
        return { ...lease };
    }

    /**
     * Acquires an exclusive lock WITHOUT advancing `generations`. Used by `ReclaimAbandonedCheckpoint`
     * so a transient remote `DeleteActor` failure leaves the checkpoint's generation intact and retryable.
     */
    public TryAcquireNonAdvancingLease(
        atespace: string,
        actorName: string,
        runId: string,
    ): SubstrateWorkspaceLease | null {
        const key = this.keyOf(atespace, actorName);
        this.CancelIdleTimer(atespace, actorName);
        if (this.activeLeases.has(key)) {
            return null;
        }
        const currentGen = this.generations.get(key) ?? 0;
        const lease: SubstrateWorkspaceLease = {
            LeaseId: randomUUID(),
            Atespace: atespace,
            ActorName: actorName,
            RunId: runId,
            Generation: currentGen,
            PriorGeneration: currentGen,
            AcquiredAt: new Date().toISOString(),
        };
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
        this.confirmedRecoveryGenerations.clear();
        this.pendingCleanups.clear();
        this.checkpointRevisions.clear();
        this.tagReferences.clear();
        this.initiatedDeletions.clear();
    }

    private createLease(atespace: string, actorName: string, runId: string): SubstrateWorkspaceLease {
        const key = this.keyOf(atespace, actorName);
        const priorGen = this.generations.get(key) ?? 0;
        const nextGen = priorGen + 1;
        this.generations.set(key, nextGen);
        return {
            LeaseId: randomUUID(),
            Atespace: atespace,
            ActorName: actorName,
            RunId: runId,
            Generation: nextGen,
            PriorGeneration: priorGen,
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
        .replace(/^-|-$/g, '');
    const sliced = cleaned.slice(0, maxLen).replace(/-+$/g, '');
    return sliced.length > 0 ? sliced : 'id';
}

function normalizeSegment(raw: string, maxLen: number): string {
    const lowered = raw.toLowerCase();
    const cleaned = lowered
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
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

function isActorSuspendedState(state: SubstrateActorState | undefined): boolean {
    return state === 'ACTOR_STATE_SUSPENDED' || state === 'SUSPENDED';
}

function isAlreadyExistsTagError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return /(?:\b409\b|already exists)/i.test(msg);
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
    /**
     * Deployment coordination mode. Defaults to `'single-host'` (in-process registry).
     * Passing `'distributed'` requires `workspaceCoordinator` and fails closed if omitted.
     */
    coordinationMode?: SubstrateCoordinationMode;
    /** Optional external distributed lease coordinator for multi-host deployments. */
    workspaceCoordinator?: ISubstrateWorkspaceCoordinator;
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
    private readonly coordinationMode: SubstrateCoordinationMode;
    private readonly workspaceCoordinator?: ISubstrateWorkspaceCoordinator;
    private readonly providerInstanceId = randomUUID();
    private readonly pendingSupersededTags = new Map<string, { atespace: string; tagName: string }>();

    public constructor(options?: SubstrateSandboxProviderOptions | SubstrateSandboxOptions) {
        if (
            options &&
            ('defaults' in options ||
                'controlClient' in options ||
                'executorFactory' in options ||
                'actorRegistry' in options ||
                'coordinationMode' in options ||
                'workspaceCoordinator' in options)
        ) {
            const opts = options as SubstrateSandboxProviderOptions;
            this.defaults = opts.defaults ? { ...opts.defaults } : {};
            this.controlClientOverride = opts.controlClient;
            this.executorFactory = opts.executorFactory;
            this.actorRegistry = opts.actorRegistry ?? SubstrateActorRegistry.Instance;
            this.coordinationMode = opts.coordinationMode ?? (opts.workspaceCoordinator ? 'distributed' : 'single-host');
            this.workspaceCoordinator = opts.workspaceCoordinator;
        } else {
            this.defaults = options ? { ...(options as SubstrateSandboxOptions) } : {};
            this.actorRegistry = SubstrateActorRegistry.Instance;
            this.coordinationMode = 'single-host';
        }
        if (this.coordinationMode === 'distributed' && !this.workspaceCoordinator) {
            throw new Error(
                "SubstrateSandboxProvider coordinationMode='distributed' requires a workspaceCoordinator implementation.",
            );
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
            const confirmedRecoveryGen = this.actorRegistry.GetConfirmedRecoveryGeneration(
                item.Atespace,
                item.ActorName,
            );
            const ledger = SubstrateRecoveryLedger.Instance;
            const recoveredCrossRegistry =
                ledger.HasActiveOwner(item.Atespace, item.ActorName) ||
                (item.RecoverySeqAtFailure !== undefined &&
                    ledger.GetSeq(item.Atespace, item.ActorName) > item.RecoverySeqAtFailure);
            if (confirmedRecoveryGen > item.Generation || recoveredCrossRegistry) {
                // Actor was confirmed recovered (locally or by another provider/registry via idempotent ResumeActor) — retire obsolete cleanup.
                this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                continue;
            }
            if (ledger.IsProvisioning(item.Atespace, item.ActorName)) {
                // Unconfirmed concurrent provisioning is in flight — defer cleanup WITHOUT clearing the record
                // so a subsequent reconciliation tick still deletes the orphan if that attempt fails.
                continue;
            }
            const maintLease = this.actorRegistry.TryAcquireReconciliationLease(
                item.Atespace,
                item.ActorName,
                item.Generation,
            );
            if (!maintLease) {
                // Active lease or concurrent recovery won; leave unresolved until confirmed recovered or free.
                if (
                    this.actorRegistry.GetConfirmedRecoveryGeneration(item.Atespace, item.ActorName) >
                    item.Generation
                ) {
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                }
                continue;
            }
            let coordLeaseToken: string | undefined;
            try {
                if (this.workspaceCoordinator) {
                    try {
                        const coordLease = await this.workspaceCoordinator.Acquire(
                            item.Atespace,
                            item.ActorName,
                            '__reconcile_cleanup__',
                            'fail',
                        );
                        coordLeaseToken = coordLease.LeaseToken;
                    } catch {
                        // Another host currently owns the distributed lock; skip destructive cleanup.
                        continue;
                    }
                }
                const client = this.getControlClient(item.AteApiAddress);
                const remote = await client.GetActor(item.Atespace, item.ActorName);
                // Re-check process-wide recovery ledger IMMEDIATELY after awaiting GetActor (before any
                // early-retirement branch) so concurrent in-flight provisioning defers without clearing
                // and confirmed cross-registry recovery retires cleanly.
                if (
                    ledger.HasActiveOwner(item.Atespace, item.ActorName) ||
                    (item.RecoverySeqAtFailure !== undefined &&
                        ledger.GetSeq(item.Atespace, item.ActorName) > item.RecoverySeqAtFailure)
                ) {
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                    continue;
                }
                if (ledger.IsProvisioning(item.Atespace, item.ActorName)) {
                    // Unconfirmed concurrent provisioning started during GetActor — defer without clearing.
                    continue;
                }
                if (!remote) {
                    if (item.SourceTagAtespace && item.SourceTagName) {
                        this.removeTagReference(
                            item.SourceTagAtespace,
                            item.SourceTagName,
                            item.ForkTagRefId ?? `${item.Atespace}/${item.ActorName}`,
                        );
                    }
                    this.actorRegistry.Delete(item.Atespace, item.ActorName);
                    reconciled += 1;
                    continue;
                }
                if (item.ActorUid !== undefined && remote.metadata?.uid !== item.ActorUid) {
                    // Remote actor was replaced by a different incarnation under the same name.
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                    continue;
                }
                if (item.ActorUid === undefined && remote.metadata?.uid !== undefined) {
                    // Authoritative UID exists remotely that we do not own.
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                    continue;
                }
                if (
                    item.ActorVersion !== undefined &&
                    remote.metadata?.version !== undefined &&
                    !SubstrateVersionsEqual(remote.metadata.version, item.ActorVersion)
                ) {
                    // Remote actor was mutated/recovered by another owner after our failed attempt.
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                    continue;
                }
                const hasAuthoritativeMatch =
                    item.ActorUid !== undefined &&
                    item.ActorUid.trim().length > 0 &&
                    NormalizeSubstrateVersion(item.ActorVersion) !== undefined &&
                    remote.metadata?.uid === item.ActorUid &&
                    SubstrateVersionsEqual(remote.metadata?.version, item.ActorVersion);
                if (!hasAuthoritativeMatch) {
                    // Strictly require both authoritative UID and verified version preconditions before
                    // issuing destructive DeleteActor (SuspendActor fencing cannot invalidate a UID-only
                    // delete). Retire if the remote actor is running or durable; otherwise defer without
                    // deleting or clearing the pending cleanup record.
                    if (IsSubstrateActorRunning(remote) || item.IsEphemeral === false) {
                        this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                    }
                    continue;
                }
                const reconToken = maintLease.LeaseId;
                ledger.BeginReconciliation(
                    item.Atespace,
                    item.ActorName,
                    reconToken,
                    item.ActorUid,
                    item.ActorVersion,
                );
                try {
                    const deleteOpts = buildDeleteActorOptions(item.ActorUid, item.ActorVersion);
                    await (deleteOpts
                        ? client.DeleteActor(item.Atespace, item.ActorName, deleteOpts)
                        : client.DeleteActor(item.Atespace, item.ActorName));
                } finally {
                    ledger.EndReconciliation(item.Atespace, item.ActorName, reconToken);
                }
                if (item.SourceTagAtespace && item.SourceTagName) {
                    this.removeTagReference(
                        item.SourceTagAtespace,
                        item.SourceTagName,
                        item.ForkTagRefId ?? `${item.Atespace}/${item.ActorName}`,
                    );
                }
                this.actorRegistry.Delete(item.Atespace, item.ActorName);
                reconciled += 1;
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                if (isPreconditionMismatchError(detail)) {
                    // Conditional DeleteOptions rejected because another owner/incarnation replaced or mutated the actor.
                    this.actorRegistry.ClearPendingCleanup(item.Atespace, item.ActorName);
                } else {
                    // Preserve original Generation, ActorUid, and ActorVersion so subsequent retries stay valid.
                    this.actorRegistry.RecordPendingCleanup({
                        ...item,
                        LastError: detail,
                        FailedAt: new Date().toISOString(),
                    });
                }
            } finally {
                if (coordLeaseToken && this.workspaceCoordinator) {
                    await this.workspaceCoordinator
                        .Release(item.Atespace, item.ActorName, coordLeaseToken)
                        .catch((err) => {
                            LogError(
                                `Failed to release distributed coordinator lease for ${item.Atespace}/${item.ActorName}: ${err instanceof Error ? err.message : String(err)}`,
                            );
                        });
                }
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
        // Use a non-advancing lease so transient DeleteActor failures preserve the checkpoint's
        // generation and remain cleanly retryable without stranding the abandoned actor.
        const lease = this.actorRegistry.TryAcquireNonAdvancingLease(
            checkpoint.Atespace,
            checkpoint.ActorName,
            `__reclaim_${checkpoint.TagName}`,
        );
        if (!lease) {
            throw new Error(
                `Substrate workspace ${checkpoint.Atespace}/${checkpoint.ActorName} is currently locked and cannot be reclaimed.`,
            );
        }
        try {
            const binding = this.actorRegistry.Lookup(checkpoint.Atespace, checkpoint.ActorName);
            const isConfirmedEphemeral = checkpoint.OriginalEphemeral === true;
            const hasConfirmedGeneration =
                typeof checkpoint.Generation === 'number' && Number.isFinite(checkpoint.Generation);
            const generationMatches = hasConfirmedGeneration && currentGenBefore === checkpoint.Generation;
            const hasAuthoritativeUid =
                typeof checkpoint.ActorUid === 'string' && checkpoint.ActorUid.trim().length > 0;
            const normalizedCheckpointVersion = NormalizeSubstrateVersion(checkpoint.ActorVersion);
            const hasCompleteCheckpointIdentity =
                hasAuthoritativeUid && normalizedCheckpointVersion !== undefined;
            const localMatchesCheckpoint =
                binding?.Status === 'Suspended' &&
                binding.LastCheckpointTag === checkpoint.TagName &&
                generationMatches;

            let actorDeleted = false;
            if (isConfirmedEphemeral && localMatchesCheckpoint && hasCompleteCheckpointIdentity) {
                const cpUid = checkpoint.ActorUid!.trim();
                const remote = await client.GetActor(checkpoint.Atespace, checkpoint.ActorName);
                if (remote) {
                    const remoteState = remote.status?.state ?? remote.state;
                    const remoteUid = remote.metadata?.uid;
                    const remoteVersion = remote.metadata?.version;
                    const isDeletingOurActor =
                        remoteState === 'ACTOR_STATE_DELETING' &&
                        remoteUid === cpUid &&
                        this.actorRegistry.HasInitiatedDeletion(checkpoint.Atespace, checkpoint.ActorName, cpUid);

                    if (isDeletingOurActor) {
                        // Partial remote deletion left actor in ACTOR_STATE_DELETING (upstream workflow_delete.go:43-51).
                        // Retry conditional deletion using the remote's current version (matching our UID) and
                        // NEVER delete the tag while the actor still exists.
                        const retryOpts = buildDeleteActorOptions(
                            cpUid,
                            remoteVersion ?? checkpoint.ActorVersion,
                        )!;
                        await client.DeleteActor(checkpoint.Atespace, checkpoint.ActorName, retryOpts);
                        if (checkpoint.IsFork && checkpoint.SourceTagAtespace && checkpoint.SourceTagName) {
                            this.removeTagReference(
                                checkpoint.SourceTagAtespace,
                                checkpoint.SourceTagName,
                                checkpoint.ForkTagRefId ?? `${checkpoint.Atespace}/${checkpoint.ActorName}`,
                            );
                        }
                        this.actorRegistry.Delete(checkpoint.Atespace, checkpoint.ActorName);
                        actorDeleted = true;
                    } else if (remoteState === 'ACTOR_STATE_DELETING' && remoteUid === cpUid) {
                        throw new Error(
                            `Substrate actor ${checkpoint.Atespace}/${checkpoint.ActorName} is still in ACTOR_STATE_DELETING; retry reclamation before deleting tag '${checkpoint.TagName}'.`,
                        );
                    } else {
                        const uidMatches = remoteUid !== undefined && remoteUid === cpUid;
                        const versionMatches = SubstrateVersionsEqual(remoteVersion, checkpoint.ActorVersion);

                        if (isActorSuspendedState(remoteState) && uidMatches && versionMatches) {
                            const deleteOpts: SubstrateDeleteActorOptions = {
                                uid: cpUid,
                                version:
                                    typeof checkpoint.ActorVersion === 'number'
                                        ? checkpoint.ActorVersion
                                        : normalizedCheckpointVersion!,
                            };
                            this.actorRegistry.MarkInitiatedDeletion(checkpoint.Atespace, checkpoint.ActorName, cpUid);
                            try {
                                await client.DeleteActor(checkpoint.Atespace, checkpoint.ActorName, deleteOpts);
                                if (checkpoint.IsFork && checkpoint.SourceTagAtespace && checkpoint.SourceTagName) {
                                    this.removeTagReference(
                                        checkpoint.SourceTagAtespace,
                                        checkpoint.SourceTagName,
                                        checkpoint.ForkTagRefId ?? `${checkpoint.Atespace}/${checkpoint.ActorName}`,
                                    );
                                }
                                this.actorRegistry.Delete(checkpoint.Atespace, checkpoint.ActorName);
                                actorDeleted = true;
                            } catch (deleteErr) {
                                const detail = deleteErr instanceof Error ? deleteErr.message : String(deleteErr);
                                if (isPreconditionMismatchError(detail)) {
                                    // Re-read authoritative remote state: an ambiguous 409/412 may occur after
                                    // the remote actor already transitioned into ACTOR_STATE_DELETING for retry.
                                    // Never swallow transient GetActor errors (e.g. 503): preserve the
                                    // initiated-deletion marker and tag so callers can retry cleanly.
                                    const afterConflict = await client.GetActor(
                                        checkpoint.Atespace,
                                        checkpoint.ActorName,
                                    );
                                    const afterState = afterConflict?.status?.state ?? afterConflict?.state;
                                    if (
                                        afterConflict &&
                                        afterState === 'ACTOR_STATE_DELETING' &&
                                        afterConflict.metadata?.uid === cpUid
                                    ) {
                                        // Preserve initiated-deletion marker and tag so retry completes deletion!
                                        throw deleteErr;
                                    }
                                    this.actorRegistry.ClearInitiatedDeletion(checkpoint.Atespace, checkpoint.ActorName);
                                } else {
                                    // Propagate transient failures WITHOUT deleting the tag so callers can retry cleanly.
                                    throw deleteErr;
                                }
                            }
                        }
                    }
                } else {
                    if (checkpoint.IsFork && checkpoint.SourceTagAtespace && checkpoint.SourceTagName) {
                        this.removeTagReference(
                            checkpoint.SourceTagAtespace,
                            checkpoint.SourceTagName,
                            checkpoint.ForkTagRefId ?? `${checkpoint.Atespace}/${checkpoint.ActorName}`,
                        );
                    }
                    this.actorRegistry.Delete(checkpoint.Atespace, checkpoint.ActorName);
                }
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

        const requestedImage = config.Image?.trim() || merged.actorTemplateImage?.trim();
        const requireImageMatch = Boolean(config.Image?.trim());
        const cpuMillicores = toPositiveCpuMillicores(config.Cpus);
        const memoryBytes = toPositiveMemoryBytes(config.MemoryMb);
        const templateCheckOptions = {
            requireImageMatch,
            ...(cpuMillicores !== undefined ? { cpuMillicores } : {}),
            ...(memoryBytes !== undefined ? { memoryBytes } : {}),
        };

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

        const lease = await this.actorRegistry.AcquireLease(
            atespace,
            actorName,
            key.RunId,
            concurrencyMode,
            config.AbortSignal,
        );
        // Read the exact pre-acquisition generation atomically recorded when this lease was granted
        // (queued waiters observe the generation AFTER prior waiters release/roll back, never a stale snapshot).
        const preAcquireGeneration = lease.PriorGeneration;
        let coordinatorLeaseToken: string | undefined;
        if (this.workspaceCoordinator) {
            try {
                const coordLease = await this.workspaceCoordinator.Acquire(
                    atespace,
                    actorName,
                    key.RunId,
                    concurrencyMode,
                    config.AbortSignal,
                );
                coordinatorLeaseToken = coordLease.LeaseToken;
            } catch (coordError) {
                this.actorRegistry.RollbackGeneration(atespace, actorName, lease.LeaseId, preAcquireGeneration);
                this.actorRegistry.ReleaseLease(atespace, actorName, lease.LeaseId);
                throw coordError;
            }
        }

        const client = this.getControlClient(merged.ateApiAddress);
        const startMs = Date.now();
        let coldStartMs: number | undefined;
        let createdInThisAttempt = false;
        let createdUid: string | undefined;
        let createdVersion: SubstrateResourceVersion | undefined;
        let actorUid: string | undefined;
        let actorVersion: SubstrateResourceVersion | undefined;
        let mutatedVersionDuringAttempt = false;
        let mutatedRemoteActor = false;
        let tagRefAdded = false;
        const forkTagRefId = isFork
            ? `${atespace}/${actorName}#${lease.LeaseId}`
            : (resumeCheckpoint?.ForkTagRefId ?? `${atespace}/${actorName}#${lease.LeaseId}`);
        const sourceTagAtespace = isFork
            ? atespace
            : resumeCheckpoint?.SourceTagAtespace ?? atespace;
        const sourceTagName = isFork
            ? config.SourceSnapshotTag!.trim()
            : resumeCheckpoint?.TagName ?? config.SourceSnapshotTag;
        const effectiveIsFork = isFork || Boolean(resumeCheckpoint?.IsFork);
        const persistedForkSourceTagAtespace = isFork
            ? sourceTagAtespace
            : resumeCheckpoint?.SourceTagAtespace;
        const persistedForkSourceTagName = isFork
            ? sourceTagName
            : resumeCheckpoint?.SourceTagName;
        SubstrateRecoveryLedger.Instance.BeginProvisioning(atespace, actorName, lease.LeaseId);

        try {
            const priorBinding = this.actorRegistry.Lookup(atespace, actorName);
            if (resumeCheckpoint) {
                this.actorRegistry.SeedCheckpointRevision(atespace, actorName, resumeCheckpoint.Revision);
            }

            if (isFork) {
                this.addTagReference(sourceTagAtespace, sourceTagName!, forkTagRefId);
                tagRefAdded = true;
                await this.ensureTemplateFidelity(
                    client,
                    actorTemplateAtespace,
                    merged.actorTemplateName,
                    merged.preferredFidelity,
                    explicitFidelity !== undefined,
                    requestedImage,
                    templateCheckOptions,
                );
                const created = await client.CreateActor({
                    atespace,
                    name: actorName,
                    ...(merged.actorTemplateAtespace ? { actorTemplateAtespace: merged.actorTemplateAtespace } : {}),
                    actorTemplateName: merged.actorTemplateName,
                    sourceTagAtespace,
                    sourceTagName: sourceTagName!,
                });
                createdInThisAttempt = true;
                mutatedRemoteActor = true;
                createdUid = created?.metadata?.uid;
                createdVersion = created?.metadata?.version;
                actorUid = createdUid;
                actorVersion = createdVersion;

                const rules = config.EgressGovernance
                    ? CompileHierarchicalEgressRules({
                          Policy: config.EgressGovernance,
                          LlmVendorHosts: merged.llmVendorHosts,
                          McpServerHost: merged.mcpServerHost,
                          AdditionalAllowedHosts: [...(merged.allowedHosts ?? []), ...(config.AllowedHosts ?? [])],
                          CredentialInjectionRules: config.CredentialInjectionRules,
                      }).SubstrateRules
                    : CompileSubstrateEgressRules({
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
                        requestedImage,
                        templateCheckOptions,
                    );
                    const created = await client.CreateActor({
                        atespace,
                        name: actorName,
                        ...(merged.actorTemplateAtespace ? { actorTemplateAtespace: merged.actorTemplateAtespace } : {}),
                        actorTemplateName: merged.actorTemplateName,
                        ...(sourceTagName ? { sourceTagAtespace: atespace, sourceTagName } : {}),
                    });
                    createdInThisAttempt = true;
                    mutatedRemoteActor = true;
                    createdUid = created?.metadata?.uid;
                    createdVersion = created?.metadata?.version;
                    actorUid = createdUid;
                    actorVersion = createdVersion;

                    const rules = config.EgressGovernance
                        ? CompileHierarchicalEgressRules({
                              Policy: config.EgressGovernance,
                              LlmVendorHosts: merged.llmVendorHosts,
                              McpServerHost: merged.mcpServerHost,
                              AdditionalAllowedHosts: [...(merged.allowedHosts ?? []), ...(config.AllowedHosts ?? [])],
                              CredentialInjectionRules: config.CredentialInjectionRules,
                          }).SubstrateRules
                        : CompileSubstrateEgressRules({
                              networkPolicy: config.NetworkPolicy ?? 'mcp-only',
                              llmVendorHosts: merged.llmVendorHosts,
                              mcpServerHost: merged.mcpServerHost,
                              allowedHosts: [...(merged.allowedHosts ?? []), ...(config.AllowedHosts ?? [])],
                              credentialInjectionRules: config.CredentialInjectionRules,
                          });
                    await client.CreateActorEgressPolicy(atespace, actorName, rules);
                    coldStartMs = Date.now() - startMs;
                } else {
                    actorUid = existing.metadata?.uid;
                    actorVersion = existing.metadata?.version;
                    if (resumeCheckpoint) {
                        const remoteState = existing.status?.state ?? existing.state;
                        const hasValidGeneration =
                            typeof resumeCheckpoint.Generation === 'number' &&
                            Number.isFinite(resumeCheckpoint.Generation);
                        const generationVerified =
                            hasValidGeneration && preAcquireGeneration === resumeCheckpoint.Generation;
                        const hasAuthoritativeUid =
                            typeof resumeCheckpoint.ActorUid === 'string' &&
                            resumeCheckpoint.ActorUid.trim().length > 0;
                        const uidVerified =
                            hasAuthoritativeUid &&
                            actorUid !== undefined &&
                            resumeCheckpoint.ActorUid!.trim() === actorUid;
                        const hasAuthoritativeVersion =
                            NormalizeSubstrateVersion(resumeCheckpoint.ActorVersion) !== undefined;
                        const versionVerified =
                            hasAuthoritativeVersion &&
                            SubstrateVersionsEqual(actorVersion, resumeCheckpoint.ActorVersion);
                        const verifiedAtExactCheckpoint =
                            isActorSuspendedState(remoteState) &&
                            priorBinding?.Status === 'Suspended' &&
                            priorBinding.LastCheckpointTag === resumeCheckpoint.TagName &&
                            generationVerified &&
                            uidVerified &&
                            versionVerified;

                        if (!verifiedAtExactCheckpoint) {
                            throw new Error(
                                `Substrate checkpoint divergence for ${atespace}/${actorName}: ` +
                                    `cannot verify existing remote actor matches recorded checkpoint tag '${resumeCheckpoint.TagName}' ` +
                                    `(remoteState=${String(remoteState ?? 'unknown')}, ` +
                                    `localStatus=${String(priorBinding?.Status ?? 'untracked')}, ` +
                                    `localTag=${String(priorBinding?.LastCheckpointTag ?? 'none')}, ` +
                                    `genMatch=${String(generationVerified)}, uidMatch=${String(uidVerified)}, verMatch=${String(versionVerified)}).`,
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
                        requireImageMatch ? requestedImage : undefined,
                        templateCheckOptions,
                    );
                }
            }

            // If a sibling registry already has an in-flight DeleteActor targeting this exact
            // (uid, version), fence it on the control plane by advancing the actor's resource version
            // via SuspendActor before resuming so the in-flight conditional delete rejects with 412.
            if (
                !createdInThisAttempt &&
                SubstrateRecoveryLedger.Instance.IsReconcilingTarget(atespace, actorName, actorUid, actorVersion)
            ) {
                const fenced = await client.SuspendActor(atespace, actorName, {
                    durabilityMode: 'DURABILITY_MODE_ASYNCHRONOUS',
                });
                if (fenced?.metadata?.version !== undefined) {
                    if (!SubstrateVersionsEqual(fenced.metadata.version, actorVersion)) {
                        mutatedVersionDuringAttempt = true;
                    }
                    actorVersion = fenced.metadata.version;
                }
            }

            const resumeStartMs = Date.now();
            const resumeOpts = buildResumeActorOptions(actorUid, actorVersion);
            mutatedRemoteActor = true;
            const resumed = await (resumeOpts
                ? client.ResumeActor(atespace, actorName, resumeOpts)
                : client.ResumeActor(atespace, actorName));
            const resumeMs = Date.now() - resumeStartMs;
            const resumedUid = resumed?.metadata?.uid;
            if (actorUid !== undefined && resumedUid !== undefined && resumedUid !== actorUid) {
                throw new Error(
                    `Substrate actor ${atespace}/${actorName} UID changed from '${actorUid}' to '${resumedUid}' during ResumeActor; refusing to adopt replacement actor.`,
                );
            }
            // Never adopt a ResumeActor UID as creation ownership when CreateActor omitted metadata.uid.
            if (!createdInThisAttempt) {
                actorUid = actorUid ?? resumedUid;
            }
            if (resumed?.metadata?.version !== undefined) {
                if (!SubstrateVersionsEqual(resumed.metadata.version, actorVersion)) {
                    mutatedVersionDuringAttempt = true;
                }
                actorVersion = resumed.metadata.version;
            }

            const executor = this.executorFactory
                ? this.executorFactory(atespace, actorName, merged.ateRouterAddress)
                : new SubstrateExecExecutor({
                      routerBaseUrl: merged.ateRouterAddress,
                      atespace,
                      actorName,
                      defaultWorkingDirectory: SUBSTRATE_WORKSPACE_PATH,
                  });

            // Record confirmed recovery in the process-wide ledger BEFORE clearing local cleanup so
            // sibling registries holding stale cleanup records for an idempotent same-version resume
            // cannot delete this active workspace.
            SubstrateRecoveryLedger.Instance.RecordRecovery(atespace, actorName, lease.LeaseId);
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
                ActorUid: actorUid,
                ActorVersion: actorVersion,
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
            // If a serialized resume checkpoint omits OriginalEphemeral, never derive deletion from a durable actor name.
            const effectiveEphemeral = effectiveIsFork
                ? true
                : resumeCheckpoint
                  ? (resumeCheckpoint.OriginalEphemeral ??
                    (resumeCheckpoint.OriginalScope !== undefined
                        ? resumeCheckpoint.OriginalScope === 'run'
                        : actorName.startsWith('run-')))
                  : key.Scope === 'run';

            const cleanupToken: ParsedCleanupToken = {
                atespace,
                actorName,
                ateApiAddress: merged.ateApiAddress,
                ateRouterAddress: merged.ateRouterAddress,
                actorTemplateName: merged.actorTemplateName,
                actorTemplateAtespace,
                leaseId: lease.LeaseId,
                coordinatorLeaseToken,
                runId: key.RunId,
                actorUid,
                actorVersion,
                warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
                isFork: effectiveIsFork,
                ...(effectiveIsFork && persistedForkSourceTagAtespace && persistedForkSourceTagName
                    ? {
                          sourceTagAtespace: persistedForkSourceTagAtespace,
                          sourceTagName: persistedForkSourceTagName,
                          forkTagRefId,
                      }
                    : {}),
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
            SubstrateRecoveryLedger.Instance.EndProvisioning(atespace, actorName, lease.LeaseId);
            if (createdInThisAttempt) {
                // Require an authoritative creation UID before issuing destructive compensation;
                // never adopt a replacement UID or delete an unidentified creation.
                if (createdUid !== undefined && createdUid.trim().length > 0) {
                    const targetUid = createdUid;
                    const targetVersion = actorVersion ?? createdVersion;
                    const deleteOpts = buildDeleteActorOptions(targetUid, targetVersion);
                    try {
                        await (deleteOpts
                            ? client.DeleteActor(atespace, actorName, deleteOpts)
                            : client.DeleteActor(atespace, actorName));
                        if (tagRefAdded && sourceTagName) {
                            this.removeTagReference(sourceTagAtespace, sourceTagName, forkTagRefId);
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
                            ActorUid: targetUid,
                            ActorVersion: targetVersion,
                            IsEphemeral: key.Scope === 'run',
                            RecoverySeqAtFailure: SubstrateRecoveryLedger.Instance.GetSeq(atespace, actorName),
                            LastError: detail,
                            FailedAt: new Date().toISOString(),
                            ...(tagRefAdded && sourceTagName
                                ? { SourceTagAtespace: sourceTagAtespace, SourceTagName: sourceTagName, ForkTagRefId: forkTagRefId }
                                : {}),
                        });
                        LogError(
                            `Compensating DeleteActor failed for ${atespace}/${actorName} after provisioning error: ${detail}`,
                        );
                    }
                } else {
                    LogError(
                        `Skipping compensating DeleteActor for ${atespace}/${actorName}: CreateActor did not return an authoritative metadata.uid.`,
                    );
                }
            } else {
                if (tagRefAdded && sourceTagName) {
                    this.removeTagReference(sourceTagAtespace, sourceTagName, forkTagRefId);
                }
                // P1-04: Refresh compensation version ONLY while original ownership remains valid (never
                // after another registry has already recovered the actor — retire stale cleanup instead!).
                const existingPending = this.actorRegistry.GetPendingCleanup(atespace, actorName);
                if (existingPending) {
                    const ledger = SubstrateRecoveryLedger.Instance;
                    const supersededByRecovery =
                        ledger.HasActiveOwner(atespace, actorName) ||
                        (existingPending.RecoverySeqAtFailure !== undefined &&
                            ledger.GetSeq(atespace, actorName) > existingPending.RecoverySeqAtFailure);
                    if (supersededByRecovery) {
                        this.actorRegistry.ClearPendingCleanup(atespace, actorName);
                    } else if (
                        mutatedVersionDuringAttempt &&
                        existingPending.ActorUid !== undefined &&
                        actorUid === existingPending.ActorUid
                    ) {
                        this.actorRegistry.RecordPendingCleanup({
                            ...existingPending,
                            ActorVersion: actorVersion ?? existingPending.ActorVersion,
                            // Preserve original RecoverySeqAtFailure — never restore obsolete authorization!
                            LastError: error instanceof Error ? error.message : String(error),
                            FailedAt: new Date().toISOString(),
                        });
                    }
                }
            }
            if (!mutatedRemoteActor) {
                // Failed before any remote mutation (e.g. transient GetActor error): roll back generation
                // so retrying with an unchanged checkpoint remains eligible.
                this.actorRegistry.RollbackGeneration(atespace, actorName, lease.LeaseId, preAcquireGeneration);
            }
            if (coordinatorLeaseToken && this.workspaceCoordinator) {
                await this.workspaceCoordinator
                    .Release(atespace, actorName, coordinatorLeaseToken)
                    .catch((err) => {
                        LogError(
                            `Failed to release distributed coordinator lease for ${atespace}/${actorName}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    });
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
            const bindingBefore = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
            const suspendedActor = await client.SuspendActor(meta.atespace, meta.actorName, {
                durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
            });
            const actorUid = meta.actorUid ?? bindingBefore?.ActorUid;
            if (
                actorUid !== undefined &&
                suspendedActor?.metadata?.uid !== undefined &&
                suspendedActor.metadata.uid !== actorUid
            ) {
                throw new Error(
                    `Substrate actor ${meta.atespace}/${meta.actorName} UID changed from '${actorUid}' to '${suspendedActor.metadata.uid}' during SuspendActor; refusing to stamp replacement UID onto checkpoint.`,
                );
            }
            const actorVersion =
                suspendedActor?.metadata?.version ?? bindingBefore?.ActorVersion ?? meta.actorVersion;
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                ActorUid: actorUid,
                ActorVersion: actorVersion,
            });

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
                ...(actorUid !== undefined ? { ActorUid: actorUid } : {}),
                ...(actorVersion !== undefined ? { ActorVersion: actorVersion } : {}),
                ...(meta.isFork ? { IsFork: true } : {}),
                ...(meta.isFork && meta.sourceTagAtespace ? { SourceTagAtespace: meta.sourceTagAtespace } : {}),
                ...(meta.isFork && meta.sourceTagName ? { SourceTagName: meta.sourceTagName } : {}),
                ...(meta.isFork && meta.forkTagRefId ? { ForkTagRefId: meta.forkTagRefId } : {}),
            };
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                ActorUid: actorUid,
                ActorVersion: actorVersion,
                LastCheckpointTag: tagName,
                LastCheckpointRevision: revision,
                LastCheckpointGeneration: currentGeneration,
                LastCheckpointError: undefined,
            });

            // Defer reclaiming any superseded hibernation tag until Finalize(handle, 'awaiting_feedback')
            // confirms that the replacement checkpoint metadata was durably persisted.
            const handleKey = `${meta.atespace}/${meta.actorName}#${meta.leaseId ?? ''}`;
            if (supersededTag && supersededTag !== tagName) {
                this.pendingSupersededTags.set(handleKey, {
                    atespace: supersededAtespace,
                    tagName: supersededTag,
                });
            } else {
                this.pendingSupersededTags.delete(handleKey);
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
     * Waits for any distributed coordinator lease release before freeing the local registry lease.
     */
    public ReleaseLease(handle: SandboxHandle): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        this.pendingSupersededTags.delete(`${meta.atespace}/${meta.actorName}#${meta.leaseId ?? ''}`);
        if (meta.leaseId) {
            SubstrateRecoveryLedger.Instance.ReleaseOwner(meta.atespace, meta.actorName, meta.leaseId);
        }
        this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
        if (meta.coordinatorLeaseToken && this.workspaceCoordinator) {
            return this.workspaceCoordinator
                .Release(meta.atespace, meta.actorName, meta.coordinatorLeaseToken)
                .catch((err) => {
                    LogError(
                        `Failed to release distributed coordinator lease for ${meta.atespace}/${meta.actorName}: ${err instanceof Error ? err.message : String(err)}`,
                    );
                })
                .finally(() => {
                    this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
                });
        }
        this.actorRegistry.ReleaseLease(meta.atespace, meta.actorName, meta.leaseId);
        return Promise.resolve();
    }

    /** @inheritdoc */
    /**
     * Reclaims a deferred superseded hibernation tag AFTER terminal `AwaitingFeedback` run state
     * has been durably persisted.
     */
    public async ReclaimPendingSupersededTag(handle: SandboxHandle): Promise<boolean> {
        const meta = this.parseCleanupToken(handle);
        const handleKey = `${meta.atespace}/${meta.actorName}#${meta.leaseId ?? ''}`;
        const superseded = this.pendingSupersededTags.get(handleKey);
        if (!superseded) {
            return false;
        }
        this.pendingSupersededTags.delete(handleKey);
        const currentBinding = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
        if (
            currentBinding?.LastCheckpointTag === superseded.tagName ||
            currentBinding?.LastStepCheckpointTag === superseded.tagName
        ) {
            return false;
        }
        try {
            return await this.ReclaimTag(superseded.atespace, superseded.tagName, meta.ateApiAddress);
        } catch (reclaimErr) {
            const detail = reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr);
            LogError(
                `Failed to reclaim superseded checkpoint tag ${superseded.atespace}/${superseded.tagName}: ${detail}`,
            );
            return false;
        }
    }

    /** @inheritdoc */
    public async Finalize(
        handle: SandboxHandle,
        outcome: SandboxFinalizeOutcome,
        options?: { DeferSupersededTagReclamation?: boolean },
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
                if (!options?.DeferSupersededTagReclamation) {
                    await this.ReclaimPendingSupersededTag(handle);
                }
                return;
            }

            const runStatus: SubstrateActorRunStatus =
                outcome === 'success' ? 'Completed' : outcome === 'cancelled' ? 'Cancelled' : 'Failed';
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, runStatus);

            if (handle.Ephemeral || meta.isFork) {
                this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
                const ownedUid = meta.actorUid ?? bindingBefore?.ActorUid;
                if (!ownedUid || ownedUid.trim().length === 0) {
                    LogError(
                        `Skipping ephemeral DeleteActor during Finalize for ${meta.atespace}/${meta.actorName}: missing authoritative actor UID.`,
                    );
                } else {
                    const ownedVersion = bindingBefore?.ActorVersion ?? meta.actorVersion;
                    const deleteOpts = buildDeleteActorOptions(ownedUid, ownedVersion);
                    await (deleteOpts
                        ? client.DeleteActor(meta.atespace, meta.actorName, deleteOpts)
                        : client.DeleteActor(meta.atespace, meta.actorName));
                    if (meta.isFork && meta.sourceTagAtespace && meta.sourceTagName) {
                        this.removeTagReference(
                            meta.sourceTagAtespace,
                            meta.sourceTagName,
                            meta.forkTagRefId ?? `${meta.atespace}/${meta.actorName}`,
                        );
                    }
                    ephemeralDeleted = true;
                    LogStatus(`Substrate actor deleted (${outcome}): ${meta.atespace}/${meta.actorName}`);
                }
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
                const latestBinding = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
                this.actorRegistry.RecordPendingCleanup({
                    Atespace: meta.atespace,
                    ActorName: meta.actorName,
                    AteApiAddress: meta.ateApiAddress,
                    Generation: this.actorRegistry.GetGeneration(meta.atespace, meta.actorName),
                    IncarnationId: meta.leaseId ?? randomUUID(),
                    ActorUid: meta.actorUid ?? latestBinding?.ActorUid,
                    ActorVersion: latestBinding?.ActorVersion ?? meta.actorVersion,
                    IsEphemeral: true,
                    RecoverySeqAtFailure: SubstrateRecoveryLedger.Instance.GetSeq(meta.atespace, meta.actorName),
                    LastError: detail,
                    FailedAt: new Date().toISOString(),
                    ...(meta.isFork && meta.sourceTagAtespace && meta.sourceTagName
                        ? {
                              SourceTagAtespace: meta.sourceTagAtespace,
                              SourceTagName: meta.sourceTagName,
                              ForkTagRefId: meta.forkTagRefId ?? `${meta.atespace}/${meta.actorName}`,
                          }
                        : {}),
                });
            }
            LogError(`Failed to finalize Substrate actor ${meta.atespace}/${meta.actorName}: ${detail}`);
        } finally {
            if (meta.leaseId) {
                SubstrateRecoveryLedger.Instance.ReleaseOwner(meta.atespace, meta.actorName, meta.leaseId);
            }
            if ((handle.Ephemeral || meta.isFork) && ephemeralDeleted) {
                this.actorRegistry.Delete(meta.atespace, meta.actorName);
            }
            if (meta.coordinatorLeaseToken && this.workspaceCoordinator) {
                await this.workspaceCoordinator
                    .Release(meta.atespace, meta.actorName, meta.coordinatorLeaseToken)
                    .catch((err) => {
                        LogError(
                            `Failed to release distributed coordinator lease for ${meta.atespace}/${meta.actorName}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    });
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

        const existingBinding = this.actorRegistry.Lookup(meta.atespace, meta.actorName);
        const ownedUid = meta.actorUid ?? existingBinding?.ActorUid;
        let currentVersion: SubstrateResourceVersion | undefined =
            existingBinding?.ActorVersion ?? meta.actorVersion;
        const syncOwnedVersion = (
            returnedActor: { metadata?: { uid?: string; version?: SubstrateResourceVersion } } | undefined,
        ): void => {
            const retUid = returnedActor?.metadata?.uid;
            if (ownedUid !== undefined && retUid !== undefined && retUid !== ownedUid) {
                throw new Error(
                    `Substrate actor ${meta.atespace}/${meta.actorName} UID changed from '${ownedUid}' to '${retUid}' during CheckpointStep.`,
                );
            }
            if (returnedActor?.metadata?.version !== undefined) {
                currentVersion = returnedActor.metadata.version;
                this.updateCleanupTokenVersion(handle, currentVersion);
            }
        };

        // Idempotent retry: if this exact step tag was already confirmed for this workspace, ensure
        // desired running/suspended state without triggering a duplicate CreateTag collision.
        if (existingBinding?.LastStepCheckpointTag === tagName && !existingBinding.LastCheckpointError) {
            if (shouldResume && existingBinding.Status === 'Suspended') {
                const resumeOpts = buildResumeActorOptions(ownedUid, currentVersion);
                const resumed = await (resumeOpts
                    ? client.ResumeActor(meta.atespace, meta.actorName, resumeOpts)
                    : client.ResumeActor(meta.atespace, meta.actorName));
                syncOwnedVersion(resumed);
                this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                    ActorVersion: currentVersion,
                    LastStepCheckpointTag: tagName,
                    LastCheckpointError: undefined,
                });
            }
            return tagName;
        }

        let suspended = false;
        try {
            const suspendedActor = await client.SuspendActor(meta.atespace, meta.actorName, {
                durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
            });
            suspended = true;
            syncOwnedVersion(suspendedActor);
            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                ActorVersion: currentVersion,
            });

            try {
                await client.CreateTag(meta.atespace, meta.actorName, tagName);
            } catch (tagError) {
                if (!isAlreadyExistsTagError(tagError)) {
                    throw tagError;
                }
                if (!client.GetTag) {
                    throw new Error(
                        `Duplicate step tag '${meta.atespace}/${tagName}' received HTTP 409 and control client does not implement GetTag to verify source and snapshot completion.`,
                    );
                }
                const existingTag = await client.GetTag(meta.atespace, tagName);
                const tagSourceActor = existingTag?.sourceActor?.name ?? existingTag?.sourceActorName;
                const tagSourceAtespace = existingTag?.sourceActor?.atespace ?? meta.atespace;
                if (
                    !existingTag ||
                    !tagSourceActor ||
                    tagSourceActor !== meta.actorName ||
                    tagSourceAtespace !== meta.atespace
                ) {
                    throw new Error(
                        `Duplicate step tag '${meta.atespace}/${tagName}' belongs to '${tagSourceAtespace}/${String(tagSourceActor ?? 'unknown')}', not '${meta.atespace}/${meta.actorName}'.`,
                    );
                }
                const durableState =
                    existingTag.status?.snapshot?.durableSnapshot?.state ??
                    existingTag.status?.snapshot?.durable_snapshot?.state;
                if (durableState !== 'SNAPSHOT_STORAGE_STATE_COMPLETED') {
                    throw new Error(
                        `Duplicate step tag '${meta.atespace}/${tagName}' durable snapshot is not COMPLETED (state=${String(durableState ?? 'missing')}).`,
                    );
                }
            }

            this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                ActorVersion: currentVersion,
                LastStepCheckpointTag: tagName,
                LastCheckpointError: undefined,
            });

            if (shouldResume) {
                const resumeOpts = buildResumeActorOptions(ownedUid, currentVersion);
                const resumed = await (resumeOpts
                    ? client.ResumeActor(meta.atespace, meta.actorName, resumeOpts)
                    : client.ResumeActor(meta.atespace, meta.actorName));
                syncOwnedVersion(resumed);
                this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                    ActorVersion: currentVersion,
                    LastStepCheckpointTag: tagName,
                    LastCheckpointError: undefined,
                });
            }
            return tagName;
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            if (suspended && shouldResume) {
                try {
                    const resumeOpts = buildResumeActorOptions(ownedUid, currentVersion);
                    const resumed = await (resumeOpts
                        ? client.ResumeActor(meta.atespace, meta.actorName, resumeOpts)
                        : client.ResumeActor(meta.atespace, meta.actorName));
                    syncOwnedVersion(resumed);
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Running', {
                        ActorVersion: currentVersion,
                        LastCheckpointError: detail,
                    });
                } catch {
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended', {
                        ActorVersion: currentVersion,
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
        options?: {
            requireImageMatch?: boolean;
            cpuMillicores?: number;
            memoryBytes?: number;
        },
    ): Promise<void> {
        const desiredWire = MapSnapshotFidelityToWire(preferredFidelity);
        const expectedImage = actorTemplateImage?.trim();
        const requireImageMatch = options?.requireImageMatch === true;
        const cpuMillicores = options?.cpuMillicores;
        const memoryBytes = options?.memoryBytes;
        const requireResources = cpuMillicores !== undefined || memoryBytes !== undefined;
        // Per ateapi.proto, omitted snapshotConfig.preferred_fidelity defaults to SNAPSHOT_FIDELITY_MEMORY.
        // Therefore any non-MEMORY target (including MJ's default 'DISK' -> SNAPSHOT_FIDELITY_ROOTFS)
        // must be explicitly confirmed against the template even when not explicitly passed by the caller.
        const mustConfirm =
            requireConfirmedFidelity ||
            desiredWire !== 'SNAPSHOT_FIDELITY_MEMORY' ||
            requireImageMatch ||
            requireResources;
        if (!client.GetActorTemplate) {
            if (mustConfirm) {
                throw new Error(
                    `Control client does not implement GetActorTemplate; cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}) for ${templateAtespace}/${templateName}.`,
                );
            }
            return;
        }
        const existingTemplate = await client.GetActorTemplate(templateAtespace, templateName);
        if (existingTemplate) {
            this.assertTemplateFidelityAndSpec(
                existingTemplate,
                templateAtespace,
                templateName,
                preferredFidelity,
                desiredWire,
                mustConfirm,
                expectedImage,
                requireImageMatch,
                cpuMillicores,
                memoryBytes,
                false,
            );
            return;
        }
        if (expectedImage && client.CreateActorTemplate) {
            const createdTemplate = await client.CreateActorTemplate({
                atespace: templateAtespace,
                name: templateName,
                image: expectedImage,
                preferredFidelity,
                ...(cpuMillicores !== undefined ? { cpuMillicores } : {}),
                ...(memoryBytes !== undefined ? { memoryBytes } : {}),
            });
            let templateToVerify = createdTemplate;
            if (
                (!templateToVerify?.snapshotConfig?.preferredFidelity ||
                    (requireImageMatch && !templateToVerify?.containers?.length) ||
                    (requireResources && !templateToVerify?.resources?.limits)) &&
                client.GetActorTemplate
            ) {
                const reloaded = await client.GetActorTemplate(templateAtespace, templateName);
                if (reloaded) {
                    templateToVerify = reloaded;
                }
            }
            this.assertTemplateFidelityAndSpec(
                templateToVerify,
                templateAtespace,
                templateName,
                preferredFidelity,
                desiredWire,
                mustConfirm,
                expectedImage,
                requireImageMatch,
                cpuMillicores,
                memoryBytes,
                true,
            );
            return;
        }
        if (mustConfirm) {
            throw new Error(
                `ActorTemplate ${templateAtespace}/${templateName} was not found and no actorTemplateImage was supplied; ` +
                    `cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}).`,
            );
        }
    }

    private assertTemplateFidelityAndSpec(
        template: SubstrateActorTemplate | null | undefined,
        templateAtespace: string,
        templateName: string,
        preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>,
        desiredWire: ReturnType<typeof MapSnapshotFidelityToWire>,
        mustConfirm: boolean,
        expectedImage: string | undefined,
        requireImageMatch: boolean,
        cpuMillicores: number | undefined,
        memoryBytes: number | undefined,
        isAutoCreated: boolean,
    ): void {
        const prefix = isAutoCreated ? 'Auto-created ActorTemplate' : 'ActorTemplate';
        const actualWire = template?.snapshotConfig?.preferredFidelity;
        if (!actualWire) {
            if (mustConfirm) {
                const suffix = isAutoCreated ? '' : ' (control-plane defaults to SNAPSHOT_FIDELITY_MEMORY)';
                throw new Error(
                    `${prefix} ${templateAtespace}/${templateName} omits snapshotConfig.preferredFidelity${suffix}; ` +
                        `cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}).`,
                );
            }
        } else if (actualWire !== desiredWire) {
            throw new Error(
                `${prefix} ${templateAtespace}/${templateName} has preferredFidelity=${actualWire}, ` +
                    `which conflicts with requested preferredFidelity=${preferredFidelity} (${desiredWire}).`,
            );
        }

        if (expectedImage) {
            const containers = template?.containers ?? [];
            if (containers.length === 0) {
                if (requireImageMatch) {
                    throw new Error(
                        `${prefix} ${templateAtespace}/${templateName} omits container image metadata; ` +
                            `cannot verify pinned image "${expectedImage}".`,
                    );
                }
            } else if (!containers.some((c) => c.image === expectedImage)) {
                const actualImages = containers.map((c) => c.image).join(', ');
                throw new Error(
                    `${prefix} ${templateAtespace}/${templateName} image "${actualImages}" ` +
                        `does not match requested pinned image "${expectedImage}".`,
                );
            }
        }

        const limits = template?.resources?.limits;
        const label = `${prefix} ${templateAtespace}/${templateName}`;
        if (cpuMillicores !== undefined) {
            assertPositiveResourceLimit(limits?.cpuMillicores, cpuMillicores, 'cpuMillicores', 'm', label);
        }
        if (memoryBytes !== undefined) {
            assertPositiveResourceLimit(limits?.memoryBytes, memoryBytes, 'memoryBytes', ' bytes', label);
        }
    }

    private scheduleIdleSuspend(
        atespace: string,
        actorName: string,
        ateApiAddress: string,
        warmIdleTtlSeconds: number,
        expectedGeneration: number,
    ): void {
        const ledgerSeqAtSchedule = SubstrateRecoveryLedger.Instance.GetSeq(atespace, actorName);
        this.actorRegistry.ScheduleIdleTimer(
            atespace,
            actorName,
            warmIdleTtlSeconds * 1000,
            expectedGeneration,
            async () => {
                if (
                    SubstrateRecoveryLedger.Instance.HasActiveOwner(atespace, actorName) ||
                    SubstrateRecoveryLedger.Instance.IsProvisioning(atespace, actorName) ||
                    SubstrateRecoveryLedger.Instance.GetSeq(atespace, actorName) > ledgerSeqAtSchedule
                ) {
                    return;
                }
                let coordLeaseToken: string | undefined;
                if (this.workspaceCoordinator) {
                    try {
                        const coordLease = await this.workspaceCoordinator.Acquire(
                            atespace,
                            actorName,
                            '__idle_suspend__',
                            'fail',
                        );
                        coordLeaseToken = coordLease.LeaseToken;
                    } catch {
                        // Another provider/host currently holds the distributed workspace lease; abort idle suspend.
                        return;
                    }
                }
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
                } finally {
                    if (coordLeaseToken && this.workspaceCoordinator) {
                        await this.workspaceCoordinator
                            .Release(atespace, actorName, coordLeaseToken)
                            .catch((err) => {
                                LogError(
                                    `Failed to release distributed idle-suspend lock for ${atespace}/${actorName}: ${err instanceof Error ? err.message : String(err)}`,
                                );
                            });
                    }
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

    /** Registers a live fork tag reference on both the provider's registry and the process-wide singleton. */
    private addTagReference(tagAtespace: string, tagName: string, forkActorKey: string): void {
        this.actorRegistry.AddTagReference(tagAtespace, tagName, forkActorKey);
        if (this.actorRegistry !== SubstrateActorRegistry.Instance) {
            SubstrateActorRegistry.Instance.AddTagReference(tagAtespace, tagName, forkActorKey);
        }
    }

    /** Removes a fork tag reference from both the provider's registry and the process-wide singleton. */
    private removeTagReference(tagAtespace: string, tagName: string, forkActorKey: string): void {
        this.actorRegistry.RemoveTagReference(tagAtespace, tagName, forkActorKey);
        if (this.actorRegistry !== SubstrateActorRegistry.Instance) {
            SubstrateActorRegistry.Instance.RemoveTagReference(tagAtespace, tagName, forkActorKey);
        }
    }

    private updateCleanupTokenVersion(handle: SandboxHandle, newVersion: SubstrateResourceVersion): void {
        if (!handle.CleanupToken) {
            return;
        }
        try {
            const parsed = JSON.parse(handle.CleanupToken) as Record<string, unknown>;
            parsed.actorVersion = newVersion;
            handle.CleanupToken = JSON.stringify(parsed);
        } catch {
            // Ignore malformed custom cleanup token.
        }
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
                        coordinatorLeaseToken: parsed.coordinatorLeaseToken,
                        runId: parsed.runId,
                        actorUid: parsed.actorUid,
                        actorVersion: parsed.actorVersion,
                        warmIdleTtlSeconds: parsed.warmIdleTtlSeconds,
                        isFork: parsed.isFork,
                        sourceTagAtespace: parsed.sourceTagAtespace,
                        sourceTagName: parsed.sourceTagName,
                        forkTagRefId: parsed.forkTagRefId,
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

function buildResumeActorOptions(
    uid?: string,
    version?: SubstrateResourceVersion,
): ResumeSubstrateActorOptions | undefined {
    const normVer = NormalizeSubstrateVersion(version);
    if (uid === undefined && normVer === undefined) {
        return undefined;
    }
    return {
        ...(uid !== undefined ? { uid } : {}),
        ...(normVer !== undefined ? { version: typeof version === 'number' ? version : normVer } : {}),
    };
}

function buildDeleteActorOptions(
    uid?: string,
    version?: SubstrateResourceVersion,
): SubstrateDeleteActorOptions | undefined {
    if (uid === undefined && version === undefined) {
        return undefined;
    }
    return {
        ...(uid !== undefined ? { uid } : {}),
        ...(version !== undefined ? { version } : {}),
    };
}

function isPreconditionMismatchError(detail: string): boolean {
    return /(?:\b409\b|\b412\b|FAILED_PRECONDITION|precondition|uid mismatch|version mismatch)/i.test(detail);
}

const MILLICORES_PER_CPU = 1000; // Standard Kubernetes/Substrate CPU millicore conversion
const BYTES_PER_MIB = 1024 * 1024; // Binary mebibyte conversion for Substrate memory limits

function toPositiveCpuMillicores(cpus: number | undefined): number | undefined {
    if (cpus === undefined) {
        return undefined;
    }
    if (typeof cpus !== 'number' || !Number.isFinite(cpus) || cpus <= 0) {
        throw new Error(`Invalid Substrate Cpus limit: ${String(cpus)}. Must be a positive finite number.`);
    }
    return Math.round(cpus * MILLICORES_PER_CPU);
}

function toPositiveMemoryBytes(memoryMb: number | undefined): number | undefined {
    if (memoryMb === undefined) {
        return undefined;
    }
    if (typeof memoryMb !== 'number' || !Number.isFinite(memoryMb) || memoryMb <= 0) {
        throw new Error(`Invalid Substrate MemoryMb limit: ${String(memoryMb)}. Must be a positive finite number.`);
    }
    return Math.round(memoryMb * BYTES_PER_MIB);
}

function normalizePositiveInt64(raw: unknown): number | undefined {
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^[1-9]\d*$/.test(trimmed)) {
            return undefined;
        }
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
    }
    return undefined;
}

function assertPositiveResourceLimit(
    raw: unknown,
    expected: number,
    fieldName: 'cpuMillicores' | 'memoryBytes',
    unitSuffix: string,
    label: string,
): void {
    if (raw === undefined || raw === null) {
        throw new Error(
            `${label} omits resources.limits.${fieldName}; cannot verify requested ${fieldName}=${expected}${unitSuffix}.`,
        );
    }
    const actual = normalizePositiveInt64(raw);
    if (actual === undefined) {
        throw new Error(
            `${label} has malformed resources.limits.${fieldName}=${String(raw)}; cannot verify requested ${fieldName}=${expected}${unitSuffix}.`,
        );
    }
    if (actual !== expected) {
        throw new Error(
            `${label} has ${fieldName}=${actual}, which conflicts with requested ${fieldName}=${expected}.`,
        );
    }
}
