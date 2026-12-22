import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    DEFAULT_ALLOWED_EGRESS_SPIFFE_ID,
    MJSubstrateCredentialProvider,
    ParseActorSpiffeId,
    ParseMjSecretUri,
    SubstrateCredentialError,
} from '../substrate/MJSubstrateCredentialProvider.js';
import { SubstrateActorRegistry } from '../sandbox/SubstrateSandboxProvider.js';

describe('MJSubstrateCredentialProvider', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
        registry.Register({
            Atespace: 'mj-default',
            ActorName: 'run-123',
            RunId: '123',
            AgentId: 'agent-abc',
            UserId: 'user-xyz',
            Status: 'Running',
            ProvisionedAt: new Date().toISOString(),
        });
    });

    it('parses valid MJ secret URIs and actor SPIFFE IDs', () => {
        expect(ParseMjSecretUri('ate-secret://mj.local/agent-abc/cred-1/apiKey')).toEqual({
            ProviderName: 'mj.local',
            AgentId: 'agent-abc',
            CredentialId: 'cred-1',
            FieldKey: 'apiKey',
        });

        expect(ParseActorSpiffeId('spiffe://cluster.local/actor/mj-default/run-123')).toEqual({
            TrustDomain: 'cluster.local',
            Atespace: 'mj-default',
            ActorName: 'run-123',
        });

        expect(ParseActorSpiffeId('spiffe://cluster.local/atespace/mj-default/actor/run-123')).toEqual({
            TrustDomain: 'cluster.local',
            Atespace: 'mj-default',
            ActorName: 'run-123',
        });
    });

    it('returns secret bytes for an authorized active actor and valid mTLS peer', async () => {
        const resolveSecret = vi.fn(async () => 'sk-ant-real-secret');
        const provider = new MJSubstrateCredentialProvider({
            resolveSecret,
            actorRegistry: registry,
        });

        const res = await provider.FetchSecret(
            {
                uri: 'ate-secret://mj.local/agent-abc/cred-1/apiKey',
                actor_spiffe_id: 'spiffe://cluster.local/actor/mj-default/run-123',
            },
            DEFAULT_ALLOWED_EGRESS_SPIFFE_ID,
        );

        expect(new TextDecoder().decode(res.opaque_bytes)).toBe('sk-ant-real-secret');
        expect(resolveSecret).toHaveBeenCalledWith({
            AgentId: 'agent-abc',
            CredentialId: 'cred-1',
            FieldKey: 'apiKey',
            RunId: '123',
            UserId: 'user-xyz',
        });
    });

    it('SEC-04: rejects requests from unauthorized or missing mTLS peer SPIFFE ID', async () => {
        const resolveSecret = vi.fn(async () => 'sk-ant-real-secret');
        const provider = new MJSubstrateCredentialProvider({
            resolveSecret,
            actorRegistry: registry,
        });

        await expect(
            provider.FetchSecret(
                {
                    uri: 'ate-secret://mj.local/agent-abc/cred-1/apiKey',
                    actor_spiffe_id: 'spiffe://cluster.local/actor/mj-default/run-123',
                },
                'spiffe://cluster.local/ns/default/sa/attacker',
            ),
        ).rejects.toMatchObject({ Code: 'PERMISSION_DENIED' });

        expect(resolveSecret).not.toHaveBeenCalled();
    });

    it('rejects requests when the owning MJ Agent Run is Cancelled or Completed', async () => {
        registry.UpdateStatus('mj-default', 'run-123', 'Cancelled');
        const resolveSecret = vi.fn(async () => 'sk-ant-real-secret');
        const provider = new MJSubstrateCredentialProvider({
            resolveSecret,
            actorRegistry: registry,
        });

        await expect(
            provider.FetchSecret(
                {
                    uri: 'ate-secret://mj.local/agent-abc/cred-1/apiKey',
                    actor_spiffe_id: 'spiffe://cluster.local/actor/mj-default/run-123',
                },
                DEFAULT_ALLOWED_EGRESS_SPIFFE_ID,
            ),
        ).rejects.toBeInstanceOf(SubstrateCredentialError);

        expect(resolveSecret).not.toHaveBeenCalled();
    });

    it('rejects cross-agent credential access when URI agentId does not match actor binding', async () => {
        const resolveSecret = vi.fn(async () => 'sk-ant-real-secret');
        const provider = new MJSubstrateCredentialProvider({
            resolveSecret,
            actorRegistry: registry,
        });

        await expect(
            provider.FetchSecret(
                {
                    uri: 'ate-secret://mj.local/other-agent/cred-1/apiKey',
                    actor_spiffe_id: 'spiffe://cluster.local/actor/mj-default/run-123',
                },
                DEFAULT_ALLOWED_EGRESS_SPIFFE_ID,
            ),
        ).rejects.toMatchObject({ Code: 'PERMISSION_DENIED' });

        expect(resolveSecret).not.toHaveBeenCalled();
    });

    it('fails closed when CredentialEngine returns null (expired/inactive/ungranted)', async () => {
        const provider = new MJSubstrateCredentialProvider({
            resolveSecret: async () => null,
            actorRegistry: registry,
        });

        await expect(
            provider.FetchSecret(
                {
                    uri: 'ate-secret://mj.local/agent-abc/cred-expired/apiKey',
                    actor_spiffe_id: 'spiffe://cluster.local/actor/mj-default/run-123',
                },
                DEFAULT_ALLOWED_EGRESS_SPIFFE_ID,
            ),
        ).rejects.toMatchObject({ Code: 'PERMISSION_DENIED' });
    });
});
