import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { RunView, RunViewParams, RunViewResult, UserInfo, IMetadataProvider } from '@memberjunction/core';
import {
    AgentRunSetupHelper,
    AgentRunContext,
} from '@memberjunction/ai-agents';
import { ExecuteAgentParams, MJAIAgentEntityExtended, MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AttachSubstrateCheckpointToRunData,
    AttachSubstrateStepCheckpointToRunData,
    ExtractSubstrateCheckpointFromRunData,
    RemoveSubstrateCheckpointFromRunData,
    HarnessAgentBase,
    HarnessAgentConfig,
    SUBSTRATE_CHECKPOINT_ERROR_RUN_DATA_KEY,
    SUBSTRATE_STEP_CHECKPOINT_RUN_DATA_KEY,
} from '../HarnessAgentBase.js';
import { DockerSandboxProvider } from '../sandbox/DockerSandboxProvider.js';
import { LocalDirectorySandboxProvider } from '../sandbox/LocalDirectorySandboxProvider.js';
import { CloudSandboxProvider } from '../sandbox/CloudSandboxProvider.js';
import { ISandboxProvider, SandboxHandle } from '../sandbox/ISandboxProvider.js';
import {
    BuildForkedSubstrateActorName,
    BuildSubstrateActorName,
    SubstrateActorRegistry,
    SubstrateSandboxProvider,
} from '../sandbox/SubstrateSandboxProvider.js';
import {
    CreateSubstrateActorInput,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    SubstrateActor,
    SubstrateActorTemplate,
    SubstrateDeleteActorOptions,
    SubstrateTag,
} from '../substrate/SubstrateControlClient.js';

function createMockControlClient(
    initialActors: SubstrateActor[] = [],
    initialTemplates?: SubstrateActorTemplate[],
) {
    let uidCounter = 0;
    const actors = new Map<string, SubstrateActor>();
    for (const a of initialActors) {
        const uid = a.metadata.uid ?? `uid-init-${++uidCounter}`;
        const version = a.metadata.version ?? 1;
        actors.set(`${a.metadata.atespace}/${a.metadata.name}`, {
            ...a,
            metadata: { ...a.metadata, uid, version },
        });
    }
    const templates = new Map<string, SubstrateActorTemplate>();
    if (initialTemplates) {
        for (const t of initialTemplates) {
            templates.set(`${t.metadata.atespace}/${t.metadata.name}`, t);
        }
    }
    const tags = new Map<string, SubstrateTag>();
    const createdActors: CreateSubstrateActorInput[] = [];
    const createdTags: Array<{ atespace: string; actorName: string; tagName: string }> = [];
    const deletedTags: Array<{ atespace: string; tagName: string }> = [];
    const ops: string[] = [];

    const client: ISubstrateControlClient = {
        GetActor: vi.fn(async (atespace, name) => {
            ops.push(`GetActor:${name}`);
            return actors.get(`${atespace}/${name}`) ?? null;
        }),
        GetActorTemplate: vi.fn(async (atespace, name) => {
            const explicit = templates.get(`${atespace}/${name}`);
            if (explicit || initialTemplates !== undefined) {
                return explicit ?? null;
            }
            return {
                metadata: { atespace, name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            };
        }),
        CreateActor: vi.fn(async (input) => {
            ops.push(`CreateActor:${input.name}`);
            createdActors.push(input);
            const actor: SubstrateActor = {
                metadata: {
                    atespace: input.atespace,
                    name: input.name,
                    uid: `uid-${++uidCounter}`,
                    version: 1,
                },
                actorTemplateName: input.actorTemplateName,
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'ACTOR_STATE_SUSPENDED',
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace, name, options?: { uid?: string; version?: number | string }) => {
            ops.push(`ResumeActor:${name}`);
            const existing = actors.get(`${atespace}/${name}`);
            if (existing && options) {
                if (options.uid !== undefined && existing.metadata.uid !== options.uid) {
                    throw new Error('409 ABORTED: uid mismatch');
                }
                if (options.version !== undefined && String(existing.metadata.version) !== String(options.version)) {
                    throw new Error('409 ABORTED: version mismatch');
                }
            }
            const actor: SubstrateActor = {
                ...existing,
                metadata: {
                    atespace,
                    name,
                    uid: existing?.metadata.uid ?? `uid-${++uidCounter}`,
                    version: Number(existing?.metadata.version ?? 0) + 1,
                },
                status: { state: 'ACTOR_STATE_RUNNING' },
                state: 'ACTOR_STATE_RUNNING',
            };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        SuspendActor: vi.fn(async (atespace, name) => {
            ops.push(`SuspendActor:${name}`);
            const existing = actors.get(`${atespace}/${name}`);
            const actor: SubstrateActor = {
                ...existing,
                metadata: {
                    atespace,
                    name,
                    uid: existing?.metadata.uid ?? `uid-${++uidCounter}`,
                    version: Number(existing?.metadata.version ?? 0) + 1,
                },
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'ACTOR_STATE_SUSPENDED',
            };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        RevertActor: vi.fn(async (atespace, name) => {
            ops.push(`RevertActor:${name}`);
            const existing = actors.get(`${atespace}/${name}`);
            const actor: SubstrateActor = {
                ...existing,
                metadata: {
                    atespace,
                    name,
                    uid: existing?.metadata.uid ?? `uid-${++uidCounter}`,
                    version: Number(existing?.metadata.version ?? 0) + 1,
                },
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'ACTOR_STATE_SUSPENDED',
            };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        DeleteActor: vi.fn(async (atespace, name, options?: SubstrateDeleteActorOptions) => {
            ops.push(`DeleteActor:${name}`);
            const existing = actors.get(`${atespace}/${name}`);
            if (existing && options) {
                if (options.uid !== undefined && existing.metadata.uid !== options.uid) {
                    throw new Error('412 FAILED_PRECONDITION: uid mismatch');
                }
                if (options.version !== undefined && String(existing.metadata.version) !== String(options.version)) {
                    throw new Error('412 FAILED_PRECONDITION: version mismatch');
                }
            }
            actors.delete(`${atespace}/${name}`);
        }),
        CreateActorEgressPolicy: vi.fn(async (atespace, actorName, rules) => {
            ops.push(`CreateActorEgressPolicy:${actorName}`);
            return { metadata: { atespace, name: 'default' }, rules };
        }),
        CreateTag: vi.fn(async (atespace, actorName, tagName) => {
            ops.push(`CreateTag:${tagName}`);
            createdTags.push({ atespace, actorName, tagName });
            const tag: SubstrateTag = {
                metadata: { atespace, name: tagName },
                status: { snapshot: { durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_COMPLETED' } } },
                scope: 'TAG_SCOPE_ATESPACE',
                sourceActor: { atespace, name: actorName },
                sourceActorName: actorName,
            };
            tags.set(`${atespace}/${tagName}`, tag);
            return tag;
        }),
        GetTag: vi.fn(async (atespace, tagName) => {
            return tags.get(`${atespace}/${tagName}`) ?? null;
        }),
        DeleteTag: vi.fn(async (atespace, tagName) => {
            ops.push(`DeleteTag:${tagName}`);
            deletedTags.push({ atespace, tagName });
            tags.delete(`${atespace}/${tagName}`);
        }),
    };
    return { client, createdActors, createdTags, deletedTags, ops, actors, tags };
}

function makeMockAgentRun(
    id: string,
    status: MJAIAgentRunEntityExtended['Status'],
    data: string | null = null,
    saveImpl?: () => Promise<boolean>,
): MJAIAgentRunEntityExtended {
    const partial: Partial<MJAIAgentRunEntityExtended> = {
        ID: id,
        Status: status,
        Data: data,
        Success: null,
        ErrorMessage: null,
        Save: saveImpl ?? (async () => true),
    };
    return partial as MJAIAgentRunEntityExtended;
}

function makeMockAgent(id: string, name: string): MJAIAgentEntityExtended {
    const partial: Partial<MJAIAgentEntityExtended> = {
        ID: id,
        Name: name,
    };
    return partial as MJAIAgentEntityExtended;
}

class TestableHarnessAgent extends HarnessAgentBase {
    private testConfig: HarnessAgentConfig;
    private testRun: MJAIAgentRunEntityExtended;

    constructor(config: HarnessAgentConfig, run: MJAIAgentRunEntityExtended) {
        super();
        this.testConfig = config;
        this.testRun = run;
    }

    public override get AgentRun(): MJAIAgentRunEntityExtended | null {
        return this.testRun;
    }

    protected override readHarnessConfig(): HarnessAgentConfig {
        return this.testConfig;
    }

    protected override _agentRunId(): string {
        return this.testRun.ID;
    }

    public PrimeSandbox(provider: ISandboxProvider, handle: SandboxHandle, turnIndex = 1): void {
        this.sandboxProvider = provider;
        this.sandboxHandle = handle;
        this.turnIndex = turnIndex;
    }

    public async RunStepCheckpoint(): Promise<string | null> {
        return this.checkpointStepIfConfigured();
    }

    public GetRealRunContext(): AgentRunContext {
        return this.getRunContext();
    }
}

describe('#7318 Agent Substrate Hibernation, Checkpointing & Forking', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        registry.Clear();
    });

    it('P0-02: carries __substrateCheckpoint from paused r1 through AgentRunInitializationHelper into continuation r2 and restores exact r1 workspace', async () => {
        const { client, ops, createdTags, deletedTags } = createMockControlClient();
        const r1Id = '11111111-1111-4111-8111-111111111111';
        const r2Id = '22222222-2222-4222-8222-222222222222';
        const agentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

        const provider1 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: client,
            actorRegistry: registry,
        });

        // 1. Run r1 executes in run-scoped ephemeral workspace and transitions to AwaitingFeedback
        const r1Entity = makeMockAgentRun(r1Id, 'AwaitingFeedback', null);
        const harnessR1 = new TestableHarnessAgent(
            { sandbox: { provider: 'substrate', workspaceScope: 'run', substrate: { atespace: 'mj-p5' } } },
            r1Entity,
        );
        const setupHelper = new AgentRunSetupHelper();
        const r1Ctx = harnessR1.GetRealRunContext();
        r1Ctx.AgentRun = r1Entity;
        expect(setupHelper.DeriveRunOutcome(r1Ctx)).toBe('awaiting_feedback');
        const r1Handle = await provider1.Provision(
            { Scope: 'run', AgentId: agentId, RunId: r1Id },
            { NetworkPolicy: 'mcp-only' },
        );
        harnessR1.PrimeSandbox(provider1, r1Handle);

        // Teardown with awaiting_feedback suspends r1, creates confirmed tag, persists checkpoint on r1.Data
        await harnessR1.EndHarnessSession('awaiting_feedback');

        const savedCheckpoint = ExtractSubstrateCheckpointFromRunData(r1Entity.Data);
        expect(savedCheckpoint).toBeDefined();
        expect(savedCheckpoint?.Atespace).toBe('mj-p5');
        const r1ActorName = BuildSubstrateActorName({ Scope: 'run', AgentId: agentId, RunId: r1Id });
        expect(savedCheckpoint?.ActorName).toBe(r1ActorName);
        expect(createdTags).toHaveLength(1);
        expect(savedCheckpoint?.TagName).toBe(createdTags[0].tagName);
        expect(registry.GetActiveLease('mj-p5', r1ActorName)).toBeUndefined();
        expect(registry.Lookup('mj-p5', r1ActorName)?.Status).toBe('Suspended');
        expect(client.DeleteActor).not.toHaveBeenCalled();

        // 2. Actual feedback continuation: AgentRunInitializationHelper initializes r2 with lastRunId = r1Id
        const r2Entity = makeMockAgentRun(r2Id, 'Running', null);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (rvParams: RunViewParams): Promise<RunViewResult> => {
            if (rvParams.EntityName === 'MJ: AI Agent Runs') {
                return {
                    Success: true,
                    Results: [
                        {
                            LastRunID: null,
                            Status: 'AwaitingFeedback',
                            Data: r1Entity.Data,
                        },
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const harnessR2 = new TestableHarnessAgent(
            { sandbox: { provider: 'substrate', workspaceScope: 'run', substrate: { atespace: 'mj-p5' } } },
            r2Entity,
        );
        const initCtx = harnessR2.GetRealRunContext();
        const mockProvider: Pick<IMetadataProvider, 'GetEntityObject'> = {
            GetEntityObject: vi.fn(async () => r2Entity) as IMetadataProvider['GetEntityObject'],
        };
        const fakeAgent = makeMockAgent(agentId, 'Test Harness Agent');
        const initParams: ExecuteAgentParams = {
            agent: fakeAgent,
            conversationMessages: [],
            contextUser: new UserInfo(undefined, { ID: 'user-1', Email: 'u@example.com' }),
            provider: mockProvider as IMetadataProvider,
            lastRunId: r1Id,
            data: { callerNote: 'keep-me', __substrateCheckpoint: { Atespace: 'evil', ActorName: 'evil', TagName: 'evil', Revision: 99, CreatedAt: '2000-01-01' } },
        };

        try {
            await setupHelper.InitializeAgentRun(initCtx, initParams);
        } catch {
            // Initial TreePersistence DB save is outside unit scope; AgentRun.Data is already populated.
        }

        // Verify r2 inherited r1's exact __substrateCheckpoint AND preserved caller data!
        const inherited = ExtractSubstrateCheckpointFromRunData(r2Entity.Data);
        expect(inherited).toEqual(savedCheckpoint);
        expect(JSON.parse(r2Entity.Data ?? '{}')).toMatchObject({ callerNote: 'keep-me' });

        // 3. Fresh provider instance wakes r2 using inherited ResumeCheckpoint -> restores r1's EXACT actor (NOT run-r2!)
        ops.length = 0;
        const provider2 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: client,
            actorRegistry: registry,
        });
        const r2Handle = await provider2.Provision(
            { Scope: 'run', AgentId: agentId, RunId: r2Id },
            {
                NetworkPolicy: 'mcp-only',
                ResumeCheckpoint: inherited ?? undefined,
                SourceSnapshotTag: inherited?.TagName,
            },
        );

        expect(ops).toContain(`GetActor:${r1ActorName}`);
        expect(ops).toContain(`ResumeActor:${r1ActorName}`);
        expect(ops).not.toContain(`CreateActor:${BuildSubstrateActorName({ Scope: 'run', AgentId: agentId, RunId: r2Id })}`);
        expect(JSON.parse(r2Handle.CleanupToken ?? '{}')).toMatchObject({
            atespace: 'mj-p5',
            actorName: r1ActorName,
        });

        // 4. Completing r2 deletes the consumed paused r1 actor AND reclaims its consumed hibernation tag
        await provider2.Finalize(r2Handle, 'success');
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-p5', r1ActorName, expect.objectContaining({ uid: expect.any(String), version: expect.any(Number) }));
        expect(deletedTags).toEqual([{ atespace: 'mj-p5', tagName: savedCheckpoint!.TagName }]);
        expect(registry.Lookup('mj-p5', r1ActorName)).toBeUndefined();
    });

    it('P0-02: detects intervening divergence on a paused workspace and supports reclaiming abandoned checkpoints', async () => {
        const { client, deletedTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: client,
            actorRegistry: registry,
        });

        // Pause r1 -> creates checkpoint tag v1
        const h1 = await provider.Provision({ Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r1' }, {});
        const ck1 = await provider.CreateHibernationCheckpoint(h1);
        await provider.Finalize(h1, 'awaiting_feedback');

        // Intervening run modifies the durable workspace and creates a newer tag v2
        const hIntervening = await provider.Provision({ Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r-other' }, {});
        await provider.CheckpointStep(hIntervening, 'turn-1');
        await provider.Finalize(hIntervening, 'success');

        // Attempting to resume stale ck1 detects the intervening mutation explicitly
        await expect(
            provider.Provision(
                { Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r2' },
                { ResumeCheckpoint: ck1 },
            ),
        ).rejects.toThrow(/checkpoint divergence/i);

        // Abandoned ephemeral checkpoint can be cleanly reclaimed (actor + tag)
        const abandonedHandle = await provider.Provision({ Scope: 'run', AgentId: 'a1', RunId: 'r-abandoned' }, {});
        const abandonedCk = await provider.CreateHibernationCheckpoint(abandonedHandle);
        await provider.Finalize(abandonedHandle, 'awaiting_feedback');

        await provider.ReclaimAbandonedCheckpoint(abandonedCk);
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-p5', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a1', RunId: 'r-abandoned' }), expect.objectContaining({ uid: expect.any(String), version: expect.any(Number) }));
        expect(deletedTags).toContainEqual({ atespace: 'mj-p5', tagName: abandonedCk.TagName });
    });

    it('P1-12 (Astra §9): keeps revisions unique across provider recreation', async () => {
        const { client, createdTags } = createMockControlClient();

        const key = {
            Scope: 'run' as const,
            AgentId: 'agent-1',
            RunId: 'run-1',
        };

        for (let i = 0; i < 2; i++) {
            const provider = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: registry,
            });

            const handle = await provider.Provision(key, {});
            await provider.Finalize(handle, 'awaiting_feedback');
        }

        expect(new Set(createdTags.map((t) => t.tagName)).size).toBe(2);
    });

    it('P1-12: guarantees lease recovery and surfaces failure when CreateTag throws OR AgentRun.Save() returns false', async () => {
        const { client } = createMockControlClient();
        let failTag = true;
        vi.mocked(client.CreateTag).mockImplementation(async (atespace, actorName, tagName) => {
            if (failTag) {
                throw new Error('Control.CreateTag failed (503 Service Unavailable)');
            }
            return { metadata: { atespace, name: tagName }, scope: 'TAG_SCOPE_ATESPACE' as const, sourceActorName: actorName };
        });

        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const runFailTag = makeMockAgentRun('run-fail-tag', 'AwaitingFeedback');
        const harness1 = new TestableHarnessAgent(
            { sandbox: { provider: 'substrate', workspaceScope: 'run', substrate: { atespace: 'mj-p5' } } },
            runFailTag,
        );
        const h1 = await provider.Provision({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-fail-tag' }, {});
        harness1.PrimeSandbox(provider, h1);

        // SuspendActor succeeds, CreateTag throws 503 -> harness records error, marks Failed, and RELEASES LEASE!
        await harness1.EndHarnessSession('awaiting_feedback');

        expect(harness1.LastSandboxCheckpointError).toContain('503');
        expect(runFailTag.Status).toBe('Failed');
        expect(JSON.parse(runFailTag.Data ?? '{}')[SUBSTRATE_CHECKPOINT_ERROR_RUN_DATA_KEY]).toBeDefined();
        expect(registry.GetActiveLease('mj-p5', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-fail-tag' }))).toBeUndefined();
        expect(registry.Lookup('mj-p5', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-fail-tag' }))?.LastCheckpointError).toContain('503');

        // Because the lease was recovered (not stranded!), a subsequent retry Provision succeeds!
        failTag = false;
        const hRetry = await provider.Provision({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-fail-tag' }, { Concurrency: 'fail' });
        await provider.Finalize(hRetry, 'awaiting_feedback');
        expect(registry.Lookup('mj-p5', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-fail-tag' }))?.Status).toBe('Suspended');

        // AgentRun.Save() returning false MUST also be treated as persistence failure with lease recovery
        const runFalseSave = makeMockAgentRun('run-false-save', 'AwaitingFeedback', null, async () => false);
        const harness2 = new TestableHarnessAgent(
            { sandbox: { provider: 'substrate', workspaceScope: 'run', substrate: { atespace: 'mj-p5' } } },
            runFalseSave,
        );
        const h2 = await provider.Provision({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-false-save' }, {});
        harness2.PrimeSandbox(provider, h2);

        await harness2.EndHarnessSession('awaiting_feedback');

        expect(harness2.LastSandboxCheckpointError).toContain('returned false');
        expect(runFalseSave.Status).toBe('Failed');
        expect(registry.GetActiveLease('mj-p5', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-false-save' }))).toBeUndefined();
    });

    it('P1-13 (Astra §9): creates distinct step tags for different runs and enforces lease ownership', async () => {
        const { client, createdTags } = createMockControlClient();

        const provider = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });

        for (const runId of ['run-a', 'run-b']) {
            const handle = await provider.Provision(
                {
                    Scope: 'run',
                    AgentId: 'agent-1',
                    RunId: runId,
                },
                {},
            );

            await provider.CheckpointStep(handle, 'turn-1');
            await provider.Finalize(handle, 'success');
        }

        expect(new Set(createdTags.map((t) => t.tagName)).size).toBe(2);

        // Stale/non-owner lease is rejected by CheckpointStep
        const staleHandle = await provider.Provision({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-c' }, {});
        await provider.Finalize(staleHandle, 'success');
        await expect(provider.CheckpointStep(staleHandle, 'turn-1')).rejects.toThrow(/non-owning handle/);
    });

    it('P1-13: wires checkpointOnStep into HarnessAgentBase and leaves actor Running for next turn', async () => {
        const { client, ops } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5' },
            controlClient: client,
            actorRegistry: registry,
        });

        const runEntity = makeMockAgentRun('run-step-1', 'Running');
        const harness = new TestableHarnessAgent(
            {
                sandbox: {
                    provider: 'substrate',
                    workspaceScope: 'agent-user',
                    substrate: { atespace: 'mj-p5', checkpointOnStep: true },
                },
            },
            runEntity,
        );

        const handle = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-step-1' },
            {},
        );
        harness.PrimeSandbox(provider, handle, 1);

        const tag = await harness.RunStepCheckpoint();
        expect(tag).toBe('step-run-step-1-turn-1');
        expect(ops).toContain(`SuspendActor:${BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-step-1' })}`);
        expect(ops).toContain('CreateTag:step-run-step-1-turn-1');
        expect(ops[ops.length - 1]).toBe(`ResumeActor:${BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-step-1' })}`);
        expect(registry.Lookup('mj-p5', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-step-1' }))?.Status).toBe('Running');
        expect(JSON.parse(runEntity.Data ?? '{}')[SUBSTRATE_STEP_CHECKPOINT_RUN_DATA_KEY]?.TagName).toBe('step-run-step-1-turn-1');
        expect(ExtractSubstrateCheckpointFromRunData(runEntity.Data)).toBeNull();

        await harness.EndHarnessSession('success');
    });

    it('P1-14: inherits parent config in ForkFromHandle, protects live fork source tags from reclamation, and tracks failed fork cleanup', async () => {
        const { client, createdActors, deletedTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-default', actorTemplateName: 'default-tpl' },
            controlClient: client,
            actorRegistry: registry,
        });

        // Concurrency: 'fork' without concrete SourceSnapshotTag MUST fail
        await expect(
            provider.Provision(
                { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-bad' },
                { Concurrency: 'fork' },
            ),
        ).rejects.toThrow(/requires a concrete SourceSnapshotTag/);

        // Parent provisioned with custom atespace & actorTemplateName
        const parentHandle = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'parent-1' },
            {
                substrate: {
                    atespace: 'mj-custom',
                    actorTemplateName: 'custom-tpl',
                    actorTemplateAtespace: 'mj-templates',
                },
            },
        );

        const { SourceTagName, BranchHandle } = await provider.ForkFromHandle(parentHandle, {
            Scope: 'agent-user',
            AgentId: 'agent-1',
            UserId: 'user-1',
            RunId: 'branch-a',
        });

        const forkCreate = createdActors.find((a) => a.name === BuildForkedSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' }));
        expect(forkCreate).toEqual({
            atespace: 'mj-custom',
            name: BuildForkedSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' }),
            actorTemplateAtespace: 'mj-templates',
            actorTemplateName: 'custom-tpl',
            sourceTagAtespace: 'mj-custom',
            sourceTagName: SourceTagName,
        });

        // Tag retention protects SourceTagName while BranchHandle is live!
        expect(await provider.ReclaimTag('mj-custom', SourceTagName)).toBe(false);
        expect(deletedTags).toHaveLength(0);

        // Simulate failed DeleteActor on fork Finalize -> preserves pending cleanup & keeps tag protected!
        let failDelete = true;
        vi.mocked(client.DeleteActor).mockImplementation(async () => {
            if (failDelete) {
                throw new Error('DeleteActor failed (503)');
            }
        });

        await provider.Finalize(BranchHandle, 'cancelled');
        expect(registry.Lookup('mj-custom', BuildForkedSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' }))?.Status).toBe('Failed');
        expect(registry.GetPendingCleanups()).toHaveLength(1);
        // Tag is STILL protected until fork deletion actually succeeds
        expect(await provider.ReclaimTag('mj-custom', SourceTagName)).toBe(false);

        // Reconciling pending cleanup succeeds -> removes fork binding and releases tag reference
        failDelete = false;
        const reconciled = await provider.ReconcilePendingCleanups();
        expect(reconciled).toEqual({ Reconciled: 1, Remaining: 0 });
        expect(registry.Lookup('mj-custom', BuildForkedSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-a' }))).toBeUndefined();

        // Now that no live fork references SourceTagName, tag reclamation succeeds!
        expect(await provider.ReclaimTag('mj-custom', SourceTagName)).toBe(true);
        expect(deletedTags).toEqual([{ atespace: 'mj-custom', tagName: SourceTagName }]);

        await provider.Finalize(parentHandle, 'success');
    });

    it('ForkFromTag and DeleteTag emit upstream ObjectRef payloads through HttpSubstrateControlClient', async () => {
        const rpcCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            rpcCalls.push({ method, body });
            if (method === 'GetActorTemplate') {
                return new Response(
                    JSON.stringify({
                        metadata: { atespace: 'mj-p5', name: 'mj-harness-sandbox' },
                        snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                    }),
                    { status: 200 },
                );
            }
            if (method === 'CreateActor') {
                return new Response(
                    JSON.stringify({
                        actor: {
                            metadata: { atespace: 'mj-p5', name: 'fork-http', uid: 'fork-http-uid', version: 1 },
                        },
                    }),
                    { status: 200 },
                );
            }
            if (method === 'ResumeActor') {
                return new Response(
                    JSON.stringify({
                        actor: {
                            metadata: { atespace: 'mj-p5', name: 'fork-http', uid: 'fork-http-uid', version: 2 },
                        },
                    }),
                    { status: 200 },
                );
            }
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

        const forkHandle = await provider.ForkFromTag(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-http' },
            'step-v2',
        );

        const createCall = rpcCalls.find((c) => c.method === 'CreateActor');
        expect(createCall?.body).toEqual({
            actor: {
                metadata: { atespace: 'mj-p5', name: BuildForkedSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'branch-http' }) },
                actorTemplate: { atespace: 'mj-p5', name: 'mj-harness-sandbox' },
                sourceTag: { atespace: 'mj-p5', name: 'step-v2' },
            },
        });

        await provider.Finalize(forkHandle, 'success');
        await provider.ReclaimTag('mj-p5', 'step-v2');
        const deleteTagCall = rpcCalls.find((c) => c.method === 'DeleteTag');
        expect(deleteTagCall?.body).toEqual({
            tag: { atespace: 'mj-p5', name: 'step-v2' },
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

    it('P0-02 (Astra §7): does not resume a superseded untagged suspension', async () => {
        const { client, createdActors } = createMockControlClient();

        const p = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
            defaults: { warmIdleTtlSeconds: 0 },
        });

        const key = {
            Scope: 'agent',
            AgentId: 'a',
            RunId: 'r1',
        } as const;

        const h = await p.Provision(key, {});
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        await p.Finalize(
            await p.Provision({ ...key, RunId: 'other' }, {}),
            'success',
        );

        createdActors.length = 0;

        const wake = p.Provision(
            { ...key, RunId: 'r2' },
            { ResumeCheckpoint: cp },
        );

        await wake.then(
            () => expect(createdActors.some((x) => x.sourceTagName === cp.TagName)).toBe(true),
            (error) => expect(String(error)).toMatch(/diverg/i),
        );
    });

    it('P0-02 & P0-05: preserves durable actor lifetime across scope change, clears consumed checkpoint, and never deletes advanced durable actor on ReclaimAbandonedCheckpoint', async () => {
        const { client, deletedTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', warmIdleTtlSeconds: 0 },
            controlClient: client,
            actorRegistry: registry,
        });

        // 1. Durable agent-user workspace paused -> OriginalEphemeral=false
        const h1 = await provider.Provision({ Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r1' }, {});
        const cp1 = await provider.CreateHibernationCheckpoint(h1);
        expect(cp1.OriginalEphemeral).toBe(false);
        await provider.Finalize(h1, 'awaiting_feedback');

        // 2. Continuation switches scope to 'run' -> handle.Ephemeral MUST stay false (never delete durable actor!)
        const h2 = await provider.Provision(
            { Scope: 'run', AgentId: 'a1', RunId: 'r2' },
            { ResumeCheckpoint: cp1 },
        );
        expect(h2.Ephemeral).toBe(false);
        await provider.Finalize(h2, 'success');
        expect(client.DeleteActor).not.toHaveBeenCalled();
        // Durable continuation completion ALSO reclaims its consumed hibernation tag (P1-14)
        expect(deletedTags).toContainEqual({ atespace: 'mj-p5', tagName: cp1.TagName });

        // 3. ReclaimAbandonedCheckpoint on a durable or advanced actor deletes ONLY the obsolete tag, NEVER the actor!
        const h3 = await provider.Provision({ Scope: 'agent', AgentId: 'a-adv', RunId: 'r3' }, {});
        const cpOld = await provider.CreateHibernationCheckpoint(h3);
        await provider.Finalize(h3, 'awaiting_feedback');

        // Another run advances the durable actor
        const h4 = await provider.Provision({ Scope: 'agent', AgentId: 'a-adv', RunId: 'r4' }, {});
        await provider.Finalize(h4, 'success');

        vi.mocked(client.DeleteActor).mockClear();
        const reclaimRes = await provider.ReclaimAbandonedCheckpoint(cpOld);
        expect(reclaimRes.ActorDeleted).toBe(false);
        expect(reclaimRes.TagDeleted).toBe(true);
        expect(client.DeleteActor).not.toHaveBeenCalled();

        // 4. RemoveSubstrateCheckpointFromRunData removes consumed checkpoint while preserving other data keys
        const withCk = AttachSubstrateCheckpointToRunData(JSON.stringify({ keep: 1 }), cpOld);
        const cleared = RemoveSubstrateCheckpointFromRunData(withCk);
        expect(ExtractSubstrateCheckpointFromRunData(cleared)).toBeNull();
        expect(JSON.parse(cleared ?? '{}')).toEqual({ keep: 1 });
    });

    it('P1-13 & P1-14: makes same-step CheckpointStep idempotent, inherits custom router URL in ForkFromHandle, and reclaims superseded hibernation tags', async () => {
        const { client, deletedTags } = createMockControlClient();
        const observedRouterUrls: string[] = [];
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-p5', ateRouterAddress: 'http://default-router:8000' },
            controlClient: client,
            actorRegistry: registry,
            executorFactory: (_atespace, _actorName, routerUrl) => {
                observedRouterUrls.push(routerUrl);
                return {
                    Run: () => {
                        throw new Error('not invoked');
                    },
                };
            },
        });

        // 1. Custom router URL on parent MUST be inherited by ForkFromHandle
        const parent = await provider.Provision(
            { Scope: 'agent', AgentId: 'a-route', RunId: 'r-parent' },
            { substrate: { ateRouterAddress: 'https://custom-router.internal:8444' } },
        );
        const { BranchHandle } = await provider.ForkFromHandle(parent, {
            Scope: 'agent',
            AgentId: 'a-route',
            RunId: 'r-fork',
        });
        expect(observedRouterUrls).toEqual([
            'https://custom-router.internal:8444',
            'https://custom-router.internal:8444',
        ]);
        await provider.Finalize(BranchHandle, 'success');

        // 2. Idempotent same-step CheckpointStep retry never throws or leaves actor suspended
        const tag1 = await provider.CheckpointStep(parent, 'turn-5');
        const tag2 = await provider.CheckpointStep(parent, 'turn-5');
        expect(tag2).toBe(tag1);
        expect(registry.Lookup('mj-p5', BuildSubstrateActorName(parent.Key))?.Status).toBe('Running');

        // 3. Two consecutive feedback pauses reclaim the first superseded hibernation tag
        const cpFirst = await provider.CreateHibernationCheckpoint(parent);
        await provider.Finalize(parent, 'awaiting_feedback');

        const parentResumed = await provider.Provision(
            { Scope: 'agent', AgentId: 'a-route', RunId: 'r-parent-2' },
            { ResumeCheckpoint: cpFirst },
        );
        const cpSecond = await provider.CreateHibernationCheckpoint(parentResumed);
        await provider.Finalize(parentResumed, 'awaiting_feedback');
        expect(cpSecond.TagName).not.toBe(cpFirst.TagName);
        expect(deletedTags).toContainEqual({ atespace: 'mj-p5', tagName: cpFirst.TagName });
    });
});


describe('Round 5 regressions (#7318 — Astra R4)', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
        SubstrateActorRegistry.Instance.Clear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        SubstrateActorRegistry.Instance.Clear();
    });

    it('keeps original lifetime and generation through Data', async () => {
        const { client } = createMockControlClient();
        const p = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const h = await p.Provision(
            {
                Scope: 'agent',
                AgentId: 'a',
                RunId: 'r',
            },
            {},
        );
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const json = AttachSubstrateCheckpointToRunData(null, cp);
        expect(ExtractSubstrateCheckpointFromRunData(json)).toEqual(cp);
    });

    it('keeps an actor that replaced an abandoned one', async () => {
        const { client, actors } = createMockControlClient();
        const p = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const h = await p.Provision(
            {
                Scope: 'run',
                AgentId: 'a',
                RunId: 'r',
            },
            {},
        );
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const id = cp.Atespace + '/' + cp.ActorName;
        actors.set(id, {
            metadata: {
                atespace: cp.Atespace,
                name: cp.ActorName,
                uid: 'new',
            },
            status: { state: 'ACTOR_STATE_RUNNING' },
        });

        await p.ReclaimAbandonedCheckpoint(cp);
        expect(actors.has(id)).toBe(true);
    });

    it('P0-02: rejects cross-registry intervening suspension AND preserves durable lifetime across serialized scope change', async () => {
        const { client, actors } = createMockControlClient();
        const reg1 = SubstrateActorRegistry.CreateIsolatedInstance();
        const reg2 = SubstrateActorRegistry.CreateIsolatedInstance();
        const p1 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg1 });
        const p2 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg2 });

        // Pause durable agent-user workspace via p1 -> serialize through AgentRun.Data
        const h1 = await p1.Provision({ Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r1' }, {});
        const cp = await p1.CreateHibernationCheckpoint(h1);
        await p1.Finalize(h1, 'awaiting_feedback');
        const roundTripped = ExtractSubstrateCheckpointFromRunData(AttachSubstrateCheckpointToRunData(null, cp));
        expect(roundTripped).toEqual(cp);

        // Resume via p1 under Scope='run' -> MUST preserve durable OriginalEphemeral=false (NOT delete actor!)
        const resumedHandle = await p1.Provision(
            { Scope: 'run', AgentId: 'a1', UserId: 'u1', RunId: 'r2' },
            { ResumeCheckpoint: roundTripped! },
        );
        expect(resumedHandle.Ephemeral).toBe(false);
        const cp2 = await p1.CreateHibernationCheckpoint(resumedHandle);
        await p1.Finalize(resumedHandle, 'awaiting_feedback');
        expect(actors.has(`${cp.Atespace}/${cp.ActorName}`)).toBe(true);

        // Now independent registry p2 modifies & suspends the same actor (bumps authoritative remote version)
        const intruder = await p2.Provision({ Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r-intruder' }, {});
        await p2.Finalize(intruder, 'success');

        // Attempting to resume cp2 on p1 MUST fail closed with divergence (remote version changed!)
        await expect(
            p1.Provision(
                { Scope: 'agent-user', AgentId: 'a1', UserId: 'u1', RunId: 'r3' },
                { ResumeCheckpoint: cp2 },
            ),
        ).rejects.toThrow(/Substrate checkpoint divergence/i);
    });

    it('P0-02: restricts checkpoint inheritance to AwaitingFeedback predecessors, strips caller-supplied checkpoints, and isolates step checkpoints', async () => {
        const { client } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'agent', AgentId: 'a-step', RunId: 'r-done' }, {});
        const stepTag = await p.CheckpointStep(h, 'turn-1', { ResumeAfterCheckpoint: true });
        await p.Finalize(h, 'success');

        // Step checkpoint stored under __substrateStepCheckpoint never leaks into feedback-resume extraction
        const stepData = AttachSubstrateStepCheckpointToRunData(null, {
            Atespace: 'mj-default',
            ActorName: BuildSubstrateActorName({ Scope: 'agent', AgentId: 'a-step', RunId: 'r-done' }),
            TagName: stepTag,
            Revision: 1,
            CreatedAt: new Date().toISOString(),
        });
        expect(JSON.parse(stepData)[SUBSTRATE_STEP_CHECKPOINT_RUN_DATA_KEY]).toBeDefined();
        expect(ExtractSubstrateCheckpointFromRunData(stepData)).toBeNull();

        // AgentRunInitializationHelper ignores __substrateCheckpoint on a Completed predecessor AND strips caller-supplied checkpoint
        const fakeCp = {
            Atespace: 'mj-default',
            ActorName: 'agent-x',
            TagName: 'await-forged-v1',
            Revision: 1,
            CreatedAt: new Date().toISOString(),
        };
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    LastRunID: null,
                    Status: 'Completed',
                    Data: AttachSubstrateCheckpointToRunData(null, fakeCp),
                },
            ],
        } as RunViewResult);

        const newRun = makeMockAgentRun('20000000-0000-4000-8000-000000000902', 'Running', null);
        const harnessNext = new TestableHarnessAgent(
            { sandbox: { provider: 'substrate', workspaceScope: 'agent' } },
            newRun,
        );
        const initCtx = harnessNext.GetRealRunContext();
        const mockProvider: Pick<IMetadataProvider, 'GetEntityObject'> = {
            GetEntityObject: vi.fn(async () => newRun) as IMetadataProvider['GetEntityObject'],
        };
        const setupHelper = new AgentRunSetupHelper();
        const params: ExecuteAgentParams = {
            agent: makeMockAgent('10000000-0000-4000-8000-000000000001', 'TestAgent'),
            conversationMessages: [],
            contextUser: new UserInfo(undefined, { ID: '30000000-0000-4000-8000-000000000001', Email: 'u@example.com' }),
            lastRunId: '20000000-0000-4000-8000-000000000901',
            data: { callerKey: 'keep', __substrateCheckpoint: fakeCp },
            provider: mockProvider as IMetadataProvider,
        };
        try {
            await setupHelper.InitializeAgentRun(initCtx, params);
        } catch {
            // DB persistence after AgentRun.Data population is outside unit scope.
        }
        expect(runViewSpy).toHaveBeenCalled();
        expect(ExtractSubstrateCheckpointFromRunData(newRun.Data)).toBeNull();
        expect(JSON.parse(newRun.Data ?? '{}').callerKey).toBe('keep');
    });

    it('P0-05: preserves retryable reclamation state across transient DeleteActor failure without advancing generation', async () => {
        const { client, actors, deletedTags } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-retry-reclaim' }, {});
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const actorId = `${cp.Atespace}/${cp.ActorName}`;
        vi.mocked(client.DeleteActor).mockRejectedValueOnce(new Error('503 transient'));
        await expect(p.ReclaimAbandonedCheckpoint(cp)).rejects.toThrow('503 transient');
        expect(actors.has(actorId)).toBe(true);
        expect(deletedTags).toHaveLength(0);

        // Retry succeeds and deletes BOTH the abandoned actor and its tag
        const retryResult = await p.ReclaimAbandonedCheckpoint(cp);
        expect(retryResult).toEqual({ ActorDeleted: true, TagDeleted: true });
        expect(actors.has(actorId)).toBe(false);
        expect(deletedTags.some((t) => t.tagName === cp.TagName)).toBe(true);
    });

    it('rejects already-aborted AbortSignal before granting an available lease', async () => {
        const ac = new AbortController();
        ac.abort();
        await expect(
            registry.AcquireLease('mj-default', 'free-actor', 'r1', 'queue', ac.signal),
        ).rejects.toThrow(/aborted before lock/i);
        expect(registry.GetActiveLease('mj-default', 'free-actor')).toBeUndefined();
    });

    it('P1-13: handles HTTP 409 duplicate-tag retry cleanly (no backspace regex bug) and rejects foreign-actor collisions', async () => {
        const { client, tags } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'agent', AgentId: 'a-409', RunId: 'r-409' }, {});

        const tag1 = await p.CheckpointStep(h, 'turn-1', { ResumeAfterCheckpoint: true });
        // Force a later retry that hits HTTP 409 on the same actor's tag (bypassing local cache)
        registry.UpdateStatus('mj-default', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'a-409', RunId: 'r-409' }), 'Running', {
            LastStepCheckpointTag: undefined,
        });
        vi.mocked(client.CreateTag).mockRejectedValueOnce(
            new Error('Substrate Control.CreateTag failed (409 Conflict): duplicate'),
        );
        const tag2 = await p.CheckpointStep(h, 'turn-1', { ResumeAfterCheckpoint: true });
        expect(tag2).toBe(tag1);

        // Foreign actor collision on 409 MUST reject!
        tags.set(`mj-default/${tag1}`, {
            metadata: { atespace: 'mj-default', name: tag1 },
            sourceActor: { atespace: 'mj-default', name: 'some-other-actor' },
            sourceActorName: 'some-other-actor',
        });
        registry.UpdateStatus('mj-default', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'a-409', RunId: 'r-409' }), 'Running', {
            LastStepCheckpointTag: undefined,
        });
        vi.mocked(client.CreateTag).mockRejectedValueOnce(
            new Error('Substrate Control.CreateTag failed (409 Conflict): duplicate'),
        );
        await expect(p.CheckpointStep(h, 'turn-1', { ResumeAfterCheckpoint: true })).rejects.toThrow(
            /belongs to 'mj-default\/some-other-actor'/,
        );
        await p.Finalize(h, 'success');
    });

    it('P1-14: defers superseded tag reclamation until replacement persistence commits, and protects & cleans up paused forks across registries', async () => {
        const { client, deletedTags } = createMockControlClient();
        const regA = SubstrateActorRegistry.CreateIsolatedInstance();
        const regB = SubstrateActorRegistry.CreateIsolatedInstance();
        const pA = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: regA });
        const pB = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: regB });

        // 1. Superseded tag is NOT deleted when CreateHibernationCheckpoint runs; only after Finalize('awaiting_feedback')!
        const h1 = await pA.Provision({ Scope: 'agent', AgentId: 'a-defer', RunId: 'r1' }, {});
        const cp1 = await pA.CreateHibernationCheckpoint(h1);
        await pA.Finalize(h1, 'awaiting_feedback');

        const h2 = await pA.Provision({ Scope: 'agent', AgentId: 'a-defer', RunId: 'r2' }, { ResumeCheckpoint: cp1 });
        const cp2 = await pA.CreateHibernationCheckpoint(h2);
        // Suppose persistence fails here -> ReleaseLease preserves cp1.TagName!
        expect(deletedTags.some((t) => t.tagName === cp1.TagName)).toBe(false);
        pA.ReleaseLease(h2);
        expect(deletedTags.some((t) => t.tagName === cp1.TagName)).toBe(false);

        // Resume cp2 and pause again cleanly -> Finalize('awaiting_feedback') reclaims cp2.TagName!
        const h3 = await pA.Provision({ Scope: 'agent', AgentId: 'a-defer', RunId: 'r3' }, { ResumeCheckpoint: cp2 });
        const cp3 = await pA.CreateHibernationCheckpoint(h3);
        expect(deletedTags.some((t) => t.tagName === cp2.TagName)).toBe(false);
        await pA.Finalize(h3, 'awaiting_feedback');
        expect(deletedTags.some((t) => t.tagName === cp2.TagName)).toBe(true);

        // 2. Fork from cp3.TagName via pA; independent registry pB CANNOT reclaim cp3.TagName while fork is live or paused!
        const fork1 = await pA.ForkFromTag({ Scope: 'run', AgentId: 'a-defer', RunId: 'fork-r1' }, cp3.TagName);
        expect(await pB.ReclaimTag(cp3.Atespace, cp3.TagName)).toBe(false);

        // Pause and resume the fork -> fork retains sourceTag reference and cleans it up upon final deletion!
        const forkCp = await pA.CreateHibernationCheckpoint(fork1);
        await pA.Finalize(fork1, 'awaiting_feedback');
        expect(forkCp.IsFork).toBe(true);
        expect(forkCp.SourceTagName).toBe(cp3.TagName);

        const fork2 = await pA.Provision(
            { Scope: 'run', AgentId: 'a-defer', RunId: 'fork-r2' },
            { ResumeCheckpoint: forkCp },
        );
        expect(await pB.ReclaimTag(cp3.Atespace, cp3.TagName)).toBe(false);

        await pA.Finalize(fork2, 'success');
        // Now the paused-and-resumed fork is deleted, its source tag reference is cleanly removed!
        expect(await pB.ReclaimTag(cp3.Atespace, cp3.TagName)).toBe(true);
    });


    it('requires a version to reclaim', async () => {
        const { client } = createMockControlClient();
        const p = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const h = await p.Provision(
            {
                Scope: 'run',
                AgentId: 'a',
                RunId: 'r',
            },
            {},
        );
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const data = JSON.stringify({
            __substrateCheckpoint: {
                ...cp,
                ActorVersion: String(cp.ActorVersion),
            },
        });
        const restored = ExtractSubstrateCheckpointFromRunData(data)!;
        const retained = String(restored.ActorVersion) === String(cp.ActorVersion);

        delete restored.ActorVersion;
        await p.ReclaimAbandonedCheckpoint(restored);

        expect([retained, vi.mocked(client.DeleteActor).mock.calls.length]).toEqual([true, 0]);
    });

    it('deletes an ephemeral actor after one step', async () => {
        const { client, actors } = createMockControlClient();
        const p = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const h = await p.Provision(
            {
                Scope: 'run',
                AgentId: 'a',
                RunId: 'r',
            },
            {},
        );

        await p.CheckpointStep(h, 's');
        await p.Finalize(h, 'success');
        await p.ReconcilePendingCleanups();

        expect(actors.size).toBe(0);
    });

    it('P0-02: preserves retry eligibility after transient GetActor failure and retains string-encoded ActorVersion', async () => {
        const { client } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'agent', AgentId: 'a-strver', RunId: 'r1' }, {});
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const serialized = JSON.stringify({
            __substrateCheckpoint: { ...cp, ActorVersion: String(cp.ActorVersion) },
        });
        const restored = ExtractSubstrateCheckpointFromRunData(serialized)!;
        expect(restored.ActorVersion).toBe(String(cp.ActorVersion));

        // Transient GetActor failure before remote mutation rolls back generation -> retry succeeds
        vi.mocked(client.GetActor).mockRejectedValueOnce(new Error('503 transient get'));
        await expect(
            p.Provision({ Scope: 'agent', AgentId: 'a-strver', RunId: 'r2' }, { ResumeCheckpoint: restored }),
        ).rejects.toThrow('503 transient get');

        const h2 = await p.Provision(
            { Scope: 'agent', AgentId: 'a-strver', RunId: 'r2' },
            { ResumeCheckpoint: restored },
        );
        await p.Finalize(h2, 'success');
    });

    it('P0-05: retries partial ACTOR_STATE_DELETING reclamation without deleting tag prematurely', async () => {
        const { client, actors, deletedTags } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-deleting' }, {});
        const cp = await p.CreateHibernationCheckpoint(h);
        await p.Finalize(h, 'awaiting_feedback');

        const id = `${cp.Atespace}/${cp.ActorName}`;
        vi.mocked(client.DeleteActor).mockImplementationOnce(async () => {
            const cur = actors.get(id)!;
            actors.set(id, {
                ...cur,
                metadata: { ...cur.metadata, version: Number(cur.metadata.version ?? 1) + 1 },
                status: { state: 'ACTOR_STATE_DELETING' },
                state: 'ACTOR_STATE_DELETING',
            });
            throw new Error('503 mid-delete');
        });

        await expect(p.ReclaimAbandonedCheckpoint(cp)).rejects.toThrow('503 mid-delete');
        expect(deletedTags).toHaveLength(0);
        expect(actors.get(id)?.status?.state).toBe('ACTOR_STATE_DELETING');

        const res = await p.ReclaimAbandonedCheckpoint(cp);
        expect(res).toEqual({ ActorDeleted: true, TagDeleted: true });
        expect(actors.has(id)).toBe(false);
    });

    it('P1-13: rejects HTTP 409 duplicate step tag when durable snapshot is PENDING', async () => {
        const { client, tags } = createMockControlClient();
        const p = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: registry });
        const h = await p.Provision({ Scope: 'agent', AgentId: 'a-pending', RunId: 'r-pending' }, {});
        const actorName = BuildSubstrateActorName({ Scope: 'agent', AgentId: 'a-pending', RunId: 'r-pending' });

        tags.set('mj-default/step-r-pending-turn-1', {
            metadata: { atespace: 'mj-default', name: 'step-r-pending-turn-1' },
            status: { snapshot: { durableSnapshot: { state: 'SNAPSHOT_STORAGE_STATE_PENDING' } } },
            sourceActor: { atespace: 'mj-default', name: actorName },
            sourceActorName: actorName,
        });
        vi.mocked(client.CreateTag).mockRejectedValueOnce(new Error('409 Conflict: already exists'));

        await expect(p.CheckpointStep(h, 'turn-1')).rejects.toThrow(/durable snapshot is not COMPLETED/i);
        await p.Finalize(h, 'success');
    });

    it('P1-14: acquisition-specific fork tag reference prevents duplicate failed acquisition from releasing live fork ref', async () => {
        const { client } = createMockControlClient();
        const pA = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });
        const pB = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });

        const parent = await pA.Provision({ Scope: 'agent', AgentId: 'a-dup', RunId: 'r-parent' }, {});
        const snap = await pA.CheckpointStep(parent, 's1');
        const forkKey = { Scope: 'run', AgentId: 'a-dup', RunId: 'r-fork-dup' } as const;

        const liveFork = await pA.ForkFromTag(forkKey, snap);
        expect(await pB.ReclaimTag('mj-default', snap)).toBe(false);

        vi.mocked(client.CreateActor).mockRejectedValueOnce(new Error('409 already exists'));
        await expect(pB.ForkFromTag(forkKey, snap)).rejects.toThrow('409 already exists');

        expect(await pB.ReclaimTag('mj-default', snap)).toBe(false);

        await pA.Finalize(liveFork, 'success');
        expect(await pB.ReclaimTag('mj-default', snap)).toBe(true);
        await pA.Finalize(parent, 'success');
    });


    for (const mode of ['busy', 'conflict', 'late', 'release'] as const) {
        it(mode, async () => {
            const { client, actors, tags } = createMockControlClient();
            const acquire = vi.fn(async () => ({ LeaseToken: 'lease' }));

            const p = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: registry,
                coordinationMode: 'distributed',
                workspaceCoordinator: {
                    Acquire: acquire,
                    Release: async () => {},
                },
            });

            const key = {
                Scope: 'run',
                AgentId: 'a',
                RunId: mode,
            } as const;

            const h = await p.Provision(key, {});
            const cp = await p.CreateHibernationCheckpoint(h);

            if (mode === 'release') p.ReleaseLease(h);
            else await p.Finalize(h, 'awaiting_feedback');

            const resume = () =>
                p.Provision(key, {
                    ResumeCheckpoint: cp,
                });

            if (mode === 'busy') {
                acquire.mockRejectedValueOnce(Error('busy'));
                await expect(resume()).rejects.toThrow('busy');
                await expect(resume()).resolves.toBeDefined();
            } else if (mode === 'conflict') {
                vi.mocked(client.DeleteActor).mockImplementationOnce(async () => {
                    const a = actors.get(cp.Atespace + '/' + cp.ActorName)!;
                    a.status = { state: 'ACTOR_STATE_DELETING' };
                    a.metadata.version = 4;
                    throw Error('409 ABORTED: concurrent update conflict');
                });

                await p.ReclaimAbandonedCheckpoint(cp).catch(() => {});
                expect(tags.size).toBe(1);
                expect((await p.ReclaimAbandonedCheckpoint(cp)).ActorDeleted).toBe(true);
            } else if (mode === 'late') {
                const h2 = await resume();
                const cp2 = await p.CreateHibernationCheckpoint(h2);

                await p.Finalize(h2, 'awaiting_feedback', {
                    DeferSupersededTagReclamation: true,
                });

                const h3 = await p.Provision(key, {
                    ResumeCheckpoint: cp2,
                });

                await p.CreateHibernationCheckpoint(h3);
                await p.ReclaimPendingSupersededTag(h2);

                expect(tags.has(cp2.Atespace + '/' + cp2.TagName)).toBe(true);
            } else {
                const next = await resume();
                vi.mocked(client.DeleteActor).mockRejectedValueOnce(Error('503'));
                await p.Finalize(next, 'success');
                await p.ReconcilePendingCleanups();
                expect(actors.size).toBe(0);
            }
        });
    }

    it('keeps int64 digits', async () => {
        const c = new HttpSubstrateControlClient({
            baseUrl: 'http://a',
            fetchImpl: async () => new Response('{"metadata":{"version":9007199254740993}}'),
        });

        expect(String((await c.GetActor('ns', 'a'))?.metadata.version)).toBe('9007199254740993');
    });

    it('P0-04 (R7): refuses to stamp replacement UID during CreateHibernationCheckpoint or delete replacement B when CreateActor omitted metadata.uid', async () => {
        const { client, actors } = createMockControlClient();
        let deleteCalls = 0;

        vi.mocked(client.CreateActor).mockImplementationOnce(async (req) => {
            const record = {
                metadata: { atespace: req.atespace, name: req.name, version: 1 },
                status: { state: 'ACTOR_STATE_SUSPENDED' as const },
            };
            actors.set(`${req.atespace}/${req.name}`, record);
            return record;
        });
        vi.mocked(client.ResumeActor).mockImplementationOnce(async (atespace, name) => {
            const record = actors.get(`${atespace}/${name}`)!;
            record.metadata.version = 2;
            record.status = { state: 'ACTOR_STATE_RUNNING' };
            return { ...record, metadata: { ...record.metadata } };
        });
        vi.mocked(client.SuspendActor).mockImplementationOnce(async (atespace, name) => {
            // Replacement actor B took the name before suspension!
            const replacement = {
                metadata: { atespace, name, uid: 'B', version: 3 },
                status: { state: 'ACTOR_STATE_SUSPENDED' as const },
            };
            actors.set(`${atespace}/${name}`, replacement);
            return { ...replacement, metadata: { ...replacement.metadata } };
        });
        const origDelete = vi.mocked(client.DeleteActor).getMockImplementation()!;
        vi.mocked(client.DeleteActor).mockImplementation(async (...args) => {
            deleteCalls += 1;
            return origDelete(...args);
        });

        const provider = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const key = { Scope: 'run', AgentId: 'a', RunId: 'unid-cp' } as const;
        const handle = await provider.Provision(key, {});
        const cp = await provider.CreateHibernationCheckpoint(handle);
        expect(cp.ActorUid).toBeUndefined();
        await provider.Finalize(handle, 'awaiting_feedback');

        const reclaimed = await provider.ReclaimAbandonedCheckpoint(cp);
        expect(reclaimed.ActorDeleted).toBe(false);
        expect(deleteCalls).toBe(0);
        expect(actors.get(`${cp.Atespace}/${cp.ActorName}`)?.metadata.uid).toBe('B');
    });

    for (const failMode of ['busy', 'get-503'] as const) {
        it(`P0-02 (R7): queued checkpoint acquisition succeeds when first caller fails (${failMode})`, async () => {
            const { client } = createMockControlClient();
            const acquire = vi.fn(async () => ({ LeaseToken: 'lease' }));

            const provider = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: registry,
                coordinationMode: 'distributed',
                workspaceCoordinator: {
                    Acquire: acquire,
                    Release: async () => {},
                },
            });

            const key = { Scope: 'run', AgentId: 'a', RunId: `queued-${failMode}` } as const;
            const handle = await provider.Provision(key, {});
            const cp = await provider.CreateHibernationCheckpoint(handle);
            await provider.Finalize(handle, 'awaiting_feedback');

            if (failMode === 'busy') {
                acquire.mockRejectedValueOnce(new Error('busy'));
            } else {
                vi.mocked(client.GetActor).mockRejectedValueOnce(new Error('503 unavailable'));
            }

            const resume = () => provider.Provision(key, { ResumeCheckpoint: cp });
            const results = await Promise.allSettled([resume(), resume()]);
            expect(results[0].status).toBe('rejected');
            expect(results[1].status).toBe('fulfilled');
        });
    }

    for (const conflictError of [
        '409 ABORTED: concurrent update conflict',
        '412 FAILED_PRECONDITION: version mismatch',
    ] as const) {
        it(`P0-05 (R7): preserves initiated-deletion marker and tag when post-conflict GetActor throws 503 after ${conflictError.slice(0, 3)}`, async () => {
            const { client, actors, tags } = createMockControlClient();
            const provider = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: registry,
            });
            const key = { Scope: 'run', AgentId: 'a', RunId: `conflict-503-${conflictError.slice(0, 3)}` } as const;
            const handle = await provider.Provision(key, {});
            const cp = await provider.CreateHibernationCheckpoint(handle);
            await provider.Finalize(handle, 'awaiting_feedback');

            vi.mocked(client.DeleteActor).mockImplementationOnce(async () => {
                const a = actors.get(`${cp.Atespace}/${cp.ActorName}`)!;
                a.status = { state: 'ACTOR_STATE_DELETING' };
                a.metadata.version = 4;
                throw new Error(conflictError);
            });
            // First GetActor succeeds (initial check -> SUSPENDED); second GetActor (post-conflict) fails with 503!
            const origGet = vi.mocked(client.GetActor).getMockImplementation()!;
            let getCount = 0;
            vi.mocked(client.GetActor).mockImplementation(async (atespace, name) => {
                getCount += 1;
                if (getCount === 2) {
                    throw new Error('503 control plane temporarily unavailable');
                }
                return origGet(atespace, name);
            });

            await expect(provider.ReclaimAbandonedCheckpoint(cp)).rejects.toThrow('503');
            // Tag MUST be preserved so retry can finish deleting the ACTOR_STATE_DELETING actor!
            expect(tags.size).toBe(1);

            const retryResult = await provider.ReclaimAbandonedCheckpoint(cp);
            expect(retryResult).toEqual({ ActorDeleted: true, TagDeleted: true });
            expect(actors.size).toBe(0);
            expect(tags.size).toBe(0);
        });
    }

    it('preserves step-boundary checkpoint tags when a subsequent hibernation checkpoint is created and reclaimed', async () => {
        const { client, tags, deletedTags } = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
        });
        const key = { Scope: 'agent', AgentId: 'a-step-hib', RunId: 'r-step-hib' } as const;
        const handle = await provider.Provision(key, {});

        const stepTag = await provider.CheckpointStep(handle, 'turn-1', { ResumeAfterCheckpoint: true });
        expect(tags.has(`mj-default/${stepTag}`)).toBe(true);

        const hibCp = await provider.CreateHibernationCheckpoint(handle);
        expect(tags.has(`mj-default/${hibCp.TagName}`)).toBe(true);

        // Finalize('awaiting_feedback') reclaims superseded hibernation tags ONLY — NEVER step checkpoint tags!
        await provider.Finalize(handle, 'awaiting_feedback');
        expect(tags.has(`mj-default/${stepTag}`)).toBe(true);
        expect(deletedTags.some((t) => t.tagName === stepTag)).toBe(false);
    });

    it('ReleaseLease defers local actorRegistry lease release until distributed workspaceCoordinator.Release settles', async () => {
        const { client } = createMockControlClient();
        let distHeld = false;
        let resolveDistRelease!: () => void;
        let distReleaseStarted = false;

        const coordinator = {
            Acquire: vi.fn(async () => {
                if (distHeld) {
                    throw new Error('DISTRIBUTED_LOCK_CONFLICT: lock still held remotely');
                }
                distHeld = true;
                return { LeaseToken: `tok-${Math.random().toString(36).slice(2)}` };
            }),
            Release: vi.fn(async () => {
                distReleaseStarted = true;
                await new Promise<void>((resolve) => {
                    resolveDistRelease = () => {
                        distHeld = false;
                        resolve();
                    };
                });
            }),
        };

        const provider = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
            coordinationMode: 'distributed',
            workspaceCoordinator: coordinator,
        });
        const key = { Scope: 'agent', AgentId: 'a-dist-rel', RunId: 'r-dist-rel-1' } as const;
        const handle = await provider.Provision(key, { Concurrency: 'fail' });

        const releasePromise = provider.ReleaseLease(handle);
        expect(distReleaseStarted).toBe(true);

        // While distributed Release() is still in flight, local lease MUST still be held!
        const actorName = BuildSubstrateActorName(key);
        expect(registry.GetActiveLease('mj-default', actorName)).toBeDefined();

        // A concurrent 'fail'-mode Provision must reject locally (never pass local lock and collide on distributed lock)
        await expect(
            provider.Provision({ ...key, RunId: 'r-dist-rel-2' }, { Concurrency: 'fail' }),
        ).rejects.toThrow(/currently locked/i);
        expect(coordinator.Acquire).toHaveBeenCalledTimes(1);

        // Once distributed Release() completes, local lease is freed and next Provision succeeds cleanly
        resolveDistRelease();
        await releasePromise;
        expect(registry.GetActiveLease('mj-default', actorName)).toBeUndefined();

        const handle2 = await provider.Provision({ ...key, RunId: 'r-dist-rel-3' }, { Concurrency: 'fail' });
        expect(handle2).toBeDefined();
        resolveDistRelease = () => {
            distHeld = false;
        };
        coordinator.Release.mockImplementationOnce(async () => {
            distHeld = false;
        });
        await provider.Finalize(handle2, 'success');
    });
});
