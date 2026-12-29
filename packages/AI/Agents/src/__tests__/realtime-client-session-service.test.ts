/**
 * Unit tests for {@link RealtimeClientSessionService} — the server-agnostic preparer + tool relay
 * for the CLIENT-DIRECT realtime topology (Realtime Co-Agent).
 *
 * All collaborators are injected via overridable seams on a test subclass: model resolution returns
 * a {@link MockRealtimeModel} (no provider SDK / DB), engine config is a no-op, and delegation is
 * stubbed. No network, no DB — fully deterministic.
 */
import { getEventListeners } from 'node:events';
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import type { RealtimeAvatarResolution } from '../realtime/realtime-avatar-resolution';
import {
    BaseRealtimeModel,
    ClientRealtimeSessionConfig,
    IRealtimeRelayPolicy,
    IRealtimeSession,
    JSONObject,
    RealtimeProxyRegistry,
    RealtimeSessionParams,
    RealtimeToolCall,
    RealtimeToolDefinition
} from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import * as coreModule from '@memberjunction/core';
import { UserInfo, IMetadataProvider } from '@memberjunction/core';
import { MJActionParamEntity, MJAIModalityEntity, MJAIModelModalityEntity } from '@memberjunction/core-entities';
import { MJGlobal, MJLruCache } from '@memberjunction/global';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionResult, MJActionEntityExtended } from '@memberjunction/actions-base';
import { MJAIAgentEntityExtended, MJAIModelEntityExtended, AppContextSnapshot } from '@memberjunction/ai-core-plus';

import {
    RealtimeClientSessionService,
    RealtimeMintSnapshotRegistry,
    ToolArgumentsError,
    SanitizeWireToolName,
    PrepareClientSessionInput,
    ExecuteRelayedToolInput,
    RealtimeModelResolution,
    CoAgentSystemPromptResolution
} from '../realtime/realtime-client-session-service';
import { INVOKE_TARGET_AGENT_TOOL_NAME, INVOKE_TARGET_AGENT_DESCRIPTION, DelegateToTargetRequest, DelegatedResult, DelegatedRunArtifact, RealtimeColleague } from '../realtime/realtime-tool-broker';
import { BuildAppRealtimeOverridesJson, RealtimeCoAgentConfig } from '../realtime/realtime-coagent-config';
import { AgentRunWatchdog } from '../agent-run-watchdog';

// Mock AgentRunner so the REAL delegateToTarget path (below) can be exercised without DB/SDK.
// `runAgentMock` is hoisted so the vi.mock factory can close over it.
const { runAgentMock } = vi.hoisted(() => ({ runAgentMock: vi.fn() }));
vi.mock('../AgentRunner', () => ({
    AgentRunner: class {
        constructor(_provider: unknown) { /* provider captured by real code; irrelevant to mock */ }
        RunAgent = runAgentMock;
    },
}));

// ════════════════════════════════════════════════════════════════════
// Mocks
// ════════════════════════════════════════════════════════════════════

class MockRealtimeSession implements IRealtimeSession {
    SendInput(): void { /* no-op */ }
    async RegisterTools(): Promise<void> { /* no-op */ }
    OnOutput(): void { /* no-op */ }
    OnTranscript(): void { /* no-op */ }
    OnToolCall(): void { /* no-op */ }
    async SendToolResult(): Promise<void> { /* no-op */ }
    OnInterruption(): void { /* no-op */ }
    OnUsage(): void { /* no-op */ }
    OnError(): void { /* no-op */ }
    async Close(): Promise<void> { /* no-op */ }
}

class MockRealtimeModel extends BaseRealtimeModel {
    public LastParams: RealtimeSessionParams | null = null;
    public ClientCalled = false;
    /** What the mock driver mints as the effective session cap; unset by default (the key is omitted). */
    public MintedMaxSessionSeconds: number | undefined = undefined;
    constructor() { super('mock-api-key'); }
    public override get SupportsClientDirect(): boolean { return true; }
    async StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession> {
        this.LastParams = params;
        return new MockRealtimeSession();
    }
    public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        this.LastParams = params;
        this.ClientCalled = true;
        return {
            Provider: 'mock',
            Model: params.Model,
            EphemeralToken: 'ephemeral-123',
            ExpiresAt: '2099-01-01T00:00:00.000Z',
            SessionConfig: { instructions: params.SystemPrompt },
            ...(this.MintedMaxSessionSeconds === undefined ? {} : { MaxSessionSeconds: this.MintedMaxSessionSeconds }),
        };
    }
}

/**
 * Test subclass that stubs the DB/SDK-backed seams: engine config, model resolution, co-agent
 * prompt text, and the delegate (so {@link ExecuteRelayedTool} never touches AgentRunner/DB).
 */
class TestableService extends RealtimeClientSessionService {
    public Model = new MockRealtimeModel();
    public ResolveModelResult: RealtimeModelResolution | null = {
        Model: this.Model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime'
    };
    public DelegateSpy = vi.fn(async (req: DelegateToTargetRequest): Promise<DelegatedResult> => ({
        CallID: req.CallID, Success: true, Output: 'delegated-ok'
    }));

    /** Observability-run creation result this stub returns (override per-test). null = creation failed. */
    public ObservabilityResult: { CoAgentRunID: string; PromptRunID?: string; CoAgentRunStepID?: string } | null = {
        CoAgentRunID: 'co-run-1', PromptRunID: 'prompt-run-1', CoAgentRunStepID: 'run-step-1'
    };
    public ObservabilitySpy = vi.fn();

    /** App cascade layer JSON this stub injects (override per-test). null = no app layer (default). */
    public AppOverridesJson: string | null = null;
    protected override async resolveAppRealtimeOverrides(): Promise<string | null> { return this.AppOverridesJson; }

    /** Public passthroughs so unit tests can exercise the protected prompt builders directly. */
    public ExposeAppContextSection(ctx?: AppContextSnapshot): string { return this.buildAppContextSection(ctx); }
    public ExposeColleagues(cfg: RealtimeCoAgentConfig | undefined, exclude?: string): RealtimeColleague[] {
        return this.buildColleaguesFromConfig(cfg, exclude);
    }

    protected override async configureEngine(): Promise<void> { /* no DB */ }
    protected override async resolveRealtimeModel(): Promise<RealtimeModelResolution | null> {
        return this.ResolveModelResult;
    }
    protected override getCoAgentSystemPromptText(): string { return 'CO-AGENT PROMPT BODY'; }
    /** The co-agent system prompt id the stub resolves; null = the co-agent has no active prompt. */
    public SystemPromptID: string | null = 'prompt-1';
    protected override resolveCoAgentSystemPrompt(): CoAgentSystemPromptResolution {
        return { Text: 'CO-AGENT PROMPT BODY', PromptID: this.SystemPromptID };
    }
    protected override async createCoAgentObservabilityRun(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        modelID: string,
        vendorID: string,
        userID: string | undefined,
        agentSessionID: string
    ): Promise<{ CoAgentRunID: string; PromptRunID?: string; CoAgentRunStepID?: string } | null> {
        this.ObservabilitySpy({ coAgentID: coAgent.ID, promptID, modelID, vendorID, userID, agentSessionID });
        return this.ObservabilityResult;
    }
    /** id → display name map for resolveTargetAgent (default keeps 'target-1' as 'Sales Agent'). */
    public TargetAgentNames: Record<string, string> = { 'target-1': 'Sales Agent' };
    public TargetActions: MJActionEntityExtended[] = [];
    protected override getTargetAgentActions(): MJActionEntityExtended[] {
        return this.TargetActions;
    }
    protected override resolveTargetAgent(targetAgentID: string): MJAIAgentEntityExtended | null {
        if (!targetAgentID) return null;
        const name = this.TargetAgentNames[targetAgentID] ?? targetAgentID;
        return {
            ID: targetAgentID,
            Name: name,
            Description: name === 'Sales Agent' ? 'Closes deals.' : `${name} agent.`,
        } as unknown as MJAIAgentEntityExtended;
    }
    protected override resolveCoAgent(input: PrepareClientSessionInput): MJAIAgentEntityExtended | null {
        if (input.CoAgent) return input.CoAgent;
        if (input.CoAgentID) return makeCoAgent({ ID: input.CoAgentID });
        return null;
    }
    /** Public passthrough to exercise the multi-target delegation routing decision directly. */
    public ExposeResolveDelegationTarget(requested: string | undefined, input: ExecuteRelayedToolInput) {
        return this.resolveDelegationTarget(requested, input);
    }
    public ExposeBuildSessionParams(
        input: PrepareClientSessionInput,
        coAgent: MJAIAgentEntityExtended,
        modelApiName: string,
        user: UserInfo,
        prov: IMetadataProvider,
        cfg?: RealtimeCoAgentConfig,
        driverClass?: string
    ): Promise<RealtimeSessionParams> {
        return this.buildSessionParams(input, coAgent, modelApiName, user, prov, cfg, driverClass);
    }
    public ExposeExecuteNonTargetTool(
        call: RealtimeToolCall,
        input?: ExecuteRelayedToolInput,
        user?: UserInfo
    ) {
        return this.executeNonTargetTool(call, input, user);
    }
    public ExposeParseActionParams(argumentsJson?: string): Record<string, unknown> {
        return this.parseActionParams(argumentsJson);
    }
    /** Public passthroughs to the session-scoped tool-projection caches (Round 16 leak fix). */
    public ExposeSessionWireActionMaps() { return this.sessionWireActionMaps; }
    public ExposeTargetWireActionMaps() { return this.targetWireActionMaps; }
    public ExposeSessionDirectConfigs() { return this.sessionDirectConfigs; }
    protected override async delegateToTarget(
        _input: ExecuteRelayedToolInput,
        request: DelegateToTargetRequest
    ): Promise<DelegatedResult> {
        return this.DelegateSpy(request);
    }
}

const contextUser = { ID: 'user-1', Email: 'u@example.com' } as unknown as UserInfo;
const provider = {} as unknown as IMetadataProvider;

beforeEach(() => {
    // The service logs each mint (`[RealtimeCoAgent] mint …`) and status line to the console; keep test output clean.
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

function makeCoAgent(overrides: Partial<MJAIAgentEntityExtended> = {}): MJAIAgentEntityExtended {
    return { ID: 'co-1', Name: 'Realtime Co-Agent', InjectNotes: false, InjectExamples: false, ...overrides } as unknown as MJAIAgentEntityExtended;
}

function makePrepInput(overrides: Partial<PrepareClientSessionInput> = {}): PrepareClientSessionInput {
    return {
        CoAgent: makeCoAgent(),
        TargetAgentID: 'target-1',
        AgentSessionID: 'session-1',
        ConversationMessages: [{ role: 'user', content: 'Hello there' }],
        ...overrides
    };
}

// ════════════════════════════════════════════════════════════════════
// Tests
// ════════════════════════════════════════════════════════════════════

describe('RealtimeClientSessionService.PrepareClientSession', () => {
    it('passes the driver MaxSessionSeconds through unchanged, and undefined stays undefined', async () => {
        const withCap = new TestableService();
        withCap.Model.MintedMaxSessionSeconds = 1800;
        const capped = await withCap.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(capped.ClientConfig!.MaxSessionSeconds).toBe(1800);

        const noCap = await new TestableService().PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(noCap.ClientConfig!.MaxSessionSeconds).toBeUndefined();
        expect('MaxSessionSeconds' in noCap.ClientConfig!).toBe(false);
    });

    it('returns Success + ClientConfig with the stable invoke-target tool and a non-empty system prompt', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true);
        expect(result.ClientConfig).toBeDefined();
        expect(result.ClientConfig!.EphemeralToken).toBe('ephemeral-123');
        expect(result.SessionParams).toBeDefined();

        // Stable, target-independent tool present.
        const tools = result.SessionParams!.Tools ?? [];
        expect(tools.some(t => t.Name === INVOKE_TARGET_AGENT_TOOL_NAME)).toBe(true);

        // Non-empty companion system prompt that includes framing + co-agent body + target identity.
        const prompt = result.SessionParams!.SystemPrompt;
        expect(prompt.length).toBeGreaterThan(0);
        expect(prompt).toContain(INVOKE_TARGET_AGENT_TOOL_NAME);
        expect(prompt).toContain('CO-AGENT PROMPT BODY');
        expect(prompt).toContain('Sales Agent');

        // The model was asked to mint the client session with these params.
        expect(svc.Model.ClientCalled).toBe(true);
        expect(svc.Model.LastParams!.Model).toBe('mock-realtime');
    });

    it('surfaces CoAgentRunID + PromptRunID + CoAgentRunStepID when observability run creation succeeds', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput({ UserID: 'voice-user' }), contextUser, provider);

        expect(result.Success).toBe(true);
        expect(result.CoAgentRunID).toBe('co-run-1');
        expect(result.PromptRunID).toBe('prompt-run-1');
        expect(result.CoAgentRunStepID).toBe('run-step-1');

        // Run creation was invoked with the resolved model + prompt + session linkage.
        expect(svc.ObservabilitySpy).toHaveBeenCalledTimes(1);
        expect(svc.ObservabilitySpy.mock.calls[0][0]).toMatchObject({
            modelID: 'm1', promptID: 'prompt-1', agentSessionID: 'session-1', userID: 'voice-user'
        });
    });

    it('still succeeds (omitting the ids) when observability run creation fails', async () => {
        const svc = new TestableService();
        svc.ObservabilityResult = null;
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true);
        expect(result.ClientConfig).toBeDefined();
        expect(result.CoAgentRunID).toBeUndefined();
        expect(result.PromptRunID).toBeUndefined();
        expect(result.CoAgentRunStepID).toBeUndefined();
    });

    describe('logs once at prepare time when the session will have no co-agent prompt run', () => {
        let errorSpy: ReturnType<typeof vi.spyOn>;
        beforeEach(() => { errorSpy = vi.spyOn(coreModule, 'LogError').mockImplementation(() => {}); });
        afterEach(() => { errorSpy.mockRestore(); });

        /** The LogError lines that name the missing co-agent prompt run. */
        function missingRunLines(): string[] {
            return errorSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('no co-agent prompt run'));
        }

        it('names the co-agent and its missing active prompt when the co-agent has none', async () => {
            const svc = new TestableService();
            svc.SystemPromptID = null;
            svc.ObservabilityResult = { CoAgentRunID: 'co-run-1' };

            const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

            expect(result.Success).toBe(true);
            expect(result.PromptRunID).toBeUndefined();
            const lines = missingRunLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("co-agent 'Realtime Co-Agent' (co-1)");
            expect(lines[0]).toContain("no Active 'MJ: AI Agent Prompts' row");
            expect(lines[0]).toContain('session session-1');
        });

        it('says the co-agent run could not be saved when observability creation failed', async () => {
            const svc = new TestableService();
            svc.ObservabilityResult = null;

            await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

            const lines = missingRunLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain('co-agent run');
            expect(lines[0]).toContain('could not be saved');
        });

        it('says the prompt run could not be saved when the co-agent has a prompt but no prompt run came back', async () => {
            const svc = new TestableService();
            svc.ObservabilityResult = { CoAgentRunID: 'co-run-1' };

            await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

            const lines = missingRunLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain('prompt run');
            expect(lines[0]).toContain('prompt-1');
        });

        it('logs nothing when the prompt run exists', async () => {
            const svc = new TestableService();

            await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

            expect(missingRunLines()).toHaveLength(0);
        });
    });

    it('includes caller-supplied extra tools alongside invoke-target', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput({
            ExtraTools: [{ Name: 'ShowChart', Description: 'Render a chart', ParametersSchema: { type: 'object' } }]
        }), contextUser, provider);

        const names = (result.SessionParams!.Tools ?? []).map(t => t.Name);
        expect(names).toContain(INVOKE_TARGET_AGENT_TOOL_NAME);
        expect(names).toContain('ShowChart');
    });

    it('merges extra tools AFTER invoke-target, preserving caller order (client UI tool sets)', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput({
            ExtraTools: [
                { Name: 'Whiteboard.AddNote', Description: 'Add a sticky note', ParametersSchema: { type: 'object' } },
                { Name: 'Whiteboard.Highlight', Description: 'Pulse a highlight', ParametersSchema: { type: 'object' } }
            ]
        }), contextUser, provider);

        const names = (result.SessionParams!.Tools ?? []).map(t => t.Name);
        expect(names).toEqual([INVOKE_TARGET_AGENT_TOOL_NAME, 'Whiteboard.AddNote', 'Whiteboard.Highlight']);
    });

    it('prefers direct app actions during screen sharing and limits the visible-control fallback', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput({
            ExtraTools: [{ Name: 'ContextTool', Description: 'Run app actions', ParametersSchema: { type: 'object' } }],
        }), contextUser, provider);
        expect(result.Success).toBe(true);
        const prompt = svc.Model.LastParams?.SystemPrompt;
        expect(prompt).toContain('Even during screen sharing, prefer the matching MemberJunction client or navigation action');
        expect(prompt).toContain('without waiting for a frame or requesting control');
        expect(prompt).toContain('the user explicitly requests it');
        expect(prompt).toContain('the user has granted control and the action is listed in surfaceSnapshot.SessionActions');
        expect(prompt).toContain('Never use screen control to bypass a denial or a required confirmation');
        expect(prompt).toContain('Never repeat a successful action');
    });

    it('fails gracefully (no throw) when no Realtime model resolves', async () => {
        const svc = new TestableService();
        svc.ResolveModelResult = null;
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(false);
        expect(result.ClientConfig).toBeUndefined();
        expect(result.ErrorMessage).toContain('No usable Realtime model');
    });

    it('fails gracefully when the resolved model does not support client-direct', async () => {
        const svc = new TestableService();
        const nonDirect = new MockRealtimeModel();
        vi.spyOn(nonDirect, 'SupportsClientDirect', 'get').mockReturnValue(false);
        svc.ResolveModelResult = { Model: nonDirect, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime' };

        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('does not support client-direct');
    });

    it('fails gracefully when the co-agent cannot be resolved', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(
            makePrepInput({ CoAgent: undefined, CoAgentID: undefined }),
            contextUser,
            provider
        );
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Realtime Co-Agent could not be resolved');
    });

    it('adds host tools to the tool set and host framing to the prompt WITHOUT the interactive-surface clause', async () => {
        const svc = new TestableService();
        const hostTool: RealtimeToolDefinition = { Name: 'end_call', Description: 'Ends the call', ParametersSchema: { type: 'object', properties: {} } };
        const duplicate: RealtimeToolDefinition = { Name: INVOKE_TARGET_AGENT_TOOL_NAME, Description: 'dup', ParametersSchema: { type: 'object', properties: {} } };
        const result = await svc.PrepareClientSession(
            makePrepInput({ HostTools: [hostTool, duplicate], HostFraming: 'PHONE CALL: audio only.' }),
            contextUser, provider,
        );
        const names = (result.SessionParams!.Tools ?? []).map(t => t.Name);
        expect(names).toContain('end_call');
        expect(names.filter(n => n === INVOKE_TARGET_AGENT_TOOL_NAME)).toHaveLength(1);
        expect(result.SessionParams!.SystemPrompt).toContain('PHONE CALL: audio only.');
        expect(result.SessionParams!.SystemPrompt).not.toContain('interactive-surface');
        expect(result.SessionParams!.SystemPrompt).not.toContain('ControlSharedSurface');
    });

    it('returns a failure result (no throw) when the model rejects minting', async () => {
        const svc = new TestableService();
        vi.spyOn(svc.Model, 'CreateClientSession').mockRejectedValue(new Error('provider down'));
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('provider down');
    });

    it('surfaces the resolved ModelID + ModelName on success', async () => {
        const svc = new TestableService();
        svc.ResolveModelResult = {
            Model: svc.Model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime', ModelName: 'Mock Realtime'
        };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true);
        expect(result.ModelID).toBe('m1');
        expect(result.ModelName).toBe('Mock Realtime');
    });

    it('omits NarrationInstructionsTemplate when the narration prompt is not in metadata', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true);
        // AIEngine is unconfigured in tests → the tolerant resolver yields null → undefined here.
        expect(result.NarrationInstructionsTemplate).toBeUndefined();
    });

    it('surfaces NarrationInstructionsTemplate when the narration prompt resolves', async () => {
        class NarrationService extends TestableService {
            protected override resolveNarrationInstructionsTemplate(): string | null {
                return 'Progress: "{{ progressMessage }}" — say one first-person sentence.';
            }
        }
        const result = await new NarrationService().PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true);
        expect(result.NarrationInstructionsTemplate).toContain('{{ progressMessage }}');
    });

    it('omits DesktopControlNoteTemplate when the desktop-control note prompt is absent and surfaces it when resolved', async () => {
        const absent = await new TestableService().PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(absent.Success).toBe(true);
        expect(absent.DesktopControlNoteTemplate).toBeUndefined();

        class DesktopNoteService extends TestableService {
            protected override resolveDesktopControlNoteTemplate(): string | null {
                return 'Use ControlDesktop with params.operation.';
            }
        }
        const present = await new DesktopNoteService().PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(present.Success).toBe(true);
        expect(present.DesktopControlNoteTemplate).toBe('Use ControlDesktop with params.operation.');
        // When SupportsDesktopControl is false, desktop note is NOT folded into SystemPrompt
        expect(present.SessionParams?.SystemPrompt).not.toContain('Use ControlDesktop with params.operation.');

        // When SupportsDesktopControl is true, desktop note IS folded directly into SystemPrompt
        const desktopEnabled = await new DesktopNoteService().PrepareClientSession(
            makePrepInput({ SupportsDesktopControl: true }),
            contextUser,
            provider,
        );
        expect(desktopEnabled.Success).toBe(true);
        expect(desktopEnabled.SessionParams?.SystemPrompt).toContain('Use ControlDesktop with params.operation.');
    });

    it('deduplicates loadAppAgentSettings across config cascade and client-tool tiers, and conditionally omits Whiteboard guide', async () => {
        let appLoadCalls = 0;
        class DedupAndWhiteboardService extends TestableService {
            protected override async loadAppAgentSettings(): Promise<null> {
                appLoadCalls++;
                return null;
            }
            protected override getCoAgentSystemPromptText(): string {
                return 'Core voice instructions.\n{% if hasWhiteboard %}\n## Drawing and diagramming\nWhiteboard SVG guide\n{% endif %}\nFooter.';
            }
        }

        const noWb = await new DedupAndWhiteboardService().PrepareClientSession(
            makePrepInput({ ApplicationID: 'app-1' }),
            contextUser,
            provider,
        );
        expect(noWb.Success).toBe(true);
        expect(appLoadCalls).toBe(1);
        expect(noWb.SessionParams?.SystemPrompt).toContain('Core voice instructions.');
        expect(noWb.SessionParams?.SystemPrompt).not.toContain('Whiteboard SVG guide');

        const withWb = await new DedupAndWhiteboardService().PrepareClientSession(
            makePrepInput({
                ApplicationID: 'app-1',
                ExtraTools: [{ Name: 'Whiteboard_AddShape', Description: 'Draw', ParametersSchema: {} }],
            }),
            contextUser,
            provider,
        );
        expect(withWb.Success).toBe(true);
        expect(withWb.SessionParams?.SystemPrompt).toContain('Whiteboard SVG guide');
    });
});

// ════════════════════════════════════════════════════════════════════
// Preferred-model resolution (explicit user choice — strict, no fallback)
// ════════════════════════════════════════════════════════════════════

function makeModelEntity(
    overrides: Partial<{ ID: string; Name: string; IsActive: boolean; AIModelType: string }> = {}
): MJAIModelEntityExtended {
    return {
        ID: 'pref-model-1', Name: 'GPT Realtime 2', IsActive: true, AIModelType: 'Realtime', ...overrides
    } as unknown as MJAIModelEntityExtended;
}

/**
 * Exercises the REAL {@link RealtimeClientSessionService.resolvePreferredRealtimeModel} path by
 * stubbing only the metadata/environment seams: model lookup, vendor selection, API-key lookup, and
 * driver instantiation. The default-resolution seam ({@link TestableService.ResolveModelResult})
 * still SUCCEEDS, so any preferred-model failure below also proves there is no silent fallback.
 */
class PreferredModelTestService extends TestableService {
    public ModelEntity: MJAIModelEntityExtended | null = makeModelEntity();
    public Vendor: { VendorID: string; DriverClass: string; APIName: string } | null = {
        VendorID: 'v-pref', DriverClass: 'MockRealtimeDriver', APIName: 'mock-realtime-preferred'
    };
    public ApiKey: string | undefined = 'key-123';

    protected override findModelByID(): MJAIModelEntityExtended | null { return this.ModelEntity; }
    protected override selectRealtimeVendor(): { VendorID: string; DriverClass: string; APIName: string } | null {
        return this.Vendor;
    }
    protected override getAPIKeyForDriver(): string | undefined { return this.ApiKey; }
    protected override createModelInstance(): BaseRealtimeModel | null { return this.Model; }
}

describe('RealtimeClientSessionService preferred-model resolution', () => {
    it('honors PreferredModelID: mints with the chosen model and surfaces its id + name', async () => {
        const svc = new PreferredModelTestService();
        const result = await svc.PrepareClientSession(
            makePrepInput({ PreferredModelID: 'pref-model-1' }), contextUser, provider
        );

        expect(result.Success).toBe(true);
        expect(result.ModelID).toBe('pref-model-1');
        expect(result.ModelName).toBe('GPT Realtime 2');
        // The provider session was minted with the PREFERRED model's vendor API name.
        expect(svc.Model.LastParams!.Model).toBe('mock-realtime-preferred');
    });

    it('fails (naming the id, no fallback) when the preferred model is not found', async () => {
        const svc = new PreferredModelTestService();
        svc.ModelEntity = null;
        const result = await svc.PrepareClientSession(
            makePrepInput({ PreferredModelID: 'missing-model' }), contextUser, provider
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('missing-model');
        expect(result.ErrorMessage).toContain('not found');
        // No silent fallback: the default seam would have succeeded.
        expect(svc.Model.ClientCalled).toBe(false);
    });

    it('fails when the preferred model is inactive', async () => {
        const svc = new PreferredModelTestService();
        svc.ModelEntity = makeModelEntity({ IsActive: false });
        const result = await svc.PrepareClientSession(
            makePrepInput({ PreferredModelID: 'pref-model-1' }), contextUser, provider
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('GPT Realtime 2');
        expect(result.ErrorMessage).toContain('not active');
    });

    it('fails when the preferred model is not a Realtime model', async () => {
        const svc = new PreferredModelTestService();
        svc.ModelEntity = makeModelEntity({ AIModelType: 'LLM' });
        const result = await svc.PrepareClientSession(
            makePrepInput({ PreferredModelID: 'pref-model-1' }), contextUser, provider
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('not a Realtime model');
        expect(result.ErrorMessage).toContain("'LLM'");
    });

    it('fails when the preferred model has no usable vendor/API key', async () => {
        const svc = new PreferredModelTestService();
        svc.Vendor = null;
        const result = await svc.PrepareClientSession(
            makePrepInput({ PreferredModelID: 'pref-model-1' }), contextUser, provider
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('GPT Realtime 2');
        expect(result.ErrorMessage).toContain('no active vendor');
    });

    it('does not consult the preferred path when PreferredModelID is absent (default behavior unchanged)', async () => {
        const svc = new PreferredModelTestService();
        svc.ModelEntity = null; // would fail the preferred path if it were consulted
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        expect(result.Success).toBe(true); // default seam (ResolveModelResult) used
    });
});

describe('RealtimeClientSessionService.ExecuteRelayedTool', () => {
    function makeToolInput(overrides: Partial<ExecuteRelayedToolInput> = {}): ExecuteRelayedToolInput {
        const call: RealtimeToolCall = {
            CallID: 'c1',
            ToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
            Arguments: JSON.stringify({ request: 'do the work' })
        };
        return { AgentSessionID: 'session-1', TargetAgentID: 'target-1', Call: call, ...overrides };
    }

    it('routes the invoke-target tool to the delegate and serializes the result', async () => {
        const svc = new TestableService();
        const result = await svc.ExecuteRelayedTool(makeToolInput(), contextUser, provider);

        expect(svc.DelegateSpy).toHaveBeenCalledTimes(1);
        const req = svc.DelegateSpy.mock.calls[0][0];
        expect(req.CallID).toBe('c1');
        expect(req.AbortSignal).toBeInstanceOf(AbortSignal);

        expect(result.Success).toBe(true);
        expect(JSON.parse(result.ResultJson)).toEqual({ success: true, output: 'delegated-ok' });
    });

    it('routes a non-target tool to the structured "not available" path', async () => {
        const svc = new TestableService();
        const otherCall: RealtimeToolCall = { CallID: 'c2', ToolName: 'ShowChart', Arguments: '{}' };
        const result = await svc.ExecuteRelayedTool(makeToolInput({ Call: otherCall }), contextUser, provider);

        expect(svc.DelegateSpy).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
        expect(JSON.parse(result.ResultJson)).toMatchObject({ success: false });
        expect(result.ResultJson).toContain('not available');
    });

    it('serializes a delegate failure as a structured error tool_response', async () => {
        const svc = new TestableService();
        svc.DelegateSpy.mockResolvedValueOnce({ CallID: 'c1', Success: false, Output: 'target failed' });
        const result = await svc.ExecuteRelayedTool(makeToolInput(), contextUser, provider);

        expect(result.Success).toBe(false);
        expect(JSON.parse(result.ResultJson)).toEqual({ success: false, output: 'target failed' });
    });

    it('surfaces the delegated run\'s Artifacts on the return (alongside the serialized JSON)', async () => {
        const svc = new TestableService();
        const artifacts: DelegatedRunArtifact[] = [{ ArtifactID: 'a-1', ArtifactVersionID: 'av-1', Name: 'Report' }];
        svc.DelegateSpy.mockResolvedValueOnce({ CallID: 'c1', Success: true, Output: 'done', RunID: 'run-9', Artifacts: artifacts });

        const result = await svc.ExecuteRelayedTool(makeToolInput(), contextUser, provider);

        // The transport layer (MJServer resolver) junction-links these into conversation history.
        expect(result.Artifacts).toEqual(artifacts);
        // And the SAME info is embedded in ResultJson for the client overlay.
        expect(JSON.parse(result.ResultJson).artifacts).toEqual([{ artifactId: 'a-1', artifactVersionId: 'av-1', name: 'Report' }]);
    });

    it('leaves Artifacts undefined when the delegation produced none', async () => {
        const svc = new TestableService();
        const result = await svc.ExecuteRelayedTool(makeToolInput(), contextUser, provider);
        expect(result.Artifacts).toBeUndefined();
    });
});

// ════════════════════════════════════════════════════════════════════
// In-flight delegation registry + cancel channel (CancelRealtimeSessionTool's engine)
// ════════════════════════════════════════════════════════════════════

describe('RealtimeClientSessionService.CancelInFlightDelegations', () => {
    function makeToolInput(callID: string, overrides: Partial<ExecuteRelayedToolInput> = {}): ExecuteRelayedToolInput {
        const call: RealtimeToolCall = {
            CallID: callID,
            ToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
            Arguments: JSON.stringify({ request: 'do the work' })
        };
        return { AgentSessionID: 'session-1', TargetAgentID: 'target-1', Call: call, ...overrides };
    }

    /**
     * Service whose delegate HANGS until cancelled, resolving with a "cancelled" failure —
     * mimicking a real delegated run whose `cancellationToken` was pulled. Mirrors the REAL
     * `delegateToTarget`'s signal handling: it listens on BOTH the broker's per-call signal
     * (`request.AbortSignal`) and the registry-combined `input.AbortSignal` the service threads
     * into `ExecuteRelayedTool`'s effective input (the production path combines exactly these
     * two into the delegated run's `cancellationToken`).
     */
    class HangingDelegateService extends TestableService {
        protected override async delegateToTarget(
            input: ExecuteRelayedToolInput,
            request: DelegateToTargetRequest
        ): Promise<DelegatedResult> {
            return new Promise<DelegatedResult>((resolve) => {
                const finish = (): void => resolve({ CallID: request.CallID, Success: false, Output: 'cancelled' });
                if (request.AbortSignal.aborted || input.AbortSignal?.aborted) {
                    finish();
                    return;
                }
                request.AbortSignal.addEventListener('abort', finish, { once: true });
                input.AbortSignal?.addEventListener('abort', finish, { once: true });
            });
        }
    }

    function makeHangingService(): HangingDelegateService {
        return new HangingDelegateService();
    }

    it('aborts ONE in-flight delegation by (sessionId, callId) and returns 1', async () => {
        const svc = makeHangingService();
        const pending = svc.ExecuteRelayedTool(makeToolInput('c1'), contextUser, provider);

        const aborted = svc.CancelInFlightDelegations('session-1', 'c1');
        expect(aborted).toBe(1);

        const result = await pending;
        expect(result.Success).toBe(false);
        expect(JSON.parse(result.ResultJson)).toEqual({ success: false, output: 'cancelled' });
    });

    it('aborts ALL in-flight delegations for the session when callId is omitted', async () => {
        const svc = makeHangingService();
        const p1 = svc.ExecuteRelayedTool(makeToolInput('c1'), contextUser, provider);
        const p2 = svc.ExecuteRelayedTool(makeToolInput('c2'), contextUser, provider);

        const aborted = svc.CancelInFlightDelegations('session-1');
        expect(aborted).toBe(2);

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1.Success).toBe(false);
        expect(r2.Success).toBe(false);
    });

    it('only aborts the targeted call — siblings keep running', async () => {
        const svc = makeHangingService();
        const p1 = svc.ExecuteRelayedTool(makeToolInput('c1'), contextUser, provider);
        const p2 = svc.ExecuteRelayedTool(makeToolInput('c2'), contextUser, provider);

        expect(svc.CancelInFlightDelegations('session-1', 'c1')).toBe(1);
        await p1;

        // c2 is still in flight — a follow-up cancel-all reaches exactly it.
        expect(svc.CancelInFlightDelegations('session-1')).toBe(1);
        await p2;
    });

    it('is tolerant: unknown session / unknown call id return 0 (never throws)', () => {
        const svc = makeHangingService();
        expect(svc.CancelInFlightDelegations('no-such-session')).toBe(0);
        expect(svc.CancelInFlightDelegations('no-such-session', 'c1')).toBe(0);
    });

    it('returns 0 after the delegation completed (registry entries are cleaned up)', async () => {
        const svc = new TestableService(); // default delegate resolves immediately
        await svc.ExecuteRelayedTool(makeToolInput('c1'), contextUser, provider);

        expect(svc.CancelInFlightDelegations('session-1', 'c1')).toBe(0);
        expect(svc.CancelInFlightDelegations('session-1')).toBe(0);
    });

    it('normalizes ids — an uppercased session/call id cancels the same registry entry', async () => {
        const svc = makeHangingService();
        const pending = svc.ExecuteRelayedTool(makeToolInput('call-abc'), contextUser, provider);

        expect(svc.CancelInFlightDelegations('SESSION-1', 'CALL-ABC')).toBe(1);
        const result = await pending;
        expect(result.Success).toBe(false);
    });

    it('scopes the registry per session — cancelling one session leaves another untouched', async () => {
        const svc = makeHangingService();
        const pA = svc.ExecuteRelayedTool(makeToolInput('c1', { AgentSessionID: 'session-A' }), contextUser, provider);
        const pB = svc.ExecuteRelayedTool(makeToolInput('c1', { AgentSessionID: 'session-B' }), contextUser, provider);

        expect(svc.CancelInFlightDelegations('session-A')).toBe(1);
        await pA;

        expect(svc.CancelInFlightDelegations('session-B')).toBe(1);
        await pB;
    });

    it('still combines a caller-supplied AbortSignal — either source cancels the delegate', async () => {
        const svc = makeHangingService();
        const callerController = new AbortController();
        const pending = svc.ExecuteRelayedTool(
            makeToolInput('c1', { AbortSignal: callerController.signal }),
            contextUser,
            provider
        );

        callerController.abort(); // the ORIGINAL barge-in style signal still works
        const result = await pending;
        expect(result.Success).toBe(false);
        expect(JSON.parse(result.ResultJson)).toEqual({ success: false, output: 'cancelled' });
    });

    it('leaves no abort listener on a reused caller AbortSignal once ExecuteRelayedTool finishes', async () => {
        const svc = new TestableService();
        const callerController = new AbortController();

        for (let i = 0; i < 5; i++) {
            await svc.ExecuteRelayedTool(
                makeToolInput(`c-${i}`, { AbortSignal: callerController.signal }),
                contextUser,
                provider
            );
        }

        expect(getEventListeners(callerController.signal, 'abort')).toHaveLength(0);
    });
});

// ════════════════════════════════════════════════════════════════════
// Prior-transcript hydration (resume continuity)
// ════════════════════════════════════════════════════════════════════

describe('RealtimeClientSessionService.PrepareClientSession — PriorTranscript framing', () => {
    it('frames the prior transcript into the system prompt as a labeled prior-conversation section', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(
            makePrepInput({ PriorTranscript: 'User: hello\nAssistant: hi there' }),
            contextUser,
            provider
        );

        const prompt = result.SessionParams!.SystemPrompt;
        expect(prompt).toContain('Earlier in this conversation (a previous live session that you are now resuming)');
        expect(prompt).toContain('User: hello\nAssistant: hi there');
        // The framing sits BEFORE the current-conversation history block.
        expect(prompt.indexOf('Earlier in this conversation')).toBeLessThan(prompt.indexOf('Conversation so far:'));
    });

    it('omits the prior-conversation section when no PriorTranscript is supplied', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.SessionParams!.SystemPrompt).not.toContain('Earlier in this conversation');
    });

    it('omits the section for an empty / whitespace-only PriorTranscript', async () => {
        const svc = new TestableService();
        const result = await svc.PrepareClientSession(makePrepInput({ PriorTranscript: '   \n  ' }), contextUser, provider);
        expect(result.SessionParams!.SystemPrompt).not.toContain('Earlier in this conversation');
    });
});

// ════════════════════════════════════════════════════════════════════
// FinalizeCoAgentRun
// ════════════════════════════════════════════════════════════════════

interface FakeRun {
    [key: string]: unknown;
    ID: string;
    Status: string;
    CompletedAt?: Date;
    Load: (id: string) => Promise<boolean>;
    Save: () => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
}

function makeRun(overrides: Partial<FakeRun> = {}): FakeRun {
    return {
        ID: 'run-1',
        Status: 'Running',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        LatestResult: { CompleteMessage: '' },
        ...overrides,
    };
}

/** Provider whose GetEntityObject returns a fixed run per entity name. */
function makeRunProvider(byName: (entityName: string) => FakeRun): IMetadataProvider {
    return { GetEntityObject: vi.fn(async (name: string) => byName(name)) } as unknown as IMetadataProvider;
}

describe('RealtimeClientSessionService.AppendPromptRunMessage', () => {
    it('appends a turn to an empty Messages array', async () => {
        const promptRun = makeRun({ ID: 'pr-1', Messages: null });
        const svc = new RealtimeClientSessionService();

        const ok = await svc.AppendPromptRunMessage('pr-1', 'user', 'hello', false, contextUser, makeRunProvider(() => promptRun));

        expect(ok).toBe(true);
        expect(JSON.parse(promptRun.Messages as string)).toEqual([{ role: 'user', content: 'hello' }]);
    });

    it('appends to existing Messages, preserving prior turns', async () => {
        const promptRun = makeRun({ ID: 'pr-1', Messages: JSON.stringify([{ role: 'user', content: 'hi' }]) });
        const svc = new RealtimeClientSessionService();

        await svc.AppendPromptRunMessage('pr-1', 'assistant', 'hello back', false, contextUser, makeRunProvider(() => promptRun));

        expect(JSON.parse(promptRun.Messages as string)).toEqual([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'hello back' },
        ]);
    });

    it('replacePrevious swaps the last same-role message (streaming correction)', async () => {
        const promptRun = makeRun({ ID: 'pr-1', Messages: JSON.stringify([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'partial' },
        ]) });
        const svc = new RealtimeClientSessionService();

        await svc.AppendPromptRunMessage('pr-1', 'assistant', 'final full text', true, contextUser, makeRunProvider(() => promptRun));

        expect(JSON.parse(promptRun.Messages as string)).toEqual([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'final full text' },
        ]);
    });

    it('replacePrevious appends when the last message is a different role', async () => {
        const promptRun = makeRun({ ID: 'pr-1', Messages: JSON.stringify([{ role: 'user', content: 'hi' }]) });
        const svc = new RealtimeClientSessionService();

        await svc.AppendPromptRunMessage('pr-1', 'assistant', 'reply', true, contextUser, makeRunProvider(() => promptRun));

        expect(JSON.parse(promptRun.Messages as string)).toEqual([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'reply' },
        ]);
    });

    it('returns false (never throws) when the prompt run cannot be loaded', async () => {
        const promptRun = makeRun({ ID: 'missing', Load: vi.fn(async () => false) });
        const svc = new RealtimeClientSessionService();

        expect(await svc.AppendPromptRunMessage('missing', 'user', 'x', false, contextUser, makeRunProvider(() => promptRun))).toBe(false);
    });

    it('returns false when the save fails', async () => {
        const promptRun = makeRun({ ID: 'pr-1', Messages: null, Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'db down' } });
        const svc = new RealtimeClientSessionService();

        expect(await svc.AppendPromptRunMessage('pr-1', 'user', 'x', false, contextUser, makeRunProvider(() => promptRun))).toBe(false);
    });
});

describe('RealtimeClientSessionService — prompt-run write serialization (no clobber)', () => {
    /**
     * Models the production race: each GetEntityObject yields a FRESH entity whose Load copies from a shared
     * backing store and Save writes the whole row back. Without serialization, a concurrent usage save would
     * persist the stale Messages it loaded and wipe a freshly-appended turn (and vice-versa).
     */
    function makeStatefulRunProvider(store: { Messages: string | null; TokensPrompt: number; TokensCompletion: number; TokensUsed: number }): IMetadataProvider {
        return {
            GetEntityObject: vi.fn(async () => {
                const entity: Record<string, unknown> = {
                    Load: async () => {
                        entity.Messages = store.Messages;
                        entity.TokensPrompt = store.TokensPrompt;
                        entity.TokensCompletion = store.TokensCompletion;
                        entity.TokensUsed = store.TokensUsed;
                        return true;
                    },
                    Save: async () => {
                        store.Messages = entity.Messages as string | null;
                        store.TokensPrompt = entity.TokensPrompt as number;
                        store.TokensCompletion = entity.TokensCompletion as number;
                        store.TokensUsed = entity.TokensUsed as number;
                        return true;
                    },
                    LatestResult: { CompleteMessage: '' },
                };
                return entity;
            }),
        } as unknown as IMetadataProvider;
    }

    it('interleaved usage checkpoints and message appends preserve BOTH (neither clobbers the other)', async () => {
        const store = { Messages: null as string | null, TokensPrompt: 0, TokensCompletion: 0, TokensUsed: 0 };
        const provider = makeStatefulRunProvider(store);
        const svc = new RealtimeClientSessionService();

        // Fire many appends and usage checkpoints concurrently against the same run.
        const ops: Promise<boolean>[] = [];
        for (let i = 0; i < 8; i++) {
            ops.push(svc.AppendPromptRunMessage('pr-1', i % 2 === 0 ? 'user' : 'assistant', `turn ${i}`, false, contextUser, provider));
            ops.push(svc.AccumulatePromptRunUsage('pr-1', 100, 25, contextUser, provider));
        }
        await Promise.all(ops);

        // All 8 turns survived (usage saves didn't revert Messages) ...
        expect(JSON.parse(store.Messages as string)).toHaveLength(8);
        // ... and all 8 usage deltas accumulated (appends didn't revert tokens).
        expect(store.TokensPrompt).toBe(800);
        expect(store.TokensCompletion).toBe(200);
        expect(store.TokensUsed).toBe(1000);
    });

    it('does not overwrite Status/CompletedAt/Success when another host or janitor instance finalizes the run before a late usage flush', async () => {
        const store = {
            Status: 'Running',
            CompletedAt: undefined as Date | undefined,
            Success: undefined as boolean | undefined,
            Messages: null as string | null,
            TokensPrompt: 0,
            TokensCompletion: 0,
            TokensUsed: 0,
        };
        const crossHostProvider: IMetadataProvider = {
            GetEntityObject: vi.fn(async () => {
                const entity: Record<string, unknown> = {
                    Load: async () => {
                        entity.Status = store.Status;
                        entity.CompletedAt = store.CompletedAt;
                        entity.Success = store.Success;
                        entity.Messages = store.Messages;
                        entity.TokensPrompt = store.TokensPrompt;
                        entity.TokensCompletion = store.TokensCompletion;
                        entity.TokensUsed = store.TokensUsed;
                        return true;
                    },
                    Save: async () => {
                        store.Status = entity.Status as string;
                        store.CompletedAt = entity.CompletedAt as Date | undefined;
                        store.Success = entity.Success as boolean | undefined;
                        store.Messages = entity.Messages as string | null;
                        store.TokensPrompt = entity.TokensPrompt as number;
                        store.TokensCompletion = entity.TokensCompletion as number;
                        store.TokensUsed = entity.TokensUsed as number;
                        return true;
                    },
                    LatestResult: { CompleteMessage: '' },
                };
                return entity;
            }),
        } as unknown as IMetadataProvider;

        const hostA = new RealtimeClientSessionService();
        const hostB = new RealtimeClientSessionService();

        await hostA.AppendPromptRunMessage('pr-cross-host', 'user', 'hello', false, contextUser, crossHostProvider);
        await hostA.AccumulatePromptRunUsage('pr-cross-host', 30, 15, contextUser, crossHostProvider);

        // Host B (or SessionJanitor) reaps/finalizes the prompt run.
        await hostB.FinalizeCoAgentRun(null, 'pr-cross-host', contextUser, crossHostProvider, true);
        expect(store.Status).toBe('Completed');
        expect(store.Success).toBe(true);
        expect(store.CompletedAt).toBeInstanceOf(Date);

        // A post-close usage flush arrives on Host A; it must accumulate tokens without reverting Status to 'Running'.
        await hostA.AccumulatePromptRunUsage('pr-cross-host', 20, 10, contextUser, crossHostProvider);
        expect(store.Status).toBe('Completed');
        expect(store.Success).toBe(true);
        expect(store.CompletedAt).toBeInstanceOf(Date);
        expect(store.TokensPrompt).toBe(50);
        expect(store.TokensCompletion).toBe(25);
        expect(store.TokensUsed).toBe(75);
    });

    it('calls assembleMemoryContext once per PrepareRealtimeSessionParams and puts it in the system prompt', async () => {
        class CountingPrepService extends TestableService {
            public MemoryCalls = 0;
            protected override async assembleMemoryContext(): Promise<string> {
                this.MemoryCalls++;
                return 'MEMORY_BLOCK';
            }
        }
        const svc = new CountingPrepService();
        const prep = await svc.PrepareRealtimeSessionParams(makePrepInput(), contextUser, provider);
        expect(prep.Success).toBe(true);
        expect(svc.MemoryCalls).toBe(1);
        expect(prep.SessionParams?.InitialContext).toBe('MEMORY_BLOCK');
        expect(prep.SessionParams?.SystemPrompt).toContain('MEMORY_BLOCK');
    });

    it('keeps an override written against the original signature working (bizapps-caliber appends a persona this way)', async () => {
        // The shape of bizapps-caliber's CaliberPersonaClientSessionService override: the original five
        // parameters, forwarded to super. A protected seam is published API, so this must keep compiling and
        // receive the caller and provider under their own names.
        const received: Array<{ ContextUser: unknown; Provider: unknown; EffectiveConfig: unknown }> = [];
        class OriginalSignatureOverride extends TestableService {
            protected override async assembleMemoryContext(): Promise<string> {
                return 'MEMORY_BLOCK';
            }
            protected override async buildCompanionSystemPrompt(
                input: PrepareClientSessionInput,
                coAgent: MJAIAgentEntityExtended,
                user: UserInfo,
                prov: IMetadataProvider,
                effectiveConfig?: RealtimeCoAgentConfig,
            ): Promise<string> {
                received.push({ ContextUser: user, Provider: prov, EffectiveConfig: effectiveConfig });
                const base = await super.buildCompanionSystemPrompt(input, coAgent, user, prov, effectiveConfig);
                return `${base}\n\nPERSONA_BLOCK`;
            }
        }
        const prep = await new OriginalSignatureOverride().PrepareRealtimeSessionParams(makePrepInput(), contextUser, provider);
        expect(prep.Success).toBe(true);
        expect(received).toHaveLength(1);
        expect(received[0].ContextUser).toBe(contextUser);
        expect(received[0].Provider).toBe(provider);
        expect(typeof received[0].EffectiveConfig).toBe('object');
        expect(prep.SessionParams?.SystemPrompt).toContain('MEMORY_BLOCK');
        expect(prep.SessionParams?.SystemPrompt).toContain('PERSONA_BLOCK');
    });
});

describe('RealtimeClientSessionService.FinalizeCoAgentRun', () => {
    it('completes both runs (Status, CompletedAt, Success) when they are still Running', async () => {
        const agentRun = makeRun({ ID: 'co-run-1' });
        const promptRun = makeRun({ ID: 'prompt-run-1' });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true);

        expect(agentRun.Status).toBe('Completed');
        expect(agentRun.CompletedAt).toBeInstanceOf(Date);
        expect(agentRun.Success).toBe(true);
        expect(agentRun.Save).toHaveBeenCalledTimes(1);
        expect(promptRun.Status).toBe('Completed');
        expect(promptRun.CompletedAt).toBeInstanceOf(Date);
        expect(promptRun.Success).toBe(true);
        expect(promptRun.Save).toHaveBeenCalledTimes(1);
    });

    it('marks runs Failed when success=false', async () => {
        const agentRun = makeRun({ ID: 'co-run-1' });
        const prov = makeRunProvider(() => agentRun);
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun('co-run-1', null, contextUser, prov, false);

        expect(agentRun.Status).toBe('Failed');
        expect(agentRun.Success).toBe(false);
        expect(agentRun.Save).toHaveBeenCalledTimes(1);
    });

    it('completes the co-agent run step (Status, CompletedAt, Success) when its id is supplied', async () => {
        const agentRun = makeRun({ ID: 'co-run-1' });
        const promptRun = makeRun({ ID: 'prompt-run-1' });
        const runStep = makeRun({ ID: 'run-step-1' });
        const prov = makeRunProvider(name => {
            if (name === 'MJ: AI Agent Runs') return agentRun;
            if (name === 'MJ: AI Agent Run Steps') return runStep;
            return promptRun;
        });
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true, 'run-step-1');

        expect(runStep.Load).toHaveBeenCalledWith('run-step-1');
        expect(runStep.Status).toBe('Completed');
        expect(runStep.CompletedAt).toBeInstanceOf(Date);
        expect(runStep.Success).toBe(true);
        expect(runStep.ErrorMessage).toBeUndefined();
        expect(runStep.Save).toHaveBeenCalledTimes(1);
    });

    it('marks the run step Failed (Success false, ErrorMessage stamped) on an error close', async () => {
        const runStep = makeRun({ ID: 'run-step-1' });
        const prov = makeRunProvider(() => runStep);
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun(null, null, contextUser, prov, false, 'run-step-1');

        expect(runStep.Status).toBe('Failed');
        expect(runStep.Success).toBe(false);
        expect(runStep.ErrorMessage).toContain('error state');
        expect(runStep.Save).toHaveBeenCalledTimes(1);
    });

    it("stamps a failure's own error on the run, its prompt run and its step (a bridge start that failed)", async () => {
        const startError = 'Failed to create AIAgentSessionBridge: the user may not create MJ: AI Agent Session Bridges';
        const agentRun = makeRun({ ID: 'co-run-1' });
        const promptRun = makeRun({ ID: 'prompt-run-1' });
        const runStep = makeRun({ ID: 'run-step-1' });
        const prov = makeRunProvider(name => {
            if (name === 'MJ: AI Agent Runs') return agentRun;
            if (name === 'MJ: AI Agent Run Steps') return runStep;
            return promptRun;
        });

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, false, 'run-step-1', startError);

        for (const record of [agentRun, promptRun, runStep]) {
            expect(record).toMatchObject({ Status: 'Failed', Success: false, ErrorMessage: startError });
        }
    });

    it('stamps no error on a run that completed, whatever message comes with it', async () => {
        const agentRun = makeRun({ ID: 'co-run-1' });
        const promptRun = makeRun({ ID: 'prompt-run-1' });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true, null, 'not a failure');

        expect(agentRun).toMatchObject({ Status: 'Completed', Success: true });
        expect(agentRun.ErrorMessage).toBeUndefined();
        expect(promptRun.ErrorMessage).toBeUndefined();
    });

    it('is a no-op for an already-finalized (non-Running) run step', async () => {
        const runStep = makeRun({ ID: 'run-step-1', Status: 'Completed' });
        const prov = makeRunProvider(() => runStep);
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun(null, null, contextUser, prov, true, 'run-step-1');

        expect(runStep.Save).not.toHaveBeenCalled();
    });

    it('tolerates a run-step finalize save failure (logged, never thrown)', async () => {
        const runStep = makeRun({ ID: 'run-step-1', Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'db down' } });
        const prov = makeRunProvider(() => runStep);
        const svc = new RealtimeClientSessionService();

        await expect(
            svc.FinalizeCoAgentRun(null, null, contextUser, prov, true, 'run-step-1')
        ).resolves.toBeUndefined();
    });

    it('is a no-op for an already-finalized (non-Running) run', async () => {
        const agentRun = makeRun({ ID: 'co-run-1', Status: 'Completed' });
        const prov = makeRunProvider(() => agentRun);
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun('co-run-1', null, contextUser, prov, true);

        expect(agentRun.Status).toBe('Completed');
        expect(agentRun.Save).not.toHaveBeenCalled();
    });

    it('is a no-op when a run cannot be loaded', async () => {
        const agentRun = makeRun({ ID: 'missing', Load: vi.fn(async () => false) });
        const prov = makeRunProvider(() => agentRun);
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun('missing', null, contextUser, prov, true);

        expect(agentRun.Save).not.toHaveBeenCalled();
    });

    it('skips all three when ids are null', async () => {
        const getEntity = vi.fn();
        const prov = { GetEntityObject: getEntity } as unknown as IMetadataProvider;
        const svc = new RealtimeClientSessionService();

        await svc.FinalizeCoAgentRun(null, null, contextUser, prov, true, null);

        expect(getEntity).not.toHaveBeenCalled();
    });

    it('tolerates a finalize save failure (logged, never thrown) and still finalizes the sibling run', async () => {
        const agentRun = makeRun({ ID: 'co-run-1', Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'db down' } });
        const promptRun = makeRun({ ID: 'prompt-run-1' });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));
        const svc = new RealtimeClientSessionService();

        await expect(
            svc.FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true)
        ).resolves.toBeUndefined();

        // The agent-run save failed, but the prompt run was still finalized afterward.
        expect(promptRun.Status).toBe('Completed');
        expect(promptRun.Save).toHaveBeenCalledTimes(1);
    });
});

// ════════════════════════════════════════════════════════════════════
// createCoAgentObservabilityRun — REAL DB-seam path (fake provider):
// field stamping, best-effort containment, prompt-run skip/failure.
// ════════════════════════════════════════════════════════════════════

/** Exposes the protected observability-run creation seam against a fake provider. */
class ObservabilityTestService extends RealtimeClientSessionService {
    public CallCreateObservabilityRun(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        modelID: string,
        vendorID: string,
        userID: string | undefined,
        agentSessionID: string,
        prov: IMetadataProvider,
        conversationID?: string,
    ): Promise<{ CoAgentRunID: string; PromptRunID?: string; CoAgentRunStepID?: string } | null> {
        return this.createCoAgentObservabilityRun(
            coAgent, promptID, modelID, vendorID, userID, agentSessionID, contextUser, prov, conversationID
        );
    }
}

interface FakeObsRun extends FakeRun {
    NewRecord: () => void;
}

function makeObsRun(id: string, overrides: Partial<FakeObsRun> = {}): FakeObsRun {
    return {
        ...makeRun({ ID: id }),
        NewRecord: vi.fn(),
        ...overrides,
    } as FakeObsRun;
}

/** Three-way provider routing for the agent run / prompt run / run step entities. */
function makeObsProvider(agentRun: FakeObsRun, promptRun: FakeObsRun, runStep: FakeObsRun): IMetadataProvider {
    return makeRunProvider(name => {
        if (name === 'MJ: AI Agent Runs') return agentRun;
        if (name === 'MJ: AI Agent Run Steps') return runStep;
        return promptRun;
    });
}

// ════════════════════════════════════════════════════════════════════
// The co-agent run: the voice model's cost, and liveness for the run watchdog
// ════════════════════════════════════════════════════════════════════

/** A provider the run watchdog accepts (a database provider), serving the given fakes. */
function makeDatabaseProvider(byName: (entityName: string) => FakeRun): IMetadataProvider {
    return Object.assign(Object.create(coreModule.DatabaseProviderBase.prototype), {
        GetEntityObject: vi.fn(async (name: string) => byName(name)),
    }) as IMetadataProvider;
}

describe('RealtimeClientSessionService — the co-agent run carries the voice model\'s cost', () => {
    /** What a 17-minute Gemini Live call accumulated on its prompt run (prod, 2026-10-02). */
    const callUsage = { TokensPrompt: 1_048_871, TokensCompletion: 5_879, TokensUsed: 1_054_750, Cost: 0.81310875, TotalCost: 0.81310875 };

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('copies the prompt run\'s tokens and cost onto the co-agent run when the session ends', async () => {
        const agentRun = makeRun({ ID: 'co-run-1', Dirty: true });
        const promptRun = makeRun({ ID: 'prompt-run-1', ...callUsage });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true);

        // Before: TotalCost stayed 0, so anything summing agent runs saw only the delegated runs.
        expect(agentRun).toMatchObject({
            TotalPromptTokensUsed: 1_048_871,
            TotalCompletionTokensUsed: 5_879,
            TotalTokensUsed: 1_054_750,
            TotalCost: 0.81310875,
        });
        expect(agentRun.Save).toHaveBeenCalledTimes(2); // the finalize, then the totals
    });

    it('still charges a run the watchdog (or a shutdown) already ended', async () => {
        const agentRun = makeRun({ ID: 'co-run-1', Status: 'Failed', Dirty: true });
        const promptRun = makeRun({ ID: 'prompt-run-1', ...callUsage });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true);

        expect(agentRun.Status).toBe('Failed'); // the status is not rewritten …
        expect(agentRun.TotalCost).toBe(0.81310875); // … but the cost is owed all the same
    });

    it('falls back to the prompt run\'s own cost and summed tokens when the totals are missing', async () => {
        const agentRun = makeRun({ ID: 'co-run-1', Dirty: true });
        const promptRun = makeRun({ ID: 'prompt-run-1', TokensPrompt: 100, TokensCompletion: 20, TokensUsed: null, Cost: 0.5, TotalCost: null });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true);

        expect(agentRun).toMatchObject({ TotalTokensUsed: 120, TotalCost: 0.5 });
    });

    it('leaves the run\'s totals alone when the session had no prompt run', async () => {
        const agentRun = makeRun({ ID: 'co-run-1' });

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', null, contextUser, makeRunProvider(() => agentRun), true);

        expect(agentRun.TotalCost).toBeUndefined();
    });
});

describe('RealtimeClientSessionService — the co-agent run stays alive for the run watchdog', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers a session\'s co-agent run — only with an id, and only on a database provider', () => {
        const track = vi.spyOn(AgentRunWatchdog.Instance, 'Track').mockImplementation(() => undefined);
        const svc = new RealtimeClientSessionService();
        const dbProvider = makeDatabaseProvider(() => makeRun());

        svc.KeepCoAgentRunAlive('co-run-1', dbProvider, contextUser);
        svc.KeepCoAgentRunAlive(null, dbProvider, contextUser);
        svc.KeepCoAgentRunAlive('co-run-1', makeRunProvider(() => makeRun()), contextUser); // can't stamp heartbeats

        expect(track.mock.calls).toEqual([['co-run-1', dbProvider, contextUser]]);
    });

    it('registers the run the moment it is created, so a long call is never taken for a dead process', async () => {
        const track = vi.spyOn(AgentRunWatchdog.Instance, 'Track').mockImplementation(() => undefined);
        const agentRun = makeObsRun('co-run-real');
        const prov = makeDatabaseProvider(name => {
            if (name === 'MJ: AI Agent Runs') return agentRun;
            return makeObsRun(name === 'MJ: AI Agent Run Steps' ? 'run-step-real' : 'prompt-run-real');
        });

        await new ObservabilityTestService().CallCreateObservabilityRun(makeCoAgent(), 'prompt-1', 'model-1', 'vendor-1', 'u1', 'session-1', prov);

        expect(track).toHaveBeenCalledWith('co-run-real', prov, contextUser);
    });

    it('unregisters it, and still charges it, even when finalizing the run throws', async () => {
        const untrack = vi.spyOn(AgentRunWatchdog.Instance, 'Untrack');
        let agentRunLoads = 0;
        const agentRun = makeRun({
            ID: 'co-run-1',
            Dirty: true,
            // The finalize's load fails hard; the cost copy's load (the second) succeeds.
            Load: vi.fn(async () => {
                agentRunLoads++;
                if (agentRunLoads === 1) {
                    throw new Error('connection reset');
                }
                return true;
            }),
        });
        const promptRun = makeRun({ ID: 'prompt-run-1', TokensPrompt: 10, TokensCompletion: 2, TokensUsed: 12, TotalCost: 0.25 });
        const prov = makeRunProvider(name => (name === 'MJ: AI Agent Runs' ? agentRun : promptRun));

        await expect(
            new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', 'prompt-run-1', contextUser, prov, true)
        ).rejects.toThrow('connection reset');

        expect(untrack).toHaveBeenCalledWith('co-run-1');
        expect(agentRun.TotalCost).toBe(0.25);
    });

    it('unregisters it when the session ends', async () => {
        const untrack = vi.spyOn(AgentRunWatchdog.Instance, 'Untrack');

        await new RealtimeClientSessionService().FinalizeCoAgentRun('co-run-1', null, contextUser, makeRunProvider(() => makeRun({ ID: 'co-run-1' })), true);

        expect(untrack).toHaveBeenCalledWith('co-run-1');
    });
});

describe('RealtimeClientSessionService.createCoAgentObservabilityRun (real path)', () => {
    it('creates the co-agent AIAgentRun + linked AIPromptRun + single run step with full linkage stamping', async () => {
        const agentRun = makeObsRun('co-run-real');
        const promptRun = makeObsRun('prompt-run-real');
        const runStep = makeObsRun('run-step-real');
        const prov = makeObsProvider(agentRun, promptRun, runStep);
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(
            makeCoAgent(), 'prompt-77', 'model-77', 'vendor-77', 'voice-user', 'session-77', prov, 'conv-77'
        );

        expect(result).toEqual({ CoAgentRunID: 'co-run-real', PromptRunID: 'prompt-run-real', CoAgentRunStepID: 'run-step-real' });

        // Agent run stamping.
        expect(agentRun.NewRecord).toHaveBeenCalled();
        expect(agentRun.AgentID).toBe('co-1');
        expect(agentRun.Status).toBe('Running');
        expect(agentRun.StartedAt).toBeInstanceOf(Date);
        expect(agentRun.AgentSessionID).toBe('session-77');
        expect(agentRun.ConversationID).toBe('conv-77');
        expect(agentRun.UserID).toBe('voice-user');

        // Prompt run stamping + linkage back to the co-agent run AND the co-agent itself —
        // PromptID puts the run on the prompt's run history, AgentID on agent-scoped views.
        expect(promptRun.NewRecord).toHaveBeenCalled();
        expect(promptRun.PromptID).toBe('prompt-77');
        expect(promptRun.ModelID).toBe('model-77');
        expect(promptRun.VendorID).toBe('vendor-77');   // required — without it the save fails ("Vendor cannot be null")
        expect(promptRun.AgentID).toBe('co-1');
        expect(promptRun.Status).toBe('Running');
        expect(promptRun.RunType).toBe('Single');
        expect(promptRun.RunAt).toBeInstanceOf(Date);
        // The single Timeline step: StepType Prompt targeting the system prompt + its prompt run.
        expect(runStep.NewRecord).toHaveBeenCalled();
        expect(runStep.AgentRunID).toBe('co-run-real');
        expect(runStep.StepNumber).toBe(1);
        expect(runStep.StepType).toBe('Prompt');
        expect(runStep.StepName).toBe('Realtime session system prompt');
        expect(runStep.TargetID).toBe('prompt-77');
        expect(runStep.TargetLogID).toBe('prompt-run-real');
        expect(runStep.Status).toBe('Running');
        expect(runStep.StartedAt).toBeInstanceOf(Date);
        expect(runStep.Save).toHaveBeenCalledTimes(1);
    });

    it('leaves ConversationID/UserID unset when not supplied', async () => {
        const agentRun = makeObsRun('co-run-real');
        const prov = makeRunProvider(() => agentRun);
        const svc = new ObservabilityTestService();

        await svc.CallCreateObservabilityRun(makeCoAgent(), null, 'model-1', 'vendor-1', undefined, 'session-1', prov);

        expect(agentRun.ConversationID).toBeUndefined();
        expect(agentRun.UserID).toBeUndefined();
    });

    it('returns null (no prompt run attempted) when the agent-run save fails — best-effort', async () => {
        const agentRun = makeObsRun('co-run-fail', { Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'fk violation' } });
        const getEntity = vi.fn(async () => agentRun);
        const prov = { GetEntityObject: getEntity } as unknown as IMetadataProvider;
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(makeCoAgent(), 'prompt-1', 'model-1', 'vendor-1', 'u1', 's1', prov);

        expect(result).toBeNull();
        expect(getEntity).toHaveBeenCalledTimes(1); // only the agent run was ever requested
    });

    it('skips the prompt run AND run step (ids undefined) when no co-agent prompt resolved', async () => {
        const agentRun = makeObsRun('co-run-real');
        const getEntity = vi.fn(async () => agentRun);
        const prov = { GetEntityObject: getEntity } as unknown as IMetadataProvider;
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(makeCoAgent(), null, 'model-1', 'vendor-1', 'u1', 's1', prov);

        expect(result).toEqual({ CoAgentRunID: 'co-run-real', PromptRunID: undefined, CoAgentRunStepID: undefined });
        expect(getEntity).toHaveBeenCalledTimes(1); // neither the prompt run nor the step was requested
    });

    it('still returns the CoAgentRunID — and creates the step WITHOUT a TargetLogID — when only the prompt-run save fails', async () => {
        const agentRun = makeObsRun('co-run-real');
        const promptRun = makeObsRun('prompt-run-fail', { Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'boom' } });
        const runStep = makeObsRun('run-step-real');
        const prov = makeObsProvider(agentRun, promptRun, runStep);
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(makeCoAgent(), 'prompt-1', 'model-1', 'vendor-1', 'u1', 's1', prov);

        expect(result).toEqual({ CoAgentRunID: 'co-run-real', PromptRunID: undefined, CoAgentRunStepID: 'run-step-real' });
        expect(runStep.TargetID).toBe('prompt-1');
        expect(runStep.TargetLogID).toBeNull();
    });

    it('omits only the CoAgentRunStepID (runs still returned) when the run-step save fails — best-effort', async () => {
        const agentRun = makeObsRun('co-run-real');
        const promptRun = makeObsRun('prompt-run-real');
        const runStep = makeObsRun('run-step-fail', { Save: vi.fn(async () => false), LatestResult: { CompleteMessage: 'step boom' } });
        const prov = makeObsProvider(agentRun, promptRun, runStep);
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(makeCoAgent(), 'prompt-1', 'model-1', 'vendor-1', 'u1', 's1', prov);

        expect(result).toEqual({ CoAgentRunID: 'co-run-real', PromptRunID: 'prompt-run-real', CoAgentRunStepID: undefined });
    });

    it('contains a THROWN run-step failure (runs still returned) — step creation never breaks the session', async () => {
        const agentRun = makeObsRun('co-run-real');
        const promptRun = makeObsRun('prompt-run-real');
        const getEntity = vi.fn(async (name: string) => {
            if (name === 'MJ: AI Agent Run Steps') {
                throw new Error('run step entity unavailable');
            }
            return name === 'MJ: AI Agent Runs' ? agentRun : promptRun;
        });
        const prov = { GetEntityObject: getEntity } as unknown as IMetadataProvider;
        const svc = new ObservabilityTestService();

        const result = await svc.CallCreateObservabilityRun(makeCoAgent(), 'prompt-1', 'model-1', 'vendor-1', 'u1', 's1', prov);

        expect(result).toEqual({ CoAgentRunID: 'co-run-real', PromptRunID: 'prompt-run-real', CoAgentRunStepID: undefined });
    });
});

// ════════════════════════════════════════════════════════════════════
// delegateToTarget — REAL path (AgentRunner mocked): progress streaming,
// AwaitingFeedback question + PausedRunID, and ResumeRunID resumption.
// ════════════════════════════════════════════════════════════════════

/**
 * Exposes the protected {@link RealtimeClientSessionService.delegateToTarget} and stubs only the
 * DB-backed seams (target resolution + parent-run load). The REAL delegateToTarget runs against the
 * module-mocked AgentRunner so we can assert exactly what it passes to RunAgent + how it maps results.
 */
class DelegateTestService extends RealtimeClientSessionService {
    /** What the stubbed DB seam returns when artifact creation is eligible. */
    public ArtifactsResult: DelegatedRunArtifact[] | undefined = undefined;
    /** Spy on the DB-backed artifact seam — called ONLY when the eligibility guards pass. */
    public ProcessArtifactsSpy = vi.fn();

    protected override resolveTargetAgent(targetAgentID: string): MJAIAgentEntityExtended | null {
        if (!targetAgentID) return null;
        return { ID: targetAgentID, Name: 'Query Builder', Description: 'Builds queries.' } as unknown as MJAIAgentEntityExtended;
    }
    protected override async loadParentRun(): Promise<null> {
        return null;
    }
    protected override async processRunArtifacts(): Promise<DelegatedRunArtifact[] | undefined> {
        this.ProcessArtifactsSpy();
        return this.ArtifactsResult;
    }
    public CallDelegate(
        input: ExecuteRelayedToolInput,
        request: DelegateToTargetRequest
    ): Promise<DelegatedResult> {
        // Reach the protected method for testing.
        return (this as unknown as {
            delegateToTarget: (i: ExecuteRelayedToolInput, r: DelegateToTargetRequest, u: UserInfo, p: IMetadataProvider) => Promise<DelegatedResult>;
        }).delegateToTarget(input, request, contextUser, provider);
    }
}

function makeDelegateInput(overrides: Partial<ExecuteRelayedToolInput> = {}): ExecuteRelayedToolInput {
    return {
        AgentSessionID: 'session-1',
        TargetAgentID: 'target-1',
        Call: { CallID: 'c1', ToolName: INVOKE_TARGET_AGENT_TOOL_NAME, Arguments: JSON.stringify({ request: 'build it' }) },
        ...overrides,
    };
}

function makeDelegateRequest(overrides: Partial<DelegateToTargetRequest> = {}): DelegateToTargetRequest {
    return { CallID: 'c1', Arguments: JSON.stringify({ request: 'build it' }), AbortSignal: new AbortController().signal, ...overrides };
}

describe('RealtimeClientSessionService.delegateToTarget (real path)', () => {
    beforeEach(() => {
        runAgentMock.mockReset();
    });

    it('threads OnProgress through to RunAgent', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const onProgress = vi.fn();
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({ OnProgress: onProgress }), makeDelegateRequest());

        expect(runAgentMock).toHaveBeenCalledTimes(1);
        const passed = runAgentMock.mock.calls[0][0];
        expect(passed.onProgress).toBe(onProgress);
        // A fresh (non-resume) run does NOT set lastRunId / autoPopulateLastRunPayload.
        expect(passed.lastRunId).toBeUndefined();
        expect(passed.autoPopulateLastRunPayload).toBeUndefined();
    });

    it("threads the session's run scope and active skills into the delegated run (#5624)", async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({
            RunScope: { PrimaryScopeEntityName: 'Organizations', PrimaryScopeRecordID: 'TENANT-A', SecondaryScopes: { Region: 'EU' }, SearchScopeIDs: ['S-1'] },
            ActiveSkillIDs: ['SKILL-1'],
        }), makeDelegateRequest());

        const passed = runAgentMock.mock.calls[0][0];
        expect(passed.PrimaryScopeEntityName).toBe('Organizations');
        expect(passed.PrimaryScopeRecordID).toBe('TENANT-A');
        expect(passed.SecondaryScopes).toEqual({ Region: 'EU' });
        expect(passed.SearchScopeIDs).toEqual(['S-1']);
        expect(passed.parentActivatedSkillIDs).toEqual(['SKILL-1']);
    });

    it('starts an unscoped delegated run when the session has no scope', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        const passed = runAgentMock.mock.calls[0][0];
        for (const key of ['PrimaryScopeEntityName', 'PrimaryScopeRecordID', 'SecondaryScopes', 'SearchScopeIDs', 'parentActivatedSkillIDs']) {
            expect(passed).not.toHaveProperty(key);
        }
    });

    it('threads AttributionUserID into the run as userId (issue #3371)', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({ AttributionUserID: 'visitor-1' }), makeDelegateRequest());

        // The run row + context-memory scope follow the PERSON, even when the relay executes under
        // an elevated principal — base-agent reads `userId` ahead of `contextUser.ID`.
        expect(runAgentMock.mock.calls[0][0].userId).toBe('visitor-1');
    });

    it('leaves userId undefined when no AttributionUserID is supplied, falling back to contextUser', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(runAgentMock.mock.calls[0][0].userId).toBeUndefined();
    });

    it('threads ClientToolOwnerUser into the delegated run as clientToolOwnerUser and omits it when absent', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const ownerUser = {
            ID: 'anon-shared-id',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'visitor-relay-1',
        } as unknown as UserInfo;
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({ ClientToolOwnerUser: ownerUser }), makeDelegateRequest());
        expect(runAgentMock.mock.calls[0][0].clientToolOwnerUser).toBe(ownerUser);
        expect(runAgentMock.mock.calls[0][0].contextUser).toBe(contextUser);

        runAgentMock.mockClear();
        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());
        expect(runAgentMock.mock.calls[0][0]).not.toHaveProperty('clientToolOwnerUser');
    });

    it('threads the browser session id and app context into the delegated run', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const appContext: AppContextSnapshot = {
            App: { Name: 'Dashboards', Description: '' },
            ActiveNavItem: { Name: 'Sales Overview' },
            OtherNavItems: [],
            User: { Name: 'A', Roles: [] },
            Capabilities: { Tools: [] },
        };
        const svc = new DelegateTestService();

        await svc.ExecuteRelayedTool(
            makeDelegateInput({ BrowserSessionID: 'browser-abc', AppContext: appContext }),
            contextUser,
            provider,
        );

        expect(runAgentMock).toHaveBeenCalledTimes(1);
        const passed = runAgentMock.mock.calls[0][0];
        // The client-tool request channel is keyed on the browser session id.
        expect(passed.sessionID).toBe('browser-abc');
        // `data.appContext` is where the run's prompt reads app context and surface tools.
        expect(passed.data).toEqual({ appContext });
    });

    it('leaves sessionID and data unset when the relay carries no browser session or app context', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        const passed = runAgentMock.mock.calls[0][0];
        expect(passed.sessionID).toBeUndefined();
        expect(passed.data).toBeUndefined();
    });

    it('returns the question + surfaces PausedRunID when the run is AwaitingFeedback', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            agentRun: { ID: 'paused-run-1', Status: 'AwaitingFeedback', Message: 'Should I include archived rows?' },
        });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(true);
        expect(result.PausedRunID).toBe('paused-run-1');
        expect(result.Output).toContain('Should I include archived rows?');
        // Phrased so the model relays it as a question, not a completed task.
        expect(result.Output.toLowerCase()).toContain('ask them');
    });

    it('passes lastRunId + autoPopulateLastRunPayload when ResumeRunID is set', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'paused-run-1', Status: 'Completed', Message: 'finished' } });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput({ ResumeRunID: 'paused-run-1' }), makeDelegateRequest());

        const passed = runAgentMock.mock.calls[0][0];
        expect(passed.lastRunId).toBe('paused-run-1');
        expect(passed.autoPopulateLastRunPayload).toBe(true);
        // Resumed run that completed surfaces no PausedRunID.
        expect(result.PausedRunID).toBeUndefined();
        expect(result.Success).toBe(true);
    });

    it('maps a non-paused failure to Success:false with the error message', async () => {
        runAgentMock.mockResolvedValue({ success: false, agentRun: { ID: 'r1', Status: 'Failed', ErrorMessage: 'boom' } });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(false);
        expect(result.Output).toContain('boom');
        expect(result.PausedRunID).toBeUndefined();
    });

    it('creates + threads artifacts when the run completed with a payload', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { report: { title: 'Weather Report' } },
            agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' },
        });
        const svc = new DelegateTestService();
        svc.ArtifactsResult = [{ ArtifactID: 'a-1', ArtifactVersionID: 'av-1', Name: 'Weather Report' }];

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(svc.ProcessArtifactsSpy).toHaveBeenCalledTimes(1);
        expect(result.Artifacts).toEqual([{ ArtifactID: 'a-1', ArtifactVersionID: 'av-1', Name: 'Weather Report' }]);
    });

    it('skips artifact creation when the run failed', async () => {
        runAgentMock.mockResolvedValue({
            success: false,
            payload: { partial: true },
            agentRun: { ID: 'r1', Status: 'Failed', ErrorMessage: 'boom' },
        });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(svc.ProcessArtifactsSpy).not.toHaveBeenCalled();
        expect(result.Artifacts).toBeUndefined();
    });

    it('skips artifact creation when the run paused awaiting feedback', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { draft: true },
            agentRun: { ID: 'paused-1', Status: 'AwaitingFeedback', Message: 'Confirm?' },
        });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(svc.ProcessArtifactsSpy).not.toHaveBeenCalled();
        expect(result.Artifacts).toBeUndefined();
    });

    it('skips artifact creation when the run returned no / empty payload', async () => {
        runAgentMock.mockResolvedValue({ success: true, payload: {}, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(svc.ProcessArtifactsSpy).not.toHaveBeenCalled();
        expect(result.Artifacts).toBeUndefined();
    });

    it('artifact-seam failures never fail the delegation (best-effort)', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { report: true },
            agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' },
        });
        class ThrowingService extends DelegateTestService {
            protected override async processRunArtifacts(): Promise<DelegatedRunArtifact[] | undefined> {
                throw new Error('artifact DB down');
            }
        }
        const svc = new ThrowingService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(true);
        expect(result.Artifacts).toBeUndefined();
        expect(result.Output).toContain('done');
    });

    it('ExecuteRelayedTool serializes artifacts end-to-end through the broker', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { report: true },
            agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' },
        });
        const svc = new DelegateTestService();
        svc.ArtifactsResult = [{ ArtifactID: 'a-9', ArtifactVersionID: 'av-9', Name: 'Q3 Summary' }];

        const result = await svc.ExecuteRelayedTool(makeDelegateInput(), contextUser, provider);

        const json = JSON.parse(result.ResultJson);
        expect(json.artifacts).toEqual([{ artifactId: 'a-9', artifactVersionId: 'av-9', name: 'Q3 Summary' }]);
        expect(json.runId).toBe('r1');
    });

    it('ExecuteRelayedTool surfaces PausedRunID end-to-end through the broker', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            agentRun: { ID: 'paused-run-9', Status: 'AwaitingFeedback', Message: 'Confirm the task graph?' },
        });
        const svc = new DelegateTestService();

        const result = await svc.ExecuteRelayedTool(makeDelegateInput(), contextUser, provider);

        expect(result.PausedRunID).toBe('paused-run-9');
        expect(result.Success).toBe(true);
        expect(JSON.parse(result.ResultJson).output).toContain('Confirm the task graph?');
    });

    it('fails cleanly (no RunAgent call) when no target agent resolves', async () => {
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput({ TargetAgentID: '' }), makeDelegateRequest());

        expect(result.Success).toBe(false);
        expect(result.Output).toContain('No target agent');
        expect(result.CallID).toBe('c1');
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('contains a thrown RunAgent error as a "Delegation failed" result (never throws)', async () => {
        runAgentMock.mockRejectedValue(new Error('runner exploded'));
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(false);
        expect(result.Output).toBe('Delegation failed: runner exploded');
        expect(result.PausedRunID).toBeUndefined();
    });

    it('parses the request text from { request } JSON arguments', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest({ Arguments: JSON.stringify({ request: 'build the report' }) }));

        expect(runAgentMock.mock.calls[0][0].conversationMessages).toEqual([{ role: 'user', content: 'build the report' }]);
    });

    it('falls back to the raw argument string when arguments are not JSON', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest({ Arguments: 'just do the thing' }));

        expect(runAgentMock.mock.calls[0][0].conversationMessages[0].content).toBe('just do the thing');
    });

    it('falls back to the raw string when the JSON has no string `request` member', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const svc = new DelegateTestService();
        const raw = JSON.stringify({ request: 42 });

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest({ Arguments: raw }));

        expect(runAgentMock.mock.calls[0][0].conversationMessages[0].content).toBe(raw);
    });

    it('passes the broker signal through UNCHANGED when no caller signal exists (no extra controller)', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const brokerSignal = new AbortController().signal;
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest({ AbortSignal: brokerSignal }));

        expect(runAgentMock.mock.calls[0][0].cancellationToken).toBe(brokerSignal);
    });

    it('combines the caller barge-in signal with the broker signal — either aborts the run and detaches on completion', async () => {
        const caller = new AbortController();
        let tokenDuringRun: AbortSignal | undefined;
        let abortedBeforeSignal = true;
        let abortedAfterSignal = false;
        runAgentMock.mockImplementation(async (params: { cancellationToken?: AbortSignal }) => {
            tokenDuringRun = params.cancellationToken;
            abortedBeforeSignal = tokenDuringRun?.aborted ?? true;
            caller.abort(); // caller-side barge-in flips the combined token while the run is in flight
            abortedAfterSignal = tokenDuringRun?.aborted ?? false;
            return { success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } };
        });
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({ AbortSignal: caller.signal }), makeDelegateRequest());

        expect(tokenDuringRun).toBeInstanceOf(AbortSignal);
        expect(abortedBeforeSignal).toBe(false);
        expect(abortedAfterSignal).toBe(true);
        expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
    });

    it('hands RunAgent an already-aborted token when the caller signal was pre-aborted', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
        const caller = new AbortController();
        caller.abort();
        const svc = new DelegateTestService();

        await svc.CallDelegate(makeDelegateInput({ AbortSignal: caller.signal }), makeDelegateRequest());

        expect(runAgentMock.mock.calls[0][0].cancellationToken.aborted).toBe(true);
    });

    it('uses the fallback question when an AwaitingFeedback run carries no Message', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            agentRun: { ID: 'paused-1', Status: 'AwaitingFeedback', Message: '   ' },
        });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(true);
        expect(result.PausedRunID).toBe('paused-1');
        expect(result.Output).toContain('needs more information');
    });

    it('uses the default completion narration when a successful run carries no Message', async () => {
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: '' } });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(true);
        expect(result.Output).toContain('delegated work is complete');
    });

    it('uses the default failure narration (and still surfaces RunID) when a failed run has no ErrorMessage', async () => {
        runAgentMock.mockResolvedValue({ success: false, agentRun: { ID: 'r-fail', Status: 'Failed', ErrorMessage: '' } });
        const svc = new DelegateTestService();

        const result = await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest());

        expect(result.Success).toBe(false);
        expect(result.Output).toContain('could not be completed');
        expect(result.RunID).toBe('r-fail');
    });
});

// ════════════════════════════════════════════════════════════════════
// loadParentRun — REAL path: parent linkage threading + tolerant load failure.
// ════════════════════════════════════════════════════════════════════

/** Like DelegateTestService but keeps the REAL loadParentRun so we can exercise it. */
class ParentRunTestService extends RealtimeClientSessionService {
    protected override resolveTargetAgent(targetAgentID: string): MJAIAgentEntityExtended | null {
        if (!targetAgentID) return null;
        return { ID: targetAgentID, Name: 'Query Builder', Description: 'Builds queries.' } as unknown as MJAIAgentEntityExtended;
    }
    protected override async processRunArtifacts(): Promise<DelegatedRunArtifact[] | undefined> {
        return undefined;
    }
    public CallDelegate(
        input: ExecuteRelayedToolInput,
        request: DelegateToTargetRequest,
        prov: IMetadataProvider
    ): Promise<DelegatedResult> {
        return (this as unknown as {
            delegateToTarget: (i: ExecuteRelayedToolInput, r: DelegateToTargetRequest, u: UserInfo, p: IMetadataProvider) => Promise<DelegatedResult>;
        }).delegateToTarget(input, request, contextUser, prov);
    }
}

describe('RealtimeClientSessionService.loadParentRun (real path)', () => {
    beforeEach(() => {
        runAgentMock.mockReset();
        runAgentMock.mockResolvedValue({ success: true, agentRun: { ID: 'r1', Status: 'Completed', Message: 'done' } });
    });

    it('loads the parent run and threads it into RunAgent as parentRun', async () => {
        const parent = makeRun({ ID: 'co-run-1' });
        const prov = makeRunProvider(() => parent);
        const svc = new ParentRunTestService();

        await svc.CallDelegate(makeDelegateInput({ ParentRunID: 'co-run-1' }), makeDelegateRequest(), prov);

        expect(parent.Load).toHaveBeenCalledWith('co-run-1');
        expect(runAgentMock.mock.calls[0][0].parentRun).toBe(parent);
        expect(runAgentMock.mock.calls[0][0].agentSessionID).toBe('session-1');
    });

    it('proceeds WITHOUT parent linkage when the parent run cannot be loaded', async () => {
        const parent = makeRun({ ID: 'gone', Load: vi.fn(async () => false) });
        const prov = makeRunProvider(() => parent);
        const svc = new ParentRunTestService();

        const result = await svc.CallDelegate(makeDelegateInput({ ParentRunID: 'gone' }), makeDelegateRequest(), prov);

        expect(result.Success).toBe(true); // delegation still ran
        expect(runAgentMock.mock.calls[0][0].parentRun).toBeUndefined();
    });

    it('never touches the provider when no ParentRunID is supplied', async () => {
        const getEntity = vi.fn();
        const prov = { GetEntityObject: getEntity } as unknown as IMetadataProvider;
        const svc = new ParentRunTestService();

        await svc.CallDelegate(makeDelegateInput(), makeDelegateRequest(), prov);

        expect(getEntity).not.toHaveBeenCalled();
        expect(runAgentMock.mock.calls[0][0].parentRun).toBeUndefined();
    });
});

// ════════════════════════════════════════════════════════════════════
// App awareness (Move 1/3/4): app cascade layer, colleagues framing, app-context injection
// ════════════════════════════════════════════════════════════════════

describe('RealtimeClientSessionService — app awareness', () => {
    it('injects the app cascade layer so colleagues appear in the companion prompt (excluding the lead)', async () => {
        const svc = new TestableService();
        // App declares two relevant agents — one IS the lead (target-1, must be excluded) and one colleague.
        svc.AppOverridesJson = BuildAppRealtimeOverridesJson(
            { Disclosure: 'mention' },
            [
                { agentId: 'target-1', label: 'Sales Agent' }, // the lead — excluded from colleagues
                { agentId: 'colleague-1', label: 'Skip', disclosure: 'silent' },
            ],
        );
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);

        const prompt = result.SessionParams!.SystemPrompt;
        expect(prompt).toContain('Your colleagues:');
        expect(prompt).toContain('"Skip"');
        expect(prompt).toContain('speak their result as your own'); // silent disclosure guidance for Skip
        // The lead (Sales Agent / target-1) is NOT listed as a colleague.
        expect(prompt).not.toContain('"Sales Agent":');
    });

    it('produces classic single-target framing (no colleagues clause) when the app declares none', async () => {
        const svc = new TestableService();
        svc.AppOverridesJson = null;
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.SessionParams!.SystemPrompt).not.toContain('Your colleagues:');
    });

    it('injects the app-context snapshot into the system prompt at mint', async () => {
        const svc = new TestableService();
        const appContext: AppContextSnapshot = {
            App: { Name: 'Knowledge Hub', Description: '' },
            ActiveNavItem: { Name: 'Analytics' },
            OtherNavItems: [],
            User: { Name: 'Amith', Roles: [] },
            View: { FreeText: 'reviewing the cluster chart' },
            Capabilities: { Tools: [{ Name: 'ExportCSV', Description: 'd', InputSchema: {} }] },
        };
        const result = await svc.PrepareClientSession(makePrepInput({ AppContext: appContext }), contextUser, provider);

        const prompt = result.SessionParams!.SystemPrompt;
        expect(prompt).toContain('CURRENT APP CONTEXT');
        expect(prompt).toContain('[app-context]');
        expect(prompt).toContain('Knowledge Hub');
        // tool now rendered as a callable signature (name + params + description), not just a name list
        expect(prompt).toContain('actions you can run right now');
        expect(prompt).toContain('ExportCSV()');
    });

    it('omits the app-context section entirely when no snapshot is supplied', () => {
        const svc = new TestableService();
        expect(svc.ExposeAppContextSection(undefined)).toBe('');
    });

    it('maps allowedAgents to colleagues, excluding the lead and using label fallback', () => {
        const svc = new TestableService();
        const cfg: RealtimeCoAgentConfig = {
            realtime: {
                disclosure: 'mention',
                allowedAgents: [
                    { agentId: 'lead-1', label: 'Lead' },
                    { agentId: 'c1', label: 'Skip', disclosure: 'silent' },
                    { agentId: 'c2', label: 'Cleaner' },
                ],
            },
        };
        const colleagues = svc.ExposeColleagues(cfg, 'lead-1');
        expect(colleagues.map(c => c.name).sort()).toEqual(['Cleaner', 'Skip']);
        const skip = colleagues.find(c => c.name === 'Skip')!;
        expect(skip.disclosure).toBe('silent');       // per-target override
        const cleaner = colleagues.find(c => c.name === 'Cleaner')!;
        expect(cleaner.disclosure).toBe('mention');    // falls back to default
    });
});

// ════════════════════════════════════════════════════════════════════
// Multi-target delegation routing (Move 4)
// ════════════════════════════════════════════════════════════════════

describe('RealtimeClientSessionService.resolveDelegationTarget', () => {
    function inputWith(allowed?: { agentId: string; label?: string }[]): ExecuteRelayedToolInput {
        return {
            AgentSessionID: 'session-1',
            TargetAgentID: 'target-1',
            AllowedAgents: allowed,
            Call: { CallID: 'c1', ToolName: INVOKE_TARGET_AGENT_TOOL_NAME, Arguments: '{}' },
        };
    }

    it('routes to the lead when no colleague is named', () => {
        const svc = new TestableService();
        const r = svc.ExposeResolveDelegationTarget(undefined, inputWith());
        expect(r.Agent?.ID).toBe('target-1');
        expect(r.Agent?.Name).toBe('Sales Agent');
    });

    it('routes to a colleague named by label in the allowed union', () => {
        const svc = new TestableService();
        svc.TargetAgentNames = { 'target-1': 'Sales Agent', 'skip-1': 'Skip' };
        const r = svc.ExposeResolveDelegationTarget('Skip', inputWith([{ agentId: 'skip-1', label: 'Skip' }]));
        expect(r.Agent?.ID).toBe('skip-1');
    });

    it('routes to a colleague named by its resolved agent name', () => {
        const svc = new TestableService();
        svc.TargetAgentNames = { 'target-1': 'Sales Agent', 'qb-1': 'Query Builder' };
        const r = svc.ExposeResolveDelegationTarget('query builder', inputWith([{ agentId: 'qb-1' }]));
        expect(r.Agent?.ID).toBe('qb-1');
    });

    it('allows naming the lead agent itself', () => {
        const svc = new TestableService();
        const r = svc.ExposeResolveDelegationTarget('Sales Agent', inputWith([{ agentId: 'skip-1', label: 'Skip' }]));
        expect(r.Agent?.ID).toBe('target-1');
    });

    it('returns a structured error naming available colleagues for an unknown agent', () => {
        const svc = new TestableService();
        svc.TargetAgentNames = { 'target-1': 'Sales Agent', 'skip-1': 'Skip' };
        const r = svc.ExposeResolveDelegationTarget('Nobody', inputWith([{ agentId: 'skip-1', label: 'Skip' }]));
        expect(r.Agent).toBeUndefined();
        expect(r.Error).toContain('"Nobody"');
        expect(r.Error).toContain('Skip'); // available colleague listed for self-correction
    });

    it('errors clearly when no lead target is configured and none named', () => {
        const svc = new TestableService();
        const input: ExecuteRelayedToolInput = {
            AgentSessionID: 's', TargetAgentID: '', Call: { CallID: 'c', ToolName: INVOKE_TARGET_AGENT_TOOL_NAME, Arguments: '{}' },
        };
        const r = svc.ExposeResolveDelegationTarget(undefined, input);
        expect(r.Agent).toBeUndefined();
        expect(r.Error).toContain('No target agent is configured');
    });
});

describe('C1: session-tuning knobs flow into the driver Config bag', () => {
    class BagExposingService extends RealtimeClientSessionService {
        public Bag(
            input: Parameters<RealtimeClientSessionService['buildSessionConfigBag']>[0],
            effectiveConfig?: RealtimeCoAgentConfig,
            driverClass?: string
        ): JSONObject | undefined {
            return this.buildSessionConfigBag(input, effectiveConfig, driverClass);
        }
    }

    const tuningConfig: RealtimeCoAgentConfig = {
        realtime: {
            session: { effortLevel: 'high', parallelToolCalls: true, inputTranscriptionModel: 'whisper-1' },
            voice: { providers: { OpenAIRealtime: { voice: 'sage' } } },
        },
    };

    it('folds effortLevel/parallelToolCalls/inputTranscriptionModel in UNDER the provider voice', () => {
        const svc = new BagExposingService();
        const bag = svc.Bag({} as Parameters<BagExposingService['Bag']>[0], tuningConfig, 'OpenAIRealtime');
        expect(bag).toMatchObject({ effortLevel: 'high', parallelToolCalls: true, inputTranscriptionModel: 'whisper-1', voice: 'sage' });
    });

    it('the runtime bag WINS over configured tuning (cascade precedence)', () => {
        const svc = new BagExposingService();
        const bag = svc.Bag(
            { Config: { effortLevel: 20 } } as unknown as Parameters<BagExposingService['Bag']>[0],
            tuningConfig,
            'OpenAIRealtime'
        );
        expect(bag?.effortLevel).toBe(20);
        expect(bag?.parallelToolCalls).toBe(true); // untouched keys still flow
    });

    it('no tuning section + no voice ⇒ the original runtime bag is returned byte-for-byte', () => {
        const svc = new BagExposingService();
        const runtime = { anything: 1 } as unknown as JSONObject;
        const bag = svc.Bag({ Config: runtime } as unknown as Parameters<BagExposingService['Bag']>[0], {}, 'OpenAIRealtime');
        expect(bag).toBe(runtime);
    });

    it('disableAutoResponse still rides on top of the folded bag', () => {
        const svc = new BagExposingService();
        const bag = svc.Bag(
            { DisableAutoResponse: true } as unknown as Parameters<BagExposingService['Bag']>[0],
            tuningConfig,
            'OpenAIRealtime'
        );
        expect(bag?.disableAutoResponse).toBe(true);
        expect(bag?.effortLevel).toBe('high');
    });
});

describe('model-catalog ModelConfiguration is the BASE layer of the session Config bag', () => {
    class CatalogBagService extends RealtimeClientSessionService {
        public Bag(
            input: Parameters<RealtimeClientSessionService['buildSessionConfigBag']>[0],
            effectiveConfig?: RealtimeCoAgentConfig,
            driverClass?: string,
            modelID?: string,
            modelVendorID?: string
        ): JSONObject | undefined {
            return this.buildSessionConfigBag(input, effectiveConfig, driverClass, modelID, modelVendorID);
        }
    }

    const EMPTY_INPUT = {} as Parameters<CatalogBagService['Bag']>[0];

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not consult the catalog at all when no model was resolved', () => {
        const spy = vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration');
        const bag = new CatalogBagService().Bag(EMPTY_INPUT, {}, 'OpenAIRealtime');
        expect(spy).not.toHaveBeenCalled();
        expect(bag).toBeUndefined();
    });

    it('threads the model AND the model-vendor ROW id into the cascade read', () => {
        const spy = vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue(null);
        new CatalogBagService().Bag(EMPTY_INPUT, {}, 'OpenAIRealtime', 'model-1', 'model-vendor-9');
        expect(spy).toHaveBeenCalledWith('model-1', 'model-vendor-9');
    });

    it('projects the catalog turn-detection default into the bag', () => {
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue({
            Realtime: { TurnDetection: { Mode: 'semanticVad', Eagerness: 'auto' } },
        });
        const bag = new CatalogBagService().Bag(EMPTY_INPUT, {}, 'OpenAIRealtime', 'model-1');
        expect(bag).toEqual({ turnDetection: { Mode: 'semanticVad', Eagerness: 'auto' } });
    });

    it('agent/app session tuning REFINES the catalog default (catalog < realtime.session)', () => {
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue({
            Realtime: { TurnDetection: { Mode: 'semanticVad', Eagerness: 'auto' } },
        });
        const bag = new CatalogBagService().Bag(
            EMPTY_INPUT,
            { realtime: { session: { turnDetection: { Eagerness: 'low' } } } },
            'OpenAIRealtime',
            'model-1'
        );
        // Mode inherited from the catalog, eagerness refined by the agent config.
        expect(bag?.turnDetection).toEqual({ Mode: 'semanticVad', Eagerness: 'low' });
    });

    it('the runtime bag still wins over BOTH (catalog < session tuning < runtime)', () => {
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue({
            Realtime: { TurnDetection: { Mode: 'semanticVad', Eagerness: 'auto' } },
        });
        const bag = new CatalogBagService().Bag(
            { Config: { turnDetection: { Mode: 'serverVad' } } } as unknown as Parameters<CatalogBagService['Bag']>[0],
            { realtime: { session: { turnDetection: { Mode: 'native' } } } },
            'OpenAIRealtime',
            'model-1'
        );
        expect(bag?.turnDetection).toMatchObject({ Mode: 'serverVad', Eagerness: 'auto' });
    });

    it('a catalog with no Realtime section contributes nothing', () => {
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue({ LLM: { effortLevel: 'high' } });
        expect(new CatalogBagService().Bag(EMPTY_INPUT, {}, 'OpenAIRealtime', 'model-1')).toBeUndefined();
    });
});

describe('Direct Action Invocation (Section B / B-8)', () => {
    class DynamicDriverModel extends BaseRealtimeModel {
        public static override SupportsDynamicToolSet = true;
    }
    class StaticDriverModel extends BaseRealtimeModel {
        public static override SupportsDynamicToolSet = false;
    }

    beforeAll(() => {
        MJGlobal.Instance.ClassFactory.Register(BaseRealtimeModel, DynamicDriverModel, 'OpenAIRealtime', 10);
        MJGlobal.Instance.ClassFactory.Register(BaseRealtimeModel, DynamicDriverModel, 'OpenAILiveRealtime', 10);
        MJGlobal.Instance.ClassFactory.Register(BaseRealtimeModel, StaticDriverModel, 'ElevenLabsRealtime', 10);
        MJGlobal.Instance.ClassFactory.Register(BaseRealtimeModel, DynamicDriverModel, 'GeminiRealtime', 10);
    });

    const mockEmailAction = {
        ID: 'act-1',
        Name: 'SendEmail',
        Description: 'Sends an email to a recipient.',
        Params: {
            Items: [
                {
                    Name: 'To',
                    Description: 'Recipient email',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: true,
                    IsArray: false
                } as unknown as MJActionParamEntity,
                {
                    Name: 'Subject',
                    Description: 'Email subject',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: false,
                    IsArray: false
                } as unknown as MJActionParamEntity
            ]
        }
    } as unknown as MJActionEntityExtended;

    const mockTaskAction = {
        ID: 'act-2',
        Name: 'CreateTask',
        Description: 'Creates a task item.',
        Params: {
            Items: [
                {
                    Name: 'Title',
                    Description: 'Task title',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: true,
                    IsArray: false
                } as unknown as MJActionParamEntity
            ]
        }
    } as unknown as MJActionEntityExtended;

    const mockFindCandidateActionsAction = {
        ID: 'act-3',
        Name: 'Find Candidate Actions',
        Description: 'Finds candidate actions matching a query.',
        Params: {
            Items: [
                {
                    Name: 'Query',
                    Description: 'Search string',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: true,
                    IsArray: false
                } as unknown as MJActionParamEntity
            ]
        }
    } as unknown as MJActionEntityExtended;

    const mockLearnWorldsCreateUserAction = {
        ID: 'act-4',
        Name: 'LearnWorlds - Create User',
        Description: 'Creates a user in LearnWorlds.',
        Params: {
            Items: [
                {
                    Name: 'Email',
                    Description: 'User email',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: true,
                    IsArray: false
                } as unknown as MJActionParamEntity
            ]
        }
    } as unknown as MJActionEntityExtended;

    const mockFileStorageListObjectsAction = {
        ID: 'act-5',
        Name: 'File Storage: List Objects',
        Description: 'Lists objects in a storage container.',
        Params: {
            Items: [
                {
                    Name: 'Path',
                    Description: 'Folder path',
                    Type: 'Input',
                    ValueType: 'Scalar',
                    IsRequired: false,
                    IsArray: false
                } as unknown as MJActionParamEntity
            ]
        }
    } as unknown as MJActionEntityExtended;

    it('returns empty direct actions against fixed-tool drivers like ElevenLabs even when directActions is enabled', () => {
        const service = new TestableService();
        service.TargetActions = [mockEmailAction, mockTaskAction];

        const cfg: RealtimeCoAgentConfig = {
            realtime: {
                directActions: {
                    enabled: true,
                    actionNames: ['SendEmail']
                }
            }
        };

        const elevenTools = service.buildDirectActionTools('target-1', cfg, 'ElevenLabsRealtime');
        expect(elevenTools).toHaveLength(0);
    });

    it('returns direct action tools against OpenAIRealtime, OpenAILiveRealtime, and GeminiRealtime when enabled', () => {
        const service = new TestableService();
        service.TargetActions = [mockEmailAction, mockTaskAction];

        const cfg: RealtimeCoAgentConfig = {
            realtime: {
                directActions: {
                    enabled: true,
                    actionNames: ['SendEmail']
                }
            }
        };

        const openAITools = service.buildDirectActionTools('target-1', cfg, 'OpenAIRealtime');
        expect(openAITools).toHaveLength(1);
        expect(openAITools[0].Name).toBe('SendEmail');
        expect(openAITools[0].Description).toBe('Sends an email to a recipient.');
        expect(openAITools[0].ParametersSchema).toEqual({
            type: 'object',
            properties: {
                To: { type: 'string', description: 'Recipient email' },
                Subject: { type: 'string', description: 'Email subject' }
            },
            required: ['To']
        });

        const liveTools = service.buildDirectActionTools('target-1', cfg, 'OpenAILiveRealtime');
        expect(liveTools).toHaveLength(1);
        expect(liveTools[0].Name).toBe('SendEmail');

        const geminiTools = service.buildDirectActionTools('target-1', cfg, 'GeminiRealtime');
        expect(geminiTools).toHaveLength(1);
        expect(geminiTools[0].Name).toBe('SendEmail');
    });

    it('supports wildcard ["*"] to project all active actions assigned to the agent', () => {
        const service = new TestableService();
        service.TargetActions = [mockEmailAction, mockTaskAction];

        const cfg: RealtimeCoAgentConfig = {
            realtime: {
                directActions: {
                    enabled: true,
                    actionNames: ['*']
                }
            }
        };

        const tools = service.buildDirectActionTools('target-1', cfg, 'OpenAIRealtime');
        expect(tools).toHaveLength(2);
        expect(tools.map(t => t.Name)).toEqual(['SendEmail', 'CreateTask']);
    });

    it('returns 0 direct actions when enabled is false or actionNames is empty (default closed)', () => {
        const service = new TestableService();
        service.TargetActions = [mockEmailAction, mockTaskAction];

        // absent config
        expect(service.buildDirectActionTools('target-1', {}, 'OpenAIRealtime')).toHaveLength(0);

        // enabled: false
        expect(service.buildDirectActionTools('target-1', {
            realtime: { directActions: { enabled: false, actionNames: ['SendEmail'] } }
        }, 'OpenAIRealtime')).toHaveLength(0);

        // empty actionNames
        expect(service.buildDirectActionTools('target-1', {
            realtime: { directActions: { enabled: true, actionNames: [] } }
        }, 'OpenAIRealtime')).toHaveLength(0);
    });

    it('carries the avatar the session asks for, pairs its voice, and names it in the mint log', async () => {
        class AvatarService extends TestableService {
            protected override ResolveSessionAvatar(): RealtimeAvatarResolution {
                return { Avatar: { AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona' }, Voice: 'Puck' };
            }
        }
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            const service = new AvatarService();
            const coAgent = makeCoAgent();
            const params = await service.ExposeBuildSessionParams(makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1' }), coAgent, 'gemini-3.8-live', contextUser, provider, {}, 'GeminiRealtime');
            expect(params.Avatar).toEqual({ AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona' });
            expect(params.Config?.['voice']).toBe('Puck');
            expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('voice=Puck avatar=Ben '))).toBe(true);

            // A voice picked in this call wins over the avatar persona's voice.
            const picked = await service.ExposeBuildSessionParams(
                makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1', ConfigOverridesJson: JSON.stringify({ realtime: { voice: { default: { voice: 'Kore' } } } }) }),
                coAgent, 'gemini-3.8-live', contextUser, provider, {}, 'GeminiRealtime');
            expect(picked.Avatar?.AvatarID).toBe('Ben');
            expect(picked.Config?.['voice']).not.toBe('Puck');
        } finally {
            log.mockRestore();
        }
    });

    it("marks the avatar request for a room when the bridged host can publish it, and only then", async () => {
        class AvatarService extends TestableService {
            protected override ResolveSessionAvatar(): RealtimeAvatarResolution {
                return { Avatar: { AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona' }, Voice: 'Puck' };
            }
        }
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            const service = new AvatarService();
            const coAgent = makeCoAgent();
            const inRoom = await service.ExposeBuildSessionParams(makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1', AvatarDelivery: 'room' }), coAgent, 'gemini-3.8-live', contextUser, provider, {}, 'GeminiEnterpriseRealtime');
            expect(inRoom.Avatar).toEqual({ AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona', Delivery: 'room' });
            const plain = await service.ExposeBuildSessionParams(makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1' }), coAgent, 'gemini-3.8-live', contextUser, provider, {}, 'GeminiEnterpriseRealtime');
            expect(plain.Avatar?.Delivery).toBeUndefined();
        } finally {
            log.mockRestore();
        }
    });

    it('asks for no avatar when none resolves, and logs why', async () => {
        class NoFaceService extends TestableService {
            protected override ResolveSessionAvatar(): RealtimeAvatarResolution {
                return { Reason: 'no-binding' };
            }
        }
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            const service = new NoFaceService();
            const coAgent = makeCoAgent();
            const params = await service.ExposeBuildSessionParams(makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1' }), coAgent, 'gemini-3.8-live', contextUser, provider, {}, 'GeminiRealtime');
            expect(params.Avatar).toBeUndefined();
            expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('avatar=none(no-binding)'))).toBe(true);
        } finally {
            log.mockRestore();
        }
    });

    it('end-to-end buildSessionParams: ElevenLabs gets only invoke-target-agent while OpenAI gets direct actions', async () => {
        const service = new TestableService();
        service.TargetActions = [mockEmailAction];

        const cfg: RealtimeCoAgentConfig = {
            realtime: {
                directActions: {
                    enabled: true,
                    actionNames: ['SendEmail']
                }
            }
        };

        const coAgent = makeCoAgent({ TypeConfiguration: JSON.stringify(cfg) });
        const input = makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-1' });

        // ElevenLabs session params
        const elevenParams = await service.ExposeBuildSessionParams(
            input, coAgent, 'eleven-model', contextUser, provider, cfg, 'ElevenLabsRealtime'
        );
        expect(elevenParams.Tools.map((t: RealtimeToolDefinition) => t.Name)).toEqual([INVOKE_TARGET_AGENT_TOOL_NAME]);
        expect(elevenParams.SystemPrompt).toContain('do not attempt to do the work yourself');
        expect(elevenParams.SystemPrompt).not.toContain('directly-available tools');

        // OpenAI session params
        const openAIParams = await service.ExposeBuildSessionParams(
            input, coAgent, 'gpt-realtime', contextUser, provider, cfg, 'OpenAIRealtime'
        );
        expect(openAIParams.Tools.map((t: RealtimeToolDefinition) => t.Name)).toEqual([
            INVOKE_TARGET_AGENT_TOOL_NAME,
            'SendEmail'
        ]);
        expect(openAIParams.SystemPrompt).toContain('directly-available tools');
        expect(openAIParams.SystemPrompt).not.toContain('do not attempt to do the work yourself');
    });

    describe('executeNonTargetTool', () => {
        it('executes allowed direct action via ActionEngineServer.Instance.RunAction', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail']
                    }
                }
            };
            service.TargetAgentNames = { 'target-1': 'Sales Agent' };

            const actionResult = new ActionResult();
            actionResult.Success = true;
            actionResult.Message = 'Sent email to test@domain.com successfully';
            const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);

            const call: RealtimeToolCall = {
                CallID: 'call-101',
                ToolName: 'SendEmail',
                Arguments: JSON.stringify({ To: 'test@domain.com' })
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            // Inject effective config onto target agent in testable service
            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const result = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Sent email to test@domain.com successfully');
            expect(runSpy).toHaveBeenCalled();
            const calledRunParams = runSpy.mock.calls[0][0];
            expect(calledRunParams.Action.Name).toBe('SendEmail');
            expect(calledRunParams.Params).toEqual([{ Name: 'To', Value: 'test@domain.com', Type: 'Input' }]);
        });

        describe('run scope (#5624)', () => {
            /** Runs one allowed SendEmail direct call with `extra` on the relayed input and returns the engine's params. */
            async function runDirect(extra: Partial<ExecuteRelayedToolInput>) {
                const service = new TestableService();
                service.TargetActions = [mockEmailAction];
                const cfg: RealtimeCoAgentConfig = { realtime: { directActions: { enabled: true, actionNames: ['SendEmail'] } } };
                const targetAgent = { ID: 'target-1', Name: 'Sales Agent', TypeConfiguration: JSON.stringify(cfg) } as unknown as MJAIAgentEntityExtended;
                vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);
                const actionResult = new ActionResult();
                actionResult.Success = true;
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);
                const call: RealtimeToolCall = { CallID: 'call-scope', ToolName: 'SendEmail', Arguments: JSON.stringify({ PrimaryScopeRecordID: 'TENANT-B' }) };
                await service.ExposeExecuteNonTargetTool(call, { AgentSessionID: 'sess-1', TargetAgentID: 'target-1', Call: call, ...extra }, contextUser);
                expect(runSpy).toHaveBeenCalledTimes(1);
                return runSpy.mock.calls[0][0];
            }

            it("passes the session's run scope and active skills, copied", async () => {
                const scope = { PrimaryScopeEntityName: 'Organizations', PrimaryScopeRecordID: 'TENANT-A', SecondaryScopes: { Teams: ['t1'] } };
                const skills = ['SKILL-1'];
                const params = await runDirect({ RunScope: scope, ActiveSkillIDs: skills });
                expect(params.RunScope).toEqual(scope);
                expect(params.RunScope).not.toBe(scope);
                expect(params.RunScope?.SecondaryScopes?.Teams).not.toBe(scope.SecondaryScopes.Teams);
                expect(params.Context).toEqual({ AgentID: 'target-1', AgentName: 'Sales Agent', ActiveSkillIDs: ['SKILL-1'] });
            });

            it('passes an unscoped run scope, never none, when the session has no scope', async () => {
                const params = await runDirect({});
                expect(params.RunScope).toEqual({ PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null });
                expect(params.Context).toEqual({ AgentID: 'target-1', AgentName: 'Sales Agent', ActiveSkillIDs: [] });
            });
        });

        it('rejects execution when action is not in directActions allowlist', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction, mockTaskAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail'] // CreateTask not allowed
                    }
                }
            };

            const call: RealtimeToolCall = {
                CallID: 'call-102',
                ToolName: 'CreateTask',
                Arguments: JSON.stringify({ Title: 'Do thing' })
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const result = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(result.Success).toBe(false);
            expect(result.Output).toContain('not enabled for direct voice invocation');
        });

        it('enforces timeout if action execution exceeds timeoutMs', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail'],
                        timeoutMs: 50 // short timeout for test
                    }
                }
            };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            // Action hangs longer than 50ms
            vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockImplementation(
                () => new Promise(resolve => setTimeout(resolve, 200))
            );

            const call: RealtimeToolCall = {
                CallID: 'call-103',
                ToolName: 'SendEmail',
                Arguments: JSON.stringify({ To: 'test@domain.com' })
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            const result = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(result.Success).toBe(false);
            expect(result.Output).toContain('timed out after 50ms');
        });

        it('resolves and executes spaced action names (Find Candidate Actions and LearnWorlds - Create User)', async () => {
            const service = new TestableService();
            service.TargetActions = [mockFindCandidateActionsAction, mockLearnWorldsCreateUserAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['Find Candidate Actions', 'LearnWorlds - Create User']
                    }
                }
            };
            service.TargetAgentNames = { 'target-1': 'Operations Agent' };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Operations Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const actionResult = new ActionResult();
            actionResult.Success = true;
            actionResult.Message = 'Action executed successfully';
            const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);

            // Test 1: Inbound call using projected wire name 'Find_Candidate_Actions'
            const call1: RealtimeToolCall = {
                CallID: 'call-spaced-1',
                ToolName: 'Find_Candidate_Actions',
                Arguments: JSON.stringify({ Query: 'accounting' })
            };
            const input1: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-spaced-1',
                TargetAgentID: 'target-1',
                Call: call1
            };

            const result1 = await service.ExposeExecuteNonTargetTool(call1, input1, contextUser);
            expect(result1.Success).toBe(true);
            expect(result1.Output).toBe('Action executed successfully');
            expect(runSpy).toHaveBeenCalled();
            expect(runSpy.mock.calls[0][0].Action.Name).toBe('Find Candidate Actions');
            expect(runSpy.mock.calls[0][0].Params).toEqual([{ Name: 'Query', Value: 'accounting', Type: 'Input' }]);

            runSpy.mockClear();

            // Test 2: Inbound call using projected wire name 'LearnWorlds_-_Create_User'
            const call2: RealtimeToolCall = {
                CallID: 'call-spaced-2',
                ToolName: 'LearnWorlds_-_Create_User',
                Arguments: JSON.stringify({ Email: 'newuser@domain.com' })
            };
            const input2: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-spaced-2',
                TargetAgentID: 'target-1',
                Call: call2
            };

            const result2 = await service.ExposeExecuteNonTargetTool(call2, input2, contextUser);
            expect(result2.Success).toBe(true);
            expect(result2.Output).toBe('Action executed successfully');
            expect(runSpy).toHaveBeenCalled();
            expect(runSpy.mock.calls[0][0].Action.Name).toBe('LearnWorlds - Create User');
            expect(runSpy.mock.calls[0][0].Params).toEqual([{ Name: 'Email', Value: 'newuser@domain.com', Type: 'Input' }]);
        });

        it('refuses execution when contextUser is undefined (prevents privilege escalation to system)', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail']
                    }
                }
            };

            const call: RealtimeToolCall = {
                CallID: 'call-no-user',
                ToolName: 'SendEmail',
                Arguments: JSON.stringify({ To: 'test@domain.com' })
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const result = await service.ExposeExecuteNonTargetTool(call, input, undefined);
            expect(result.Success).toBe(false);
            expect(result.Output).toContain('authenticated user context is required');
        });

        it('returns a helpful failure message when arguments are unparseable JSON', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail']
                    }
                }
            };

            const call: RealtimeToolCall = {
                CallID: 'call-bad-json',
                ToolName: 'SendEmail',
                Arguments: '{ not valid json: true }'
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const result = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(result.Success).toBe(false);
            expect(result.Output).toContain("Action 'SendEmail' failed: Unparseable JSON arguments");
            expect(result.Output).toContain('Please provide valid JSON formatted arguments.');
        });

        it('allows empty arguments string for zero-parameter action execution', async () => {
            const service = new TestableService();
            service.TargetActions = [mockEmailAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['SendEmail']
                    }
                }
            };

            const targetAgent = {
                ID: 'target-1',
                Name: 'Sales Agent',
                TypeConfiguration: JSON.stringify(cfg)
            } as unknown as MJAIAgentEntityExtended;
            vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);

            const actionResult = new ActionResult();
            actionResult.Success = true;
            actionResult.Message = 'Zero param action succeeded';
            const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);

            const call: RealtimeToolCall = {
                CallID: 'call-empty-args',
                ToolName: 'SendEmail',
                Arguments: ''
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'sess-1',
                TargetAgentID: 'target-1',
                Call: call
            };

            const result = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Zero param action succeeded');
            expect(runSpy).toHaveBeenCalled();
            expect(runSpy.mock.calls[0][0].Params).toEqual([]);
        });

        // A relay's TargetAgentID comes from the session's owner-writable Config. Once the session
        // has a start-time projection, only the actions in it may run, whatever target the relay names.
        describe('a session with a start-time projection', () => {
            const allowAll: RealtimeCoAgentConfig = {
                realtime: { directActions: { enabled: true, actionNames: ['*'] } }
            };

            function projectSession(service: TestableService, sessionID: string): void {
                service.TargetActions = [mockEmailAction];
                const tools = service.BuildDirectActionTools('target-1', allowAll, 'OpenAIRealtime', sessionID);
                expect(tools.map(t => t.Name)).toEqual(['SendEmail']);
            }

            function okResult(): ActionResult {
                const result = new ActionResult();
                result.Success = true;
                result.Message = 'done';
                return result;
            }

            it('refuses an action that was not projected for the session, even when the relayed target has it', async () => {
                const service = new TestableService();
                projectSession(service, 'sess-projected-1');
                // The relay names another agent that also has CreateTask, as an edited session Config would.
                service.TargetActions = [mockEmailAction, mockTaskAction];
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(okResult());

                const call: RealtimeToolCall = { CallID: 'call-projected-1', ToolName: 'CreateTask', Arguments: JSON.stringify({ Title: 'x' }) };
                const result = await service.ExposeExecuteNonTargetTool(
                    call, { AgentSessionID: 'sess-projected-1', TargetAgentID: 'target-2', Call: call }, contextUser
                );

                expect(result.Success).toBe(false);
                expect(result.Output).toContain('not enabled for direct voice invocation');
                expect(runSpy).not.toHaveBeenCalled();
            });

            it('runs no action for a session whose start projected none, even when the target allows it', async () => {
                const service = new TestableService();
                service.TargetActions = [mockEmailAction];
                // The driver takes no dynamic tool set, so the start projects nothing for the session.
                expect(service.BuildDirectActionTools('target-1', allowAll, 'ElevenLabsRealtime', 'sess-projected-3')).toEqual([]);
                const targetAgent = { ID: 'target-1', Name: 'Sales Agent', TypeConfiguration: JSON.stringify(allowAll) } as unknown as MJAIAgentEntityExtended;
                vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(okResult());

                const call: RealtimeToolCall = { CallID: 'call-projected-3', ToolName: 'SendEmail', Arguments: JSON.stringify({ To: 'a@example.com' }) };
                const result = await service.ExposeExecuteNonTargetTool(
                    call, { AgentSessionID: 'sess-projected-3', TargetAgentID: 'target-1', Call: call }, contextUser
                );

                expect(result.Success).toBe(false);
                expect(result.Output).toContain('not enabled for direct voice invocation');
                expect(runSpy).not.toHaveBeenCalled();
            });

            it('projects and runs no direct action for a session prepared with ExcludeDirectActions', async () => {
                const svc = new TestableService();
                svc.ResolveModelResult = { Model: svc.Model, ModelID: 'm1', VendorID: 'v1', APIName: 'gpt-realtime', DriverClass: 'OpenAIRealtime' };
                svc.TargetActions = [mockEmailAction];
                const coAgent = makeCoAgent({ TypeConfiguration: JSON.stringify(allowAll) });

                const prep = await svc.PrepareClientSession(
                    makePrepInput({ CoAgent: coAgent, AgentSessionID: 'sess-excluded', ExcludeDirectActions: true }),
                    contextUser,
                    provider
                );

                expect(prep.Success).toBe(true);
                expect((prep.SessionParams?.Tools ?? []).some(t => t.Name === 'SendEmail')).toBe(false);
                // The target's own metadata allows SendEmail, so only the recorded empty projection refuses it.
                const targetAgent = { ID: 'target-1', Name: 'Sales Agent', TypeConfiguration: JSON.stringify(allowAll) } as unknown as MJAIAgentEntityExtended;
                vi.spyOn(svc as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(okResult());
                const call: RealtimeToolCall = { CallID: 'call-excluded', ToolName: 'SendEmail', Arguments: JSON.stringify({ To: 'a@example.com' }) };
                const result = await svc.ExposeExecuteNonTargetTool(
                    call, { AgentSessionID: 'sess-excluded', TargetAgentID: 'target-1', Call: call }, contextUser
                );

                expect(result.Success).toBe(false);
                expect(runSpy).not.toHaveBeenCalled();
            });

            it('lets the target agent\'s own allowlist decide for a session this service never prepared', async () => {
                // No projection is held after eviction, after a restart, on another server, or for a
                // session row that was created without a start (for example through the entity API).
                const service = new TestableService();
                service.TargetActions = [mockEmailAction, mockTaskAction];
                const onlyEmail: RealtimeCoAgentConfig = { realtime: { directActions: { enabled: true, actionNames: ['SendEmail'] } } };
                const targetAgent = { ID: 'target-1', Name: 'Sales Agent', TypeConfiguration: JSON.stringify(onlyEmail) } as unknown as MJAIAgentEntityExtended;
                vi.spyOn(service as unknown as { resolveTargetAgent: (id: string) => MJAIAgentEntityExtended | null }, 'resolveTargetAgent').mockReturnValue(targetAgent);
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(okResult());
                const emailCall: RealtimeToolCall = { CallID: 'call-never-1', ToolName: 'SendEmail', Arguments: JSON.stringify({ To: 'a@example.com' }) };
                const taskCall: RealtimeToolCall = { CallID: 'call-never-2', ToolName: 'CreateTask', Arguments: JSON.stringify({ Title: 'x' }) };
                const relayInput = (call: RealtimeToolCall): ExecuteRelayedToolInput => ({ AgentSessionID: 'sess-never-prepared', TargetAgentID: 'target-1', Call: call });

                const email = await service.ExposeExecuteNonTargetTool(emailCall, relayInput(emailCall), contextUser);
                const task = await service.ExposeExecuteNonTargetTool(taskCall, relayInput(taskCall), contextUser);

                expect(email.Success).toBe(true);
                expect(task.Success).toBe(false);
                expect(task.Output).toContain('not enabled for direct voice invocation');
                expect(runSpy).toHaveBeenCalledTimes(1);
            });

            it('still runs an action that was projected for the session', async () => {
                const service = new TestableService();
                projectSession(service, 'sess-projected-2');
                const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(okResult());

                const call: RealtimeToolCall = { CallID: 'call-projected-2', ToolName: 'sendemail', Arguments: JSON.stringify({ To: 'a@example.com' }) };
                const result = await service.ExposeExecuteNonTargetTool(
                    call, { AgentSessionID: 'sess-projected-2', TargetAgentID: 'target-1', Call: call }, contextUser
                );

                expect(result.Success).toBe(true);
                expect(runSpy).toHaveBeenCalledTimes(1);
                expect(runSpy.mock.calls[0][0].Action.Name).toBe('SendEmail');
            });
        });
    });

    describe('parseActionParams', () => {
        const service = new TestableService();

        it('returns empty object for empty, whitespace, or undefined input', () => {
            expect(service.ExposeParseActionParams('')).toEqual({});
            expect(service.ExposeParseActionParams('   ')).toEqual({});
            expect(service.ExposeParseActionParams(undefined)).toEqual({});
            expect(service.ExposeParseActionParams('{}')).toEqual({});
        });

        it('parses valid JSON object into key-value pairs', () => {
            expect(service.ExposeParseActionParams('{"foo": "bar", "count": 42}')).toEqual({
                foo: 'bar',
                count: 42
            });
        });

        it('throws actionable error for unparseable JSON syntax', () => {
            expect(() => service.ExposeParseActionParams('{ broken json }')).toThrow(ToolArgumentsError);
            expect(() => service.ExposeParseActionParams('{ broken json }')).toThrow(
                /Unparseable JSON arguments.*Please provide valid JSON formatted arguments/
            );
        });

        it('throws actionable error for non-object JSON values', () => {
            expect(() => service.ExposeParseActionParams('[1, 2, 3]')).toThrow(ToolArgumentsError);
            expect(() => service.ExposeParseActionParams('[1, 2, 3]')).toThrow(
                /Tool arguments must be a JSON object, but received an array/
            );
            expect(() => service.ExposeParseActionParams('123')).toThrow(ToolArgumentsError);
            expect(() => service.ExposeParseActionParams('123')).toThrow(
                /Tool arguments must be a JSON object, but received number/
            );
        });
    });

    describe('SanitizeWireToolName and tool deduplication', () => {
        it('sanitizes spaced and punctuated names into wire-legal function identifiers', () => {
            const WIRE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

            const name1 = SanitizeWireToolName('Find Candidate Actions');
            expect(name1).toBe('Find_Candidate_Actions');
            expect(WIRE_NAME_REGEX.test(name1)).toBe(true);

            const name2 = SanitizeWireToolName('LearnWorlds - Create User');
            expect(name2).toBe('LearnWorlds_-_Create_User');
            expect(WIRE_NAME_REGEX.test(name2)).toBe(true);

            const collapsed = SanitizeWireToolName('Get   Record   By   ID');
            expect(collapsed).toBe('Get_Record_By_ID');
            expect(WIRE_NAME_REGEX.test(collapsed)).toBe(true);

            const capped = SanitizeWireToolName('A'.repeat(80));
            expect(capped.length).toBe(64);
        });

        it('projects legal wire names for real spaced action fixtures in buildDirectActionTools', () => {
            const service = new TestableService();
            service.TargetActions = [mockFindCandidateActionsAction, mockLearnWorldsCreateUserAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['Find Candidate Actions', 'LearnWorlds - Create User']
                    }
                }
            };

            const tools = service.buildDirectActionTools('target-1', cfg, 'OpenAIRealtime');
            expect(tools).toHaveLength(2);
            expect(tools[0].Name).toBe('Find_Candidate_Actions');
            expect(tools[1].Name).toBe('LearnWorlds_-_Create_User');

            const WIRE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
            expect(WIRE_NAME_REGEX.test(tools[0].Name)).toBe(true);
            expect(WIRE_NAME_REGEX.test(tools[1].Name)).toBe(true);
        });

        it('sanitizes colon-separated action names like File Storage: List Objects into wire-legal identifiers and dispatches them', async () => {
            const WIRE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

            const wireName = SanitizeWireToolName('File Storage: List Objects');
            expect(wireName).toBe('File_Storage_List_Objects');
            expect(WIRE_NAME_REGEX.test(wireName)).toBe(true);

            const service = new TestableService();
            service.TargetActions = [mockFileStorageListObjectsAction];

            const cfg: RealtimeCoAgentConfig = {
                realtime: {
                    directActions: {
                        enabled: true,
                        actionNames: ['File Storage: List Objects']
                    }
                }
            };

            const tools = service.buildDirectActionTools('target-1', cfg, 'OpenAIRealtime');
            expect(tools).toHaveLength(1);
            expect(tools[0].Name).toBe('File_Storage_List_Objects');
            expect(WIRE_NAME_REGEX.test(tools[0].Name)).toBe(true);

            const actionResult = new ActionResult();
            actionResult.Success = true;
            actionResult.Message = 'Listed 2 files';
            const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);

            const call: RealtimeToolCall = {
                CallID: 'call-fs-1',
                ToolName: 'File_Storage_List_Objects',
                Arguments: JSON.stringify({ Path: '/docs' })
            };
            const input: ExecuteRelayedToolInput = {
                AgentSessionID: 'session-fs-1',
                TargetAgentID: 'target-1',
                DirectActions: cfg.realtime!.directActions,
                Call: call
            };

            const execResult = await service.ExposeExecuteNonTargetTool(call, input, contextUser);
            expect(execResult.Success).toBe(true);
            expect(execResult.Output).toBe('Listed 2 files');
            expect(runSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    Action: expect.objectContaining({ Name: 'File Storage: List Objects' }),
                    Params: [{ Name: 'Path', Value: '/docs', Type: 'Input' }]
                })
            );
            runSpy.mockRestore();
        });

        it('deduplicates tools in buildStableToolSet and ensures invoke-target-agent cannot be collided', () => {
            const service = new TestableService();
            const extraTools: RealtimeToolDefinition[] = [
                { Name: 'invoke-target-agent', Description: 'Fake duplicate', ParametersSchema: {} },
                { Name: 'CustomTool', Description: 'Tool 1', ParametersSchema: {} },
                { Name: 'customtool', Description: 'Case-duplicate', ParametersSchema: {} },
                { Name: 'OtherTool', Description: 'Tool 2', ParametersSchema: {} }
            ];

            const result = service.buildStableToolSet(extraTools);
            expect(result).toHaveLength(3); // invoke-target-agent (original), CustomTool, OtherTool
            expect(result[0].Name).toBe(INVOKE_TARGET_AGENT_TOOL_NAME);
            expect(result[0].Description).toBe(INVOKE_TARGET_AGENT_DESCRIPTION);
            expect(result[1].Name).toBe('CustomTool');
            expect(result[2].Name).toBe('OtherTool');
        });

        it('buildWireActionMap logs collision when actions sanitize to same wire name and keeps first action', () => {
            const service = new TestableService();
            const action1 = { ...mockFindCandidateActionsAction, Name: 'Get_Record' };
            const action2 = { ...mockFindCandidateActionsAction, Name: 'Get Record' };
            const errorSpy = vi.spyOn(coreModule, 'LogError').mockImplementation(() => {});

            const wireMap = service.buildWireActionMap([action1, action2]);
            expect(wireMap.size).toBe(1);
            expect(wireMap.get('Get_Record')).toBe(action1);
            expect(errorSpy).toHaveBeenCalledWith(
                expect.stringContaining("wire name collision for 'Get_Record' between action 'Get_Record' and action 'Get Record'")
            );
            errorSpy.mockRestore();
        });

        it('unifies config derivation: directActions on co-agent only projects tools AND executes them', async () => {
            const svc = new TestableService();
            svc.ResolveModelResult = {
                Model: svc.Model,
                ModelID: 'm1',
                VendorID: 'v1',
                APIName: 'gpt-realtime',
                DriverClass: 'OpenAIRealtime'
            };
            svc.TargetActions = [mockEmailAction, mockTaskAction];

            const coAgent = makeCoAgent({
                TypeConfiguration: JSON.stringify({
                    realtime: {
                        directActions: {
                            enabled: true,
                            actionNames: ['SendEmail']
                        }
                    }
                })
            });

            // Target agent has NO directActions configuration.
            svc.TargetAgentNames = { 'target-1': 'Sales Agent' };

            const prep = await svc.PrepareClientSession(
                makePrepInput({ CoAgent: coAgent, AgentSessionID: 'session-unified-1' }),
                contextUser,
                provider
            );

            expect(prep.Success).toBe(true);

            // 1. Projection: tool is present in SessionParams.Tools
            const tools = prep.SessionParams!.Tools ?? [];
            expect(tools.some(t => t.Name === 'SendEmail')).toBe(true);
            expect(tools.some(t => t.Name === 'CreateTask')).toBe(false);

            // 2. Execution: executing SendEmail via executeNonTargetTool succeeds
            const actionResult = new ActionResult();
            actionResult.Success = true;
            actionResult.Message = 'Sent email to test@domain.com successfully';
            const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue(actionResult);

            const emailCall: RealtimeToolCall = {
                CallID: 'call-email',
                ToolName: 'SendEmail',
                Arguments: JSON.stringify({ To: 'test@domain.com' })
            };
            const emailInput: ExecuteRelayedToolInput = {
                AgentSessionID: 'session-unified-1',
                TargetAgentID: 'target-1',
                Call: emailCall
            };

            const execResult = await svc.ExposeExecuteNonTargetTool(emailCall, emailInput, contextUser);
            expect(execResult.Success).toBe(true);
            expect(execResult.Output).toBe('Sent email to test@domain.com successfully');
            expect(runSpy).toHaveBeenCalled();

            // 3. Execution: executing CreateTask (not in co-agent allowlist) is rejected with clear message
            const taskCall: RealtimeToolCall = {
                CallID: 'call-task',
                ToolName: 'CreateTask',
                Arguments: JSON.stringify({ Title: 'Task' })
            };
            const taskInput: ExecuteRelayedToolInput = {
                AgentSessionID: 'session-unified-1',
                TargetAgentID: 'target-1',
                Call: taskCall
            };
            const taskResult = await svc.ExposeExecuteNonTargetTool(taskCall, taskInput, contextUser);
            expect(taskResult.Success).toBe(false);
            expect(taskResult.Output).toContain('not enabled for direct voice invocation');
        });
    });
});

/**
 * Round 16 memory-leak fix: `sessionWireActionMaps`/`targetWireActionMaps`/`sessionDirectConfigs`
 * were plain `Map`s populated once per session/target but never deleted, on an instance held for the
 * process lifetime by `RealtimeClientSessionResolver`. Every voice session or target agent ever
 * projected left a permanent entry. Fixed by converting all three to `MJLruCache` (mirroring the same
 * file's `promptRunWriteChains`), bounded at 5,000 entries / 4h TTL.
 */
describe('RealtimeClientSessionService — session-scoped tool caches are bounded (Round 16 leak fix)', () => {
    const mockAction = {
        ID: 'act-bounded-1',
        Name: 'DoThing',
        Description: 'Does a thing.',
        Params: { Items: [] }
    } as unknown as MJActionEntityExtended;

    const directActionsConfig: RealtimeCoAgentConfig = {
        realtime: { directActions: { enabled: true, actionNames: ['*'] } }
    };

    class DynamicDriverModel extends BaseRealtimeModel {
        public static override SupportsDynamicToolSet = true;
    }

    beforeAll(() => {
        MJGlobal.Instance.ClassFactory.Register(BaseRealtimeModel, DynamicDriverModel, 'BoundedCacheTestDriver', 10);
    });

    it('backs sessionWireActionMaps, targetWireActionMaps, and sessionDirectConfigs with MJLruCache, not a plain Map', () => {
        const service = new TestableService();
        expect(service.ExposeSessionWireActionMaps()).toBeInstanceOf(MJLruCache);
        expect(service.ExposeTargetWireActionMaps()).toBeInstanceOf(MJLruCache);
        expect(service.ExposeSessionDirectConfigs()).toBeInstanceOf(MJLruCache);
    });

    it('still projects and executes a direct action for a session after BuildDirectActionTools populates the caches', () => {
        const service = new TestableService();
        service.TargetActions = [mockAction];

        const tools = service.BuildDirectActionTools('target-bounded', directActionsConfig, 'BoundedCacheTestDriver', 'session-bounded-1');

        expect(tools.map(t => t.Name)).toEqual(['DoThing']);
        expect(service.ExposeSessionWireActionMaps().Get('session-bounded-1')?.has('DoThing')).toBe(true);
        expect(service.ExposeTargetWireActionMaps().Get('target-bounded')?.has('DoThing')).toBe(true);
        expect(service.ExposeSessionDirectConfigs().Get('session-bounded-1')).toEqual({
            enabled: true,
            actionNames: ['*'],
            timeoutMs: 10_000
        });
    });

    it('re-projecting the same session id updates the entry in place rather than growing the cache', () => {
        const service = new TestableService();
        service.TargetActions = [mockAction];

        service.BuildDirectActionTools('target-bounded', directActionsConfig, 'BoundedCacheTestDriver', 'session-repeat');
        const sizeAfterFirst = service.ExposeSessionWireActionMaps().Size;
        service.BuildDirectActionTools('target-bounded', directActionsConfig, 'BoundedCacheTestDriver', 'session-repeat');
        const sizeAfterSecond = service.ExposeSessionWireActionMaps().Size;

        expect(sizeAfterSecond).toBe(sizeAfterFirst);
    });

    it('never grows sessionWireActionMaps past its configured maxSize, evicting the oldest session', () => {
        const service = new TestableService();
        service.TargetActions = [mockAction];
        const maxSize = service.ExposeSessionWireActionMaps().MaxSize;

        for (let i = 0; i < maxSize + 5; i++) {
            service.BuildDirectActionTools('target-bounded', directActionsConfig, 'BoundedCacheTestDriver', `session-${i}`);
        }

        expect(service.ExposeSessionWireActionMaps().Size).toBeLessThanOrEqual(maxSize);
        // The very first session projected should have been evicted (oldest/least-recently-used).
        expect(service.ExposeSessionWireActionMaps().Get('session-0')).toBeUndefined();
        // A recently-projected session should still be present.
        expect(service.ExposeSessionWireActionMaps().Get(`session-${maxSize + 4}`)).toBeDefined();
    });
});

describe('RealtimeClientSessionService.PrepareClientSession: the avatar status for the call', () => {
    /** A model that renders avatars and grants every one it is asked for. */
    class AvatarModel extends MockRealtimeModel {
        public override SupportsAvatarOutput(model: string): boolean {
            return model === 'mock-realtime';
        }
        public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
            const minted = await super.CreateClientSession(params);
            return params.Avatar ? { ...minted, AvatarStatus: { Requested: true, Granted: true } } : minted;
        }
    }

    /** A service whose avatar resolution the test sets, counting how often it runs. */
    class StatusService extends TestableService {
        public Resolution: RealtimeAvatarResolution = {};
        public Resolutions = 0;
        protected override ResolveSessionAvatar(): RealtimeAvatarResolution {
            this.Resolutions++;
            return this.Resolution;
        }
        public UseModel(model: MockRealtimeModel): void {
            this.Model = model;
            this.ResolveModelResult = { Model: model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime' };
        }
    }

    const BEN = { AvatarID: 'Ben', PersonaName: 'Ben', Source: 'persona' as const };
    let log: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => undefined); });
    afterEach(() => log.mockRestore());
    const avatarLines = (): string[] => log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('mint avatar '));

    it('returns no status, and logs none, when the agent asked for no avatar', async () => {
        const svc = new StatusService();
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.Success).toBe(true);
        expect('AvatarStatus' in result).toBe(false);
        expect(avatarLines()).toEqual([]);
    });

    it('says the voice model shows none when the model renders no avatar, though a face resolved', async () => {
        const svc = new StatusService();
        svc.Resolution = { Avatar: BEN };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'endpoint' });
        expect(avatarLines()).toEqual(['[RealtimeCoAgent] mint avatar model=mock-realtime shown=false reason=endpoint']);
    });

    it("passes the driver's grant through on a model that renders avatars", async () => {
        const svc = new StatusService();
        svc.UseModel(new AvatarModel());
        svc.Resolution = { Avatar: BEN };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.AvatarStatus).toEqual({ Requested: true, Granted: true });
        expect(avatarLines()).toEqual(['[RealtimeCoAgent] mint avatar model=mock-realtime shown=true reason=none']);
    });

    it("gives the persona reason when no face resolved on a model that renders avatars", async () => {
        const svc = new StatusService();
        svc.UseModel(new AvatarModel());
        svc.Resolution = { Reason: 'no-binding' };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'no-binding' });
    });

    it('resolves the avatar once per prepare, and the session params ask for the face it found', async () => {
        const svc = new StatusService();
        svc.Resolution = { Avatar: BEN };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(svc.Resolutions).toBe(1);
        expect(result.SessionParams?.Avatar).toEqual(BEN);
        expect(svc.Model.LastParams?.Avatar).toEqual(BEN);
    });

    it("says the voice model shows none when its Video/Output row turns video off, though its driver renders avatars", async () => {
        cacheVideoOutputRow('m1', false);
        const svc = new StatusService();
        svc.UseModel(new AvatarModel());
        svc.Resolution = { Avatar: BEN };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'endpoint' });
        expect(avatarLines()).toEqual(['[RealtimeCoAgent] mint avatar model=mock-realtime shown=false reason=endpoint']);
    });

    it("passes the driver's grant through when the model's Video/Output row allows video", async () => {
        cacheVideoOutputRow('m1', true);
        const svc = new StatusService();
        svc.UseModel(new AvatarModel());
        svc.Resolution = { Avatar: BEN };
        const result = await svc.PrepareClientSession(makePrepInput(), contextUser, provider);
        expect(result.AvatarStatus).toEqual({ Requested: true, Granted: true });
    });

    describe('a phone call (PhoneCall)', () => {
        const phoneInput = (overrides: Partial<PrepareClientSessionInput> = {}): PrepareClientSessionInput =>
            makePrepInput({ ServerSide: true, PhoneCall: true, ...overrides });

        it("sends the driver no avatar request, keeps the persona's voice, and says why", async () => {
            const svc = new StatusService();
            svc.UseModel(new AvatarModel());
            svc.Resolution = { Avatar: BEN, Voice: 'Puck' };
            const prep = await svc.PrepareRealtimeSessionParams(phoneInput(), contextUser, provider);
            expect(prep.Success).toBe(true);
            expect(prep.SessionParams?.Avatar).toBeUndefined();
            expect(prep.SessionParams?.Config?.['voice']).toBe('Puck');
            expect(prep.AvatarResolution).toEqual({ Voice: 'Puck', Reason: 'phone' });
            await prep.Resolution!.Model.StartSession(prep.SessionParams!);
            expect(svc.Model.LastParams?.Avatar).toBeUndefined();
            expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('voice=Puck avatar=none(phone) '))).toBe(true);
        });

        it("asks for no avatar in a room that could show one: a SIP call's room delivery is ignored", async () => {
            const svc = new StatusService();
            svc.UseModel(new AvatarModel());
            svc.Resolution = { Avatar: BEN, Voice: 'Puck' };
            const prep = await svc.PrepareRealtimeSessionParams(phoneInput({ AvatarDelivery: 'room' }), contextUser, provider);
            expect(prep.SessionParams?.Avatar).toBeUndefined();
            expect(prep.AvatarResolution?.Reason).toBe('phone');
        });

        it('asks for nothing, with no reason, when the agent asked for no avatar', async () => {
            const svc = new StatusService();
            const prep = await svc.PrepareRealtimeSessionParams(phoneInput(), contextUser, provider);
            expect(prep.SessionParams?.Avatar).toBeUndefined();
            expect(prep.AvatarResolution).toEqual({});
        });

        it('still asks for the avatar in a meeting room that publishes it (not a phone call)', async () => {
            const svc = new StatusService();
            svc.UseModel(new AvatarModel());
            svc.Resolution = { Avatar: BEN, Voice: 'Puck' };
            const prep = await svc.PrepareRealtimeSessionParams(makePrepInput({ ServerSide: true, AvatarDelivery: 'room' }), contextUser, provider);
            expect(prep.SessionParams?.Avatar).toEqual({ ...BEN, Delivery: 'room' });
        });
    });

    describe('an app that shows no agent video (ShowsAgentVideo false: the widget, the mobile app)', () => {
        it("mints no avatar request, keeps the persona's voice, and returns host as the status", async () => {
            const svc = new StatusService();
            svc.UseModel(new AvatarModel());
            svc.Resolution = { Avatar: BEN, Voice: 'Puck' };
            const result = await svc.PrepareClientSession(makePrepInput({ ShowsAgentVideo: false }), contextUser, provider);
            expect(result.Success).toBe(true);
            expect(result.SessionParams?.Avatar).toBeUndefined();
            expect(svc.Model.LastParams?.Avatar).toBeUndefined();
            expect(result.SessionParams?.Config?.['voice']).toBe('Puck');
            expect(result.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'host' });
            expect(avatarLines()).toEqual(['[RealtimeCoAgent] mint avatar model=mock-realtime shown=false reason=host']);
        });

        it('says host on a model that renders no avatar too: the app is the reason first', async () => {
            const svc = new StatusService();
            svc.Resolution = { Avatar: BEN };
            const result = await svc.PrepareClientSession(makePrepInput({ ShowsAgentVideo: false }), contextUser, provider);
            expect(result.AvatarStatus).toEqual({ Requested: true, Granted: false, Reason: 'host' });
        });

        it('mints the avatar as before for an app that may show it', async () => {
            const svc = new StatusService();
            svc.UseModel(new AvatarModel());
            svc.Resolution = { Avatar: BEN, Voice: 'Puck' };
            const result = await svc.PrepareClientSession(makePrepInput({ ShowsAgentVideo: true }), contextUser, provider);
            expect(svc.Model.LastParams?.Avatar).toEqual(BEN);
            expect(result.AvatarStatus).toEqual({ Requested: true, Granted: true });
        });

        it('returns no status when the agent asked for no avatar', async () => {
            const svc = new StatusService();
            const result = await svc.PrepareClientSession(makePrepInput({ ShowsAgentVideo: false }), contextUser, provider);
            expect('AvatarStatus' in result).toBe(false);
        });
    });
});

/** Makes the AI engine's cache hold one Video/Output row for a model (restored by `vi.restoreAllMocks`). */
function cacheVideoOutputRow(modelID: string, isSupported: boolean): void {
    vi.spyOn(AIEngine.Instance, 'GetModalityByName').mockImplementation((name: string) =>
        name.toLowerCase() === 'video' ? ({ ID: 'modality-video', Name: 'Video' } as unknown as MJAIModalityEntity) : undefined);
    vi.spyOn(AIEngine.Instance, 'ModelModalities', 'get').mockReturnValue([
        { ModelID: modelID, ModalityID: 'modality-video', Direction: 'Output', IsSupported: isSupported } as unknown as MJAIModelModalityEntity,
    ]);
}

describe("RealtimeClientSessionService.ResolveSessionAvatar: the model's Video/Output row", () => {
    /** Exposes the real avatar resolution (the engine's persona metadata is empty here). */
    class GateService extends TestableService {
        public CallResolveSessionAvatar(config: RealtimeCoAgentConfig | undefined, configOverridesJson?: string): RealtimeAvatarResolution {
            return this.ResolveSessionAvatar(makePrepInput({ ConfigOverridesJson: configOverridesJson }), makeCoAgent(), config, 'm1', undefined);
        }
    }
    const VIDEO_ON: RealtimeCoAgentConfig = { realtime: { video: { enabled: true } } };
    let log: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => undefined); });
    afterEach(() => vi.restoreAllMocks());
    const vetoLines = (): string[] => log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('No avatar asked for'));

    it('asks for no avatar when the row turns video off, with reason endpoint and one log line naming the model', () => {
        cacheVideoOutputRow('m1', false);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([{ ID: 'm1', Name: 'Gemini 3.8 Live' } as unknown as MJAIModelEntityExtended]);
        expect(new GateService().CallResolveSessionAvatar(VIDEO_ON)).toEqual({ Reason: 'endpoint' });
        expect(vetoLines()).toEqual([
            "[RealtimeCoAgent] No avatar asked for: the Video/Output modality row of 'Gemini 3.8 Live' turns video off (IsSupported false). The call is audio only. Reason: endpoint.",
        ]);
    });

    it('resolves the personas as before when the row allows video or the model has none', () => {
        cacheVideoOutputRow('m1', true);
        expect(new GateService().CallResolveSessionAvatar(VIDEO_ON)).toEqual({ Reason: 'no-binding' });
        vi.restoreAllMocks();
        log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        cacheVideoOutputRow('another-model', false);
        expect(new GateService().CallResolveSessionAvatar(VIDEO_ON)).toEqual({ Reason: 'no-binding' });
        expect(vetoLines()).toEqual([]);
    });

    it('reads nothing and logs nothing while the video setting is off', () => {
        cacheVideoOutputRow('m1', false);
        expect(new GateService().CallResolveSessionAvatar({})).toEqual({});
        expect(vetoLines()).toEqual([]);
    });

    it("drops a call's avatar pick while the agent's video setting is off, saying why (video-off), and logs no veto", () => {
        cacheVideoOutputRow('m1', false);
        const pick = '{"realtime":{"video":{"avatarId":"Ben"}}}';
        expect(new GateService().CallResolveSessionAvatar({ realtime: { video: { avatarId: 'Ben' } } }, pick)).toEqual({ Reason: 'video-off' });
        expect(vetoLines()).toEqual([]);
    });
});

describe('RealtimeClientSessionService: the deprecated realtime.video provider keys', () => {
    let log: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => undefined); });
    afterEach(() => vi.restoreAllMocks());
    const deprecationLines = (): string[] =>
        log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[RealtimeCoAgent] The realtime configuration for'));
    /** A co-agent whose own configuration sets the given video block. Each test uses its own id: the line is once per process. */
    const coAgentWithVideo = (id: string, video: JSONObject): MJAIAgentEntityExtended =>
        makeCoAgent({ ID: id, TypeConfiguration: JSON.stringify({ realtime: { video } }) });

    it('logs one line per agent naming the keys, the agent and what replaces them, however many sessions start', async () => {
        const svc = new TestableService();
        const coAgent = coAgentWithVideo('co-video-keys-1', { provider: 'Runway Avatar', providers: { runway: { quality: 'high' } } });
        await svc.PrepareClientSession(makePrepInput({ CoAgent: coAgent }), contextUser, provider);
        await svc.PrepareClientSession(makePrepInput({ CoAgent: coAgent }), contextUser, provider);
        await new TestableService().PrepareClientSession(makePrepInput({ CoAgent: coAgent }), contextUser, provider);
        expect(deprecationLines()).toEqual([
            "[RealtimeCoAgent] The realtime configuration for 'Sales Agent' (co-agent 'Realtime Co-Agent') sets realtime.video.provider " +
                "and realtime.video.providers, which are deprecated and do nothing. Choose the model with realtime.modelPreference, and " +
                "set an avatar's settings on its persona's Video binding (VendorSettings.Avatar).",
        ]);
    });

    it('names the voiced agent and the one key its configuration sets, and says nothing when it sets neither', async () => {
        const svc = new TestableService();
        svc.TargetAgentNames = { 'target-2': 'Support Agent' };
        const coAgent = coAgentWithVideo('co-video-keys-2', { provider: 'Runway Avatar' });
        await svc.PrepareClientSession(makePrepInput({ CoAgent: coAgent, TargetAgentID: 'target-2' }), contextUser, provider);
        await svc.PrepareClientSession(makePrepInput({ CoAgent: coAgentWithVideo('co-video-keys-3', { avatarId: 'Ben' }) }), contextUser, provider);
        expect(deprecationLines()).toEqual([
            "[RealtimeCoAgent] The realtime configuration for 'Support Agent' (co-agent 'Realtime Co-Agent') sets realtime.video.provider, " +
                "which is deprecated and does nothing. Choose the model with realtime.modelPreference, and set an avatar's settings on its " +
                "persona's Video binding (VendorSettings.Avatar).",
        ]);
    });
});

describe('RealtimeClientSessionService.RefreshClientSessionCredential', () => {
    it('stamps model catalog timing onto typed ClientConfig fields without polluting SessionConfig and caches the mint snapshot', async () => {
        const svc = new TestableService();
        const sessionId = '44444444-0000-4000-8000-000000000004';
        const prep = await svc.PrepareClientSession(
            makePrepInput({ AgentSessionID: sessionId, Config: { connectionMaxSeconds: 1800 } }),
            contextUser,
            provider,
        );
        expect(prep.Success).toBe(true);
        expect(prep.ClientConfig?.ConnectionMaxSeconds).toBe(1800);
        // Framework timing keys are NEVER written into the provider-facing SessionConfig bag (#5):
        expect(prep.ClientConfig?.SessionConfig?.['connectionMaxSeconds']).toBeUndefined();
        expect(prep.ClientConfig?.SessionConfig?.['reconnectBufferSeconds']).toBeUndefined();
        expect(prep.ClientConfig?.SessionConfig?.['trustNativeResumption']).toBeUndefined();

        const refreshed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionId, CoAgentID: 'co-1', RemainingSessionSeconds: 900 },
            contextUser,
            provider,
        );
        expect(refreshed.Success).toBe(true);
        expect(refreshed.Kind).toBe('token');
        expect(refreshed.Credential).toEqual({
            Kind: 'token',
            EphemeralToken: 'ephemeral-123',
            ExpiresAt: '2099-01-01T00:00:00.000Z',
        });
        expect(refreshed.EphemeralToken).toBe('ephemeral-123');
        expect(refreshed.ExpiresAt).toBe('2099-01-01T00:00:00.000Z');
        // Direct session config had MaxSessionSeconds narrowed to RemainingSessionSeconds (900):
        expect(svc.Model.LastParams?.MaxSessionSeconds).toBe(900);
    });

    it('returns the re-stamped catalog timing on a re-mint refresh, so the browser client can apply it (F1)', async () => {
        const svc = new TestableService();
        const sessionId = '44444444-0000-4000-8000-0000000000f1';
        const prep = await svc.PrepareClientSession(
            makePrepInput({
                AgentSessionID: sessionId,
                Config: { connectionMaxSeconds: 45, sessionMaxSeconds: 1200, reconnectBufferSeconds: 7, trustNativeResumption: true },
            }),
            contextUser,
            provider,
        );
        expect(prep.Success).toBe(true);

        const refreshed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionId, CoAgentID: 'co-1', RemainingSessionSeconds: 900 },
            contextUser,
            provider,
        );
        expect(refreshed.Success).toBe(true);
        expect(refreshed.ConnectionMaxSeconds).toBe(45);
        expect(refreshed.SessionMaxSeconds).toBe(1200);
        expect(refreshed.ReconnectBufferSeconds).toBe(7);
        expect(refreshed.TrustNativeResumption).toBe(true);
    });

    it('extends an active MJAPI relay ticket via RealtimeProxyRegistry.ExtendRelaySession and returns Kind: relay without re-running prompt rendering', async () => {
        const { RealtimeProxyRegistry } = await import('@memberjunction/ai');
        const grant = RealtimeProxyRegistry.Instance.IssueRelaySession({
            UpstreamUrl: 'wss://aiplatform.googleapis.com/ws',
            Policy: {
                Name: 'test-policy',
                OnSessionOpen: async () => undefined,
                OnClientFrame: () => ({ Action: 'forward', Data: '' }),
                OnUpstreamFrame: () => ({ Action: 'forward', Data: '' }),
            },
            UserID: 'user-1',
            DriverClass: 'GeminiEnterpriseRealtime',
            MaxSessionSeconds: 600,
        });
        const relayUrl = `wss://mjapi.example.test/realtime/relay/${grant.ID}`;

        class RelayModel extends MockRealtimeModel {
            override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
                this.LastParams = params;
                return {
                    Provider: 'gemini-enterprise',
                    Model: params.Model,
                    EphemeralToken: '',
                    ExpiresAt: grant.ExpiresAt,
                    Transport: 'relay',
                    RelayUrl: relayUrl,
                    SessionConfig: { model: params.Model },
                };
            }
        }

        const svc = new TestableService();
        svc.Model = new RelayModel();
        svc.ResolveModelResult = { Model: svc.Model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime' };
        const sessionId = '55555555-0000-4000-8000-000000000005';
        const prep = await svc.PrepareClientSession(
            makePrepInput({ AgentSessionID: sessionId }),
            contextUser,
            provider,
        );
        expect(prep.Success).toBe(true);

        const refreshed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionId, CoAgentID: 'co-1' },
            contextUser,
            provider,
        );
        expect(refreshed.Success).toBe(true);
        expect(refreshed.Kind).toBe('relay');
        expect(refreshed.Credential?.Kind).toBe('relay');
        expect(refreshed.RelayUrl).toBe(relayUrl);
        expect(Date.parse(refreshed.ExpiresAt!)).toBeGreaterThan(Date.parse(grant.ExpiresAt));
    });

    it('hydrates from MJ: AI Agent Sessions.Config_.realtimeMintSnapshot on L1 cache miss and fails closed on missing credentialScope (#3)', async () => {
        const persistedSnapshot = {
            coAgentID: 'co-1',
            modelID: 'm1',
            driverClass: 'OpenAIRealtime',
            credentialScope: 'Any' as const,
            connectionMaxSeconds: 3600,
            sessionParams: {
                Model: 'gpt-realtime',
                SystemPrompt: 'Hydrated system prompt from trusted session config',
                Tools: [{ Name: 'invoke-target-agent', Description: 'd', ParametersSchema: { type: 'object' } }],
            },
        };
        const sessionId = '77777777-0000-4000-8000-000000000007';
        const sessionEntity = {
            ID: sessionId,
            AgentID: 'co-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', realtimeMintSnapshot: persistedSnapshot }),
            Load: vi.fn(async () => true),
        };
        const sessionProvider = {
            GetEntityObject: vi.fn(async () => sessionEntity),
        } as unknown as IMetadataProvider;

        const svc = new TestableService();
        const refreshed = await svc.RefreshClientSessionCredential(
            {
                AgentSessionID: sessionId,
                CoAgentID: 'co-1',
            },
            contextUser,
            sessionProvider,
        );

        expect(refreshed.Success).toBe(true);
        expect(sessionEntity.Load).toHaveBeenCalledWith(sessionId);
        expect(svc.Model.LastParams?.SystemPrompt).toBe('Hydrated system prompt from trusted session config');

        // Fails closed when credentialScope is missing or invalid:
        const invalidSessionId = '88888888-0000-4000-8000-000000000008';
        const invalidEntity = {
            ID: invalidSessionId,
            AgentID: 'co-1',
            Config_: JSON.stringify({
                targetAgentID: 'target-1',
                realtimeMintSnapshot: { ...persistedSnapshot, credentialScope: undefined },
            }),
            Load: vi.fn(async () => true),
        };
        const invalidProvider = {
            GetEntityObject: vi.fn(async () => invalidEntity),
        } as unknown as IMetadataProvider;
        const rejected = await svc.RefreshClientSessionCredential(
            { AgentSessionID: invalidSessionId, CoAgentID: 'co-1' },
            contextUser,
            invalidProvider,
        );
        expect(rejected.Success).toBe(false);
    });
});

// The persisted snapshot sits in `MJ: AI Agent Sessions.Config_`, which the session OWNER can read (UI and Widget Guest
// hold CanRead on their own sessions) and which Record Changes copies on every save.
describe('RealtimeClientSessionService — the mint snapshot persisted on the owner-readable session row', () => {
    const RELAY_POLICY: IRealtimeRelayPolicy = {
        UpstreamHeaders: async () => ({}),
        ReadOpenIntent: () => ({ ResumeHandle: null, AudioOnly: false }),
        OpeningFrames: () => [],
        FilterClientFrame: (frame) => ({ Forward: frame }),
        ObserveServerFrame: () => null,
    };
    /** Server-only provider config (an upstream endpoint) next to a setting the browser is also given. */
    const SERVER_CONFIG: JSONObject = { endpoint: 'ws://internal-host:8000/v1/realtime', voice: 'alloy' };
    const SERVER_ONLY_TEXT = ['CO-AGENT PROMPT BODY', 'Hello there', 'whiteboard_draw', INVOKE_TARGET_AGENT_TOOL_NAME, 'internal-host'];

    /** A relay driver like Gemini Enterprise: the browser gets a relay URL and a minimal config, no prompt or tools. */
    class RelayModel extends MockRealtimeModel {
        public MintCount = 0;
        public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
            this.LastParams = params;
            this.MintCount++;
            const grant = RealtimeProxyRegistry.Instance.IssueRelaySession({ UpstreamUrl: 'wss://upstream.test/live', Policy: RELAY_POLICY, UserID: params.UserID });
            // The browser's first connection, so the relay is not dropped as never opened.
            RealtimeProxyRegistry.Instance.OpenRelaySession(grant.ID, { ResumeHandle: null, AudioOnly: false });
            return {
                Provider: 'relay-mock',
                Model: params.Model,
                EphemeralToken: '',
                ExpiresAt: grant.ExpiresAt,
                Transport: 'relay',
                RelayUrl: `wss://mjapi.example.test/realtime/relay/${grant.ID}`,
                SessionConfig: { model: params.Model, config: { responseModalities: ['AUDIO'] } },
            };
        }
    }

    /** A driver whose refresh reads the minted provider config, as ElevenLabs reuses its managed agent. */
    class ConfigReadingModel extends MockRealtimeModel {
        public override async RefreshClientSessionCredential(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
            return this.CreateClientSession(params);
        }
    }

    /** A driver like AssemblyAI voice: the agent runs in MJAPI, so the browser gets a ticket URL and no prompt or tools. */
    class ServerHeldModel extends MockRealtimeModel {
        public MintCount = 0;
        public override async CreateClientSession(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
            this.LastParams = params;
            this.MintCount++;
            return { Provider: 'held', Model: params.Model, EphemeralToken: 'wss://mjapi.example.test/realtime-proxy?ticket=t', ExpiresAt: new Date(Date.now() + 60_000).toISOString(), ServerHeldConfig: true, SessionConfig: { callID: 'call-1' } };
        }
        public override async RefreshClientSessionCredential(params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
            return this.CreateClientSession(params);
        }
    }

    function serviceWith(model: MockRealtimeModel): TestableService {
        const svc = new TestableService();
        svc.Model = model;
        svc.ResolveModelResult = { Model: model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime' };
        return svc;
    }

    function prepInput(sessionID: string): PrepareClientSessionInput {
        return makePrepInput({
            AgentSessionID: sessionID,
            Config: SERVER_CONFIG,
            ExtraTools: [{ Name: 'whiteboard_draw', Description: 'Draws on the board', ParametersSchema: { type: 'object' } }],
        });
    }

    /** What the session row stores: the snapshot as JSON. */
    function asStored(value: unknown): unknown {
        return JSON.parse(JSON.stringify(value));
    }

    /** A provider whose session row holds `config`, as another instance reads it. */
    function providerWithSessionRow(sessionID: string, config: object): IMetadataProvider {
        const row = { ID: sessionID, AgentID: 'co-1', Config_: JSON.stringify(config), Load: vi.fn(async () => true) };
        return { GetEntityObject: vi.fn(async () => row) } as unknown as IMetadataProvider;
    }

    afterEach(() => {
        vi.useRealTimers();
        RealtimeMintSnapshotRegistry.Instance.Clear();
    });

    it('persists only routing for a relay session: no system prompt, tools, initial context or provider config', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000001';
        const prep = await serviceWith(new RelayModel()).PrepareClientSession(prepInput(sessionID), contextUser, provider);

        expect(prep.Success).toBe(true);
        expect(asStored(prep.MintSnapshot)).toEqual({
            coAgentID: 'co-1',
            targetAgentID: 'target-1',
            modelID: 'm1',
            vendorID: 'v1',
            driverClass: 'RelayModel',
            credentialScope: 'Any',
            transport: 'relay',
        });
        const stored = JSON.stringify(prep.MintSnapshot);
        for (const text of SERVER_ONLY_TEXT) {
            expect(stored).not.toContain(text);
        }
        // The minting instance keeps the full snapshot for its own refreshes.
        expect(RealtimeMintSnapshotRegistry.Instance.Get(sessionID)?.sessionParams.SystemPrompt).toContain('CO-AGENT PROMPT BODY');
    });

    it('persists the session params of a direct session, which its browser was handed, without the provider config a base refresh ignores', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000002';
        const prep = await serviceWith(new MockRealtimeModel()).PrepareClientSession(prepInput(sessionID), contextUser, provider);

        expect(prep.Success).toBe(true);
        expect(asStored(prep.MintSnapshot)).toEqual({
            coAgentID: 'co-1',
            targetAgentID: 'target-1',
            modelID: 'm1',
            vendorID: 'v1',
            driverClass: 'MockRealtimeModel',
            credentialScope: 'Any',
            sessionParams: asStored(prep.SessionParams),
        });
        // The browser already holds the prompt: the mock driver hands it over as `instructions`, as OpenAI does.
        expect(prep.ClientConfig?.SessionConfig?.['instructions']).toBe(prep.SessionParams?.SystemPrompt);
    });

    it('keeps the minted provider config for a driver whose refresh reads it', async () => {
        const prep = await serviceWith(new ConfigReadingModel()).PrepareClientSession(
            prepInput('a0a0a0a0-0000-4000-8000-000000000003'),
            contextUser,
            provider,
        );

        expect(prep.MintSnapshot?.existingSessionConfig).toEqual(prep.ClientConfig?.SessionConfig);
    });

    it('re-mints a direct session on an instance that does not hold its snapshot, from the persisted copy', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000004';
        const model = new MockRealtimeModel();
        const svc = serviceWith(model);
        const prep = await svc.PrepareClientSession(prepInput(sessionID), contextUser, provider);
        const minted = model.LastParams;
        RealtimeMintSnapshotRegistry.Instance.Clear();

        const refreshed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionID, CoAgentID: 'co-1', PersistedMintSnapshot: prep.MintSnapshot },
            contextUser,
            provider,
        );

        expect(refreshed.Success).toBe(true);
        expect(refreshed.EphemeralToken).toBe('ephemeral-123');
        expect(model.LastParams).toEqual(minted);
        // The hydrated copy keeps the target the session was minted for.
        expect(RealtimeMintSnapshotRegistry.Instance.Get(sessionID)?.targetAgentID).toBe('target-1');
    });

    it('persists only routing for a session whose config the server holds', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000011';
        const prep = await serviceWith(new ServerHeldModel()).PrepareClientSession(prepInput(sessionID), contextUser, provider);

        expect(prep.Success).toBe(true);
        expect(prep.MintSnapshot?.serverHeld).toBe(true);
        expect(prep.MintSnapshot?.sessionParams).toBeUndefined();
        const stored = JSON.stringify(prep.MintSnapshot);
        for (const text of SERVER_ONLY_TEXT) {
            expect(stored).not.toContain(text);
        }
    });

    it('refreshes a server-held session here, and refuses on an instance that does not hold its snapshot', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000012';
        const model = new ServerHeldModel();
        const svc = serviceWith(model);
        const prep = await svc.PrepareClientSession(prepInput(sessionID), contextUser, provider);
        const input = { AgentSessionID: sessionID, CoAgentID: 'co-1', PersistedMintSnapshot: prep.MintSnapshot };

        expect((await svc.RefreshClientSessionCredential(input, contextUser, provider)).Success).toBe(true);
        expect(model.MintCount).toBe(2);
        RealtimeMintSnapshotRegistry.Instance.Clear();
        const elsewhere = await svc.RefreshClientSessionCredential(input, contextUser, provider);
        expect(elsewhere.Success).toBe(false);
        expect(elsewhere.ErrorMessage).toContain('only the MJAPI instance that minted it can refresh its credential');
        expect(model.MintCount).toBe(2);
    });

    it('refreshes a relay session from this instance\'s snapshot, extending its relay in place', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000005';
        const model = new RelayModel();
        const svc = serviceWith(model);
        const prep = await svc.PrepareClientSession(prepInput(sessionID), contextUser, provider);

        const refreshed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionID, CoAgentID: 'co-1', PersistedMintSnapshot: prep.MintSnapshot },
            contextUser,
            provider,
        );

        expect(refreshed).toMatchObject({ Success: true, Kind: 'relay', RelayUrl: prep.ClientConfig?.RelayUrl });
        expect(model.MintCount).toBe(1);
    });

    it('refuses to refresh a relay session on an instance that does not hold its snapshot, and mints nothing', async () => {
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000006';
        const model = new RelayModel();
        const svc = serviceWith(model);
        const prep = await svc.PrepareClientSession(prepInput(sessionID), contextUser, provider);
        RealtimeMintSnapshotRegistry.Instance.Clear();

        const passed = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionID, CoAgentID: 'co-1', PersistedMintSnapshot: prep.MintSnapshot },
            contextUser,
            provider,
        );
        const readFromRow = await svc.RefreshClientSessionCredential(
            { AgentSessionID: sessionID, CoAgentID: 'co-1' },
            contextUser,
            providerWithSessionRow(sessionID, { targetAgentID: 'target-1', realtimeMintSnapshot: prep.MintSnapshot }),
        );

        for (const result of [passed, readFromRow]) {
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('is a relay session: only the MJAPI instance that minted it can refresh its credential');
        }
        expect(model.MintCount).toBe(1);
    });

    it('keeps a relay session refreshable past the registry TTL while the call keeps refreshing', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const sessionID = 'a0a0a0a0-0000-4000-8000-000000000007';
        const model = new RelayModel();
        const svc = serviceWith(model);
        const prep = await svc.PrepareClientSession(prepInput(sessionID), contextUser, provider);

        // Eleven refreshes 25 minutes apart: 275 minutes, past the registry's 4-hour TTL.
        for (let i = 0; i < 11; i++) {
            vi.setSystemTime(Date.now() + 25 * 60 * 1000);
            const refreshed = await svc.RefreshClientSessionCredential({ AgentSessionID: sessionID, CoAgentID: 'co-1' }, contextUser, provider);
            expect(refreshed).toMatchObject({ Success: true, Kind: 'relay', RelayUrl: prep.ClientConfig?.RelayUrl });
        }
        expect(model.MintCount).toBe(1);
    });
});

describe('ConversationArtifacts & ArtifactWorkspace ContextTool framing', () => {
    it('frames existing conversation artifacts and ArtifactWorkspace ContextTool instructions in the system prompt', async () => {
        const model = new MockRealtimeModel();
        const svc = new TestableService();
        svc.ResolveModelResult = { Model: model, ModelID: 'm1', VendorID: 'v1', APIName: 'mock-realtime' };
        const user = { ID: 'u-1', Name: 'Caller', Email: 'c@test.com' } as UserInfo;
        const provider = {} as IMetadataProvider;

        const prep = await svc.PrepareClientSession(
            makePrepInput({
                AgentSessionID: 'b0b0b0b0-0000-4000-8000-000000000001',
                ExtraTools: [
                    { Name: 'ContextTool', Description: 'Runs client context & channel verbs', ParametersSchema: { type: 'object' } },
                ],
                ConversationArtifacts: [
                    {
                        ArtifactID: '9905B267-9D57-4F24-ACC1-8CFCA099D518',
                        Name: 'AI That Thinks in Pictures',
                        Type: 'Markdown Document',
                        LatestVersionID: '2ADF5E7D-6A31-44C5-8A46-48401C8E6E9C',
                        LatestVersionNumber: 3,
                    },
                    {
                        ArtifactID: '9DE9F9A2-3EA1-40F1-9C8E-62F4D8C03561',
                        Name: 'Diffusion Model Comparison',
                        Type: 'Excel Spreadsheet',
                        LatestVersionNumber: 2,
                    },
                ],
            }),
            user,
            provider,
        );

        expect(prep.Success).toBe(true);
        const prompt = model.LastParams?.SystemPrompt ?? '';
        expect(prompt).toContain('ArtifactWorkspace');
        expect(prompt).toContain('Artifacts already in this conversation');
        expect(prompt).toContain('9905B267-9D57-4F24-ACC1-8CFCA099D518');
        expect(prompt).toContain('AI That Thinks in Pictures');
        expect(prompt).toContain('Markdown Document');
        expect(prompt).toContain('LatestVersion: v3');
        expect(prompt).toContain('9DE9F9A2-3EA1-40F1-9C8E-62F4D8C03561');
    });
});


