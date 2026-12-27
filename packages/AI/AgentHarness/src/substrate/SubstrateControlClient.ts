import {
    HarnessNetworkPolicy,
    SubstrateCredentialInjectionRule,
    SubstrateSnapshotFidelity,
} from '../types.js';

/** Lifecycle state of an Agent Substrate Actor (mirrors `substrate.ateapi.v1.ActorState`). */
export type SubstrateActorState =
    | 'ACTOR_STATE_UNSPECIFIED'
    | 'ACTOR_STATE_RESUMING'
    | 'ACTOR_STATE_RUNNING'
    | 'ACTOR_STATE_SUSPENDING'
    | 'ACTOR_STATE_SUSPENDED'
    | 'ACTOR_STATE_CRASHED'
    | 'ACTOR_STATE_DELETING'
    | 'ACTOR_STATE_REVERTING'
    | 'RUNNING'
    | 'SUSPENDED'
    | 'CRASHED'
    | 'UNKNOWN';

/** Nested system-managed status on an Actor (`ateapi.proto` `ActorStatus`). */
export interface SubstrateActorStatus {
    state?: SubstrateActorState;
    workerAssignment?: Record<string, unknown>;
}

/** Durability mode for `SuspendActor` (mirrors `substrate.ateapi.v1.DurabilityMode`). */
export type SubstrateDurabilityMode = 'DURABILITY_MODE_SYNCHRONOUS' | 'DURABILITY_MODE_ASYNCHRONOUS';

/** Wire snapshot fidelity enum (mirrors `substrate.ateapi.v1.SnapshotFidelity`). */
export type SubstrateWireSnapshotFidelity =
    | 'SNAPSHOT_FIDELITY_VOLUMES'
    | 'SNAPSHOT_FIDELITY_ROOTFS'
    | 'SNAPSHOT_FIDELITY_MEMORY';

/**
 * Maps an MJ {@link SubstrateSnapshotFidelity} preference to the `ateapi.v1.SnapshotFidelity`
 * wire enum value used by `ActorTemplate.snapshotConfig.preferredFidelity`.
 * Throws an explicit error on unsupported fidelity strings.
 */
export function MapSnapshotFidelityToWire(
    fidelity: SubstrateSnapshotFidelity,
): SubstrateWireSnapshotFidelity {
    switch (fidelity) {
        case 'DISK':
        case 'ROOTFS':
            return 'SNAPSHOT_FIDELITY_ROOTFS';
        case 'MEMORY':
            return 'SNAPSHOT_FIDELITY_MEMORY';
        case 'VOLUMES':
            return 'SNAPSHOT_FIDELITY_VOLUMES';
        default:
            throw new Error(`Unsupported Substrate snapshot fidelity: ${String(fidelity)}`);
    }
}

/** Snapshot configuration on an `ActorTemplate` (`ateapi.proto` `SnapshotConfig`). */
export interface SubstrateTemplateSnapshotConfig {
    preferredFidelity?: SubstrateWireSnapshotFidelity;
    storageLocation?: string;
}

/** Agent Substrate `ActorTemplate` resource (`ateapi.proto` `ActorTemplate`). */
export interface SubstrateActorTemplate {
    metadata: SubstrateResourceMetadata;
    snapshotConfig?: SubstrateTemplateSnapshotConfig;
    containers?: Array<{
        name: string;
        image: string;
        command?: string[];
        args?: string[];
    }>;
    resources?: {
        limits?: {
            cpuMillicores?: number | string;
            memoryBytes?: number | string;
        };
    };
}

/** Input for creating an `ActorTemplate` via `Control.CreateActorTemplate`. */
export interface CreateSubstrateActorTemplateInput {
    atespace: string;
    name: string;
    image: string;
    containerName?: string;
    preferredFidelity?: SubstrateSnapshotFidelity;
    cpuMillicores?: number;
    memoryBytes?: number;
}

/** Options for suspending a Substrate Actor. */
export interface SuspendSubstrateActorOptions {
    durabilityMode?: SubstrateDurabilityMode;
}

/**
 * Conditional deletion preconditions for `Control.DeleteActor` (`ateapi.proto` `DeleteOptions`).
 * When provided, the control plane refuses deletion if the remote actor's UID or version no
 * longer matches the caller's observed incarnation.
 */
export interface SubstrateDeleteActorOptions {
    uid?: string;
    version?: SubstrateResourceVersion;
}

/**
 * Conditional precondition guards for `Control.ResumeActor` (`ateapi.proto` `ResumeActorRequest.Options`).
 * When provided, the control plane aborts with `ABORTED` if the actor's UID or version no longer matches.
 */
export interface ResumeSubstrateActorOptions {
    uid?: string;
    version?: SubstrateResourceVersion;
}

/** Extracts the effective lifecycle state from a Substrate Actor resource (nested status or legacy flat mirror). */
export function ExtractSubstrateActorState(actor: SubstrateActor | null | undefined): SubstrateActorState | undefined {
    return actor?.status?.state ?? actor?.state;
}

/** Returns true when a Substrate Actor's reported state is running or actively resuming. */
export function IsSubstrateActorRunning(actor: SubstrateActor | null | undefined): boolean {
    const state = ExtractSubstrateActorState(actor);
    return state === 'ACTOR_STATE_RUNNING' || state === 'RUNNING' || state === 'ACTOR_STATE_RESUMING';
}

/** Reference to a namespaced Substrate object (`ateapi.proto` `ObjectRef`). */
export interface SubstrateObjectRef {
    atespace: string;
    name: string;
}

/**
 * Protobuf `int64` resource version (`ateapi.proto` `ResourceMetadata.version`).
 * ProtoJSON encodes 64-bit integers as decimal strings (`"3"`), while in-memory fixtures may
 * supply finite numbers (`3`). Normalize and compare losslessly via {@link NormalizeSubstrateVersion}.
 */
export type SubstrateResourceVersion = number | string;

/** Losslessly normalizes a Substrate `int64` resource version (`number` or decimal `string`) to a canonical string. */
export function NormalizeSubstrateVersion(raw: unknown): string | undefined {
    if (typeof raw === 'number') {
        if (Number.isFinite(raw) && Number.isInteger(raw)) {
            return String(raw);
        }
        return undefined;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (/^-?\d+$/.test(trimmed)) {
            return trimmed;
        }
        return undefined;
    }
    return undefined;
}

/** Returns true when two Substrate resource versions represent the exact same int64 value. */
export function SubstrateVersionsEqual(a: unknown, b: unknown): boolean {
    const na = NormalizeSubstrateVersion(a);
    const nb = NormalizeSubstrateVersion(b);
    return na !== undefined && nb !== undefined && na === nb;
}

/** Standard metadata block shared by Substrate resources (`ateapi.proto` `ResourceMetadata`). */
export interface SubstrateResourceMetadata {
    atespace: string;
    name: string;
    uid?: string;
    version?: SubstrateResourceVersion;
}

/** Agent Substrate Actor resource. */
export interface SubstrateActor {
    metadata: SubstrateResourceMetadata;
    actorTemplate?: SubstrateObjectRef;
    actorTemplateName?: string;
    sourceTag?: SubstrateObjectRef;
    status?: SubstrateActorStatus;
    /** Legacy shorthand state mirror when returned flat by fixtures. */
    state?: SubstrateActorState;
}

/** Header replacement effect applied by `atenet-egress` on matched HTTPS traffic. */
export interface SubstrateReplaceHeaderEffect {
    header: string;
    prefix?: string;
    credentialUri?: string;
    actorJwt?: {
        audiences: string[];
        expirationSeconds?: number;
    };
}

/** Port match specification matching `ateapi.proto` `Ports`. */
export interface SubstratePorts {
    numbers?: number[];
    all?: Record<string, never>;
}

/** HTTPS egress rule (MITM-intercepted by `atenet-egress` for policy & header injection). */
export interface SubstrateHttpsRule {
    hostnames: string[];
    ports?: SubstratePorts;
    effects?: {
        replaceHeaders?: SubstrateReplaceHeaderEffect[];
    };
}

/** One rule entry in a Substrate `EgressPolicy`. */
export interface SubstrateEgressRule {
    https?: SubstrateHttpsRule;
}

/** Default-deny L7 egress policy attached to an Actor (`ateapi.proto` `EgressPolicy`). */
export interface SubstrateEgressPolicy {
    metadata: SubstrateResourceMetadata;
    rules: SubstrateEgressRule[];
}

/** Durable storage lifecycle state of a Tag snapshot (`ateapi.proto` `SnapshotStorageState`). */
export type SubstrateSnapshotStorageState =
    | 'SNAPSHOT_STORAGE_STATE_UNSPECIFIED'
    | 'SNAPSHOT_STORAGE_STATE_PENDING'
    | 'SNAPSHOT_STORAGE_STATE_COMPLETED';

/** Tag status returned by `Control.GetTag` (`ateapi.proto` `TagStatus`). */
export interface SubstrateTagStatus {
    snapshot?: {
        uuid?: string;
        generation?: number;
        durableSnapshot?: { state?: SubstrateSnapshotStorageState };
        durable_snapshot?: { state?: SubstrateSnapshotStorageState };
    };
    actorTemplateUid?: string;
}

/** Snapshot tag pinned to external object storage (`ateapi.proto` `Tag`). */
export interface SubstrateTag {
    metadata: SubstrateResourceMetadata;
    status?: SubstrateTagStatus;
    scope?: 'TAG_SCOPE_ATESPACE' | 'TAG_SCOPE_PUBLISHED';
    sourceActor?: SubstrateObjectRef;
    sourceActorName?: string;
}

/**
 * Options for creating a new Substrate Actor.
 *
 * `preferredFidelity` is retained as a template/snapshot preference (Day-1 baseline `'DISK'`
 * for portable disk/workspace + browser-profile persistence with warm idle TTL; `'MEMORY'`
 * as an optional turbo fast-path when supported by the runtime). It is honored by the
 * `ActorTemplate` rather than sent directly on `ateapi.Actor`.
 */
export interface CreateSubstrateActorInput {
    atespace: string;
    name: string;
    actorTemplateName: string;
    actorTemplateAtespace?: string;
    preferredFidelity?: SubstrateSnapshotFidelity;
    sourceTagName?: string;
    sourceTagAtespace?: string;
}

/**
 * Typed control-plane client interface for `substrate.ateapi.v1.Control`.
 *
 * Abstracted behind an interface so unit tests, HTTP/Connect transports, and direct gRPC
 * transports share one strongly-typed contract with zero `any` types.
 */
export interface ISubstrateControlClient {
    GetActor(atespace: string, name: string): Promise<SubstrateActor | null>;
    GetActorTemplate?(atespace: string, name: string): Promise<SubstrateActorTemplate | null>;
    CreateActorTemplate?(input: CreateSubstrateActorTemplateInput): Promise<SubstrateActorTemplate>;
    CreateActor(input: CreateSubstrateActorInput): Promise<SubstrateActor>;
    ResumeActor(atespace: string, name: string, options?: ResumeSubstrateActorOptions): Promise<SubstrateActor>;
    SuspendActor(
        atespace: string,
        name: string,
        options?: SuspendSubstrateActorOptions,
    ): Promise<SubstrateActor>;
    RevertActor(atespace: string, name: string): Promise<SubstrateActor>;
    DeleteActor(atespace: string, name: string, options?: SubstrateDeleteActorOptions): Promise<void>;
    CreateActorEgressPolicy(
        atespace: string,
        actorName: string,
        rules: SubstrateEgressRule[],
    ): Promise<SubstrateEgressPolicy>;
    CreateTag(atespace: string, actorName: string, tagName: string): Promise<SubstrateTag>;
    GetTag?(atespace: string, tagName: string): Promise<SubstrateTag | null>;
    DeleteTag?(atespace: string, tagName: string): Promise<void>;
}

/** Default LLM vendor API hostnames permitted under `mcp-only` and `allowlist` policies. */
export const DEFAULT_LLM_VENDOR_HOSTS: readonly string[] = [
    'api.anthropic.com',
    'api.openai.com',
    'generativelanguage.googleapis.com',
];

/** Placeholder value placed in sandbox env vars when `atenet-egress` injects real secrets on the wire. */
export const SUBSTRATE_SECRET_PLACEHOLDER = 'ate-placeholder';

/**
 * Compiles MJ's `HarnessNetworkPolicy` plus optional `allowedHosts` and `CredentialInjectionRules`
 * into Agent Substrate's default-deny `SubstrateEgressRule[]`.
 *
 * - `'none'`: empty rule list (`[]`) — Substrate blocks all outbound DNS and TCP/UDP.
 * - `'mcp-only'`: allows HTTPS only to LLM vendor hosts + MJ MCPServer host.
 * - `'allowlist'`: `'mcp-only'` hosts + explicit `allowedHosts`.
 * - `'open'`: wildcard HTTPS (`*`) plus any credential-injection rules.
 */
export function CompileSubstrateEgressRules(options: {
    networkPolicy: HarnessNetworkPolicy;
    llmVendorHosts?: readonly string[];
    mcpServerHost?: string;
    mcpJwtAudience?: string;
    allowedHosts?: readonly string[];
    credentialInjectionRules?: readonly SubstrateCredentialInjectionRule[];
}): SubstrateEgressRule[] {
    if (options.networkPolicy === 'none') {
        return [];
    }

    const rules: SubstrateEgressRule[] = [];
    const injectionByHost = new Map<string, SubstrateReplaceHeaderEffect[]>();
    for (const rule of options.credentialInjectionRules ?? []) {
        const host = rule.Hostname.trim().toLowerCase();
        if (!host) {
            continue;
        }
        const existing = injectionByHost.get(host) ?? [];
        existing.push({
            header: rule.Header,
            prefix: rule.Prefix ?? '',
            credentialUri: rule.CredentialUri,
        });
        injectionByHost.set(host, existing);
    }

    const permittedHosts = new Set<string>();
    const llmHosts = options.llmVendorHosts ?? DEFAULT_LLM_VENDOR_HOSTS;
    for (const h of llmHosts) {
        const clean = h.trim().toLowerCase();
        if (clean) {
            permittedHosts.add(clean);
        }
    }

    if (options.networkPolicy === 'allowlist') {
        for (const h of options.allowedHosts ?? []) {
            const clean = h.trim().toLowerCase();
            if (clean) {
                permittedHosts.add(clean);
            }
        }
    } else if (options.networkPolicy === 'open') {
        permittedHosts.add('*');
    }

    // Add MCPServer rule with actorJwt injection when configured.
    const mcpHost = options.mcpServerHost?.trim().toLowerCase();
    if (mcpHost) {
        rules.push({
            https: {
                hostnames: [mcpHost],
                ports: { numbers: [443] },
                effects: {
                    replaceHeaders: [
                        {
                            header: 'Authorization',
                            prefix: 'Bearer ',
                            actorJwt: {
                                audiences: [options.mcpJwtAudience ?? `https://${mcpHost}`],
                                expirationSeconds: 900,
                            },
                        },
                    ],
                },
            },
        });
        permittedHosts.delete(mcpHost);
    }

    // Emit dedicated rules for hosts that require out-of-band credential injection.
    for (const [host, effects] of injectionByHost.entries()) {
        if (options.networkPolicy === 'open' || permittedHosts.has(host)) {
            rules.push({
                https: {
                    hostnames: [host],
                    ports: { numbers: [443] },
                    effects: { replaceHeaders: effects },
                },
            });
            permittedHosts.delete(host);
        }
    }

    // Remaining permitted hosts without header injection share one allow rule.
    if (permittedHosts.size > 0) {
        rules.push({
            https: {
                hostnames: Array.from(permittedHosts).sort(),
                ports: { numbers: [443] },
            },
        });
    }

    return rules;
}

/**
 * HTTP/Connect-JSON transport implementation of {@link ISubstrateControlClient} targeting
 * `ate-api-server` (`substrate.ateapi.v1.Control/*`).
 *
 * Uses Node's built-in `fetch` so `@memberjunction/ai-agent-harness` requires zero native gRPC
 * dependencies while speaking the standard Connect/gRPC-JSON wire format.
 */
export class HttpSubstrateControlClient implements ISubstrateControlClient {
    private readonly baseUrl: string;
    private readonly fetchImpl: typeof fetch;
    private readonly bearerToken?: string;

    public constructor(options: {
        baseUrl: string;
        bearerToken?: string;
        fetchImpl?: typeof fetch;
    }) {
        this.baseUrl = options.baseUrl.replace(/\/+$/, '');
        this.bearerToken = options.bearerToken;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    public async GetActor(atespace: string, name: string): Promise<SubstrateActor | null> {
        const res = await this.rpc<(SubstrateActor & { actor?: SubstrateActor }) | null>('GetActor', {
            actor: { atespace, name },
        }, true);
        if (!res) {
            return null;
        }
        return res.actor ?? res;
    }

    public async GetActorTemplate(
        atespace: string,
        name: string,
    ): Promise<SubstrateActorTemplate | null> {
        return this.rpc<SubstrateActorTemplate | null>(
            'GetActorTemplate',
            { actorTemplate: { atespace, name } },
            true,
        );
    }

    public async CreateActorTemplate(
        input: CreateSubstrateActorTemplateInput,
    ): Promise<SubstrateActorTemplate> {
        const wireFidelity = MapSnapshotFidelityToWire(input.preferredFidelity ?? 'DISK');
        return this.rpc<SubstrateActorTemplate>('CreateActorTemplate', {
            actorTemplate: {
                metadata: { atespace: input.atespace, name: input.name },
                containers: [
                    {
                        name: input.containerName ?? 'harness',
                        image: input.image,
                    },
                ],
                snapshotConfig: {
                    preferredFidelity: wireFidelity,
                },
                resources: {
                    limits: {
                        cpuMillicores: input.cpuMillicores ?? 1000,
                        memoryBytes: input.memoryBytes ?? 1024 * 1024 * 1024,
                    },
                },
            },
        });
    }

    public async CreateActor(input: CreateSubstrateActorInput): Promise<SubstrateActor> {
        if (input.preferredFidelity !== undefined) {
            throw new Error(
                'ateapi.v1 Control.CreateActor does not accept per-actor preferredFidelity; ' +
                    'configure snapshotConfig.preferredFidelity on the ActorTemplate via CreateActorTemplate.',
            );
        }
        const res = await this.rpc<SubstrateActor & { actor?: SubstrateActor }>('CreateActor', {
            actor: {
                metadata: { atespace: input.atespace, name: input.name },
                actorTemplate: {
                    atespace: input.actorTemplateAtespace ?? input.atespace,
                    name: input.actorTemplateName,
                },
                ...(input.sourceTagName
                    ? {
                          sourceTag: {
                              atespace: input.sourceTagAtespace ?? input.atespace,
                              name: input.sourceTagName,
                          },
                      }
                    : {}),
            },
        });
        return res.actor ?? res;
    }

    public async ResumeActor(
        atespace: string,
        name: string,
        options?: ResumeSubstrateActorOptions,
    ): Promise<SubstrateActor> {
        const resumeOptions: Record<string, unknown> = {};
        if (options?.uid !== undefined) {
            resumeOptions.uid = options.uid;
        }
        if (options?.version !== undefined) {
            const norm = NormalizeSubstrateVersion(options.version);
            if (norm !== undefined) {
                resumeOptions.version = norm;
            }
        }
        const res = await this.rpc<SubstrateActor & { actor?: SubstrateActor }>('ResumeActor', {
            actor: { atespace, name },
            ...(Object.keys(resumeOptions).length > 0 ? { options: resumeOptions } : {}),
        });
        return res.actor ?? (res.metadata ? res : { metadata: { atespace, name }, status: { state: 'ACTOR_STATE_RUNNING' }, state: 'ACTOR_STATE_RUNNING' });
    }

    public async SuspendActor(
        atespace: string,
        name: string,
        options?: SuspendSubstrateActorOptions,
    ): Promise<SubstrateActor> {
        const res = await this.rpc<{ actor?: SubstrateActor }>('SuspendActor', {
            actor: { atespace, name },
            ...(options?.durabilityMode ? { options: { mode: options.durabilityMode } } : {}),
        });
        return res.actor ?? { metadata: { atespace, name }, status: { state: 'ACTOR_STATE_SUSPENDED' }, state: 'ACTOR_STATE_SUSPENDED' };
    }

    public async RevertActor(atespace: string, name: string): Promise<SubstrateActor> {
        const res = await this.rpc<{ actor?: SubstrateActor }>('RevertActor', {
            actor: { atespace, name },
        });
        return res.actor ?? { metadata: { atespace, name }, status: { state: 'ACTOR_STATE_SUSPENDED' }, state: 'ACTOR_STATE_SUSPENDED' };
    }

    public async DeleteActor(
        atespace: string,
        name: string,
        options?: SubstrateDeleteActorOptions,
    ): Promise<void> {
        const deleteOptions: Record<string, unknown> = {};
        if (options?.uid !== undefined) {
            deleteOptions.uid = options.uid;
        }
        if (options?.version !== undefined) {
            const norm = NormalizeSubstrateVersion(options.version);
            if (norm !== undefined) {
                deleteOptions.version = typeof options.version === 'number' ? options.version : norm;
            }
        }
        await this.rpc<Record<string, unknown>>(
            'DeleteActor',
            {
                actor: { atespace, name },
                ...(Object.keys(deleteOptions).length > 0 ? { options: deleteOptions } : {}),
            },
            true,
        );
    }

    public async CreateActorEgressPolicy(
        atespace: string,
        actorName: string,
        rules: SubstrateEgressRule[],
    ): Promise<SubstrateEgressPolicy> {
        return this.rpc<SubstrateEgressPolicy>('CreateActorEgressPolicy', {
            actor: { atespace, name: actorName },
            egressPolicy: {
                metadata: { atespace, name: 'default' },
                rules,
            },
        });
    }

    public async CreateTag(atespace: string, actorName: string, tagName: string): Promise<SubstrateTag> {
        return this.rpc<SubstrateTag>('CreateTag', {
            tag: {
                metadata: { atespace, name: tagName },
                scope: 'TAG_SCOPE_ATESPACE',
                sourceActor: { atespace, name: actorName },
            },
        });
    }

    public async GetTag(atespace: string, tagName: string): Promise<SubstrateTag | null> {
        const res = await this.rpc<(SubstrateTag & { tag?: SubstrateTag }) | null>(
            'GetTag',
            {
                tag: { atespace, name: tagName },
            },
            true,
        );
        if (!res) {
            return null;
        }
        return res.tag ?? res;
    }

    public async DeleteTag(atespace: string, tagName: string): Promise<void> {
        await this.rpc<Record<string, unknown>>(
            'DeleteTag',
            {
                tag: { atespace, name: tagName },
            },
            true,
        );
    }

    private async rpc<T>(method: string, body: Record<string, unknown>, allowNotFound = false): Promise<T> {
        const url = `${this.baseUrl}/substrate.ateapi.v1.Control/${method}`;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };
        if (this.bearerToken) {
            headers['Authorization'] = `Bearer ${this.bearerToken}`;
        }

        const response = await this.fetchImpl(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

        if (allowNotFound && response.status === 404) {
            return null as T;
        }

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(
                `Substrate Control.${method} failed (${response.status} ${response.statusText}): ${detail}`,
            );
        }

        const text = await response.text();
        if (!text) {
            return {} as T;
        }
        // Preserve >53-bit unquoted int64 version integers losslessly before JSON.parse.
        const safeText = text.replace(/"version"\s*:\s*(-?\d{16,})/g, '"version":"$1"');
        return JSON.parse(safeText) as T;
    }
}
