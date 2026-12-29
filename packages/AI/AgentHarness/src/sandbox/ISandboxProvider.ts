import type { EffectiveEgressPolicy, EgressPolicyHierarchyInput } from '@memberjunction/ai-core-plus';
import {
    CloudSandboxMetadata,
    CloudSandboxOptions,
    HarnessNetworkPolicy,
    HarnessSandboxProviderType,
    HarnessWorkspaceScope,
    SubstrateCredentialInjectionRule,
    SubstrateSandboxOptions,
} from '../types.js';
import { SandboxExecutor } from './SandboxExecutor.js';

/**
 * Identifies which workspace a run should get, and therefore how long its files live.
 *
 * Scope is the deciding field: `run` means a fresh directory nobody sees again, `agent` a shared
 * workspace across every run of that agent, `agent-user` one per agent per user — the default,
 * because it gives an agent continuity without letting one user's working files leak into another's
 * session.
 */
export interface WorkspaceKey {
    Scope: HarnessWorkspaceScope;
    AgentId: string;
    UserId?: string;
    RunId: string;
}

/** Workspace provisioning mode for local sandboxes. */
export type SandboxWorkspaceMode = 'managed' | 'attach';

/** Workspace attachment and boundary options for `SandboxConfig`. */
export interface SandboxWorkspaceOptions {
    /**
     * `'managed'` creates an empty scope directory under the provider root; `'attach'` binds an
     * existing host directory without creating or deleting it on finalize.
     */
    mode?: SandboxWorkspaceMode;
    /** Explicit host path to attach when `mode === 'attach'`. */
    path?: string;
    /**
     * Dotted path into the turn's data/payload/context (e.g. `'repositoryWorkspacePath'`) used to
     * resolve the attach path dynamically per run when `path` is not hardcoded.
     */
    pathFromPayload?: string;
    /**
     * Permitted root directories under which an attached workspace and additional directories must
     * resolve (combined with `MJ_HARNESS_ALLOWED_WORKSPACE_ROOTS`). Fail-closed when empty.
     */
    allowedRoots?: string[];
    /**
     * Extra host directories passed to CLI harnesses (e.g. via `--add-dir`). Supports the
     * `${parentDir}` placeholder (resolved to the parent directory of the attached workspace) and is
     * containment-checked against `allowedRoots`.
     */
    additionalDirectories?: string[];
    /** Require `.git` inside an attached workspace directory (defaults to `true` for attach mode). */
    requireGitRepo?: boolean;
}

/** Runtime knobs a provider honours when provisioning. */
export interface SandboxConfig {
    /** Optional placement provider (`'local' | 'docker' | 'cloud'`). */
    provider?: HarnessSandboxProviderType;
    NetworkPolicy?: HarnessNetworkPolicy;
    /** Optional hierarchical egress governance policy (takes precedence over flat NetworkPolicy when provided). */
    EgressGovernance?: EgressPolicyHierarchyInput | EffectiveEgressPolicy;
    /** Container image, for providers that have one. Ignored by the local provider. */
    Image?: string;
    /** How to handle two runs wanting the same durable workspace. */
    Concurrency?: 'queue' | 'fail' | 'fork';
    /** Optional abort signal cancelling queued workspace lease acquisition. */
    AbortSignal?: AbortSignal;
    /** CPU quota in cores (`--cpus <n>`) for container providers. Ignored by the local provider. */
    Cpus?: number;
    /** Hard memory limit in megabytes (`--memory <n>m`) for container providers. Ignored by the local provider. */
    MemoryMb?: number;
    /** Maximum number of processes/threads (`--pids-limit <n>`) inside the container. Ignored by the local provider. */
    PidsLimit?: number;
    /** Size of `/dev/shm` in megabytes (`--shm-size <n>m`) for container providers (required by Chromium). Ignored by the local provider. */
    ShmSizeMb?: number;
    /** Mount the container's root filesystem read-only with a writable `/tmp` tmpfs (`--read-only --tmpfs /tmp:rw,size=256m`). Ignored by the local provider. */
    ReadOnlyRoot?: boolean;
    /** UID/GID (`--user <uid:gid>`) to run container processes as so bind-mounted files match host ownership. Ignored by the local provider. */
    User?: string;
    /** Drop all Linux capabilities and forbid privilege escalation (`--cap-drop ALL --security-opt no-new-privileges`). Ignored by the local provider. */
    DropCapabilities?: boolean;
    /** Cloud-hosted sandbox runtime configuration when `provider === 'cloud'`. */
    cloud?: CloudSandboxOptions;
    /** Agent Substrate runtime configuration when `provider === 'substrate'`. */
    substrate?: SubstrateSandboxOptions;
    /** Explicit egress allowlist hostnames when `NetworkPolicy === 'allowlist'`. */
    AllowedHosts?: string[];
    /** Out-of-band egress credential injection rules (used by `SubstrateSandboxProvider`). */
    CredentialInjectionRules?: SubstrateCredentialInjectionRule[];
    /**
     * Optional Substrate snapshot Tag name to seed a copy-on-write forked Actor from (`Concurrency: 'fork'`).
     * Day-1 baseline uses portable disk/workspace + browser-profile snapshots (5–10 min warm idle TTL,
     * 15–30s cold wake); full RAM checkpoint/restore (`MEMORY`) is an optional turbo fast-path.
     */
    SourceSnapshotTag?: string;
    /**
     * Confirmed hibernation checkpoint inherited from a prior `AwaitingFeedback` run (`r1`)
     * when waking a continuation run (`r2`). Hibernation-capable providers restore the exact
     * recorded `(Atespace, ActorName, TagName)` instead of allocating a fresh empty workspace.
     */
    ResumeCheckpoint?: SandboxCheckpointResult;
    /** Workspace mode and attach boundary configuration (honoured by local provider). */
    workspace?: SandboxWorkspaceOptions;
    /** Pre-resolved host path when `workspace.pathFromPayload` was evaluated by the caller. */
    resolvedWorkspacePath?: string;
    /** Pre-resolved additional directories evaluated by the caller. */
    resolvedAdditionalDirectories?: string[];
}

/** A provisioned workspace, and the means of running commands inside it. */
export interface SandboxHandle {
    /** Sandbox provider name (`'local' | 'docker' | 'cloud'`). */
    Provider?: HarnessSandboxProviderType;
    /**
     * Workspace path AS THE HARNESS SEES IT.
     *
     * For the local provider that is a host path. For a container provider it is the path inside the
     * container, which is generally NOT the host path the workspace was created at — the two are
     * connected by a mount the provider set up. Code that passes this to a harness process is
     * correct; code that opens it with `fs` on the MJAPI host is only correct for the local provider,
     * and that distinction is why the field is documented rather than just named.
     */
    WorkspacePath: string;
    /**
     * Host-filesystem directory backing {@link WorkspacePath}, for callers on the MJAPI host that need
     * to stage request files or collect output artifacts across the bind mount.
     */
    HostWorkspacePath?: string;
    Key: WorkspaceKey;
    /** True when the workspace is discarded on finalize rather than retained for the next run. */
    Ephemeral: boolean;
    /** Serialized cleanup correlation token for remote or out-of-process sandboxes. */
    CleanupToken?: string;
    /** Normalized cloud execution metadata when provisioned by `CloudSandboxProvider`. */
    Metadata?: CloudSandboxMetadata;
    /** Canonical extra directories exposed to the harness (e.g. via `--add-dir`). */
    AdditionalDirectories?: string[];
    /**
     * Runs harness processes inside this sandbox.
     *
     * The reason process placement lives on the HANDLE rather than in the adapter: an adapter that
     * called `spawn()` directly would always run on the MJAPI host, which in production means an
     * autonomous agent executing shell commands inside the API container with its network reach and
     * cloud credentials. Routing every process through the provider's executor is what makes
     * `provider: 'docker'` mean something.
     */
    Executor: SandboxExecutor;
}

/**
 * Provisions and finalizes the filesystem a harness runs against.
 *
 * Kept deliberately small — two methods — because the interesting variation between a local
 * directory and a container is not the shape of the API, it is what `NetworkPolicy` can actually
 * enforce. The local provider can only honour it on a best-effort basis; a container provider
 * enforces it for real, which is why `mcp-only` is the recommended production posture and only
 * meaningful there.
 */
/** Teardown outcome passed to {@link ISandboxProvider.Finalize}. */
export type SandboxFinalizeOutcome = 'success' | 'failure' | 'cancelled' | 'awaiting_feedback';

/** Explicit persistence, checkpointing, and copy-on-write capability flags for a sandbox provider. */
export interface SandboxProviderCapabilities {
    /** Whether `Finalize(handle, 'awaiting_feedback')` preserves ephemeral workspaces for later resume. */
    SupportsHibernation: boolean;
    /** Whether the provider supports step-boundary snapshot checkpoints (`CheckpointStep`). */
    SupportsCheckpoints: boolean;
    /** Whether the provider supports copy-on-write workspace forking (`Concurrency: 'fork'`). */
    SupportsForking: boolean;
}

/** Confirmed durable checkpoint metadata returned when hibernating or checkpointing a workspace. */
export interface SandboxCheckpointResult {
    Atespace: string;
    ActorName: string;
    TagName: string;
    Revision: number;
    CreatedAt: string;
    /** Acquisition generation at which this checkpoint was created (used to detect intervening runs). */
    Generation?: number;
    /** Original workspace ephemerality when paused so continuation scope changes never delete durable actors. */
    OriginalEphemeral?: boolean;
    /** Original workspace scope when paused. */
    OriginalScope?: WorkspaceKey['Scope'];
    /** Authoritative control-plane UID of the paused actor incarnation. */
    ActorUid?: string;
    /** Authoritative control-plane int64 resource version (number or protoJSON decimal string) at checkpoint creation. */
    ActorVersion?: number | string;
    /** True when the paused workspace is an ephemeral copy-on-write fork actor. */
    IsFork?: boolean;
    /** Atespace of the parent snapshot tag referenced by a forked workspace. */
    SourceTagAtespace?: string;
    /** Name of the parent snapshot tag referenced by a forked workspace. */
    SourceTagName?: string;
    /** Acquisition-specific tag reference owner token for paused copy-on-write forks. */
    ForkTagRefId?: string;
}

export interface ISandboxProvider {
    /** Identifier of the sandbox provider (`'local' | 'docker' | 'cloud' | 'substrate'`). */
    readonly Name?: HarnessSandboxProviderType;
    /** Declared persistence, checkpointing, and forking capabilities of this provider. */
    readonly Capabilities?: SandboxProviderCapabilities;
    /** Provisions (or reattaches to) the workspace identified by `key`. */
    Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle>;
    /**
     * Releases or hibernates the workspace.
     *
     * Must be safe to call on failure and cancellation paths without masking the original run error.
     * Passing `'awaiting_feedback'` preserves/hibernates the workspace when `Capabilities.SupportsHibernation`
     * is true; providers with remote durable checkpoints (such as Substrate) surface checkpoint creation
     * failures explicitly so callers can record and retry them rather than falsely marking a run suspended.
     */
    Finalize(
        handle: SandboxHandle,
        outcome: SandboxFinalizeOutcome,
        options?: { DeferSupersededTagReclamation?: boolean },
    ): Promise<void>;
    /** Reclaims a deferred superseded hibernation tag once terminal AwaitingFeedback persistence commits. */
    ReclaimPendingSupersededTag?(handle: SandboxHandle): Promise<boolean>;
    /**
     * Optional durable hibernation checkpoint API. Separates confirmed snapshot creation from
     * best-effort teardown so callers can persist the confirmed checkpoint reference before
     * completing an `AwaitingFeedback` pause transition.
     */
    CreateHibernationCheckpoint?(handle: SandboxHandle): Promise<SandboxCheckpointResult>;
    /** Optional step-boundary checkpoint API invoked when `checkpointOnStep` is enabled. */
    CheckpointStep?(
        handle: SandboxHandle,
        stepId: string,
        options?: { ResumeAfterCheckpoint?: boolean },
    ): Promise<string>;
    /**
     * Optional lease-recovery hook invoked when a hibernation checkpoint or its metadata save
     * fails: releases in-process workspace ownership without destroying a suspended remote actor
     * so operators or retry flows can recover cleanly without lease deadlock.
     */
    ReleaseLease?(handle: SandboxHandle): void | Promise<void>;
}
