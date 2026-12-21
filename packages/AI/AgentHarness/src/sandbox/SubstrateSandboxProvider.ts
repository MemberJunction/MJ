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
    LastColdStartMs?: number;
    LastResumeMs?: number;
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

    public UpdateStatus(atespace: string, actorName: string, status: SubstrateActorRunStatus): void {
        const key = this.keyOf(atespace, actorName);
        const existing = this.bindings.get(key);
        if (existing) {
            this.bindings.set(key, { ...existing, Status: status });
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
 * Maps MJ `WorkspaceKey` scopes (`run`, `agent`, `agent-user`) to Kubernetes-hosted Substrate
 * Actors running under `gVisor` or microVMs:
 * - Coordinates exclusive per-workspace leases (`queue` / `fail`) so competing runs never
 *   clobber each other's actors or suspend another run's active actor.
 * - Rolls back newly created actors (`DeleteActor`) if egress policy setup or `ResumeActor`
 *   fails during provisioning, while preserving pre-existing durable actors.
 * - Enforces `ActorTemplate` snapshot fidelity (`DISK`/`ROOTFS`/`MEMORY`/`VOLUMES`) and real
 *   warm idle TTL timers (`warmIdleTtlSeconds === 0` suspends immediately on success; `> 0`
 *   keeps durable actors warm until the idle TTL elapses or another run acquires the actor).
 * - Retires completed ephemeral bindings deterministically from {@link SubstrateActorRegistry}.
 */
export class SubstrateSandboxProvider implements ISandboxProvider {
    public readonly Name = 'substrate' as const;
    private readonly defaults: SubstrateSandboxOptions;
    private readonly controlClientOverride?: ISubstrateControlClient;
    private readonly executorFactory?: (atespace: string, actorName: string, routerUrl: string) => SandboxExecutor;
    private readonly actorRegistry: SubstrateActorRegistry;
    private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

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

        const atespace = merged.atespace;
        const actorName = BuildSubstrateActorName(key);
        const concurrencyMode: 'queue' | 'fail' = config.Concurrency === 'fail' ? 'fail' : 'queue';
        const lease = await this.actorRegistry.AcquireLease(atespace, actorName, key.RunId, concurrencyMode);

        this.cancelIdleTimer(atespace, actorName);
        const client = this.getControlClient(merged.ateApiAddress);
        const startMs = Date.now();
        let coldStartMs: number | undefined;
        let createdInThisAttempt = false;

        try {
            const existing = await client.GetActor(atespace, actorName);
            if (!existing) {
                await this.ensureTemplateFidelity(client, merged);
                await client.CreateActor({
                    atespace,
                    name: actorName,
                    actorTemplateName: merged.actorTemplateName,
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
            });

            const executor = this.executorFactory
                ? this.executorFactory(atespace, actorName, merged.ateRouterAddress)
                : new SubstrateExecExecutor({
                      routerBaseUrl: merged.ateRouterAddress,
                      atespace,
                      actorName,
                      defaultWorkingDirectory: SUBSTRATE_WORKSPACE_PATH,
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
            // Never throw from Finalize — masking the original turn failure loses diagnosis.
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

    /** Captures a durable snapshot Tag at a verified step boundary. */
    public async CheckpointStep(handle: SandboxHandle, stepId: string): Promise<string> {
        const meta = this.parseCleanupToken(handle);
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
        // Throws explicitly on unsupported snapshot fidelity strings.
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
