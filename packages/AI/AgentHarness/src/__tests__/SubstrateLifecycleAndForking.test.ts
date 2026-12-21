import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    SubstrateActorRegistry,
    SubstrateSandboxProvider,
} from '../sandbox/SubstrateSandboxProvider.js';
import {
    CreateSubstrateActorInput,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
} from '../substrate/SubstrateControlClient.js';

function createMockControlClient() {
    const createdActors: CreateSubstrateActorInput[] = [];
    const createdTags: Array<{ atespace: string; actorName: string; tagName: string }> = [];
    const client: ISubstrateControlClient = {
        GetActor: vi.fn(async () => null),
        CreateActor: vi.fn(async (input) => {
            createdActors.push(input);
            return {
                metadata: { atespace: input.atespace, name: input.name },
                actorTemplateName: input.actorTemplateName,
                state: 'SUSPENDED' as const,
            };
        }),
        ResumeActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name },
            state: 'RUNNING' as const,
        })),
        SuspendActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name },
            state: 'SUSPENDED' as const,
        })),
        RevertActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name },
            state: 'SUSPENDED' as const,
        })),
        DeleteActor: vi.fn(async () => undefined),
        CreateActorEgressPolicy: vi.fn(async (atespace, _actorName, rules) => ({
            metadata: { atespace, name: 'default' },
            rules,
        })),
        CreateTag: vi.fn(async (atespace, actorName, tagName) => {
            createdTags.push({ atespace, actorName, tagName });
            return { metadata: { atespace, name: tagName }, sourceActorName: actorName };
        }),
    };
    return { client, createdActors, createdTags };
}

describe('SubstrateSandboxProvider Pillar 5 — Checkpoints, Hibernation & Copy-on-Write Forking', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = new SubstrateActorRegistry();
    });

    it('CheckpointStep suspends and pins a step-* tag; RevertToLastCheckpoint invokes RevertActor', async () => {
        const { client, createdTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-1' },
            { NetworkPolicy: 'mcp-only' },
        );

        const tag = await provider.CheckpointStep(handle, 'step-uuid-001');
        expect(tag).toBe('step-step-uuid-001');
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-p5', 'au-agent-1-user-1', {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        expect(createdTags).toEqual([
            { atespace: 'mj-p5', actorName: 'au-agent-1-user-1', tagName: 'step-step-uuid-001' },
        ]);

        await provider.RevertToLastCheckpoint(handle);
        expect(client.RevertActor).toHaveBeenCalledWith('mj-p5', 'au-agent-1-user-1');
    });

    it('AwaitingFeedback hibernates even ephemeral run actors via SuspendActor + CreateTag instead of deleting', async () => {
        const { client, createdTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-hitl-42' },
            { NetworkPolicy: 'mcp-only' },
        );
        expect(handle.Ephemeral).toBe(true);

        await provider.Finalize(handle, 'awaiting_feedback');

        expect(client.DeleteActor).not.toHaveBeenCalled();
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-p5', 'run-run-hitl-42', {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        expect(createdTags).toEqual([
            { atespace: 'mj-p5', actorName: 'run-run-hitl-42', tagName: 'await-run-hitl-42' },
        ]);
        expect(registry.Lookup('mj-p5', 'run-run-hitl-42')?.Status).toBe('Suspended');
    });

    it('ForkFromTag creates isolated copy-on-write child actors seeded from the same snapshot Tag', async () => {
        const { client, createdActors } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: client,
            actorRegistry: registry,
        });

        const branchA = await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' },
            'step-v1',
        );
        const branchB = await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-b' },
            'step-v1',
        );

        expect(createdActors).toHaveLength(2);
        expect(createdActors[0].name).toBe('fork-branch-a-agent-1');
        expect(createdActors[0].sourceTagName).toBe('step-v1');
        expect(createdActors[1].name).toBe('fork-branch-b-agent-1');
        expect(createdActors[1].sourceTagName).toBe('step-v1');

        // Independent lifecycle: finalizing branchA does not affect branchB
        await provider.Finalize(branchA, 'cancelled');
        expect(registry.Lookup('mj-p5', 'fork-branch-a-agent-1')?.Status).toBe('Cancelled');
        expect(registry.Lookup('mj-p5', 'fork-branch-b-agent-1')?.Status).toBe('Running');
        expect(branchB.Provider).toBe('substrate');
    });

    it('ForkFromTag emits sourceTag ObjectRef end-to-end through HttpSubstrateControlClient', async () => {
        const rpcCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            rpcCalls.push({ method, body });
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const httpClient = new HttpSubstrateControlClient({
            baseUrl: 'http://127.0.0.1:8080',
            bearerToken: 'fork-token',
            fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: httpClient,
            actorRegistry: registry,
        });

        await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-http' },
            'step-v2',
        );

        const createCall = rpcCalls.find((c) => c.method === 'CreateActor');
        expect(createCall?.body).toEqual({
            actor: {
                metadata: { atespace: 'mj-p5', name: 'fork-branch-http-agent-1' },
                actorTemplate: { atespace: 'mj-p5', name: 'mj-harness-sandbox' },
                sourceTag: { atespace: 'mj-p5', name: 'step-v2' },
            },
        });
    });
});
