import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIPromptParams, type AIPromptRunResult, type MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIAgentHarnessEntity } from '@memberjunction/core-entities';
import { HARNESS_ACCOUNT_POOL_DIR_ENV_VAR, HarnessAccountPoolService } from '../HarnessAccountPoolService.js';
import {
    AttachSubstrateCheckpointToRunData,
    ExtractSubstrateCheckpointFromRunData,
    HarnessAgentBase,
    type HarnessAgentConfig,
} from '../HarnessAgentBase.js';
import { BaseHarnessAdapter } from '../adapters/BaseHarnessAdapter.js';
import type { ISandboxProvider, SandboxHandle, WorkspaceKey } from '../sandbox/ISandboxProvider.js';
import type { HarnessCapabilities, HarnessTurnEvent } from '../types.js';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public async RunView(): Promise<{ Success: boolean; Results: never[] }> { return { Success: true, Results: [] }; }
    }
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn(), RunView: MockRunView };
});

interface Script { FailStartCalls: number[]; Turns: HarnessTurnEvent[] }
let starts = 0;
let turns = 0;
let adapters: ScriptedAdapter[] = [];

class ScriptedAdapter extends BaseHarnessAdapter {
    public SystemPrompts: string[] = [];
    public Ran = false;
    public constructor(private readonly script: Script) { super(); adapters.push(this); }
    public get Capabilities(): HarnessCapabilities {
        return {
            SessionResume: true, MidTurnCancellation: true, StructuredOutput: false, UsageReporting: true,
            PermissionPolicy: true, PermissionHooks: false, McpClient: false, WorkspaceScoping: true, ModelSelection: true,
        };
    }
    public override SetSystemPrompt(prompt: string): void { this.SystemPrompts.push(prompt); }
    public async StartSession(): Promise<void> {
        starts++;
        if (this.script.FailStartCalls.includes(starts)) throw new Error('transient StartSession failure');
    }
    public async *RunTurn(): AsyncIterable<HarnessTurnEvent> { this.Ran = true; yield this.script.Turns[turns++]; }
    public async RespondToPermission(): Promise<void> {}
    public async EndSession(): Promise<void> {}
}

class Provider implements ISandboxProvider {
    public ProvisionCalls = 0;
    public Released = 0;
    public readonly Outcomes: string[] = [];
    public async Provision(key: WorkspaceKey): Promise<SandboxHandle> {
        this.ProvisionCalls++;
        return { WorkspacePath: '/tmp/w', Key: key, Ephemeral: false, Executor: { Run: () => { throw new Error('unused'); } } };
    }
    public async Finalize(_handle: SandboxHandle, outcome: string): Promise<void> { this.Outcomes.push(outcome); }
    public async ReleaseLease(): Promise<void> { this.Released++; }
}

class Agent extends HarnessAgentBase {
    public readonly Sandbox = new Provider();
    public constructor(private readonly script: Script, private readonly cfg: HarnessAgentConfig) { super(); }
    public TestRun: MJAIAgentRunEntityExtended | null = null;
    public override get AgentRun(): MJAIAgentRunEntityExtended | null { return this.TestRun; }
    public Finish(outcome: 'success' | 'failure'): Promise<void> { return this.finalizeRun(outcome); }
    public Run(p: AIPromptParams): Promise<AIPromptRunResult> { return this.executePrompt(p); }
    protected override _agentRunId(): string { return 'run-1'; }
    protected override _agentRunAgentId(): string { return 'agent-1'; }
    protected override _agentRunExternalSessionId(): string | undefined { return undefined; }
    protected override _agentTypeConfiguration(): string | null { return JSON.stringify(this.cfg); }
    protected override persistExternalSessionId(): void {}
    protected override clearExternalSessionId(): void {}
    protected override async loadHarnessRow(): Promise<MJAIAgentHarnessEntity> {
        return {
            Name: 'Claude Code', DriverClass: 'ClaudeCodeCliAdapter',
            CapabilitySettings: JSON.stringify({ authMode: 'cli-login' }),
        } as MJAIAgentHarnessEntity;
    }
    protected override resolveAdapter(): BaseHarnessAdapter { return new ScriptedAdapter(this.script); }
    protected override createSandboxProvider(): ISandboxProvider { return this.Sandbox; }
    protected override async recordPromptRun(): Promise<undefined> { return undefined; }
    protected override async renderSystemPrompt(): Promise<string> { return 'YOU ARE THE CODING AGENT'; }
}

describe('HarnessAgentBase retry after a failed session start', () => {
    let root: string;
    const saved = process.env[HARNESS_ACCOUNT_POOL_DIR_ENV_VAR];
    beforeEach(() => {
        starts = 0; turns = 0; adapters = [];
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-harness-retry-'));
        process.env[HARNESS_ACCOUNT_POOL_DIR_ENV_VAR] = root;
        const svc = HarnessAccountPoolService.Instance;
        svc.SetIncludeOsDefaultLogin(false, { poolDir: root });
        for (const [slotId, priority] of [['claude-1', 10], ['claude-2', 20]] as const) {
            const s = svc.AddSlot({ vendor: 'claude', slotId, priority }, { poolDir: root });
            fs.writeFileSync(path.join(s.slotDir, '.credentials.json'), '{}');
        }
    });
    afterEach(() => {
        if (saved === undefined) delete process.env[HARNESS_ACCOUNT_POOL_DIR_ENV_VAR];
        else process.env[HARNESS_ACCOUNT_POOL_DIR_ENV_VAR] = saved;
        fs.rmSync(root, { recursive: true, force: true });
    });
    const params = (): AIPromptParams => {
        const p = new AIPromptParams();
        p.conversationMessages = [{ role: 'user', content: 'do work' }];
        return p;
    };
    const ok: HarnessTurnEvent = { Type: 'turn-complete', RawText: '{"taskComplete": false, "message": "ok"}' };

    it('a pinned slot can be leased again after its first StartSession failed', async () => {
        const agent = new Agent({ FailStartCalls: [1], Turns: [ok] }, {
            harnessName: 'Claude Code', authMode: 'cli-login', accountPool: { enabled: true, poolDir: root, slotId: 'claude-1' },
        });
        expect((await agent.Run(params())).success).toBe(false);
        const retry = await agent.Run(params());
        expect(retry.errorMessage ?? '').toBe('');
        expect(retry.success).toBe(true);
    });

    it('the adapter that runs after a failed failover start has the system prompt', async () => {
        const agent = new Agent({ FailStartCalls: [2], Turns: [ok, { Type: 'session-error', Error: 'HTTP 429 Too Many Requests' }, ok] }, {
            harnessName: 'Claude Code', authMode: 'cli-login', accountPool: { enabled: true, poolDir: root, strategy: 'priority-failover' },
        });
        expect((await agent.Run(params())).success).toBe(true);
        expect((await agent.Run(params())).success).toBe(false);
        expect((await agent.Run(params())).success).toBe(true);
        const last = adapters[adapters.length - 1];
        expect(last.Ran).toBe(true);
        expect(last.SystemPrompts.join()).toContain('YOU ARE THE CODING AGENT');
    });

    function resumedAgent(): { agent: Agent; run: Partial<MJAIAgentRunEntityExtended> } {
        const agent = new Agent({ FailStartCalls: [1], Turns: [ok] }, {
            harnessName: 'Claude Code', authMode: 'cli-login', accountPool: { enabled: true, poolDir: root },
        });
        const run: Partial<MJAIAgentRunEntityExtended> = {
            ID: 'run-1',
            Data: AttachSubstrateCheckpointToRunData(null, {
                Atespace: 'mj-default', ActorName: 'actor-1', TagName: 'await-1', Revision: 1, CreatedAt: '2026-01-01T00:00:00.000Z',
            }),
        };
        agent.TestRun = run as MJAIAgentRunEntityExtended;
        return { agent, run };
    }

    it('a run resumed from a checkpoint reuses its sandbox on the retry', async () => {
        const { agent, run } = resumedAgent();
        expect((await agent.Run(params())).success).toBe(false);
        expect(agent.Sandbox.Released).toBe(0);
        expect(ExtractSubstrateCheckpointFromRunData(run.Data)).toBeNull();

        expect((await agent.Run(params())).success).toBe(true);
        expect(agent.Sandbox.ProvisionCalls).toBe(1);
    });

    it('a run resumed from a checkpoint finalizes its sandbox when there is no retry', async () => {
        const { agent } = resumedAgent();
        expect((await agent.Run(params())).success).toBe(false);
        await agent.Finish('failure');
        expect(agent.Sandbox.Released).toBe(0);
        expect(agent.Sandbox.Outcomes).toEqual(['failure']);
    });
});
