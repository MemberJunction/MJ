import { LogError, LogStatus } from '@memberjunction/core';
import { SubstrateSandboxOptions } from '../types.js';
import { CompileHierarchicalEgressRules } from '../egress/CompileHierarchicalEgressRules.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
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

/**
 * In-process registry mapping Substrate Actors to active MJ Agent Runs.
 *
 * Consulted by `MJSubstrateCredentialProvider` (`credprovider.proto`) and `MCPServer` `AuthGate`
 * (`actorJwt`) so credentials and callbacks are immediately revoked when a run completes, fails,
 * or is cancelled — even before a short-lived JWT's `exp` elapses.
 */
export class SubstrateActorRegistry {
    private static _instance: SubstrateActorRegistry | null = null;
    private readonly bindings = new Map<string, SubstrateActorBinding>();

    public static get Instance(): SubstrateActorRegistry {
        if (!this._instance) {
            this._instance = new SubstrateActorRegistry();
        }
        return this._instance;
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

    public Clear(): void {
        this.bindings.clear();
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
 * - Maps MJ `WorkspaceKey` scopes (`run`, `agent`, `agent-user`) to Kubernetes-hosted Substrate
 * Actors running under `gVisor` or microVMs:
 * - Enforces `none`, `mcp-only`, and `allowlist` network policies via `atenet-egress`.
 * - Creates/resumes Actors from `ActorTemplate`s and suspends durable Actors on
 *   `Finalize()` (`SuspendActor`), freeing worker pods while preserving state.
 * - Day-1 baseline defaults to `preferredFidelity: 'DISK'` (portable disk/workspace +
 *   browser-profile persistence across GKE/EKS/AKS/`kind`/arm64 with a 5–10 min warm idle TTL
 *   and 15–30s cold wake budget). `'MEMORY'` (full RAM checkpoint/restore) is an optional turbo
 *   fast-path when supported by the underlying runtime.
 * - Tracks Actor-to-Run bindings in {@link SubstrateActorRegistry} for zero-credential egress
 *   attestation and `actorJwt` verification.
 */
export class SubstrateSandboxProvider implements ISandboxProvider {
    public readonly Name = 'substrate' as const;
    private readonly defaults: SubstrateSandboxOptions;
    private readonly controlClientOverride?: ISubstrateControlClient;
    private readonly executorFactory?: (atespace: string, actorName: string, routerUrl: string) => SandboxExecutor;
    private readonly actorRegistry: SubstrateActorRegistry;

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

    /** @inheritdoc */
    public async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
        const merged = this.mergeOptions(config.substrate);
        const atespace = merged.atespace;
        const isFork = config.Concurrency === 'fork' || Boolean(config.SourceSnapshotTag);
        const actorName = isFork
            ? finalizeDnsLabel(`fork-${normalizeSegment(key.RunId, 32)}-${normalizeSegment(key.AgentId, 20)}`)
            : BuildSubstrateActorName(key);
        const client = this.getControlClient(merged.ateApiAddress);

        const startMs = Date.now();
        let coldStartMs: number | undefined;

        const existing = isFork ? null : await client.GetActor(atespace, actorName);
        if (!existing) {
            await client.CreateActor({
                atespace,
                name: actorName,
                actorTemplateName: merged.actorTemplateName,
                preferredFidelity: merged.preferredFidelity,
                sourceTagName: config.SourceSnapshotTag,
            });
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
    }

    /** @inheritdoc */
    public async Finalize(
        handle: SandboxHandle,
        outcome: 'success' | 'failure' | 'cancelled' | 'awaiting_feedback',
    ): Promise<void> {
        const meta = this.parseCleanupToken(handle);
        const runStatus =
            outcome === 'awaiting_feedback'
                ? 'Suspended'
                : outcome === 'success'
                  ? 'Completed'
                  : outcome === 'cancelled'
                    ? 'Cancelled'
                    : 'Failed';
        this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, runStatus);

        try {
            const client = this.getControlClient(meta.ateApiAddress);
            if (outcome === 'awaiting_feedback') {
                // Zero-cost hibernation: even ephemeral run actors suspend synchronously & pin a
                // snapshot Tag while waiting for human approval (`MJ: AI Agent Requests`) or wake
                // triggers. Synchronous durability guarantees the external snapshot is persisted
                // before CreateTag references it.
                const awaitTag = finalizeDnsLabel(`await-${normalizeSegment(handle.Key.RunId, 50)}`);
                await client.SuspendActor(meta.atespace, meta.actorName, {
                    durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
                });
                await client.CreateTag(meta.atespace, meta.actorName, awaitTag);
                LogStatus(`Substrate actor hibernated for AwaitingFeedback: ${meta.atespace}/${meta.actorName} (tag=${awaitTag})`);
            } else if (handle.Ephemeral) {
                await client.DeleteActor(meta.atespace, meta.actorName);
                LogStatus(`Substrate actor deleted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else if (outcome === 'cancelled' || outcome === 'failure') {
                // On failure or cancellation of a durable actor, revert un-checkpointed dirty state.
                await client.RevertActor(meta.atespace, meta.actorName);
                LogStatus(`Substrate actor reverted (${outcome}): ${meta.atespace}/${meta.actorName}`);
            } else {
                await client.SuspendActor(meta.atespace, meta.actorName);
                this.actorRegistry.UpdateStatus(meta.atespace, meta.actorName, 'Suspended');
                LogStatus(`Substrate actor suspended (${outcome}): ${meta.atespace}/${meta.actorName}`);
            }
        } catch (error) {
            // Never throw from Finalize — masking the original turn failure loses diagnosis.
            const detail = error instanceof Error ? error.message : String(error);
            LogError(`Failed to finalize Substrate actor ${meta.atespace}/${meta.actorName}: ${detail}`);
        }
    }

    /**
     * Creates an independent copy-on-write forked Actor seeded from a pinned snapshot `Tag`
     * (for conversation branches or parallel sub-agents sharing a workspace snapshot).
     */
    public async ForkFromTag(
        targetKey: WorkspaceKey,
        sourceTagName: string,
        config: SandboxConfig = { NetworkPolicy: 'mcp-only' },
    ): Promise<SandboxHandle> {
        return this.Provision(targetKey, {
            ...config,
            Concurrency: 'fork',
            SourceSnapshotTag: sourceTagName,
        });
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

    private parseCleanupToken(handle: SandboxHandle): {
        atespace: string;
        actorName: string;
        ateApiAddress: string;
    } {
        if (handle.CleanupToken) {
            try {
                const parsed = JSON.parse(handle.CleanupToken) as {
                    atespace?: string;
                    actorName?: string;
                    ateApiAddress?: string;
                };
                if (parsed.atespace && parsed.actorName) {
                    return {
                        atespace: parsed.atespace,
                        actorName: parsed.actorName,
                        ateApiAddress:
                            parsed.ateApiAddress ??
                            this.defaults.ateApiAddress ??
                            process.env.SUBSTRATE_ATE_API_URL ??
                            'http://127.0.0.1:8080',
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
        };
    }
}
