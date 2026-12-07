import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    BuildSubstrateActorName,
    SubstrateActorRegistry,
    SubstrateSandboxProvider,
} from '../sandbox/SubstrateSandboxProvider.js';
import { SubstrateExecExecutor } from '../sandbox/SubstrateExecExecutor.js';
import {
    CompileSubstrateEgressRules,
    ISubstrateControlClient,
    SubstrateActor,
} from '../substrate/SubstrateControlClient.js';

function createMockControlClient(initialActors: SubstrateActor[] = []): ISubstrateControlClient & {
    calls: Array<{ method: string; args: unknown[] }>;
} {
    const actors = new Map<string, SubstrateActor>();
    for (const a of initialActors) {
        actors.set(`${a.metadata.atespace}/${a.metadata.name}`, a);
    }
    const calls: Array<{ method: string; args: unknown[] }> = [];

    return {
        calls,
        GetActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'GetActor', args: [atespace, name] });
            return actors.get(`${atespace}/${name}`) ?? null;
        }),
        CreateActor: vi.fn(async (input) => {
            calls.push({ method: 'CreateActor', args: [input] });
            const actor: SubstrateActor = {
                metadata: { atespace: input.atespace, name: input.name },
                actorTemplateName: input.actorTemplateName,
                state: 'SUSPENDED',
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'ResumeActor', args: [atespace, name] });
            const actor: SubstrateActor = { metadata: { atespace, name }, state: 'RUNNING' };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        SuspendActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'SuspendActor', args: [atespace, name] });
            const actor: SubstrateActor = { metadata: { atespace, name }, state: 'SUSPENDED' };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        RevertActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'RevertActor', args: [atespace, name] });
            return { metadata: { atespace, name }, state: 'SUSPENDED' as const };
        }),
        DeleteActor: vi.fn(async (atespace: string, name: string) => {
            calls.push({ method: 'DeleteActor', args: [atespace, name] });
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
        expect(runName).toBe('run-8f3a12bc-0000-4000-8000-112233445566');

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
    });
});

describe('CompileSubstrateEgressRules', () => {
    it('returns empty rules for networkPolicy=none (default-deny)', () => {
        const rules = CompileSubstrateEgressRules({
            networkPolicy: 'none',
            mcpServerHost: 'mj-mcp.internal',
            allowedHosts: ['api.github.com'],
        });
        expect(rules).toEqual([]);
    });

    it('compiles mcp-only with LLM hosts, MCP actorJwt, and credential replaceHeaders', () => {
        const rules = CompileSubstrateEgressRules({
            networkPolicy: 'mcp-only',
            mcpServerHost: 'mj-mcp.internal',
            allowedHosts: ['should-not-appear.example.com'],
            credentialInjectionRules: [
                {
                    Hostname: 'api.anthropic.com',
                    Header: 'x-api-key',
                    CredentialUri: 'ate-secret://mj.local/agent-1/cred-1/apiKey',
                },
            ],
        });

        const mcpRule = rules.find((r) => r.https?.hostnames.includes('mj-mcp.internal'));
        expect(mcpRule?.https?.effects?.replaceHeaders?.[0]?.actorJwt?.audiences).toEqual([
            'https://mj-mcp.internal',
        ]);

        const anthropicRule = rules.find((r) => r.https?.hostnames.includes('api.anthropic.com'));
        expect(anthropicRule?.https?.effects?.replaceHeaders?.[0]).toEqual({
            header: 'x-api-key',
            prefix: '',
            credentialUri: 'ate-secret://mj.local/agent-1/cred-1/apiKey',
        });

        // allowlist hosts must NOT leak into mcp-only
        const allHosts = rules.flatMap((r) => r.https?.hostnames ?? []);
        expect(allHosts).not.toContain('should-not-appear.example.com');
    });

    it('includes explicit allowedHosts when networkPolicy=allowlist', () => {
        const rules = CompileSubstrateEgressRules({
            networkPolicy: 'allowlist',
            allowedHosts: ['api.github.com'],
        });
        const allHosts = rules.flatMap((r) => r.https?.hostnames ?? []);
        expect(allHosts).toContain('api.github.com');
        expect(allHosts).toContain('api.anthropic.com');
    });
});

describe('SubstrateSandboxProvider', () => {
    let registry: SubstrateActorRegistry;

    beforeEach(() => {
        registry = new SubstrateActorRegistry();
    });

    it('creates actor + egress policy on cold start, resumes, and deletes ephemeral run actor on Finalize', async () => {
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
            'CreateActor',
            'CreateActorEgressPolicy',
            'ResumeActor',
        ]);
        expect(registry.Lookup('mj-test', 'run-run-123')?.Status).toBe('Running');

        await provider.Finalize(handle, 'success');
        expect(client.DeleteActor).toHaveBeenCalledWith('mj-test', 'run-run-123');
        expect(registry.Lookup('mj-test', 'run-run-123')?.Status).toBe('Completed');
    });

    it('reuses existing durable actor without recreating, suspends on success, reverts on failure/cancel, and never throws', async () => {
        const existingActor: SubstrateActor = {
            metadata: { atespace: 'mj-test', name: 'au-agent-1-user-1' },
            state: 'SUSPENDED',
        };
        const client = createMockControlClient([existingActor]);
        const provider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-test' },
            controlClient: client,
            actorRegistry: registry,
        });

        const handle = await provider.Provision(
            { Scope: 'agent-user', AgentId: 'agent-1', UserId: 'user-1', RunId: 'run-456' },
            { NetworkPolicy: 'none' },
        );

        expect(handle.Ephemeral).toBe(false);
        expect(client.calls.map((c) => c.method)).toEqual(['GetActor', 'ResumeActor']);

        await provider.Finalize(handle, 'success');
        expect(client.SuspendActor).toHaveBeenCalledWith('mj-test', 'au-agent-1-user-1');
        expect(registry.Lookup('mj-test', 'au-agent-1-user-1')?.Status).toBe('Suspended');

        await provider.Finalize(handle, 'cancelled');
        expect(client.RevertActor).toHaveBeenCalledWith('mj-test', 'au-agent-1-user-1');
        expect(registry.Lookup('mj-test', 'au-agent-1-user-1')?.Status).toBe('Cancelled');

        // Finalize must never throw even if control plane returns an error
        vi.mocked(client.SuspendActor).mockRejectedValueOnce(new Error('network down'));
        await expect(provider.Finalize(handle, 'success')).resolves.toBeUndefined();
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

        const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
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
            fetchImpl: mockFetch as unknown as typeof fetch,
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
});
