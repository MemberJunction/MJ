import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AgentRunSetupHelper } from '@memberjunction/ai-agents';
import { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AttachSubstrateCheckpointToRunData,
    ExtractSubstrateCheckpointFromRunData,
    HarnessAgentBase,
} from '../HarnessAgentBase.js';
import { DockerSandboxProvider } from '../sandbox/DockerSandboxProvider.js';
import { LocalDirectorySandboxProvider } from '../sandbox/LocalDirectorySandboxProvider.js';
import { CloudSandboxProvider } from '../sandbox/CloudSandboxProvider.js';
import { ISandboxProvider, SandboxHandle } from '../sandbox/ISandboxProvider.js';
import {
    SubstrateActorRegistry,
    SubstrateSandboxProvider,
} from '../sandbox/SubstrateSandboxProvider.js';
import {
    CreateSubstrateActorInput,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    SubstrateActor,
} from '../substrate/SubstrateControlClient.js';
import { HarnessAgentConfig } from '../types.js';

function createMockControlClient(initialActors: SubstrateActor[] = []) {
    const actors = new Map<string, SubstrateActor>();
    for (const a of initialActors) {
        actors.set(`${a.metadata.atespace}/${a.metadata.name}`, a);
    }
    const createdActors: CreateSubstrateActorInput[] = [];
    const createdTags: Array<{ atespace: string; actorName: string; tagName: string }> = [];
    const ops: string[] = [];

    const client: ISubstrateControlClient = {
        GetActor: vi.fn(async (atespace, name) => {
            ops.push(`GetActor:${name}`);
            return actors.get(`${atespace}/${name}`) ?? null;
        }),
        CreateActor: vi.fn(async (input) => {
            ops.push(`CreateActor:${input.name}`);
            createdActors.push(input);
            const actor: SubstrateActor = {
                metadata: { atespace: input.atespace, name: input.name },
                actorTemplateName: input.actorTemplateName,
                state: 'SUSPENDED',
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace, name) => {
            ops.push(`ResumeActor:${name}`);
            const actor: SubstrateActor = { metadata: { atespace, name }, state: 'RUNNING' };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        SuspendActor: vi.fn(async (atespace, name) => {
            ops.push(`SuspendActor:${name}`);
            const actor: SubstrateActor = { metadata: { atespace, name }, state: 'SUSPENDED' };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        RevertActor: vi.fn(async (atespace, name) => {
            ops.push(`RevertActor:${name}`);
            return { metadata: { atespace, name }, state: 'SUSPENDED' as const };
        }),
        DeleteActor: vi.fn(async (atespace, name) => {
            ops.push(`DeleteActor:${name}`);
            actors.delete(`${atespace}/${name}`);
        }),
        CreateActorEgressPolicy: vi.fn(async (atespace, actorName, rules) => {
            ops.push(`CreateActorEgressPolicy:${actorName}`);
            return { metadata: { atespace, name: 'default' }, rules };
        }),
        CreateTag: vi.fn(async (atespace, actorName, tagName) => {
            ops.push(`CreateTag:${tagName}`);
            createdTags.push({ atespace, actorName, tagName });
            return { metadata: { atespace, name: tagName }, sourceActorName: actorName };
        }),
    };
    return { client, createdActors, createdTags, ops, actors };
}

class TestableHarnessAgent extends HarnessAgentBase {
    private testConfig: HarnessAgentConfig;
    private testRun: { ID: string; Status: string; Data: string | null; Save: () => Promise<boolean> };

    constructor(
        config: HarnessAgentConfig,
        run: { ID: string; Status: string; Data: string | null; Save: () => Promise<boolean> },
    ) {
        super();
        this.testConfig = config;
        this.testRun = run;
    }

    public override get AgentRun(): MJAIAgentRunEntityExtended | null {
        return this.testRun as MJAIAgentRunEntityExtended;
    }

    protected override readHarnessConfig(): HarnessAgentConfig {
        return this.testConfig;
    }

    protected override _agentRunId(): string {
        return this.testRun.ID;
    }

    public AttachActiveSandbox(provider: ISandboxProvider, handle: SandboxHandle, turnIndex = 1): void {
        Object.assign(this, { sandboxProvider: provider, sandboxHandle: handle, turnIndex });
    }

    public InvokeCheckpointStepIfConfigured(): Promise<string | null> {
        return this.checkpointStepIfConfigured();
    }

    public InvokeFinalizeRun(outcome: 'success' | 'failure' | 'cancelled' | 'awaiting_feedback'): Promise<void> {
        return this.finalizeRun(outcome);
    }
}

describe('SubstrateSandboxProvider Pillar 5 — Checkpoints, Hibernation & Copy-on-Write Forking', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
    });

    it('P0-02: propagates AwaitingFeedback from AgentRunSetupHelper through HarnessAgentBase pause -> teardown -> cold wake checkpoint restore', async () => {
        const { client, createdActors, createdTags, actors } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', warmIdleTtlSeconds: 0 },
            controlClient: client,
            actorRegistry: registry,
        });

        const runRecord = {
            ID: 'run-hitl-e2e',
            Status: 'AwaitingFeedback',
            Data: null as string | null,
            Save: vi.fn(async () => true),
        };

        // 1. Real AgentRunSetupHelper derives 'awaiting_feedback' (never 'success')
        const setup = new AgentRunSetupHelper();
        const derivedOutcome = setup.DeriveRunOutcome({
            AgentRun: runRecord as MJAIAgentRunEntityExtended,
        } as Parameters<AgentRunSetupHelper['DeriveRunOutcome']>[0]);
        expect(derivedOutcome).toBe('awaiting_feedback');

        // 2. Provision ephemeral run workspace and run HarnessAgentBase.finalizeRun(derivedOutcome)
        const handle1 = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', UserId: 'user-1', RunId: runRecord.ID },
            { NetworkPolicy: 'mcp-only' },
        );
        expect(handle1.Ephemeral).toBe(true);

        const agent = new TestableHarnessAgent(
            { harnessName: 'codex', sandbox: { provider: 'substrate', substrate: { atespace: 'mj-p5' } } },
            runRecord,
        );
        agent.AttachActiveSandbox(provider, handle1, 1);

        await agent.InvokeFinalizeRun(derivedOutcome);

        // Must hibernate via SuspendActor + CreateTag — NEVER DeleteActor!
        expect(client.DeleteActor).not.toHaveBeenCalled();
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-p5', 'run-run-hitl-e2e', {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        expect(createdTags).toHaveLength(1);
        expect(createdTags[0].tagName).toBe('await-run-hitl-e2e-v1');
        expect(registry.Lookup('mj-p5', 'run-run-hitl-e2e')?.Status).toBe('Suspended');

        // Confirmed checkpoint reference persisted to AgentRun.Data and saved!
        expect(runRecord.Save).toHaveBeenCalled();
        const savedCheckpoint = ExtractSubstrateCheckpointFromRunData(runRecord.Data);
        expect(savedCheckpoint).toMatchObject({
            Atespace: 'mj-p5',
            ActorName: 'run-run-hitl-e2e',
            TagName: 'await-run-hitl-e2e-v1',
            Revision: 1,
        });

        // 3. Simulate cold wake after worker eviction: actor absent on cluster, restored from persisted checkpoint tag!
        actors.delete('mj-p5/run-run-hitl-e2e');
        const wakeHandle = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', UserId: 'user-1', RunId: runRecord.ID },
            { NetworkPolicy: 'mcp-only', SourceSnapshotTag: savedCheckpoint?.TagName },
        );
        expect(createdActors[createdActors.length - 1].sourceTagName).toBe('await-run-hitl-e2e-v1');
        expect(registry.Lookup('mj-p5', 'run-run-hitl-e2e')?.Status).toBe('Running');
        await provider.Finalize(wakeHandle, 'success');
    });

    it('P1-12: refuses to mark actor Suspended when SuspendActor or CreateTag returns 503, supports retry, and versions repeated pauses', async () => {
        const { client, createdTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle1 = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', RunId: 'run-pause-multi' },
            { NetworkPolicy: 'mcp-only' },
        );

        // Injected SuspendActor 503 -> must reject AND NOT transition registry to Suspended
        vi.mocked(client.SuspendActor).mockRejectedValueOnce(new Error('Control.SuspendActor failed (503)'));
        await expect(provider.Finalize(handle1, 'awaiting_feedback')).rejects.toThrow(/503/);
        expect(registry.Lookup('mj-p5', 'run-run-pause-multi')?.Status).toBe('Running');
        expect(registry.Lookup('mj-p5', 'run-run-pause-multi')?.LastCheckpointError).toContain('503');

        // Injected CreateTag 503 -> must reject AND NOT transition registry to Suspended
        vi.mocked(client.CreateTag).mockRejectedValueOnce(new Error('Control.CreateTag failed (503)'));
        await expect(provider.Finalize(handle1, 'awaiting_feedback')).rejects.toThrow(/503/);
        expect(registry.Lookup('mj-p5', 'run-run-pause-multi')?.Status).toBe('Running');

        // Retry succeeds with v1 and transitions registry to Suspended
        await provider.Finalize(handle1, 'awaiting_feedback');
        expect(registry.Lookup('mj-p5', 'run-run-pause-multi')?.Status).toBe('Suspended');
        expect(createdTags.map((t) => t.tagName)).toEqual(['await-run-pause-multi-v1']);

        // Second pause on the same run generates a distinct v2 tag (never collides with v1)
        const handle2 = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', RunId: 'run-pause-multi' },
            { NetworkPolicy: 'mcp-only' },
        );
        await provider.Finalize(handle2, 'awaiting_feedback');
        expect(createdTags.map((t) => t.tagName)).toEqual([
            'await-run-pause-multi-v1',
            'await-run-pause-multi-v2',
        ]);
    });

    it('P1-13: CheckpointStep synchronizes registry state and resumes by default; HarnessAgentBase wires checkpointOnStep', async () => {
        const { client, createdTags, ops } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-step' },
            { NetworkPolicy: 'mcp-only' },
        );

        // Default CheckpointStep suspends synchronously, tags, and resumes so next step runs with status Running
        const tag = await provider.CheckpointStep(handle, 'step-uuid-001');
        expect(tag).toBe('step-step-uuid-001');
        expect(createdTags).toEqual([
            { atespace: 'mj-p5', actorName: 'au-agent-1-user-1', tagName: 'step-step-uuid-001' },
        ]);
        expect(registry.Lookup('mj-p5', 'au-agent-1-user-1')?.Status).toBe('Running');
        expect(ops.slice(-3)).toEqual([
            'SuspendActor:au-agent-1-user-1',
            'CreateTag:step-step-uuid-001',
            'ResumeActor:au-agent-1-user-1',
        ]);

        // HarnessAgentBase checkpointOnStep invokes CheckpointStep and records tag on AgentRun.Data
        const runRecord = {
            ID: 'run-step',
            Status: 'Running',
            Data: null as string | null,
            Save: vi.fn(async () => true),
        };
        const agent = new TestableHarnessAgent(
            {
                harnessName: 'codex',
                sandbox: { provider: 'substrate', substrate: { atespace: 'mj-p5', checkpointOnStep: true } },
            },
            runRecord,
        );
        agent.AttachActiveSandbox(provider, handle, 2);

        const stepTag = await agent.InvokeCheckpointStepIfConfigured();
        expect(stepTag).toBe('step-turn-2');
        expect(ExtractSubstrateCheckpointFromRunData(runRecord.Data)?.TagName).toBe('step-turn-2');
        expect(registry.Lookup('mj-p5', 'au-agent-1-user-1')?.Status).toBe('Running');

        // Explicit ResumeAfterCheckpoint: false keeps actor Suspended and registry synced to Suspended
        await provider.CheckpointStep(handle, 'final-pause', { ResumeAfterCheckpoint: false });
        expect(registry.Lookup('mj-p5', 'au-agent-1-user-1')?.Status).toBe('Suspended');

        await provider.RevertToLastCheckpoint(handle);
        expect(client.RevertActor).toHaveBeenCalledWith('mj-p5', 'au-agent-1-user-1');
    });

    it('P1-14: requires a concrete source snapshot for copy-on-write fork and reclaims abandoned forks via DeleteActor', async () => {
        const { client, createdActors } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        // Astra §5 regression: Concurrency: 'fork' without SourceSnapshotTag must reject without calling CreateActor
        await expect(
            provider.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r' }, { Concurrency: 'fork' }),
        ).rejects.toThrow(/requires a concrete SourceSnapshotTag/);
        expect(client.CreateActor).not.toHaveBeenCalled();

        // Forking from an agent-user scope must produce independent ephemeral forks
        const branchA = await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' },
            'step-v1',
        );
        const branchB = await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-b' },
            'step-v1',
        );

        expect(branchA.Ephemeral).toBe(true);
        expect(branchB.Ephemeral).toBe(true);
        expect(createdActors).toHaveLength(2);
        expect(createdActors[0].name).toBe('fork-branch-a-agent-1');
        expect(createdActors[0].sourceTagName).toBe('step-v1');
        expect(createdActors[1].name).toBe('fork-branch-b-agent-1');
        expect(createdActors[1].sourceTagName).toBe('step-v1');

        // Cancelled fork MUST be reclaimed via DeleteActor (NOT RevertActor) and retired from registry
        await provider.Finalize(branchA, 'cancelled');
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-p5', 'fork-branch-a-agent-1');
        expect(client.RevertActor).not.toHaveBeenCalled();
        expect(registry.Lookup('mj-p5', 'fork-branch-a-agent-1')).toBeUndefined();
        // Sibling fork remains completely unaffected
        expect(registry.Lookup('mj-p5', 'fork-branch-b-agent-1')?.Status).toBe('Running');

        await provider.Finalize(branchB, 'success');
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-p5', 'fork-branch-b-agent-1');
    });

    it('ForkFromTag emits sourceTag ObjectRef end-to-end through HttpSubstrateControlClient', async () => {
        const rpcCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            rpcCalls.push({ method, body });
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const httpClient = new HttpSubstrateControlClient({
            baseUrl: 'http://127.0.0.1:8080',
            bearerToken: 'fork-token',
            fetchImpl: fetchMock,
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

    it('P2: exposes accurate Capabilities across sandbox providers and preserves checkpoint Data JSON round-trip', () => {
        const substrate = new SubstrateSandboxProvider();
        const docker = new DockerSandboxProvider();
        const local = new LocalDirectorySandboxProvider();
        const cloud = new CloudSandboxProvider();

        expect(substrate.Capabilities).toEqual({
            SupportsHibernation: true,
            SupportsCheckpoints: true,
            SupportsForking: true,
        });
        expect(docker.Capabilities).toEqual({
            SupportsHibernation: true,
            SupportsCheckpoints: false,
            SupportsForking: false,
        });
        expect(local.Capabilities).toEqual({
            SupportsHibernation: true,
            SupportsCheckpoints: false,
            SupportsForking: false,
        });
        expect(cloud.Capabilities).toEqual({
            SupportsHibernation: false,
            SupportsCheckpoints: false,
            SupportsForking: false,
        });

        const mergedJson = AttachSubstrateCheckpointToRunData(
            JSON.stringify({ existingKey: 'preserved' }),
            {
                Atespace: 'mj-p5',
                ActorName: 'run-1',
                TagName: 'await-run-1-v1',
                Revision: 1,
                CreatedAt: '2026-12-21T00:00:00.000Z',
            },
        );
        expect(JSON.parse(mergedJson)).toMatchObject({ existingKey: 'preserved' });
        expect(ExtractSubstrateCheckpointFromRunData(mergedJson)?.TagName).toBe('await-run-1-v1');
    });
});
