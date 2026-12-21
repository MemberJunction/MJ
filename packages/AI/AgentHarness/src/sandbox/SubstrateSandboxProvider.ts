import { createHash, randomUUID } from 'node:crypto';
import { LogError, LogStatus } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { SubstrateSandboxOptions } from '../types.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    IsSubstrateActorRunning,
    MapSnapshotFidelityToWire,
    NormalizeSubstrateVersion,
    ResumeSubstrateActorOptions,
    SubstrateDeleteActorOptions,
    SubstrateResourceVersion,
    SubstrateVersionsEqual,
} from '../substrate/SubstrateControlClient.js';
import { ISandboxProvider, SandboxConfig, SandboxHandle, WorkspaceKey } from './ISandboxProvider.js';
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

/** Record of an actor whose remote `DeleteActor` failed and requires conditional reconciliation. */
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
    leaseId?: string;
    coordinatorLeaseToken?: string;
    runId?: string;
    actorUid?: string;
    actorVersion?: SubstrateResourceVersion;
    warmIdleTtlSeconds?: number;
}

/**
 * In-process registry mapping Substrate Actors to active MJ Agent Runs and coordinating
 * exclusive workspace leases, generation-fenced idle-suspend timers, and failed-cleanup
 * reconciliation across all `SubstrateSandboxProvider` instances sharing the registry.
 *
 * Uses MJ's standard {@link BaseSingleton} (`GetGlobalObjectStore()`) so bundler module
 * duplication never splits actor bindings or lease coordination.
 *
 * **Scope note:** Coordination is strictly in-process across providers sharing the same registry
 * instance. Multi-host deployments addressing the same durable actor must configure external
 * distributed locking or scope actors per host/run.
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
        patch?: Partial<Pick<SubstrateActorBinding, 'PendingCleanupError'>>,
    ): void {
        const key = this.keyOf(atespace, actorName);
        const existing = this.bindings.get(key);
        if (existing) {
            this.bindings.set(key, { ...existing, ...patch, Status: status });
        }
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

    public GetActiveLease(atespace: string, actorName: string): SubstrateWorkspaceLease | undefined {
        const lease = this.activeLeases.get(this.keyOf(atespace, actorName));
        return lease ? { ...lease } : undefined;
    }

    public GetGeneration(atespace: string, actorName: string): number {
        return this.generations.get(this.keyOf(atespace, actorName)) ?? 0;
    }

    /**
     * Acquires an exclusive workspace lease for `(atespace, actorName)`.
     * - `concurrency === 'fail'`: immediately throws when another run or maintenance transition holds the workspace.
     * - `concurrency === 'queue'`: waits in FIFO order until the active lease releases (cancellable via `signal`).
     */
    public async AcquireLease(
        atespace: string,
        actorName: string,
        runId: string,
        concurrency: 'queue' | 'fail',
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
        if (concurrency === 'fail') {
            throw new Error(
                `Substrate workspace ${atespace}/${actorName} is currently locked by run '${existing.RunId}' (Concurrency='fail').`,
            );
        }
        return new Promise<SubstrateWorkspaceLease>((resolve, reject) => {
            const waiter: PendingLeaseWaiter = { RunId: runId, Resolve: resolve, Reject: reject };
            const queue = this.leaseWaiters.get(key) ?? [];
            queue.push(waiter);
            this.leaseWaiters.set(key, queue);

            if (signal) {
                const onAbort = (): void => {
                    const q = this.leaseWaiters.get(key);
                    if (q) {
                        const idx = q.indexOf(waiter);
                        if (idx !== -1) {
                            q.splice(idx, 1);
                            if (q.length === 0) {
                                this.leaseWaiters.delete(key);
                            }
                            reject(new Error(`Substrate workspace acquisition cancelled while queued for ${atespace}/${actorName}.`));
                        }
                    }
                };
                signal.addEventListener('abort', onAbort, { once: true });
                waiter.CleanupAbort = () => signal.removeEventListener('abort', onAbort);
            }
        });
    }

    /**
     * Attempts to acquire an exclusive maintenance lease ONLY IF no active lease exists and
     * the workspace's generation still equals `expectedGeneration`. Used by idle-suspend timers
     * so remote `SuspendActor` can never race a newly arrived `Provision()`.
     */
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
            nextWaiter.CleanupAbort?.();
            const nextLease = this.createLease(atespace, actorName, nextWaiter.RunId);
            this.activeLeases.set(key, nextLease);
            nextWaiter.Resolve({ ...nextLease });
        } else {
            this.activeLeases.delete(key);
        }
        return true;
    }

    /**
     * Schedules a single shared, generation-fenced idle-suspend timer for `(atespace, actorName)`.
     * Replaces any prior timer scheduled by another provider instance sharing this registry.
     */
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
 * Computes a deterministic, collision-resistant, DNS-1123 compliant Substrate Actor name
 * (`<= 63` chars, lowercase alphanumeric + hyphens) from a `WorkspaceKey`.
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
    private readonly defaults: SubstrateSandboxOptions;
    private readonly controlClientOverride?: ISubstrateControlClient;
    private readonly executorFactory?: (atespace: string, actorName: string, routerUrl: string) => SandboxExecutor;
    private readonly actorRegistry: SubstrateActorRegistry;
    private readonly coordinationMode: SubstrateCoordinationMode;
    private readonly workspaceCoordinator?: ISubstrateWorkspaceCoordinator;
    private readonly providerInstanceId = randomUUID();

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

    /** Returns any ephemeral actors whose remote `DeleteActor` previously failed and awaits retry. */
    public GetPendingCleanups(): SubstratePendingCleanup[] {
        return this.actorRegistry.GetPendingCleanups();
    }

    /**
     * Retries remote deletion for pending failed cleanups whose actor incarnation has NOT been
     * reacquired. Coordinates via a generation-fenced maintenance lease so a stale compensation
     * record can NEVER delete a recovered or actively leased workspace.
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

    /** @inheritdoc */
    public async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
        const merged = this.mergeOptions(config.substrate);
        const explicitFidelity = config.substrate?.preferredFidelity ?? this.defaults.preferredFidelity;
        this.validateRuntimeOptions(merged);

        const atespace = merged.atespace;
        const actorName = BuildSubstrateActorName(key);
        const concurrencyMode: 'queue' | 'fail' = config.Concurrency === 'fail' ? 'fail' : 'queue';
        const lease = await this.actorRegistry.AcquireLease(atespace, actorName, key.RunId, concurrencyMode, config.AbortSignal);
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
        SubstrateRecoveryLedger.Instance.BeginProvisioning(atespace, actorName, lease.LeaseId);

        try {
            const existing = await client.GetActor(atespace, actorName);
            if (!existing) {
                await this.ensureTemplateFidelity(
                    client,
                    atespace,
                    merged.actorTemplateName,
                    merged.preferredFidelity,
                    explicitFidelity !== undefined,
                    merged.actorTemplateImage,
                );
                const created = await client.CreateActor({
                    atespace,
                    name: actorName,
                    actorTemplateName: merged.actorTemplateName,
                });
                createdInThisAttempt = true;
                createdUid = created?.metadata?.uid;
                createdVersion = created?.metadata?.version;
                actorUid = createdUid;
                actorVersion = createdVersion;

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
                actorUid = existing.metadata?.uid;
                actorVersion = existing.metadata?.version;
                const existingTemplateAtespace = existing.actorTemplate?.atespace ?? atespace;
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
            // Retire any obsolete cleanup record from an earlier failed incarnation now that this actor is healthy.
            this.actorRegistry.ClearPendingCleanup(atespace, actorName);
            // Publish binding ONLY after all provisioning steps (including executor creation) succeed.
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
            });

            LogStatus(
                `Substrate actor ready: ${atespace}/${actorName} ` +
                    `(template=${merged.actorTemplateName}, policy=${config.NetworkPolicy ?? 'mcp-only'}, ` +
                    `${coldStartMs !== undefined ? `coldStart=${coldStartMs}ms, ` : ''}resume=${resumeMs}ms)`,
            );

            const cleanupToken = JSON.stringify({
                provider: 'substrate',
                atespace,
                actorName,
                ateApiAddress: merged.ateApiAddress,
                ateRouterAddress: merged.ateRouterAddress,
                leaseId: lease.LeaseId,
                coordinatorLeaseToken,
                runId: key.RunId,
                actorUid,
                actorVersion,
                warmIdleTtlSeconds: merged.warmIdleTtlSeconds,
            });

            return {
                Provider: 'substrate',
                WorkspacePath: SUBSTRATE_WORKSPACE_PATH,
                Key: key,
                Ephemeral: key.Scope === 'run',
                CleanupToken: cleanupToken,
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

    /** @inheritdoc */
    public async Finalize(
        handle: SandboxHandle,
        outcome: 'success' | 'failure' | 'cancelled',
    ): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            LogStatus(
                `Skipping Substrate finalize for stale/non-owning handle ${meta.atespace}/${meta.actorName} (run=${meta.runId ?? handle.Key.RunId}).`,
            );
            return;
        }

        const runStatus = outcome === 'success' ? 'Completed' : outcome === 'cancelled' ? 'Cancelled' : 'Failed';
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, runStatus);

        let ephemeralDeleted = false;
        let scheduleIdleAfterRelease: { ttlSeconds: number; generation: number } | null = null;
        try {
            const client = this.getControlClient(meta.ateApiAddress);
            if (handle.Ephemeral) {
                this.actorRegistry.CancelIdleTimer(meta.atespace, meta.actorName);
                const ownedUid = meta.actorUid ?? this.actorRegistry.Lookup(meta.atespace, meta.actorName)?.ActorUid;
                if (!ownedUid || ownedUid.trim().length === 0) {
                    LogError(
                        `Skipping ephemeral DeleteActor during Finalize for ${meta.atespace}/${meta.actorName}: missing authoritative actor UID.`,
                    );
                } else {
                    const deleteOpts = buildDeleteActorOptions(ownedUid, meta.actorVersion);
                    await (deleteOpts
                        ? client.DeleteActor(meta.atespace, meta.actorName, deleteOpts)
                        : client.DeleteActor(meta.atespace, meta.actorName));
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
                    this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');
                    LogStatus(`Substrate actor suspended (${outcome}): ${meta.atespace}/${meta.actorName}`);
                }
            }
        } catch (error) {
            // Never throw from Finalize — masking the original turn failure loses diagnosis.
            const detail = error instanceof Error ? error.message : String(error);
            if (handle.Ephemeral) {
                this.actorRegistry.RecordPendingCleanup({
                    Atespace: meta.atespace,
                    ActorName: meta.actorName,
                    AteApiAddress: meta.ateApiAddress,
                    Generation: this.actorRegistry.GetGeneration(meta.atespace, meta.actorName),
                    IncarnationId: meta.leaseId ?? randomUUID(),
                    ActorUid: meta.actorUid,
                    ActorVersion: meta.actorVersion,
                    IsEphemeral: true,
                    RecoverySeqAtFailure: SubstrateRecoveryLedger.Instance.GetSeq(meta.atespace, meta.actorName),
                    LastError: detail,
                    FailedAt: new Date().toISOString(),
                });
            }
            LogError(`Failed to finalize Substrate actor ${meta.atespace}/${meta.actorName}: ${detail}`);
        } finally {
            if (meta.leaseId) {
                SubstrateRecoveryLedger.Instance.ReleaseOwner(meta.atespace, meta.actorName, meta.leaseId);
            }
            if (handle.Ephemeral && ephemeralDeleted) {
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

    /** Captures a durable snapshot Tag at a verified step boundary. */
    public async CheckpointStep(handle: SandboxHandle, stepId: string): Promise<string> {
        const meta = this.parseCleanupToken(handle);
        if (meta.leaseId && !this.actorRegistry.IsLeaseOwner(meta.atespace, meta.actorName, meta.leaseId)) {
            throw new Error(
                `Cannot checkpoint non-owning handle ${meta.atespace}/${meta.actorName} (run=${meta.runId ?? handle.Key.RunId}).`,
            );
        }
        const client = this.getControlClient(meta.ateApiAddress);
        const tagName = finalizeDnsLabel(`step-${normalizeSegment(stepId, 50)}`);
        await client.SuspendActor(meta.atespace, meta.actorName, {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        await client.CreateTag(meta.atespace, meta.actorName, tagName);
        return tagName;
    }

    /** Reverts an Actor to its last durable snapshot, discarding dirty in-memory/rootfs mutations. */
    public async RevertToLastCheckpoint(handle: SandboxHandle): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        const client = this.getControlClient(meta.ateApiAddress);
        await client.RevertActor(meta.atespace, meta.actorName);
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
        templateAtespace: string,
        templateName: string,
        preferredFidelity: NonNullable<SubstrateSandboxOptions['preferredFidelity']>,
        requireConfirmedFidelity: boolean,
        actorTemplateImage?: string,
    ): Promise<void> {
        const desiredWire = MapSnapshotFidelityToWire(preferredFidelity);
        // Per ateapi.proto, omitted snapshotConfig.preferred_fidelity defaults to SNAPSHOT_FIDELITY_MEMORY.
        // Therefore any non-MEMORY target (including MJ's default 'DISK' -> SNAPSHOT_FIDELITY_ROOTFS)
        // must be explicitly confirmed against the template even when not explicitly passed by the caller.
        const mustConfirm = requireConfirmedFidelity || desiredWire !== 'SNAPSHOT_FIDELITY_MEMORY';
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
            const actualWire = existingTemplate.snapshotConfig?.preferredFidelity;
            if (!actualWire) {
                if (mustConfirm) {
                    throw new Error(
                        `ActorTemplate ${templateAtespace}/${templateName} omits snapshotConfig.preferredFidelity ` +
                            `(control-plane defaults to SNAPSHOT_FIDELITY_MEMORY); cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}).`,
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
            const createdTemplate = await client.CreateActorTemplate({
                atespace: templateAtespace,
                name: templateName,
                image: actorTemplateImage,
                preferredFidelity,
            });
            let actualWire = createdTemplate?.snapshotConfig?.preferredFidelity;
            if (!actualWire && client.GetActorTemplate) {
                const reloaded = await client.GetActorTemplate(templateAtespace, templateName);
                actualWire = reloaded?.snapshotConfig?.preferredFidelity;
            }
            if (!actualWire) {
                if (mustConfirm) {
                    throw new Error(
                        `Auto-created ActorTemplate ${templateAtespace}/${templateName} omits snapshotConfig.preferredFidelity; ` +
                            `cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}).`,
                    );
                }
                return;
            }
            if (actualWire !== desiredWire) {
                throw new Error(
                    `Auto-created ActorTemplate ${templateAtespace}/${templateName} returned preferredFidelity=${actualWire}, ` +
                        `which conflicts with requested preferredFidelity=${preferredFidelity} (${desiredWire}).`,
                );
            }
            return;
        }
        if (mustConfirm) {
            throw new Error(
                `ActorTemplate ${templateAtespace}/${templateName} was not found and no actorTemplateImage was supplied; ` +
                    `cannot confirm effective preferredFidelity=${preferredFidelity} (${desiredWire}).`,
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
                    this.actorRegistry.UpdateStatus(atespace, actorName, 'Suspended');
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
                        coordinatorLeaseToken: parsed.coordinatorLeaseToken,
                        runId: parsed.runId,
                        actorUid: parsed.actorUid,
                        actorVersion: parsed.actorVersion,
                        warmIdleTtlSeconds: parsed.warmIdleTtlSeconds,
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
