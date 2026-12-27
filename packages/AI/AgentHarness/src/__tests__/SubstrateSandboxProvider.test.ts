import { CodexAdapter } from '../adapters/CodexAdapter.js';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
    BuildSubstrateActorName,
    SubstrateActorRegistry,
    SubstrateSandboxProvider,
} from '../sandbox/SubstrateSandboxProvider.js';
import { SubstrateExecExecutor } from '../sandbox/SubstrateExecExecutor.js';
import {
    CompileSubstrateEgressRules,
    HttpSubstrateControlClient,
    ISubstrateControlClient,
    MapSnapshotFidelityToWire,
    SubstrateActor,
    SubstrateActorTemplate,
    SubstrateDeleteActorOptions,
    SuspendSubstrateActorOptions,
} from '../substrate/SubstrateControlClient.js';

const DEFAULT_MOCK_TEMPLATES: SubstrateActorTemplate[] = [
    {
        metadata: { atespace: 'mj-default', name: 'mj-harness-sandbox' },
        snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
    },
    {
        metadata: { atespace: 'mj-test', name: 'mj-harness-sandbox' },
        snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
    },
];

function createMockControlClient(
    initialActors: SubstrateActor[] = [],
    initialTemplates?: SubstrateActorTemplate[],
): ISubstrateControlClient & {
    calls: Array<{ method: string; args: unknown[] }>;
    actors: Map<string, SubstrateActor>;
} {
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
    const seededTemplates = initialTemplates ?? DEFAULT_MOCK_TEMPLATES;
    for (const t of seededTemplates) {
        templates.set(`${t.metadata.atespace}/${t.metadata.name}`, t);
    }
    const calls: Array<{ method: string; args: unknown[] }> = [];

    return {
        calls,
        actors,
        GetActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'GetActor', args: [atespace, name] });
            return actors.get(`${atespace}/${name}`) ?? null;
        }),
        GetActorTemplate: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'GetActorTemplate', args: [atespace, name] });
            return templates.get(`${atespace}/${name}`) ?? null;
        }),
        CreateActorTemplate: vi.fn(async (input) => {
            calls.push({ method: 'CreateActorTemplate', args: [input] });
            const tmpl: SubstrateActorTemplate = {
                metadata: { atespace: input.atespace, name: input.name },
                snapshotConfig: {
                    preferredFidelity: MapSnapshotFidelityToWire(input.preferredFidelity ?? 'DISK'),
                },
            };
            templates.set(`${input.atespace}/${input.name}`, tmpl);
            return tmpl;
        }),
        CreateActor: vi.fn(async (input) => {
            calls.push({ method: 'CreateActor', args: [input] });
            const actor: SubstrateActor = {
                metadata: {
                    atespace: input.atespace,
                    name: input.name,
                    uid: `uid-${++uidCounter}`,
                    version: 1,
                },
                actorTemplateName: input.actorTemplateName,
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'SUSPENDED',
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace: string, name: string, options?: { uid?: string; version?: number | string }) => {
            calls.push({ method: 'ResumeActor', args: options ? [atespace, name, options] : [atespace, name] });
            const existing = actors.get(`${atespace}/${name}`);
            if (existing && options) {
                if (options.uid !== undefined && existing.metadata.uid !== options.uid) {
                    throw new Error('409 ABORTED: uid mismatch');
                }
                if (options.version !== undefined && String(existing.metadata.version) !== String(options.version)) {
                    throw new Error('409 ABORTED: version mismatch');
                }
            }
            const nextVer = Number(existing?.metadata.version ?? 0) + 1;
            const actor: SubstrateActor = {
                ...existing,
                metadata: {
                    atespace,
                    name,
                    uid: existing?.metadata.uid ?? `uid-${++uidCounter}`,
                    version: nextVer,
                },
                status: { state: 'ACTOR_STATE_RUNNING' },
                state: 'RUNNING',
            };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        SuspendActor: vi.fn(
            async (atespace: string, name: string, options?: SuspendSubstrateActorOptions) => {
                calls.push({ method: 'SuspendActor', args: options ? [atespace, name, options] : [atespace, name] });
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
                    state: 'SUSPENDED',
                };
                actors.set(`${atespace}/${name}`, actor);
                return actor;
            },
        ),
        RevertActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'RevertActor', args: [atespace, name] });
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
                state: 'SUSPENDED',
            };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        DeleteActor: vi.fn(async (atespace: string, name: string, options?: SubstrateDeleteActorOptions) => {
            calls.push({ method: 'DeleteActor', args: options ? [atespace, name, options] : [atespace, name] });
            const existing = actors.get(`${atespace}/${name}`);
            if (existing && options) {
                if (options.uid !== undefined && existing.metadata.uid !== options.uid) {
                    throw new Error(`412 FAILED_PRECONDITION: uid mismatch`);
                }
                if (options.version !== undefined && String(existing.metadata.version) !== String(options.version)) {
                    throw new Error(`412 FAILED_PRECONDITION: version mismatch`);
                }
            }
            actors.delete(`${atespace}/${name}`);
        }),
        CreateActorEgressPolicy: vi.fn(async (atespace: string, actorName: string, rules) => {
            calls.push({ method: 'CreateActorEgressPolicy', args: [atespace, actorName, rules] });
            return { metadata: { atespace, name: 'default' }, rules };
        }),
        CreateTag: vi.fn(async (atespace: string, actorName: string, tagName: string) => {
            calls.push({ method: 'CreateTag', args: [atespace, actorName, tagName] });
            return { metadata: { atespace, name: tagName }, sourceActorName: actorName };
        }),
    };
}

describe('BuildSubstrateActorName', () => {
    it('maps run, agent, and agent-user scopes to valid DNS-1123 labels <= 63 chars', () => {
        const runName = BuildSubstrateActorName({
            Scope: 'run',
            AgentId: 'Agent_1',
            RunId: '8F3A12BC-0000-4000-8000-112233445566',
        });
        expect(runName).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
        expect(runName.length).toBeLessThanOrEqual(63);
        expect(runName).toMatch(/^run-8f3a12bc-0000-4000-8000-112233445566-[0-9a-f]{8}$/);

        const agentName = BuildSubstrateActorName({
            Scope: 'agent',
            AgentId: 'My_Agent/With_Symbols!!!',
            RunId: 'r1',
        });
        expect(agentName).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
        expect(agentName.length).toBeLessThanOrEqual(63);

        const auName = BuildSubstrateActorName({
            Scope: 'agent-user',
            AgentId: 'a'.repeat(50),
            UserId: 'u'.repeat(50),
            RunId: 'r1',
        });
        expect(auName.length).toBeLessThanOrEqual(63);
        expect(auName.startsWith('au-')).toBe(true);

        // P2-N06: distinct truncated IDs must never collapse to identical actor names
        const longA = BuildSubstrateActorName({
            Scope: 'run',
            AgentId: 'a',
            RunId: 'x'.repeat(55) + '-alpha',
        });
        const longB = BuildSubstrateActorName({
            Scope: 'run',
            AgentId: 'a',
            RunId: 'x'.repeat(55) + '-beta',
        });
        expect(longA).not.toBe(longB);
        expect(longA.length).toBeLessThanOrEqual(63);
        expect(longB.length).toBeLessThanOrEqual(63);
    });
});

describe('CompileSubstrateEgressRules', () => {
    it('produces empty ruleset for NetworkPolicy none (default-deny)', () => {
        expect(CompileSubstrateEgressRules({ networkPolicy: 'none' })).toEqual([]);
    });

    it('emits dedicated replaceHeaders rules for credential injection hosts and ports.numbers=[443]', () => {
        const rules = CompileSubstrateEgressRules({
            networkPolicy: 'allowlist',
            allowedHosts: ['api.github.com', 'api.anthropic.com'],
            credentialInjectionRules: [
                {
                    Hostname: 'api.github.com',
                    Header: 'Authorization',
                    Prefix: 'Bearer ',
                    CredentialUri: 'mj-secret://agent-1/github',
                },
            ],
            mcpServerHost: 'mcp.internal',
        });

        const ghRule = rules.find((r) => r.https?.hostnames.includes('api.github.com'));
        expect(ghRule?.https?.effects?.replaceHeaders?.[0]).toEqual({
            header: 'Authorization',
            prefix: 'Bearer ',
            credentialUri: 'mj-secret://agent-1/github',
        });

        const allHosts = rules.flatMap((r) => r.https?.hostnames ?? []);
        expect(allHosts).toContain('api.github.com');
        expect(allHosts).toContain('api.anthropic.com');
        for (const rule of rules) {
            expect(rule.https?.ports).toEqual({ numbers: [443] });
        }
    });
});

describe('SubstrateSandboxProvider', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('uses BaseSingleton for global Instance', () => {
        expect(SubstrateActorRegistry.Instance).toBe(SubstrateActorRegistry.Instance);
    });

    it('creates actor + egress policy on cold start, resumes, deletes ephemeral run actor, and retires binding', async () => {
        const client = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'mj-harness-sandbox' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-123' },
            { NetworkPolicy: 'mcp-only' },
        );

        expect(handle.Provider).toBe('substrate');
        expect(handle.WorkspacePath).toBe('/workspace');
        expect(handle.Ephemeral).toBe(true);
        expect(client.calls.map((c) => c.method)).toEqual([
            'GetActor',
            'GetActorTemplate',
            'CreateActor',
            'CreateActorEgressPolicy',
            'ResumeActor',
        ]);
        expect(client.CreateActor).toHaveBeenCalledWith({
            atespace: 'mj-test',
            name: BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-123' }),
            actorTemplateName: 'mj-harness-sandbox',
        });
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-123' }))?.Status).toBe('Running');

        await provider.Finalize(handle, 'success');
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-123' }), expect.objectContaining({ uid: expect.any(String), version: expect.any(Number) }));
        // Completed ephemeral bindings are deterministically retired from the registry.
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'agent-1', RunId: 'run-123' }))).toBeUndefined();
    });

    it('enforces ActorTemplate preferredFidelity and auto-creates template with serialized wire fidelity when image provided', async () => {
        const mismatchClient = createMockControlClient([], [
            {
                metadata: { atespace: 'mj-test', name: 'mj-harness-disk' },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            },
        ]);
        const mismatchProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'mj-harness-disk' },
            controlClient: mismatchClient,
            actorRegistry: registry,
        });

        await expect(
            mismatchProvider.Provision(
                { Scope: 'run', AgentId: 'agent-1', RunId: 'run-mismatch' },
                { NetworkPolicy: 'mcp-only', substrate: { preferredFidelity: 'MEMORY' } },
            ),
        ).rejects.toThrow(/conflicts with requested preferredFidelity=MEMORY/);
        expect(mismatchClient.CreateActor).not.toHaveBeenCalled();

        const autoClient = createMockControlClient();
        const autoProvider = new SubstrateSandboxProvider({
            defaults: {
                atespace: 'mj-test',
                actorTemplateName: 'mj-harness-turbo',
                actorTemplateImage: 'localhost:5001/mj-harness-sandbox@sha256:abc123',
            },
            controlClient: autoClient,
            actorRegistry: registry,
        });

        const handle = await autoProvider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-turbo' },
            { NetworkPolicy: 'mcp-only', substrate: { preferredFidelity: 'MEMORY', warmIdleTtlSeconds: 0 } },
        );

        expect(autoClient.CreateActorTemplate).toHaveBeenCalledWith({
            atespace: 'mj-test',
            name: 'mj-harness-turbo',
            image: 'localhost:5001/mj-harness-sandbox@sha256:abc123',
            preferredFidelity: 'MEMORY',
        });

        const tagName = await autoProvider.CheckpointStep(handle, 'Step_01/Verify');
        expect(tagName).toMatch(/^step-run-turbo-step-01-verify-[0-9a-f]{8}$/);
        expect(autoClient.SuspendActor).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }), {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        expect(autoClient.CreateTag).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }), tagName);
        await autoProvider.Finalize(handle, 'success');
    });

    it('honors warmIdleTtlSeconds (0 = immediate suspend, >0 = deferred async suspend cancelled on re-acquire)', async () => {
        vi.useFakeTimers();
        const existingActor: SubstrateActor = {
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }) },
            state: 'SUSPENDED',
        };
        const client = createMockControlClient([existingActor]);
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 5 },
            controlClient: client,
            actorRegistry: registry,
        });

        const h1 = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-ttl-1' },
            { NetworkPolicy: 'none' },
        );
        await provider.Finalize(h1, 'success');
        // Still warm — SuspendActor has not fired yet.
        expect(client.SuspendActor).not.toHaveBeenCalled();

        // Re-acquiring before 5s cancels the idle timer.
        await vi.advanceTimersByTimeAsync(2000);
        const h2 = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-ttl-2' },
            { NetworkPolicy: 'none' },
        );
        await vi.advanceTimersByTimeAsync(4000);
        expect(client.SuspendActor).not.toHaveBeenCalled();

        // Finalizing h2 schedules a fresh 5s idle suspend.
        await provider.Finalize(h2, 'success');
        await vi.advanceTimersByTimeAsync(5000);
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }), {
            durabilityMode: 'DURABILITY_MODE_ASYNCHRONOUS',
        });
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }))?.Status).toBe('Suspended');
        provider.Dispose();
    });

    it('rejects invalid warmIdleTtlSeconds', async () => {
        const client = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        await expect(
            provider.Provision(
                { Scope: 'run', AgentId: 'a', RunId: 'r-bad-ttl' },
                { substrate: { warmIdleTtlSeconds: -1 } },
            ),
        ).rejects.toThrow(/Invalid Substrate warmIdleTtlSeconds/);
    });

    it('reuses existing durable actor without recreating, suspends immediately when warmIdleTtlSeconds=0, reverts on cancel, and never throws', async () => {
        const existingActor: SubstrateActor = {
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }) },
            state: 'SUSPENDED',
        };
        const client = createMockControlClient([existingActor]);
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 0 },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle1 = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-456' },
            { NetworkPolicy: 'none' },
        );
        expect(handle1.Ephemeral).toBe(false);
        expect(client.calls.map((c) => c.method)).toEqual(['GetActor', 'GetActorTemplate', 'ResumeActor']);

        await provider.Finalize(handle1, 'success');
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }));
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }))?.Status).toBe('Suspended');

        const handle2 = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-457' },
            { NetworkPolicy: 'none' },
        );
        await provider.Finalize(handle2, 'cancelled');
        expect(client.RevertActor).toHaveBeenCalledWith('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }));
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'r' }))?.Status).toBe('Cancelled');

        // Finalize must never throw even if control plane returns an error
        const handle3 = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-458' },
            { NetworkPolicy: 'none' },
        );
        vi.mocked(client.SuspendActor).mockRejectedValueOnce(new Error('network down'));
        await expect(provider.Finalize(handle3, 'success')).resolves.toBeUndefined();
    });

    it('rejects a competing durable acquisition in fail mode and prevents stale finalize from suspending another run', async () => {
        const client = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 0 },
            controlClient: client,
            actorRegistry: registry,
        });

        const key = {
            Scope: 'agent' as const,
            AgentId: 'agent-1',
            RunId: 'run-a',
        };

        const handleA = await provider.Provision(key, { Concurrency: 'fail' });
        try {
            await expect(
                provider.Provision({ ...key, RunId: 'run-b' }, { Concurrency: 'fail' }),
            ).rejects.toThrow(/locked by run 'run-a'/);
        } finally {
            await provider.Finalize(handleA, 'success');
        }

        // Now Run B acquires the workspace; a stale duplicate Finalize(handleA) must NOT touch Run B.
        const handleB = await provider.Provision({ ...key, RunId: 'run-b' }, { Concurrency: 'fail' });
        const suspendCountBefore = vi.mocked(client.SuspendActor).mock.calls.length;
        await provider.Finalize(handleA, 'success');
        expect(vi.mocked(client.SuspendActor).mock.calls.length).toBe(suspendCountBefore);
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'agent-1', RunId: 'r' }))?.Status).toBe('Running');
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'agent-1', RunId: 'r' }))?.RunId).toBe('run-b');

        await provider.Finalize(handleB, 'success');
    });

    it('queues competing durable acquisitions in queue mode until the active holder finalizes', async () => {
        const client = createMockControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 0 },
            controlClient: client,
            actorRegistry: registry,
        });

        const key = { Scope: 'agent' as const, AgentId: 'agent-q', RunId: 'run-1' };
        const handle1 = await provider.Provision(key, { Concurrency: 'queue' });

        let run2Acquired = false;
        const run2Promise = provider
            .Provision({ ...key, RunId: 'run-2' }, { Concurrency: 'queue' })
            .then((h) => {
                run2Acquired = true;
                return h;
            });

        await Promise.resolve();
        expect(run2Acquired).toBe(false);

        await provider.Finalize(handle1, 'success');
        const handle2 = await run2Promise;
        expect(run2Acquired).toBe(true);
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'agent-q', RunId: 'r' }))?.RunId).toBe('run-2');
        await provider.Finalize(handle2, 'success');
    });

    it('cleans up a newly created actor when resume or egress policy fails, but preserves pre-existing durable actors', async () => {
        // Case 1: Newly created actor fails during ResumeActor -> DeleteActor called once
        const client1 = createMockControlClient();
        vi.mocked(client1.ResumeActor).mockRejectedValueOnce(new Error('resume failed'));

        const provider1 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client1,
            actorRegistry: registry,
        });

        await expect(
            provider1.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-fail-resume' }, {}),
        ).rejects.toThrow('resume failed');
        expect(client1.DeleteActor).toHaveBeenCalledOnce();
        expect(registry.GetActiveLease('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-fail-resume' }))).toBeUndefined();

        // Case 2: Newly created actor fails during CreateActorEgressPolicy -> DeleteActor called once
        const client2 = createMockControlClient();
        vi.mocked(client2.CreateActorEgressPolicy).mockRejectedValueOnce(new Error('egress failed'));
        const provider2 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client2,
            actorRegistry: registry,
        });
        await expect(
            provider2.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-fail-egress' }, {}),
        ).rejects.toThrow('egress failed');
        expect(client2.DeleteActor).toHaveBeenCalledOnce();

        // Case 3: Pre-existing durable actor fails during ResumeActor -> DeleteActor NOT called
        const existingDurable: SubstrateActor = {
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'a', UserId: 'u1', RunId: 'r' }) },
            state: 'SUSPENDED',
        };
        const client3 = createMockControlClient([existingDurable]);
        vi.mocked(client3.ResumeActor).mockRejectedValueOnce(new Error('transient resume failure'));
        const provider3 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client3,
            actorRegistry: registry,
        });
        await expect(
            provider3.Provision({ Scope: 'agent-user', AgentId: 'a', UserId: 'u1', RunId: 'r-durable' }, {}),
        ).rejects.toThrow('transient resume failure');
        expect(client3.DeleteActor).not.toHaveBeenCalled();
    });
});

describe('HttpSubstrateControlClient wire schema (ateapi.v1)', () => {
    it('emits ObjectRef fields, serializes template preferredFidelity, rejects CreateActor preferredFidelity, and maps egress/tag/suspend', async () => {
        const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
        const mockFetch: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const rawBody = typeof init?.body === 'string' ? init.body : '{}';
            sent.push({ url: String(url), body: JSON.parse(rawBody) as Record<string, unknown> });
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const client = new HttpSubstrateControlClient({
            baseUrl: 'http://127.0.0.1:8080/',
            fetchImpl: mockFetch,
        });

        // CreateActorTemplate serializes DISK -> SNAPSHOT_FIDELITY_ROOTFS and MEMORY -> SNAPSHOT_FIDELITY_MEMORY
        await client.CreateActorTemplate({
            atespace: 'mj-default',
            name: 'mj-disk-template',
            image: 'localhost:5001/mj-harness-sandbox@sha256:1111',
            preferredFidelity: 'DISK',
        });
        await client.CreateActorTemplate({
            atespace: 'mj-default',
            name: 'mj-mem-template',
            image: 'localhost:5001/mj-harness-sandbox@sha256:1111',
            preferredFidelity: 'MEMORY',
        });
        expect(sent[0].url).toBe('http://127.0.0.1:8080/substrate.ateapi.v1.Control/CreateActorTemplate');
        expect((sent[0].body.actorTemplate as Record<string, unknown>).snapshotConfig).toEqual({
            preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS',
        });
        expect((sent[1].body.actorTemplate as Record<string, unknown>).snapshotConfig).toEqual({
            preferredFidelity: 'SNAPSHOT_FIDELITY_MEMORY',
        });

        // Direct CreateActor with preferredFidelity must reject explicitly rather than silently dropping it
        await expect(
            client.CreateActor({
                atespace: 'mj-default',
                name: 'run-bad',
                actorTemplateName: 'mj-harness-sandbox',
                preferredFidelity: 'MEMORY',
            }),
        ).rejects.toThrow(/does not accept per-actor preferredFidelity/);

        await client.CreateActor({
            atespace: 'mj-default',
            name: 'run-1',
            actorTemplateName: 'mj-harness-sandbox',
            sourceTagName: 'golden-v1',
        });
        expect(sent[2].url).toBe('http://127.0.0.1:8080/substrate.ateapi.v1.Control/CreateActor');
        expect(sent[2].body).toEqual({
            actor: {
                metadata: { atespace: 'mj-default', name: 'run-1' },
                actorTemplate: { atespace: 'mj-default', name: 'mj-harness-sandbox' },
                sourceTag: { atespace: 'mj-default', name: 'golden-v1' },
            },
        });

        const rules = CompileSubstrateEgressRules({
            networkPolicy: 'allowlist',
            allowedHosts: ['api.github.com'],
        });
        await client.CreateActorEgressPolicy('mj-default', 'run-1', rules);
        expect(sent[3].url).toBe(
            'http://127.0.0.1:8080/substrate.ateapi.v1.Control/CreateActorEgressPolicy',
        );
        expect(sent[3].body).toEqual({
            actor: { atespace: 'mj-default', name: 'run-1' },
            egressPolicy: {
                metadata: { atespace: 'mj-default', name: 'default' },
                rules,
            },
        });

        await client.CreateTag('mj-default', 'run-1', 'step-1');
        expect(sent[4].url).toBe('http://127.0.0.1:8080/substrate.ateapi.v1.Control/CreateTag');
        expect(sent[4].body).toEqual({
            tag: {
                metadata: { atespace: 'mj-default', name: 'step-1' },
                scope: 'TAG_SCOPE_ATESPACE',
                sourceActor: { atespace: 'mj-default', name: 'run-1' },
            },
        });

        await client.SuspendActor('mj-default', 'run-1', {
            durabilityMode: 'DURABILITY_MODE_SYNCHRONOUS',
        });
        expect(sent[5].url).toBe('http://127.0.0.1:8080/substrate.ateapi.v1.Control/SuspendActor');
        expect(sent[5].body).toEqual({
            actor: { atespace: 'mj-default', name: 'run-1' },
            options: { mode: 'DURABILITY_MODE_SYNCHRONOUS' },
        });
    });
});

describe('SubstrateExecExecutor', () => {
    it('streams NDJSON stdout/stderr/exit over atenet-router with ate-target-actor header', async () => {
        const ndjson = [
            JSON.stringify({ type: 'stdout', data: 'line-1' }),
            JSON.stringify({ type: 'stderr', data: 'warn-1' }),
            JSON.stringify({ type: 'stdout', data: 'line-2' }),
            JSON.stringify({ type: 'exit', code: 0 }),
        ].join('\n') + '\n';

        const mockFetch: typeof fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
            const headers = init?.headers as Record<string, string>;
            expect(headers['ate-target-actor']).toBe('mj-test/run-1');
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(ndjson));
                    controller.close();
                },
            });
            return new Response(stream, { status: 200 });
        });

        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://127.0.0.1:8000',
            atespace: 'mj-test',
            actorName: 'run-1',
            fetchImpl: mockFetch,
        });

        const proc = executor.Run({
            Command: 'echo',
            Args: ['hello'],
            Environment: { ANTHROPIC_API_KEY: 'ate-placeholder' },
        });

        const out: string[] = [];
        const err: string[] = [];
        await Promise.all([
            (async () => {
                for await (const line of proc.Stdout) out.push(line);
            })(),
            (async () => {
                for await (const line of proc.Stderr) err.push(line);
            })(),
        ]);

        expect(out).toEqual(['line-1', 'line-2']);
        expect(err).toEqual(['warn-1']);
        expect(await proc.ExitCode).toBe(0);
    });

    it('delivers oversized prompts written to Stdin intact in the POST /v1/exec request body', async () => {
        const oversizedPrompt = 'A'.repeat(200_000) + '::TAIL_MARKER';
        let capturedBody: Record<string, unknown> | null = null;

        const mockFetch: typeof fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
            capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            const body = JSON.stringify({ type: 'stdout', data: 'ok' }) + '\n' + JSON.stringify({ type: 'exit', code: 0 }) + '\n';
            return new Response(body, { status: 200 });
        });

        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://127.0.0.1:8000',
            atespace: 'mj-test',
            actorName: 'run-stdin',
            fetchImpl: mockFetch,
        });

        const proc = executor.Run({
            Command: 'claude',
            Args: ['-p'],
            Environment: {},
        });
        expect(proc.Stdin).toBeDefined();
        proc.Stdin!.end(oversizedPrompt);

        expect(await proc.ExitCode).toBe(0);
        expect(capturedBody).not.toBeNull();
        expect(capturedBody!.stdin).toBe(oversizedPrompt);
    });

    it('does not report success when response body is empty or truncated without a terminal exit frame', async () => {
        // Truncated stream without exit frame
        const truncatedExecutor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => new Response('{"type":"stdout","data":"partial"}\n'),
        });

        const truncatedProc = truncatedExecutor.Run({
            Command: 'echo',
            Args: [],
            Environment: {},
        });
        const truncatedErr: string[] = [];
        for await (const line of truncatedProc.Stderr) truncatedErr.push(line);
        expect(await truncatedProc.ExitCode).not.toBe(0);
        expect(await truncatedProc.ExitCode).toBeNull();
        expect(truncatedErr.some((l) => l.includes('terminal exit frame'))).toBe(true);

        // Empty body (null ReadableStream)
        const emptyExecutor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => new Response(null, { status: 200 }),
        });
        const emptyProc = emptyExecutor.Run({
            Command: 'echo',
            Args: [],
            Environment: {},
        });
        const emptyErr: string[] = [];
        for await (const line of emptyProc.Stderr) emptyErr.push(line);
        expect(await emptyProc.ExitCode).not.toBe(0);
        expect(await emptyProc.ExitCode).toBeNull();
        expect(emptyErr.some((l) => l.includes('empty response body'))).toBe(true);
    });

    it('resolves ExitCode to null on non-2xx HTTP response (e.g. 503)', async () => {
        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => new Response('upstream unavailable', { status: 503, statusText: 'Service Unavailable' }),
        });

        const proc = executor.Run({
            Command: 'echo',
            Args: ['hi'],
            Environment: {},
        });
        const err: string[] = [];
        for await (const line of proc.Stderr) err.push(line);

        expect(await proc.ExitCode).toBeNull();
        expect(err.some((l) => l.includes('503'))).toBe(true);
    });
});


describe('Round 2/3 regressions (#7312)', () => {
    it('P1-02: rejects a malformed stream after an apparent exit', async () => {
        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => new Response('{"type":"exit","code":0}\n{'),
        });

        const proc = executor.Run({
            Command: 'echo',
            Args: [],
            Environment: {},
        });

        expect(await proc.ExitCode).not.toBe(0);
        expect(await proc.ExitCode).toBeNull();
    });

    it('P1-02: BaseCliHarnessAdapter never reports turn-complete when transport exit is missing or non-zero', async () => {
        const codexCompleteLine = JSON.stringify({
            type: 'item.completed',
            item: { type: 'agent_message', text: 'looks done' },
        });
        const turnCompletedLine = JSON.stringify({ type: 'turn_complete', usage: { input_tokens: 10, output_tokens: 5 } });

        for (const ndjson of [
            // Missing transport exit frame after CLI turn.completed
            `${JSON.stringify({ type: 'stdout', data: codexCompleteLine })}\n${JSON.stringify({ type: 'stdout', data: turnCompletedLine })}\n`,
            // Non-zero exit code 5 after CLI turn.completed
            `${JSON.stringify({ type: 'stdout', data: codexCompleteLine })}\n${JSON.stringify({ type: 'stdout', data: turnCompletedLine })}\n${JSON.stringify({ type: 'exit', code: 5 })}\n`,
        ]) {
            const executor = new SubstrateExecExecutor({
                routerBaseUrl: 'http://mock.invalid',
                atespace: 'test',
                actorName: 'actor',
                fetchImpl: async () => new Response(ndjson, { status: 200 }),
            });
            const adapter = new CodexAdapter();
            await adapter.StartSession({
                WorkspacePath: '/workspace',
                Environment: {},
                Executor: executor,
            });
            const events: Array<{ Type: string }> = [];
            for await (const ev of adapter.RunTurn('hi')) {
                events.push(ev);
            }
            expect(events.some((e) => e.Type === 'turn-complete')).toBe(false);
            expect(events.some((e) => e.Type === 'session-error')).toBe(true);
        }
    });

    it('P2-N01: rejects writes to Stdin attempted after HTTP request dispatch', async () => {
        let resolveFetch!: () => void;
        const fetchGate = new Promise<void>((r) => {
            resolveFetch = r;
        });
        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => {
                resolveFetch();
                return new Response('{"type":"exit","code":0}\n', { status: 200 });
            },
        });
        const proc = executor.Run({ Command: 'echo', Args: [], Environment: {} });
        await fetchGate;

        const writeErr = await new Promise<Error | null>((resolve) => {
            proc.Stdin!.write('late bytes', (err) => resolve(err ?? null));
        });
        expect(writeErr).toBeInstanceOf(Error);
        expect(writeErr?.message).toContain('already been dispatched');
        await proc.ExitCode;
    });

    it('P1-03: coordinates idle timers across provider instances and prevents idle suspend from racing acquisition', async () => {
        vi.useFakeTimers();
        try {
            const registry = SubstrateActorRegistry.CreateIsolatedInstance();
            let releaseSuspend!: () => void;
            let remoteState: 'RUNNING' | 'SUSPENDED' = 'SUSPENDED';

            const client = createMockControlClient([
                { metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'agent', AgentId: 'race', RunId: 'r' }) }, state: 'ACTOR_STATE_SUSPENDED' },
            ]);
            vi.mocked(client.ResumeActor).mockImplementation(async (atespace, name) => {
                remoteState = 'RUNNING';
                return { metadata: { atespace, name }, status: { state: 'ACTOR_STATE_RUNNING' }, state: 'ACTOR_STATE_RUNNING' };
            });
            vi.mocked(client.SuspendActor).mockImplementation(async (atespace, name) => {
                await new Promise<void>((r) => {
                    releaseSuspend = r;
                });
                remoteState = 'SUSPENDED';
                return { metadata: { atespace, name }, status: { state: 'ACTOR_STATE_SUSPENDED' }, state: 'ACTOR_STATE_SUSPENDED' };
            });

            // Provider A schedules short 2s TTL; Provider B re-acquires and schedules 10s TTL.
            const providerA = new SubstrateSandboxProvider({
                defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 2 },
                controlClient: client,
                actorRegistry: registry,
            });
            const providerB = new SubstrateSandboxProvider({
                defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 10 },
                controlClient: client,
                actorRegistry: registry,
            });

            const hA = await providerA.Provision({ Scope: 'agent', AgentId: 'race', RunId: 'r-a' }, {});
            await providerA.Finalize(hA, 'success');

            const hB = await providerB.Provision({ Scope: 'agent', AgentId: 'race', RunId: 'r-b' }, {});
            await providerB.Finalize(hB, 'success');

            // At t=3s, providerA's old 2s timer must NOT fire because providerB replaced it with 10s!
            await vi.advanceTimersByTimeAsync(3_000);
            expect(client.SuspendActor).not.toHaveBeenCalled();

            // At t=10s, idle suspend begins and holds the maintenance lease while in flight.
            await vi.advanceTimersByTimeAsync(7_000);
            expect(client.SuspendActor).toHaveBeenCalledTimes(1);

            // Run C tries to acquire while idle suspend is mid-flight -> must queue until SuspendActor finishes, then Resume!
            let runCResolved = false;
            const runCPromise = providerB
                .Provision({ Scope: 'agent', AgentId: 'race', RunId: 'r-c' }, { Concurrency: 'queue' })
                .then((h) => {
                    runCResolved = true;
                    return h;
                });
            await Promise.resolve();
            expect(runCResolved).toBe(false);

            releaseSuspend();
            const hC = await runCPromise;
            expect(runCResolved).toBe(true);
            expect(remoteState).toBe('RUNNING');
            expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'agent', AgentId: 'race', RunId: 'r' }))?.Status).toBe('Running');

            await providerB.Finalize(hC, 'cancelled');
            providerB.Dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('P1-04: rolls back registry binding when executorFactory throws and retains recoverable cleanup state when ephemeral DeleteActor fails', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const client = createMockControlClient();
        const failingProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
            executorFactory: () => {
                throw new Error('executor factory boom');
            },
        });

        await expect(
            failingProvider.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-exec-fail' }, {}),
        ).rejects.toThrow('executor factory boom');
        expect(client.DeleteActor).toHaveBeenCalledOnce();
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-exec-fail' }))).toBeUndefined();
        expect(registry.GetActiveLease('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-exec-fail' }))).toBeUndefined();

        // Ephemeral DeleteActor failure retains pending cleanup until reconciliation succeeds
        const client2 = createMockControlClient();
        const provider2 = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client2,
            actorRegistry: registry,
        });
        const handle = await provider2.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-del-fail' }, {});
        vi.mocked(client2.DeleteActor).mockRejectedValueOnce(new Error('503 unavailable'));
        await provider2.Finalize(handle, 'success');

        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-del-fail' }))?.Status).toBe('Failed');
        expect(provider2.GetPendingCleanups()).toHaveLength(1);

        const rec = await provider2.ReconcilePendingCleanups();
        expect(rec).toEqual({ Reconciled: 1, Remaining: 0 });
        expect(registry.Lookup('mj-test', BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-del-fail' }))).toBeUndefined();
    });

    it('P1-05: validates template fidelity on pre-existing actors and rejects templates with missing fidelity field', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const existingRootfsActor: SubstrateActor = {
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'a', UserId: 'u1', RunId: 'r' }) },
            actorTemplate: { atespace: 'mj-test', name: 'tmpl-rootfs' },
            status: { state: 'ACTOR_STATE_SUSPENDED' },
        };
        const client = createMockControlClient(
            [existingRootfsActor],
            [
                {
                    metadata: { atespace: 'mj-test', name: 'tmpl-rootfs' },
                    snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                },
                {
                    metadata: { atespace: 'mj-test', name: 'tmpl-omitted' },
                    snapshotConfig: {},
                },
            ],
        );

        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        // Pre-existing ROOTFS actor rejects MEMORY request
        await expect(
            provider.Provision(
                { Scope: 'agent-user', AgentId: 'a', UserId: 'u1', RunId: 'r-1' },
                { substrate: { preferredFidelity: 'MEMORY' } },
            ),
        ).rejects.toThrow(/conflicts with requested preferredFidelity=MEMORY/);

        // Template with omitted snapshotConfig.preferredFidelity rejects DISK request
        await expect(
            provider.Provision(
                { Scope: 'run', AgentId: 'a', RunId: 'r-2' },
                { substrate: { actorTemplateName: 'tmpl-omitted', preferredFidelity: 'DISK' } },
            ),
        ).rejects.toThrow(/omits snapshotConfig\.preferredFidelity/);
    });

    it('P0-04 (Astra §7): keeps a reacquired actor during cleanup', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const client = createMockControlClient();
        const options = { controlClient: client, actorRegistry: registry };
        const key = { Scope: 'agent', AgentId: 'a', RunId: 'r1' } as const;

        vi.mocked(client.DeleteActor).mockRejectedValueOnce(new Error('503'));

        const bad = new SubstrateSandboxProvider({
            ...options,
            executorFactory: () => {
                throw Error('setup');
            },
        });

        await expect(bad.Provision(key, {})).rejects.toThrow('setup');

        const p = new SubstrateSandboxProvider(options);
        const h = await p.Provision({ ...key, RunId: 'r2' }, {});

        await p.ReconcilePendingCleanups();

        expect(client.DeleteActor).toHaveBeenCalledTimes(1);
        await p.Finalize(h, 'success');
    });

    it('P1-03: forwards AbortSignal to queued Provision() and isolates Dispose() per provider instance', async () => {
        vi.useFakeTimers();
        try {
            const registry = SubstrateActorRegistry.CreateIsolatedInstance();
            const client = createMockControlClient();
            const p1 = new SubstrateSandboxProvider({
                defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 5 },
                controlClient: client,
                actorRegistry: registry,
            });
            const p2 = new SubstrateSandboxProvider({
                defaults: { atespace: 'mj-test', warmIdleTtlSeconds: 5 },
                controlClient: client,
                actorRegistry: registry,
            });

            // 1. AbortSignal cancels queued Provision() without hanging
            const key = { Scope: 'agent' as const, AgentId: 'abort-agent', RunId: 'r1' };
            const h1 = await p1.Provision(key, { Concurrency: 'queue' });
            const ac = new AbortController();
            const queuedPromise = p2.Provision({ ...key, RunId: 'r2' }, { Concurrency: 'queue', AbortSignal: ac.signal });
            ac.abort();
            await expect(queuedPromise).rejects.toThrow(/cancelled/i);
            await p1.Finalize(h1, 'success');

            // 2. Disposing p1 does NOT cancel p2's scheduled idle timer for a different actor
            const key2 = { Scope: 'agent' as const, AgentId: 'other-agent', RunId: 'r3' };
            const h2 = await p2.Provision(key2, {});
            await p2.Finalize(h2, 'success');
            p1.Dispose();

            await vi.advanceTimersByTimeAsync(5000);
            expect(client.SuspendActor).toHaveBeenCalledWith(
                'mj-test',
                BuildSubstrateActorName(key2),
                { durabilityMode: 'DURABILITY_MODE_ASYNCHRONOUS' },
            );
            p2.Dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('P1-05: rejects explicit preferredFidelity when ActorTemplate lookup returns null without actorTemplateImage', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const client = createMockControlClient([], []);
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'missing-tpl' },
            controlClient: client,
            actorRegistry: registry,
        });

        await expect(
            provider.Provision(
                { Scope: 'run', AgentId: 'a', RunId: 'r-null-tpl' },
                { substrate: { preferredFidelity: 'DISK' } },
            ),
        ).rejects.toThrow(/was not found/);
    });

    it('P2-N01: rejects Stdin.end(payload) attempted after HTTP request dispatch', async () => {
        let resolveFetch!: () => void;
        const fetchGate = new Promise<void>((r) => {
            resolveFetch = r;
        });
        const executor = new SubstrateExecExecutor({
            routerBaseUrl: 'http://mock.invalid',
            atespace: 'test',
            actorName: 'actor',
            fetchImpl: async () => {
                resolveFetch();
                return new Response('{"type":"exit","code":0}\n', { status: 200 });
            },
        });
        const proc = executor.Run({ Command: 'cat', Args: [], Environment: {} });
        await fetchGate;

        const stdin = proc.Stdin;
        expect(stdin).toBeDefined();
        if (!stdin) {
            throw new Error('Expected Stdin stream');
        }
        const errPromise = new Promise<Error>((resolve) => {
            stdin.once('error', (err) => resolve(err));
        });
        stdin.end('late payload after dispatch');
        const err = await errPromise;
        expect(err.message).toMatch(/after the execution request has already been dispatched/);
        await proc.ExitCode;
    });

    it('P2-N06: distinguishes hyphen-boundary workspace tuples and truncated-vs-literal IDs', () => {
        const left = BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'a-b', UserId: 'c', RunId: 'r1' });
        const right = BuildSubstrateActorName({ Scope: 'agent-user', AgentId: 'a', UserId: 'b-c', RunId: 'r1' });
        expect(left).not.toBe(right);
        expect(left.length).toBeLessThanOrEqual(63);
        expect(right.length).toBeLessThanOrEqual(63);

        const longId = BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'x'.repeat(60) });
        const strippedPrefix = longId.replace(/^run-/, '');
        const literalAlias = BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: strippedPrefix });
        expect(longId).not.toBe(literalAlias);
    });
});


describe('Round 5 regressions (#7312 — Astra R4)', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = SubstrateActorRegistry.CreateIsolatedInstance();
    });

    it('retains a workspace recovered by another registry', async () => {
        const client = createMockControlClient();
        const key = { Scope: 'agent', AgentId: 'a', RunId: 'r1' } as const;
        const first = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
            executorFactory: () => {
                throw Error('setup');
            },
        });

        vi.mocked(client.DeleteActor).mockRejectedValueOnce(Error('503'));
        await expect(first.Provision(key, {})).rejects.toThrow('setup');

        const next = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });
        const h = await next.Provision({ ...key, RunId: 'r2' }, {});

        await first.ReconcilePendingCleanups();
        expect(client.DeleteActor).toHaveBeenCalledTimes(1);
        await next.Finalize(h, 'success');
    });

    it('P0-04: never deletes a replacement actor incarnation with a different UID under the same name', async () => {
        const client = createMockControlClient();
        const key = { Scope: 'run', AgentId: 'a', RunId: 'r-replace' } as const;
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        vi.mocked(client.ResumeActor).mockRejectedValueOnce(new Error('resume boom'));
        vi.mocked(client.DeleteActor).mockRejectedValueOnce(new Error('503 delete'));
        await expect(provider.Provision(key, {})).rejects.toThrow('resume boom');

        // Simulate remote actor replaced by a brand-new incarnation under the same name
        const actorName = BuildSubstrateActorName(key);
        client.actors.set(`mj-test/${actorName}`, {
            metadata: { atespace: 'mj-test', name: actorName, uid: 'uid-replacement-99', version: 1 },
            status: { state: 'ACTOR_STATE_SUSPENDED' },
            state: 'SUSPENDED',
        });

        await provider.ReconcilePendingCleanups();
        expect(client.DeleteActor).toHaveBeenCalledTimes(1);
        expect(client.actors.get(`mj-test/${actorName}`)?.metadata.uid).toBe('uid-replacement-99');
        expect(provider.GetPendingCleanups()).toHaveLength(0);
    });

    it('P1-04: retains unresolved pending cleanup when a subsequent reacquisition attempt fails', async () => {
        const client = createMockControlClient();
        const key = { Scope: 'run', AgentId: 'a', RunId: 'r-failed-reacq' } as const;
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        // Initial creation fails resume AND compensating delete -> pending cleanup recorded
        vi.mocked(client.ResumeActor).mockRejectedValueOnce(new Error('resume 1 failed'));
        vi.mocked(client.DeleteActor).mockRejectedValueOnce(new Error('503 delete 1'));
        await expect(provider.Provision(key, {})).rejects.toThrow('resume 1 failed');
        expect(provider.GetPendingCleanups()).toHaveLength(1);

        // Second reacquisition attempt also fails -> must NOT discard the unresolved pending cleanup
        vi.mocked(client.ResumeActor).mockRejectedValueOnce(new Error('resume 2 failed'));
        await expect(provider.Provision(key, {})).rejects.toThrow('resume 2 failed');
        expect(provider.GetPendingCleanups()).toHaveLength(1);

        // Now reconciliation succeeds and deletes the orphaned actor
        const result = await provider.ReconcilePendingCleanups();
        expect(result.Reconciled).toBe(1);
        expect(result.Remaining).toBe(0);
        expect(client.DeleteActor).toHaveBeenCalledTimes(2);
    });

    it('P0-04: HttpSubstrateControlClient serializes DeleteOptions uid and version preconditions', async () => {
        const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
        const mockFetch: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const rawBody = typeof init?.body === 'string' ? init.body : '{}';
            sent.push({ url: String(url), body: JSON.parse(rawBody) as Record<string, unknown> });
            return new Response(JSON.stringify({}), { status: 200 });
        });
        const client = new HttpSubstrateControlClient({ baseUrl: 'http://127.0.0.1:8080', fetchImpl: mockFetch });
        await client.DeleteActor('mj-default', 'run-1', { uid: 'actor-uid-42', version: 7 });
        expect(sent[0].url).toBe('http://127.0.0.1:8080/substrate.ateapi.v1.Control/DeleteActor');
        expect(sent[0].body).toEqual({
            actor: { atespace: 'mj-default', name: 'run-1' },
            options: { uid: 'actor-uid-42', version: 7 },
        });
    });

    it('P1-05: validates effective default DISK fidelity when template lookup is absent or returns null (new & existing actors)', async () => {
        const emptyTplClient = createMockControlClient([], []);
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'missing-tpl' },
            controlClient: emptyTplClient,
            actorRegistry: registry,
        });
        await expect(
            provider.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-implicit-disk-new' }, {}),
        ).rejects.toThrow(/was not found/);

        // Existing actor whose template lookup returns null also rejects implicit DISK fidelity
        const existingKey = { Scope: 'agent', AgentId: 'existing-null-tpl', RunId: 'r1' } as const;
        const existingClient = createMockControlClient(
            [
                {
                    metadata: { atespace: 'mj-test', name: BuildSubstrateActorName(existingKey) },
                    actorTemplate: { atespace: 'mj-test', name: 'missing-tpl' },
                    state: 'SUSPENDED',
                },
            ],
            [],
        );
        const existingProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'missing-tpl' },
            controlClient: existingClient,
            actorRegistry: registry,
        });
        await expect(existingProvider.Provision(existingKey, {})).rejects.toThrow(/was not found/);

        // Control client without GetActorTemplate method also rejects implicit DISK fidelity
        const noLookupClient: ISubstrateControlClient = {
            GetActor: emptyTplClient.GetActor,
            CreateActor: emptyTplClient.CreateActor,
            ResumeActor: emptyTplClient.ResumeActor,
            SuspendActor: emptyTplClient.SuspendActor,
            RevertActor: emptyTplClient.RevertActor,
            DeleteActor: emptyTplClient.DeleteActor,
            CreateActorEgressPolicy: emptyTplClient.CreateActorEgressPolicy,
            CreateTag: emptyTplClient.CreateTag,
        };
        const noLookupProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: noLookupClient,
            actorRegistry: registry,
        });
        await expect(
            noLookupProvider.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-no-lookup' }, {}),
        ).rejects.toThrow(/does not implement GetActorTemplate/);
    });

    it('P1-03: enforces fail-closed distributed coordination mode and coordinates across isolated registries via workspaceCoordinator', async () => {
        expect(
            () =>
                new SubstrateSandboxProvider({
                    coordinationMode: 'distributed',
                    actorRegistry: registry,
                }),
        ).toThrow(/requires a workspaceCoordinator/);

        const locks = new Set<string>();
        const sharedCoordinator = {
            Acquire: vi.fn(async (atespace: string, actorName: string, _runId: string, concurrency: 'queue' | 'fail') => {
                const k = `${atespace}/${actorName}`;
                if (locks.has(k) && concurrency === 'fail') {
                    throw new Error(`distributed lock held for ${k}`);
                }
                locks.add(k);
                return { LeaseToken: `${k}-token` };
            }),
            Release: vi.fn(async (atespace: string, actorName: string) => {
                locks.delete(`${atespace}/${actorName}`);
            }),
        };

        const client = createMockControlClient();
        const p1 = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
            coordinationMode: 'distributed',
            workspaceCoordinator: sharedCoordinator,
        });
        const p2 = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
            coordinationMode: 'distributed',
            workspaceCoordinator: sharedCoordinator,
        });

        const key = { Scope: 'agent', AgentId: 'dist-a', RunId: 'r1' } as const;
        const h1 = await p1.Provision(key, { Concurrency: 'fail' });
        await expect(p2.Provision({ ...key, RunId: 'r2' }, { Concurrency: 'fail' })).rejects.toThrow(
            /distributed lock held/,
        );
        await p1.Finalize(h1, 'success');

        const h2 = await p2.Provision({ ...key, RunId: 'r2' }, { Concurrency: 'fail' });
        await p2.Finalize(h2, 'success');
    });


    it('preserves an already-running recovery', async () => {
        const client = createMockControlClient();
        const key = { Scope: 'agent', AgentId: 'a', RunId: 'r1' } as const;
        const a = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: registry,
            executorFactory: () => {
                throw Error('setup');
            },
        });

        vi.mocked(client.DeleteActor).mockRejectedValueOnce(Error('503'));
        await expect(a.Provision(key, {})).rejects.toThrow('setup');

        // Upstream idempotent ResumeActor preserves the current version.
        vi.mocked(client.ResumeActor).mockImplementationOnce(
            async (ns, name) => client.actors.get(ns + '/' + name)!,
        );

        const b = new SubstrateSandboxProvider({
            controlClient: client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });
        const h = await b.Provision({ ...key, RunId: 'r2' }, {});
        await a.ReconcilePendingCleanups();

        expect(client.actors.size).toBe(1);
        await b.Finalize(h, 'success');
    });

    it('P1-03: distributed idle timer does not suspend workspace while another provider holds coordinator lease', async () => {
        vi.useFakeTimers();
        try {
            const locks = new Set<string>();
            const coordinator = {
                Acquire: vi.fn(async (ns: string, name: string, _runId: string, mode: 'queue' | 'fail') => {
                    const k = `${ns}/${name}`;
                    if (locks.has(k) && mode === 'fail') {
                        throw new Error('distributed lock held');
                    }
                    locks.add(k);
                    return { LeaseToken: `${k}-${locks.size}` };
                }),
                Release: vi.fn(async (ns: string, name: string) => {
                    locks.delete(`${ns}/${name}`);
                }),
            };
            const client = createMockControlClient();
            const pA = new SubstrateSandboxProvider({
                defaults: { warmIdleTtlSeconds: 2 },
                controlClient: client,
                actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
                coordinationMode: 'distributed',
                workspaceCoordinator: coordinator,
            });
            const pB = new SubstrateSandboxProvider({
                defaults: { warmIdleTtlSeconds: 10 },
                controlClient: client,
                actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
                coordinationMode: 'distributed',
                workspaceCoordinator: coordinator,
            });

            const key = { Scope: 'agent', AgentId: 'dist-idle', RunId: 'r1' } as const;
            const hA = await pA.Provision(key, {});
            await pA.Finalize(hA, 'success');

            // Provider B acquires the distributed lease before A's 2s idle timer fires
            const hB = await pB.Provision({ ...key, RunId: 'r2' }, {});
            await vi.advanceTimersByTimeAsync(2500);
            expect(client.SuspendActor).not.toHaveBeenCalled();

            await pB.Finalize(hB, 'success');
            pA.Dispose();
            pB.Dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('P1-04: retains updated cleanup compensation when a second failed provisioning attempt advances version before executor throws', async () => {
        const client = createMockControlClient();
        const key = { Scope: 'run', AgentId: 'a', RunId: 'r-mut-fail' } as const;
        let failExec = false;
        const p = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
            executorFactory: () => {
                if (failExec) throw new Error('exec fail 2');
                return { Run: vi.fn() };
            },
        });

        // Attempt 1: CreateActor (v1) -> ResumeActor fails -> DeleteActor fails 503
        vi.mocked(client.ResumeActor).mockRejectedValueOnce(new Error('resume 1'));
        vi.mocked(client.DeleteActor).mockRejectedValueOnce(new Error('503 del 1'));
        await expect(p.Provision(key, {})).rejects.toThrow('resume 1');
        expect(p.GetPendingCleanups()).toHaveLength(1);

        // Attempt 2: ResumeActor succeeds (advances version to v2), then executorFactory throws!
        failExec = true;
        await expect(p.Provision(key, {})).rejects.toThrow('exec fail 2');
        expect(p.GetPendingCleanups()).toHaveLength(1);

        // Reconcile deletes the stranded actor cleanly at v2!
        const rec = await p.ReconcilePendingCleanups();
        expect(rec).toEqual({ Reconciled: 1, Remaining: 0 });
        expect(client.actors.size).toBe(0);
    });

    it('P1-05: rejects auto-created ActorTemplate whose returned fidelity conflicts with implicit DISK', async () => {
        const client = createMockControlClient([], []);
        vi.mocked(client.CreateActorTemplate!).mockResolvedValueOnce({
            metadata: { atespace: 'mj-test', name: 'auto-mem-only' },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_MEMORY' },
        });
        const p = new SubstrateSandboxProvider({
            defaults: {
                atespace: 'mj-test',
                actorTemplateName: 'auto-mem-only',
                actorTemplateImage: 'localhost:5001/img@sha256:1234',
            },
            controlClient: client,
            actorRegistry: registry,
        });

        await expect(p.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-auto-mem' }, {})).rejects.toThrow(
            /conflicts with requested preferredFidelity=DISK/,
        );
        expect(client.CreateActor).not.toHaveBeenCalled();
    });

    it('P0-04: refuses to adopt replacement UID returned by ResumeActor and targets only created UID on compensation', async () => {
        const client = createMockControlClient();
        vi.mocked(client.CreateActor).mockResolvedValueOnce({
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-swap' }), uid: 'uid-A', version: 1 },
            status: { state: 'ACTOR_STATE_SUSPENDED' },
        });
        vi.mocked(client.ResumeActor).mockResolvedValueOnce({
            metadata: { atespace: 'mj-test', name: BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-swap' }), uid: 'uid-B', version: 2 },
            status: { state: 'ACTOR_STATE_RUNNING' },
        });
        const p = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        await expect(p.Provision({ Scope: 'run', AgentId: 'a', RunId: 'r-swap' }, {})).rejects.toThrow(
            /UID changed from 'uid-A' to 'uid-B'/,
        );
        expect(client.DeleteActor).toHaveBeenCalledWith(
            'mj-test',
            BuildSubstrateActorName({ Scope: 'run', AgentId: 'a', RunId: 'r-swap' }),
            { uid: 'uid-A', version: 1 },
        );
    });


    for (const race of [true, false]) {
        it('protects recovery, overlap=' + race, async () => {
            const c = createMockControlClient();
            const k = {
                Scope: 'agent',
                AgentId: 'recover' + race,
                RunId: 'a',
            } as const;

            const make = (bad: boolean) =>
                new SubstrateSandboxProvider({
                    controlClient: c,
                    actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
                    defaults: { warmIdleTtlSeconds: 0 },
                    executorFactory: bad
                        ? () => {
                              throw Error('setup');
                          }
                        : undefined,
                });

            const a = make(true);
            const b = make(false);

            vi.mocked(c.DeleteActor).mockRejectedValueOnce(Error('503'));
            await expect(a.Provision(k, {})).rejects.toThrow('setup');

            const recover = () => b.Provision({ ...k, RunId: 'b' }, {});

            if (race) {
                vi.mocked(c.ResumeActor).mockImplementationOnce(
                    async (ns, n) => c.actors.get(ns + '/' + n)!,
                );
                vi.mocked(c.GetActor).mockImplementationOnce(async (ns, n) => {
                    await recover();
                    return c.actors.get(ns + '/' + n)!;
                });
            } else {
                await b.Finalize(await recover(), 'success');
                await expect(a.Provision({ ...k, RunId: 'c' }, {})).rejects.toThrow('setup');
            }

            await a.ReconcilePendingCleanups();
            expect(c.actors.size).toBe(1);
        });
    }

    it('unidentified creation cannot transfer ownership', async () => {
        const c = createMockControlClient();
        const metadata = {
            atespace: 'mj-default',
            name: 'a',
            version: 1,
        };

        vi.mocked(c.CreateActor).mockResolvedValueOnce({ metadata });
        vi.mocked(c.ResumeActor).mockResolvedValueOnce({
            metadata: { ...metadata, uid: 'B', version: 2 },
        });

        const p = new SubstrateSandboxProvider({
            controlClient: c,
            actorRegistry: registry,
            executorFactory: () => {
                throw Error('setup');
            },
        });

        await p
            .Provision(
                {
                    Scope: 'run',
                    AgentId: 'a',
                    RunId: 'unidentified',
                },
                {},
            )
            .catch(() => {});

        expect(c.DeleteActor).not.toHaveBeenCalled();
    });


    it('P0-04 (R7): fences in-flight reconciliation DeleteActor when recovery runs during DeleteActor', async () => {
        const c = createMockControlClient();
        const k = { Scope: 'agent', AgentId: 'recover-in-delete', RunId: 'a' } as const;
        const make = (bad: boolean) =>
            new SubstrateSandboxProvider({
                controlClient: c,
                actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
                defaults: { warmIdleTtlSeconds: 0 },
                executorFactory: bad
                    ? () => {
                          throw Error('setup');
                      }
                    : undefined,
            });

        const a = make(true);
        const b = make(false);
        const originalDelete = c.DeleteActor;

        vi.mocked(c.DeleteActor).mockRejectedValueOnce(Error('503'));
        await expect(a.Provision(k, {})).rejects.toThrow('setup');

        const recover = () => b.Provision({ ...k, RunId: 'b' }, {});
        vi.mocked(c.ResumeActor).mockImplementationOnce(async (ns, n) => c.actors.get(ns + '/' + n)!);
        vi.mocked(c.DeleteActor).mockImplementationOnce(async (...args) => {
            const recoveredHandle = await recover();
            void recoveredHandle;
            return originalDelete(...args);
        });

        await a.ReconcilePendingCleanups();
        expect(c.actors.size).toBe(1);
    });

    it('P0-04 (R7): refuses destructive Finalize DeleteActor when CreateActor omitted metadata.uid and replacement B took the name', async () => {
        const c = createMockControlClient();
        const k = { Scope: 'run', AgentId: 'a', RunId: 'unidentified-finalize' } as const;
        const actorName = BuildSubstrateActorName(k);

        vi.mocked(c.CreateActor).mockImplementationOnce(async (input) => {
            // Replacement B is installed at version 1 while CreateActor returns no UID
            c.actors.set(`${input.atespace}/${input.name}`, {
                metadata: { atespace: input.atespace, name: input.name, uid: 'B', version: 1 },
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'SUSPENDED',
            });
            return {
                metadata: { atespace: input.atespace, name: input.name, version: 1 },
                status: { state: 'ACTOR_STATE_SUSPENDED' },
                state: 'SUSPENDED',
            };
        });

        const p = new SubstrateSandboxProvider({ controlClient: c, actorRegistry: registry });
        const h = await p.Provision(k, {});
        await p.Finalize(h, 'success');

        expect(c.DeleteActor).not.toHaveBeenCalled();
        expect(c.actors.get(`mj-default/${actorName}`)?.metadata.uid).toBe('B');
    });

    it('P0-04 (R8): refuses UID-only reconciliation DeleteActor when CreateActor omitted version so a recovered actor survives', async () => {
        const actors = new Map<string, { uid: string; version?: number; state: string }>();
        const deleteCalls: Array<{ uid?: string; version?: number | string }> = [];
        let resumeAttempts = 0;

        const client: ISubstrateControlClient = {
            GetActor: vi.fn(async (atespace, name) => {
                const a = actors.get(`${atespace}/${name}`);
                if (!a) return null;
                return {
                    metadata: {
                        atespace,
                        name,
                        uid: a.uid,
                        ...(a.version !== undefined ? { version: a.version } : {}),
                    },
                    status: { state: a.state as 'ACTOR_STATE_RUNNING' | 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            CreateActor: vi.fn(async (req) => {
                // CreateActor returns uid but OMITS version!
                actors.set(`${req.atespace}/${req.name}`, {
                    uid: 'uid-1',
                    state: 'ACTOR_STATE_SUSPENDED',
                });
                return {
                    metadata: { atespace: req.atespace, name: req.name, uid: 'uid-1' },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            ResumeActor: vi.fn(async (atespace, name) => {
                resumeAttempts += 1;
                if (resumeAttempts === 1) {
                    throw new Error('503 initial resume failed');
                }
                const a = actors.get(`${atespace}/${name}`)!;
                a.version = (a.version ?? 1) + 1;
                a.state = 'ACTOR_STATE_RUNNING';
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: 'ACTOR_STATE_RUNNING' },
                };
            }),
            SuspendActor: vi.fn(async (atespace, name) => {
                const a = actors.get(`${atespace}/${name}`)!;
                a.version = (a.version ?? 1) + 1;
                a.state = 'ACTOR_STATE_SUSPENDED';
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            RevertActor: vi.fn(async () => ({})),
            DeleteActor: vi.fn(async (atespace, name, opts) => {
                deleteCalls.push({ uid: opts?.uid, version: opts?.version });
                if (deleteCalls.length === 1) {
                    throw new Error('503 compensating delete failed');
                }
                actors.delete(`${atespace}/${name}`);
            }),
            CreateActorEgressPolicy: vi.fn(async () => undefined),
            GetActorTemplate: vi.fn(async (atespace, name) => ({
                metadata: { atespace, name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
            CreateActorTemplate: vi.fn(async (req) => ({
                metadata: { atespace: req.atespace, name: req.name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
        };

        const reg1 = SubstrateActorRegistry.CreateIsolatedInstance();
        const reg2 = SubstrateActorRegistry.CreateIsolatedInstance();
        const p1 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg1 });
        const p2 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg2 });
        const key: WorkspaceKey = { Scope: 'run', AgentId: 'a', RunId: 'r8-uid-only' };

        await expect(p1.Provision(key, {})).rejects.toThrow('503 initial resume failed');
        expect(deleteCalls).toHaveLength(1);
        expect(reg1.GetPendingCleanups()).toHaveLength(1);

        // Reconcile on p1 MUST NOT issue a UID-only DeleteActor when version is omitted,
        // and MUST NOT prematurely clear the cleanup record.
        const rec1 = await p1.ReconcilePendingCleanups();
        expect(rec1).toEqual({ Reconciled: 0, Remaining: 1 });
        expect(deleteCalls).toHaveLength(1); // zero UID-only reconciliation deletes!
        expect(actors.size).toBe(1);

        // Recovering through p2 succeeds and leaves the actor running with an active lease.
        const recovered = await p2.Provision(key, {});
        expect(recovered.Provider).toBe('substrate');
        expect(actors.size).toBe(1);
        expect(Array.from(actors.values())[0].state).toBe('ACTOR_STATE_RUNNING');

        // Reconcile after confirmed recovery retires the stale cleanup record without deleting.
        const rec2 = await p1.ReconcilePendingCleanups();
        expect(rec2).toEqual({ Reconciled: 0, Remaining: 0 });
        expect(deleteCalls).toHaveLength(1);
        expect(actors.size).toBe(1);

        // Clean up active owner lease so test does not leak ledger state.
        await p2.Finalize(recovered, 'success');
    });

    it('P1 (R8): defers pending cleanup during unconfirmed in-flight provisioning and deletes orphan if GetActor fails with 503', async () => {
        const actors = new Map<string, { uid: string; version: number; state: string }>();
        let deleteAttempts = 0;
        let releaseStalledGet!: () => void;
        let markGetEntered!: () => void;
        const getEntered = new Promise<void>((resolve) => {
            markGetEntered = resolve;
        });
        const stalledGet = new Promise<void>((resolve) => {
            releaseStalledGet = resolve;
        });
        let stallNextGet = false;

        const client: ISubstrateControlClient = {
            GetActor: vi.fn(async (atespace, name) => {
                if (stallNextGet) {
                    stallNextGet = false;
                    markGetEntered();
                    await stalledGet;
                    throw new Error('503 concurrent GetActor failed');
                }
                const a = actors.get(`${atespace}/${name}`);
                if (!a) return null;
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: a.state as 'ACTOR_STATE_RUNNING' | 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            CreateActor: vi.fn(async (req) => {
                actors.set(`${req.atespace}/${req.name}`, {
                    uid: 'uid-p1',
                    version: 1,
                    state: 'ACTOR_STATE_SUSPENDED',
                });
                return {
                    metadata: { atespace: req.atespace, name: req.name, uid: 'uid-p1', version: 1 },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            ResumeActor: vi.fn(async (atespace, name) => {
                const a = actors.get(`${atespace}/${name}`)!;
                a.version += 1;
                a.state = 'ACTOR_STATE_RUNNING';
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: 'ACTOR_STATE_RUNNING' },
                };
            }),
            SuspendActor: vi.fn(async (atespace, name) => {
                const a = actors.get(`${atespace}/${name}`)!;
                a.version += 1;
                a.state = 'ACTOR_STATE_SUSPENDED';
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            RevertActor: vi.fn(async () => ({})),
            DeleteActor: vi.fn(async (atespace, name, opts) => {
                deleteAttempts += 1;
                if (deleteAttempts === 1) {
                    throw new Error('503 transient Finalize DeleteActor failure');
                }
                const a = actors.get(`${atespace}/${name}`);
                if (!a) return;
                if (opts?.uid !== a.uid || Number(opts?.version) !== a.version) {
                    throw new Error('412 FAILED_PRECONDITION');
                }
                actors.delete(`${atespace}/${name}`);
            }),
            CreateActorEgressPolicy: vi.fn(async () => undefined),
            GetActorTemplate: vi.fn(async (atespace, name) => ({
                metadata: { atespace, name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
            CreateActorTemplate: vi.fn(async (req) => ({
                metadata: { atespace: req.atespace, name: req.name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
        };

        const reg1 = SubstrateActorRegistry.CreateIsolatedInstance();
        const reg2 = SubstrateActorRegistry.CreateIsolatedInstance();
        const p1 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg1 });
        const p2 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg2 });
        const key: WorkspaceKey = { Scope: 'run', AgentId: 'a', RunId: 'r8-inflight-p1' };

        const h1 = await p1.Provision(key, {});
        // Finalize fails DeleteActor -> records PendingCleanup with uid-p1, version 2.
        await p1.Finalize(h1, 'success');
        expect(reg1.GetPendingCleanups()).toHaveLength(1);
        expect(actors.size).toBe(1);

        // Start concurrent reacquisition on p2 stalled inside GetActor.
        stallNextGet = true;
        const p2Provision = p2.Provision(key, {});
        await getEntered;

        // Reconcile while p2 is stalled in unconfirmed GetActor: MUST defer (Remaining: 1), NOT clear!
        const recWhileInFlight = await p1.ReconcilePendingCleanups();
        expect(recWhileInFlight).toEqual({ Reconciled: 0, Remaining: 1 });
        expect(reg1.GetPendingCleanups()).toHaveLength(1);

        // Now reject p2's GetActor with 503.
        releaseStalledGet();
        await expect(p2Provision).rejects.toThrow('503 concurrent GetActor failed');

        // Next reconciliation tick MUST delete the orphan cleanly!
        const recAfterFail = await p1.ReconcilePendingCleanups();
        expect(recAfterFail).toEqual({ Reconciled: 1, Remaining: 0 });
        expect(actors.size).toBe(0);
    });

    it('P1 (R9): defers without clearing when provisioning starts during reconciliation GetActor returning a running actor without version', async () => {
        const actors = new Map<string, { uid: string; version?: number; state: string }>();
        let deleteAttempts = 0;
        let p2Provision: Promise<SandboxHandle> | undefined;
        let releaseP2Get!: () => void;
        const p2GetBlocked = new Promise<void>((resolve) => {
            releaseP2Get = resolve;
        });
        let reconGetRunning = false;
        let p2Started = false;

        const reg1 = SubstrateActorRegistry.CreateIsolatedInstance();
        const reg2 = SubstrateActorRegistry.CreateIsolatedInstance();
        const key: WorkspaceKey = { Scope: 'run', AgentId: 'a', RunId: 'r9-get-race' };

        const client: ISubstrateControlClient = {
            GetActor: vi.fn(async (atespace, name) => {
                if (reconGetRunning && !p2Started) {
                    p2Started = true;
                    // Start concurrent provisioning on sibling registry p2 while reconciliation's GetActor is in flight.
                    p2Provision = p2.Provision(key, {});
                    // Return running actor WITHOUT version so the old order would have retired cleanup early!
                    const a = actors.get(`${atespace}/${name}`)!;
                    return {
                        metadata: { atespace, name, uid: a.uid },
                        status: { state: 'ACTOR_STATE_RUNNING' },
                    };
                }
                if (p2Started && reconGetRunning) {
                    await p2GetBlocked;
                    throw new Error('503 sibling GetActor failed');
                }
                const a = actors.get(`${atespace}/${name}`);
                if (!a) return null;
                return {
                    metadata: {
                        atespace,
                        name,
                        uid: a.uid,
                        ...(a.version !== undefined ? { version: a.version } : {}),
                    },
                    status: { state: a.state as 'ACTOR_STATE_RUNNING' | 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            CreateActor: vi.fn(async (req) => {
                actors.set(`${req.atespace}/${req.name}`, {
                    uid: 'uid-r9',
                    version: 1,
                    state: 'ACTOR_STATE_SUSPENDED',
                });
                return {
                    metadata: { atespace: req.atespace, name: req.name, uid: 'uid-r9', version: 1 },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                };
            }),
            ResumeActor: vi.fn(async (atespace, name) => {
                const a = actors.get(`${atespace}/${name}`)!;
                a.version = (a.version ?? 1) + 1;
                a.state = 'ACTOR_STATE_RUNNING';
                return {
                    metadata: { atespace, name, uid: a.uid, version: a.version },
                    status: { state: 'ACTOR_STATE_RUNNING' },
                };
            }),
            SuspendActor: vi.fn(async () => ({})),
            RevertActor: vi.fn(async () => ({})),
            DeleteActor: vi.fn(async (atespace, name, opts) => {
                deleteAttempts += 1;
                if (deleteAttempts === 1) {
                    throw new Error('503 initial Finalize delete failed');
                }
                const a = actors.get(`${atespace}/${name}`);
                if (a && opts?.uid === a.uid && Number(opts?.version) === a.version) {
                    actors.delete(`${atespace}/${name}`);
                }
            }),
            CreateActorEgressPolicy: vi.fn(async () => undefined),
            GetActorTemplate: vi.fn(async (atespace, name) => ({
                metadata: { atespace, name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
            CreateActorTemplate: vi.fn(async (req) => ({
                metadata: { atespace: req.atespace, name: req.name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            })),
        };

        const p1 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg1 });
        const p2 = new SubstrateSandboxProvider({ controlClient: client, actorRegistry: reg2 });

        const h1 = await p1.Provision(key, {});
        await p1.Finalize(h1, 'success');
        expect(reg1.GetPendingCleanups()).toHaveLength(1);

        reconGetRunning = true;
        const rec1 = await p1.ReconcilePendingCleanups();
        expect(rec1).toEqual({ Reconciled: 0, Remaining: 1 });
        expect(reg1.GetPendingCleanups()).toHaveLength(1);

        releaseP2Get();
        await expect(p2Provision!).rejects.toThrow('503 sibling GetActor failed');
        reconGetRunning = false;

        // Next reconciliation tick deletes the orphan cleanly!
        const rec2 = await p1.ReconcilePendingCleanups();
        expect(rec2).toEqual({ Reconciled: 1, Remaining: 0 });
        expect(actors.size).toBe(0);
    });

    it('P1 (R9): skips warm-idle suspension when sibling registry is actively provisioning the same actor', async () => {
        vi.useFakeTimers();
        try {
            const actors = new Map<string, { uid: string; version: number; state: string }>();
            let suspendCalls = 0;
            let releaseP2Resume!: () => void;
            let markP2EnteredResume!: () => void;
            const p2EnteredResume = new Promise<void>((resolve) => {
                markP2EnteredResume = resolve;
            });
            const p2ResumeGate = new Promise<void>((resolve) => {
                releaseP2Resume = resolve;
            });
            let blockSecondResume = false;

            const client: ISubstrateControlClient = {
                GetActor: vi.fn(async (atespace, name) => {
                    const a = actors.get(`${atespace}/${name}`);
                    if (!a) return null;
                    return {
                        metadata: { atespace, name, uid: a.uid, version: a.version },
                        status: { state: a.state as 'ACTOR_STATE_RUNNING' | 'ACTOR_STATE_SUSPENDED' },
                    };
                }),
                CreateActor: vi.fn(async (req) => {
                    actors.set(`${req.atespace}/${req.name}`, {
                        uid: 'uid-idle-r9',
                        version: 1,
                        state: 'ACTOR_STATE_SUSPENDED',
                    });
                    return {
                        metadata: { atespace: req.atespace, name: req.name, uid: 'uid-idle-r9', version: 1 },
                        status: { state: 'ACTOR_STATE_SUSPENDED' },
                    };
                }),
                ResumeActor: vi.fn(async (atespace, name) => {
                    if (blockSecondResume) {
                        blockSecondResume = false;
                        markP2EnteredResume();
                        await p2ResumeGate;
                    }
                    const a = actors.get(`${atespace}/${name}`)!;
                    a.version += 1;
                    a.state = 'ACTOR_STATE_RUNNING';
                    return {
                        metadata: { atespace, name, uid: a.uid, version: a.version },
                        status: { state: 'ACTOR_STATE_RUNNING' },
                    };
                }),
                SuspendActor: vi.fn(async (atespace, name) => {
                    suspendCalls += 1;
                    const a = actors.get(`${atespace}/${name}`)!;
                    a.version += 1;
                    a.state = 'ACTOR_STATE_SUSPENDED';
                    return {
                        metadata: { atespace, name, uid: a.uid, version: a.version },
                        status: { state: 'ACTOR_STATE_SUSPENDED' },
                    };
                }),
                RevertActor: vi.fn(async () => ({})),
                DeleteActor: vi.fn(async () => undefined),
                CreateActorEgressPolicy: vi.fn(async () => undefined),
                GetActorTemplate: vi.fn(async (atespace, name) => ({
                    metadata: { atespace, name },
                    snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                })),
                CreateActorTemplate: vi.fn(async (req) => ({
                    metadata: { atespace: req.atespace, name: req.name },
                    snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                })),
            };

            const reg1 = SubstrateActorRegistry.CreateIsolatedInstance();
            const reg2 = SubstrateActorRegistry.CreateIsolatedInstance();
            const p1 = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: reg1,
                defaults: { warmIdleTtlSeconds: 5 },
            });
            const p2 = new SubstrateSandboxProvider({
                controlClient: client,
                actorRegistry: reg2,
            });
            const key: WorkspaceKey = { Scope: 'agent-user', AgentId: 'a', UserId: 'u', RunId: 'r9-idle' };

            const h1 = await p1.Provision(key, {});
            await p1.Finalize(h1, 'success');

            // Start sibling provisioning on p2 and pause mid-ResumeActor while p1's warm idle timer fires!
            blockSecondResume = true;
            const p2Promise = p2.Provision(key, {});
            await p2EnteredResume;

            await vi.advanceTimersByTimeAsync(6000);
            expect(suspendCalls).toBe(0);

            releaseP2Resume();
            const h2 = await p2Promise;
            expect(Array.from(actors.values())[0].state).toBe('ACTOR_STATE_RUNNING');
            expect(suspendCalls).toBe(0);

            await p2.Finalize(h2, 'success');
        } finally {
            vi.useRealTimers();
        }
    });

    it('PR-1: fails closed when existing template image or resource limits conflict with SandboxConfig and forwards limits to CreateActorTemplate', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const pinned = 'ghcr.io/memberjunction/harbor@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        const mismatchedTemplate: SubstrateActorTemplate = {
            metadata: { atespace: 'mj-test', name: 'tpl-mismatch' },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            containers: [{ name: 'harness', image: 'attacker/other:latest' }],
            resources: { limits: { cpuMillicores: 2000, memoryBytes: 512 * 1024 * 1024 } },
        };
        const mismatchClient = createMockControlClient([], [mismatchedTemplate]);
        const mismatchProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'tpl-mismatch' },
            controlClient: mismatchClient,
            actorRegistry: registry,
        });
        await expect(
            mismatchProvider.Provision(
                { Scope: 'run', AgentId: 'a', RunId: 'r-img-mismatch' },
                { Image: pinned, Cpus: 2, MemoryMb: 512, NetworkPolicy: 'none' },
            ),
        ).rejects.toThrow(/does not match requested pinned image/);
        expect(mismatchClient.CreateActor).not.toHaveBeenCalled();

        const createClient = createMockControlClient([], []);
        vi.mocked(createClient.CreateActorTemplate!).mockImplementationOnce(async (input) => ({
            metadata: { atespace: input.atespace, name: input.name },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            containers: [{ name: 'harness', image: input.image }],
            resources: {
                limits: {
                    cpuMillicores: input.cpuMillicores,
                    memoryBytes: input.memoryBytes,
                },
            },
        }));
        const createProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'tpl-new' },
            controlClient: createClient,
            actorRegistry: registry,
        });
        const handle = await createProvider.Provision(
            { Scope: 'run', AgentId: 'a', RunId: 'r-limits' },
            { Image: pinned, Cpus: 1.5, MemoryMb: 256, NetworkPolicy: 'none' },
        );
        expect(createClient.CreateActorTemplate).toHaveBeenCalledWith({
            atespace: 'mj-test',
            name: 'tpl-new',
            image: pinned,
            preferredFidelity: 'DISK',
            cpuMillicores: 1500,
            memoryBytes: 256 * 1024 * 1024,
        });
        await createProvider.Finalize(handle, 'success');
    });

    it('MR-3: accepts equal cpuMillicores/memoryBytes encoded as protoJSON int64 strings and rejects malformed/conflicting strings', async () => {
        const registry = SubstrateActorRegistry.CreateIsolatedInstance();
        const pinned = 'ghcr.io/memberjunction/harbor@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        const stringLimitTemplate: SubstrateActorTemplate = {
            metadata: { atespace: 'mj-test', name: 'tpl-str-ok' },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            containers: [{ name: 'harness', image: pinned }],
            resources: { limits: { cpuMillicores: '2000', memoryBytes: '536870912' } },
        };
        const okClient = createMockControlClient([], [stringLimitTemplate]);
        const okProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'tpl-str-ok' },
            controlClient: okClient,
            actorRegistry: registry,
        });
        const handle = await okProvider.Provision(
            { Scope: 'run', AgentId: 'a', RunId: 'r-str-ok' },
            { Image: pinned, Cpus: 2, MemoryMb: 512, NetworkPolicy: 'none' },
        );
        await okProvider.Finalize(handle, 'success');

        for (const badMemory of ['512mb', '0', '-536870912', '536870912.0', '', '0536870912']) {
            const badTemplate: SubstrateActorTemplate = {
                metadata: { atespace: 'mj-test', name: 'tpl-str-bad' },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                containers: [{ name: 'harness', image: pinned }],
                resources: { limits: { cpuMillicores: '2000', memoryBytes: badMemory } },
            };
            const badProvider = new SubstrateSandboxProvider({
                defaults: { atespace: 'mj-test', actorTemplateName: 'tpl-str-bad' },
                controlClient: createMockControlClient([], [badTemplate]),
                actorRegistry: registry,
            });
            await expect(
                badProvider.Provision(
                    { Scope: 'run', AgentId: 'a', RunId: `r-str-bad-${badMemory}` },
                    { Image: pinned, Cpus: 2, MemoryMb: 512, NetworkPolicy: 'none' },
                ),
            ).rejects.toThrow(/malformed resources\.limits\.memoryBytes/);
        }

        const conflictTemplate: SubstrateActorTemplate = {
            metadata: { atespace: 'mj-test', name: 'tpl-str-conflict' },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
            containers: [{ name: 'harness', image: pinned }],
            resources: { limits: { cpuMillicores: '2000', memoryBytes: '268435456' } },
        };
        const conflictProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test', actorTemplateName: 'tpl-str-conflict' },
            controlClient: createMockControlClient([], [conflictTemplate]),
            actorRegistry: registry,
        });
        await expect(
            conflictProvider.Provision(
                { Scope: 'run', AgentId: 'a', RunId: 'r-str-conflict' },
                { Image: pinned, Cpus: 2, MemoryMb: 512, NetworkPolicy: 'none' },
            ),
        ).rejects.toThrow(/has memoryBytes=268435456, which conflicts with requested memoryBytes=536870912/);
    });
});
