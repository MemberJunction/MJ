import { LogStatus } from '@memberjunction/core';
import { SubstrateActorRegistry } from '../sandbox/SubstrateSandboxProvider.js';

/** Default SPIFFE URI SAN expected on mTLS requests from `atenet-egress`. */
export const DEFAULT_ALLOWED_EGRESS_SPIFFE_ID = 'spiffe://cluster.local/ns/ate-system/sa/atenet-egress';

/** Request payload matching `substrate.credprovider.v1.FetchSecretRequest`. */
export interface FetchSecretRequest {
    uri: string;
    actor_spiffe_id: string;
}

/** Response payload matching `substrate.credprovider.v1.FetchSecretResponse`. */
export interface FetchSecretResponse {
    opaque_bytes: Uint8Array;
}

/** Parsed fields from `ate-secret://mj.local/<agentId>/<credentialId>/<fieldKey>`. */
export interface ParsedMjSecretUri {
    ProviderName: string;
    AgentId: string;
    CredentialId: string;
    FieldKey: string;
}

/** Parsed fields from a Substrate actor SPIFFE ID. */
export interface ParsedActorSpiffeId {
    TrustDomain: string;
    Atespace: string;
    ActorName: string;
}

/** Structured error thrown by {@link MJSubstrateCredentialProvider} mirroring gRPC status codes. */
export class SubstrateCredentialError extends Error {
    public constructor(
        public readonly Code: 'INVALID_ARGUMENT' | 'PERMISSION_DENIED' | 'NOT_FOUND',
        message: string,
    ) {
        super(message);
        this.name = 'SubstrateCredentialError';
    }
}

/** Callback that validates authorization and resolves a decrypted secret from MJ's `CredentialEngine`. */
export type MjSecretResolver = (params: {
    AgentId: string;
    CredentialId: string;
    FieldKey: string;
    RunId: string;
    UserId?: string;
}) => Promise<string | null>;

/** Options for {@link MJSubstrateCredentialProvider}. */
export interface MJSubstrateCredentialProviderOptions {
    /** Resolver backed by `CredentialEngine` + `MJ: AI Agent Credentials` + `AgentUserPolicyEngine`. */
    resolveSecret: MjSecretResolver;
    /** Actor-to-run registry used for active run attestation. Defaults to `SubstrateActorRegistry.Instance`. */
    actorRegistry?: SubstrateActorRegistry;
    /** Allowed caller SPIFFE URI SANs pinned on the mTLS client certificate. */
    allowedCallerSpiffeIds?: readonly string[];
    /** Expected provider host segment in `ate-secret://<provider>/...`. Defaults to `'mj.local'`. */
    expectedProviderName?: string;
}

/**
 * Parses `ate-secret://mj.local/<agentId>/<credentialId>/<fieldKey>`.
 */
export function ParseMjSecretUri(uri: string, expectedProviderName = 'mj.local'): ParsedMjSecretUri {
    const match = /^ate-secret:\/\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri.trim());
    if (!match) {
        throw new SubstrateCredentialError(
            'INVALID_ARGUMENT',
            `Malformed credential URI '${uri}'. Expected ate-secret://${expectedProviderName}/<agentId>/<credentialId>/<fieldKey>.`,
        );
    }
    const [, providerName, agentId, credentialId, fieldKey] = match;
    if (providerName !== expectedProviderName) {
        throw new SubstrateCredentialError(
            'INVALID_ARGUMENT',
            `Unexpected credential provider '${providerName}'; expected '${expectedProviderName}'.`,
        );
    }
    return {
        ProviderName: providerName,
        AgentId: agentId,
        CredentialId: credentialId,
        FieldKey: fieldKey,
    };
}

/**
 * Parses Substrate actor SPIFFE IDs in either `spiffe://<domain>/actor/<atespace>/<actorName>`
 * (from `ateapi.proto`) or `spiffe://<domain>/atespace/<atespace>/actor/<actorName>` format.
 */
export function ParseActorSpiffeId(spiffeId: string): ParsedActorSpiffeId {
    const trimmed = spiffeId.trim();
    const shortMatch = /^spiffe:\/\/([^/]+)\/actor\/([^/]+)\/([^/]+)$/.exec(trimmed);
    if (shortMatch) {
        return {
            TrustDomain: shortMatch[1],
            Atespace: shortMatch[2],
            ActorName: shortMatch[3],
        };
    }
    const longMatch = /^spiffe:\/\/([^/]+)\/atespace\/([^/]+)\/actor\/([^/]+)$/.exec(trimmed);
    if (longMatch) {
        return {
            TrustDomain: longMatch[1],
            Atespace: longMatch[2],
            ActorName: longMatch[3],
        };
    }
    throw new SubstrateCredentialError(
        'INVALID_ARGUMENT',
        `Malformed actor SPIFFE ID '${spiffeId}'.`,
    );
}

/**
 * MemberJunction implementation of `substrate.credprovider.v1.CredentialProvider/FetchSecret`.
 *
 * Enforces four defense-in-depth checks before returning any secret bytes to `atenet-egress`:
 * 1. **mTLS Caller Pinning**: Peer certificate URI SAN must match `atenet-egress`.
 * 2. **Actor-to-Run Attestation**: `actor_spiffe_id` must map to an active (`Running`) MJ Agent Run.
 * 3. **Agent Binding**: Requested URI's `<agentId>` must match the attested Actor's `AgentId`.
 * 4. **Governance & Audit**: Delegates to `resolveSecret` (`CredentialEngine` + `AgentUserPolicyEngine`),
 *    failing closed on expired, inactive, or ungranted credentials.
 */
export class MJSubstrateCredentialProvider {
    private readonly resolveSecret: MjSecretResolver;
    private readonly actorRegistry: SubstrateActorRegistry;
    private readonly allowedCallerSpiffeIds: ReadonlySet<string>;
    private readonly expectedProviderName: string;

    public constructor(options: MJSubstrateCredentialProviderOptions) {
        this.resolveSecret = options.resolveSecret;
        this.actorRegistry = options.actorRegistry ?? SubstrateActorRegistry.Instance;
        this.allowedCallerSpiffeIds = new Set(
            options.allowedCallerSpiffeIds ?? [DEFAULT_ALLOWED_EGRESS_SPIFFE_ID],
        );
        this.expectedProviderName = options.expectedProviderName ?? 'mj.local';
    }

    /**
     * Handles `substrate.credprovider.v1.CredentialProvider/FetchSecret`.
     *
     * @param request - The `FetchSecretRequest` from `atenet-egress`.
     * @param peerSpiffeId - The verified mTLS peer certificate URI SAN from the TLS transport.
     */
    public async FetchSecret(
        request: FetchSecretRequest,
        peerSpiffeId: string | undefined,
    ): Promise<FetchSecretResponse> {
        // 1. mTLS caller pinning (SEC-04)
        if (!peerSpiffeId || !this.allowedCallerSpiffeIds.has(peerSpiffeId)) {
            throw new SubstrateCredentialError(
                'PERMISSION_DENIED',
                `Unauthorized credential provider caller '${peerSpiffeId ?? 'anonymous'}'.`,
            );
        }

        // 2. Parse URI and actor SPIFFE ID
        const parsedUri = ParseMjSecretUri(request.uri, this.expectedProviderName);
        const parsedActor = ParseActorSpiffeId(request.actor_spiffe_id);

        // 3. Attest that actor belongs to an active MJ Agent Run
        const binding = this.actorRegistry.Lookup(parsedActor.Atespace, parsedActor.ActorName);
        if (!binding) {
            throw new SubstrateCredentialError(
                'PERMISSION_DENIED',
                `No active MJ Agent Run bound to actor ${parsedActor.Atespace}/${parsedActor.ActorName}.`,
            );
        }
        if (binding.Status !== 'Running') {
            throw new SubstrateCredentialError(
                'PERMISSION_DENIED',
                `Actor ${parsedActor.Atespace}/${parsedActor.ActorName} run ${binding.RunId} is '${binding.Status}', not 'Running'.`,
            );
        }
        if (binding.AgentId !== parsedUri.AgentId) {
            throw new SubstrateCredentialError(
                'PERMISSION_DENIED',
                `Actor ${parsedActor.Atespace}/${parsedActor.ActorName} belongs to agent '${binding.AgentId}', not '${parsedUri.AgentId}'.`,
            );
        }

        // 4. Resolve secret through CredentialEngine + policy checks (fail-closed)
        const secret = await this.resolveSecret({
            AgentId: parsedUri.AgentId,
            CredentialId: parsedUri.CredentialId,
            FieldKey: parsedUri.FieldKey,
            RunId: binding.RunId,
            UserId: binding.UserId,
        });

        if (!secret) {
            throw new SubstrateCredentialError(
                'PERMISSION_DENIED',
                `Credential '${parsedUri.CredentialId}' (${parsedUri.FieldKey}) denied or unavailable for agent '${parsedUri.AgentId}'.`,
            );
        }

        LogStatus(
            `MJSubstrateCredentialProvider: granted ${parsedUri.CredentialId}/${parsedUri.FieldKey} ` +
                `to ${parsedActor.Atespace}/${parsedActor.ActorName} (run=${binding.RunId})`,
        );

        return {
            opaque_bytes: new TextEncoder().encode(secret),
        };
    }
}
