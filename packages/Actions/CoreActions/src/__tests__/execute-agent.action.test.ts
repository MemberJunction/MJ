/**
 * Execute Agent's output params must be DATA. A durable (task-graph) run stores every output param
 * on the Task row as JSON, so an output holding a live entity cannot be saved: the action had
 * already started the agent, then the task failed with "Converting circular structure to JSON"
 * (starting at an rxjs `OperatorSubscriber`) because `AgentResult` was the raw run result, whose
 * `agentRun` is a BaseEntity. Seen live on People → Execute Agent (Durable).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
    runAgentMock,
    agentRunnerCtorMock,
    ensureProviderCatalogMock,
    processAgentArtifactsMock,
    processFileArtifactsMock,
    agents,
} = vi.hoisted(() => ({
    runAgentMock: vi.fn(),
    agentRunnerCtorMock: vi.fn(),
    ensureProviderCatalogMock: vi.fn(),
    processAgentArtifactsMock: vi.fn(),
    processFileArtifactsMock: vi.fn(),
    agents: [] as Array<Record<string, unknown>>,
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
    UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));
vi.mock('@memberjunction/actions-base', () => ({ ActionParam: class ActionParam { Name = ''; Type = ''; Value: unknown = null; } }));
vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
}));
vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        constructor(provider?: unknown) {
            agentRunnerCtorMock(provider);
        }
        RunAgent = (...a: unknown[]) => runAgentMock(...a);
        ProcessAgentArtifacts = (...a: unknown[]) => processAgentArtifactsMock(...a);
        ProcessFileArtifacts = (...a: unknown[]) => processFileArtifactsMock(...a);
    },
    EnsureProviderScopedAICatalog: (...a: unknown[]) => ensureProviderCatalogMock(...a),
}));
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: vi.fn().mockResolvedValue(undefined), get Agents() { return agents; } } },
}));

import { ExecuteAgentAction } from '../custom/ai/execute-agent.action';
import { RESERVED_AGENT_RUN_DATA_KEYS, WithAgentRunDataTrustApplied, type ExecuteAgentParams } from '@memberjunction/ai-core-plus';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (action: any, params: unknown) => action.InternalRunAction(params);
type Param = { Name: string; Type: string; Value: unknown };

/** An agent-run entity as BaseEntity really is: field values behind GetAll(), plus live, circular state. */
function circularAgentRun() {
    const subscriber: Record<string, unknown> = { kind: 'OperatorSubscriber' };
    subscriber._parentage = { _finalizers: [subscriber] };
    return {
        ID: 'RUN-1',
        Message: 'Started Person Lifecycle Changed',
        _eventSubject: subscriber,
        GetAll: () => ({ ID: 'RUN-1', Status: 'Running', Message: 'Started Person Lifecycle Changed' }),
    };
}

describe('ExecuteAgentAction output params', () => {
    beforeEach(() => {
        runAgentMock.mockReset();
        agentRunnerCtorMock.mockReset();
        ensureProviderCatalogMock.mockReset();
        ensureProviderCatalogMock.mockImplementation(async () => ({ Agents: agents }));
        agents.length = 0;
        agents.push({ ID: 'AG-1', Name: 'Person Lifecycle Changed', ParentID: null, ExposeAsAction: true });
    });

    it('Astra R7-H1: resolves agent from calling provider and forwards provider into AgentRunner + RunAgent', async () => {
        const provider = { InstanceConnectionString: 'db-B' };
        const providerBAgents = [{ ID: 'AG-B-1', Name: 'Provider B Agent', ParentID: null, ExposeAsAction: true, Status: 'Active' }];
        ensureProviderCatalogMock.mockResolvedValueOnce({ Agents: providerBAgents });
        runAgentMock.mockResolvedValue({ success: true, payload: {} });

        const res = await run(new ExecuteAgentAction(), {
            Provider: provider,
            ContextUser: { ID: 'u-1' },
            Params: [{ Name: 'AgentID', Type: 'Input', Value: 'AG-B-1' }],
        });

        expect(res.Success).toBe(true);
        expect(ensureProviderCatalogMock).toHaveBeenCalledWith(provider, { ID: 'u-1' });
        expect(agentRunnerCtorMock).toHaveBeenCalledWith(provider);
        expect(runAgentMock).toHaveBeenCalledWith(
            expect.objectContaining({
                provider,
                agent: expect.objectContaining({ ID: 'AG-B-1' }),
            }),
        );
    });

    it('emits an AgentResult that survives JSON serialization when agentRun is a live entity', async () => {
        runAgentMock.mockResolvedValue({ success: true, payload: { done: true }, agentRun: circularAgentRun() });
        const params = { Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[], ContextUser: { ID: 'u-1' } };

        const r = await run(new ExecuteAgentAction(), params);

        expect(r, JSON.stringify(r)).toMatchObject({ Success: true });
        const agentResult = params.Params.find((p) => p.Name === 'AgentResult')?.Value;
        expect(() => JSON.stringify(agentResult)).not.toThrow();
        expect(JSON.parse(JSON.stringify(agentResult))).toMatchObject({
            success: true,
            payload: { done: true },
            agentRun: { ID: 'RUN-1', Status: 'Running' },
        });
    });

    it('emits an AgentResult that survives JSON serialization when the agent injected memory', async () => {
        // InjectNotes / InjectExamples hand back the engine's note and example entities — bound to the
        // configured provider, so just as circular as agentRun.
        const liveEntity = (fields: Record<string, unknown>) => {
            const subscriber: Record<string, unknown> = { kind: 'OperatorSubscriber' };
            subscriber._parentage = { _finalizers: [subscriber] };
            return { ...fields, _provider: subscriber, GetAll: () => ({ ...fields }) };
        };
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { done: true },
            agentRun: circularAgentRun(),
            memoryContext: {
                notes: [liveEntity({ ID: 'NOTE-1', Note: 'Prefers email' })],
                examples: [liveEntity({ ID: 'EX-1', ExampleInput: 'hi' })],
            },
        });
        const params = { Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[], ContextUser: { ID: 'u-1' } };

        const r = await run(new ExecuteAgentAction(), params);

        expect(r, JSON.stringify(r)).toMatchObject({ Success: true });
        const agentResult = params.Params.find((p) => p.Name === 'AgentResult')?.Value;
        expect(() => JSON.stringify(agentResult)).not.toThrow();
        expect(JSON.parse(JSON.stringify(agentResult))).toMatchObject({
            memoryContext: {
                notes: [{ ID: 'NOTE-1', Note: 'Prefers email' }],
                examples: [{ ID: 'EX-1', ExampleInput: 'hi' }],
            },
        });
    });

    it('keeps AgentRunID and Payload as before', async () => {
        runAgentMock.mockResolvedValue({ success: true, payload: { done: true }, agentRun: circularAgentRun() });
        const params = { Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[], ContextUser: { ID: 'u-1' } };

        await run(new ExecuteAgentAction(), params);

        expect(params.Params.find((p) => p.Name === 'AgentRunID')?.Value).toBe('RUN-1');
        expect(params.Params.find((p) => p.Name === 'Payload')?.Value).toEqual({ done: true });
    });

    it("forwards the calling run's CredentialScope to the nested agent run", async () => {
        runAgentMock.mockResolvedValue({ success: true, payload: { done: true }, agentRun: circularAgentRun() });
        const params = {
            Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[],
            ContextUser: { ID: 'u-1' },
            CredentialScope: 'RuntimeOnly',
        };

        await run(new ExecuteAgentAction(), params);

        expect(runAgentMock).toHaveBeenCalledTimes(1);
        expect(runAgentMock.mock.calls[0][0]).toMatchObject({ CredentialScope: 'RuntimeOnly' });
    });
});

describe('ExecuteAgentAction — the Data param cannot set the run scope or agent-type params', () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a7';
    /** What a model (an action call inside a run) or a browser (RunAction) might send as Data. */
    const hostileData = (): Record<string, unknown> => ({
        topic: 'refunds',
        PrimaryScopeEntityName: 'Organizations',
        PrimaryScopeRecordID: TENANT,
        SecondaryScopes: { Region: 'EMEA' },
        __agentTypePromptParams: { enableTaskGraphs: true },
    });
    /** The run's params as the agent framework reads them: through the trust rule BaseAgent.Execute applies. */
    const runReads = (): ExecuteAgentParams => WithAgentRunDataTrustApplied(runAgentMock.mock.calls[0][0] as ExecuteAgentParams).Params;

    beforeEach(() => {
        runAgentMock.mockReset();
        runAgentMock.mockResolvedValue({ success: true, payload: {}, agentRun: circularAgentRun() });
        agents.length = 0;
        agents.push({ ID: 'AG-1', Name: 'Person Lifecycle Changed', ParentID: null, ExposeAsAction: true });
    });

    it('never opts the run into trusting Data, so the reserved keys are dropped and the rest reaches the agent', async () => {
        const data = hostileData();
        const params = {
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' },
                { Name: 'Data', Type: 'Input', Value: data },
            ] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        await run(new ExecuteAgentAction(), params);

        expect(runAgentMock).toHaveBeenCalledTimes(1);
        expect(runAgentMock.mock.calls[0][0]).not.toHaveProperty('TrustReservedRunData');
        expect(runReads().data).toEqual({ topic: 'refunds' });
        for (const key of RESERVED_AGENT_RUN_DATA_KEYS) {
            expect(runReads().data).not.toHaveProperty(key);
        }
        expect(data).toEqual(hostileData());
    });

    it('ignores a TrustReservedRunData param the caller adds: the marker is server-only', async () => {
        const params = {
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' },
                { Name: 'Data', Type: 'Input', Value: hostileData() },
                { Name: 'TrustReservedRunData', Type: 'Input', Value: true },
            ] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        await run(new ExecuteAgentAction(), params);

        expect(runAgentMock.mock.calls[0][0]).not.toHaveProperty('TrustReservedRunData');
        expect(runReads().data).toEqual({ topic: 'refunds' });
    });
});

describe("ExecuteAgentAction — inside an agent run, the nested run keeps the caller's tenant and audience", () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a7';
    const nestedParams = (): ExecuteAgentParams => runAgentMock.mock.calls[0][0] as ExecuteAgentParams;
    const callWith = (extra: Record<string, unknown>) => ({
        Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[],
        ContextUser: { ID: 'u-1' },
        ...extra,
    });

    beforeEach(() => {
        runAgentMock.mockReset();
        runAgentMock.mockResolvedValue({ success: true, payload: {}, agentRun: circularAgentRun() });
        agents.length = 0;
        agents.push({ ID: 'AG-1', Name: 'Person Lifecycle Changed', ParentID: null, ExposeAsAction: true });
    });

    it("passes the calling run's scope (RunScope) as the nested run's first-class scope fields", async () => {
        await run(new ExecuteAgentAction(), callWith({
            RunScope: { PrimaryScopeEntityName: 'Organizations', PrimaryScopeRecordID: TENANT, SecondaryScopes: { Region: 'EMEA' } },
        }));
        expect(nestedParams()).toMatchObject({ PrimaryScopeEntityName: 'Organizations', PrimaryScopeRecordID: TENANT, SecondaryScopes: { Region: 'EMEA' } });
        // First-class fields survive the trust rule BaseAgent.Execute applies to untrusted data.
        expect(WithAgentRunDataTrustApplied(nestedParams()).Params.PrimaryScopeRecordID).toBe(TENANT);
    });

    it("passes the calling run's host-assigned search scopes to the nested run", async () => {
        await run(new ExecuteAgentAction(), callWith({
            RunScope: { PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null, SearchScopeIDs: [TENANT] },
        }));
        expect(nestedParams().SearchScopeIDs).toEqual([TENANT]);
    });

    it('leaves the nested run unscoped for an unscoped run (nulls) and outside a run', async () => {
        await run(new ExecuteAgentAction(), callWith({ RunScope: { PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null } }));
        await run(new ExecuteAgentAction(), callWith({}));
        for (const call of runAgentMock.mock.calls) {
            const nested = call[0] as ExecuteAgentParams;
            expect(nested.PrimaryScopeRecordID).toBeUndefined();
            expect(nested.SecondaryScopes).toBeUndefined();
            expect(nested.Audience).toBeUndefined();
        }
    });

    it("passes the calling run's readers as an Intersection audience of their IDs, which the nested run hydrates again", async () => {
        await run(new ExecuteAgentAction(), callWith({ Audience: { Readers: [{ ID: 'reader-a', UserRoles: [] }, { ID: 'reader-b', UserRoles: [] }] } }));
        expect(nestedParams().Audience).toEqual({ Mode: 'Intersection', UserIDs: ['reader-a', 'reader-b'] });
    });

    it('turns a malformed audience into one the nested run refuses, never into no audience', async () => {
        await run(new ExecuteAgentAction(), callWith({ Audience: null }));
        await run(new ExecuteAgentAction(), callWith({ Audience: { Readers: [{ Name: 'no id' }] } }));
        expect((runAgentMock.mock.calls[0][0] as ExecuteAgentParams).Audience).toEqual({ Mode: 'Intersection', UserIDs: [] });
        expect((runAgentMock.mock.calls[1][0] as ExecuteAgentParams).Audience).toEqual({ Mode: 'Intersection', UserIDs: [''] });
    });

    it('does not declare audience support: the engine refuses it under an audience before it runs', () => {
        expect((new ExecuteAgentAction() as unknown as { SupportsAudience?: boolean }).SupportsAudience).not.toBe(true);
    });

    it('refuses Disabled agents with AGENT_NOT_ACTIVE without starting an AgentRun', async () => {
        agents.length = 0;
        agents.push({
            ID: '6C350E8D-5005-43C5-968C-D535202192CC',
            Name: 'Betty',
            ParentID: null,
            ExposeAsAction: true,
            Status: 'Disabled',
        });

        const r = await run(new ExecuteAgentAction(), {
            Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Betty' }] as Param[],
            ContextUser: { ID: 'u-1' },
        });

        expect(r).toMatchObject({ Success: false, ResultCode: 'AGENT_NOT_ACTIVE' });
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('Astra R14-H10: aborts before RunAgent when AbortSignal fires while resolveAgent is pending (even if caller params.AbortSignal is later cleared)', async () => {
        agents.length = 0;
        agents.push({
            ID: '6C350E8D-5005-43C5-968C-D535202192CD',
            Name: 'ICF Triage Escalator',
            ParentID: null,
            ExposeAsAction: true,
            Status: 'Active',
        });

        let resolveLookup!: () => void;
        const lookupGate = new Promise<void>((resolve) => {
            resolveLookup = resolve;
        });
        ensureProviderCatalogMock.mockImplementationOnce(async () => {
            await lookupGate;
            return { Agents: agents };
        });

        const ac = new AbortController();
        const paramsObj: Record<string, unknown> = {
            Params: [{ Name: 'AgentName', Type: 'Input', Value: 'ICF Triage Escalator' }] as Param[],
            ContextUser: { ID: 'u-1' },
            Provider: { InstanceConnectionString: 'postgres://secondary-r14-h10.invalid/mj' },
            AbortSignal: ac.signal,
        };

        const runPromise = run(new ExecuteAgentAction(), paramsObj);
        // Simulate ActionEngine timeout aborting the signal and restoring paramsObj.AbortSignal = undefined
        ac.abort('timed out while resolving agent');
        paramsObj.AbortSignal = undefined;
        resolveLookup();

        const res = await runPromise;
        expect(res).toMatchObject({ Success: false, ResultCode: 'ABORTED', PreDispatchAborted: true });
        expect(new ExecuteAgentAction().DeclaresExplicitLaunchBoundary).toBe(true);
        expect(runAgentMock).not.toHaveBeenCalled();
    });

    it('persists payload artifacts and exposes ArtifactID, ArtifactVersionNumber, and CreatedArtifacts outputs', async () => {
        processAgentArtifactsMock.mockReset();
        processFileArtifactsMock.mockReset();
        processAgentArtifactsMock.mockResolvedValue({
            artifactId: 'ART-100',
            versionId: 'VER-100',
            versionNumber: 1,
        });
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { title: 'Revenue Chart', svg: '<svg/>' },
            artifactDirective: { name: 'Revenue Chart' },
            agentRun: circularAgentRun(),
        });

        const params = {
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' },
                { Name: 'ConversationDetailID', Type: 'Input', Value: 'DETAIL-1' },
                { Name: 'PersistArtifacts', Type: 'Input', Value: true },
            ] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        const r = await run(new ExecuteAgentAction(), params);

        expect(r).toMatchObject({ Success: true });
        expect(processAgentArtifactsMock).toHaveBeenCalledTimes(1);
        expect(params.Params.find((p) => p.Name === 'ArtifactID')?.Value).toBe('ART-100');
        expect(params.Params.find((p) => p.Name === 'ArtifactVersionNumber')?.Value).toBe(1);
        expect(params.Params.find((p) => p.Name === 'CreatedArtifacts')?.Value).toEqual([
            expect.objectContaining({
                artifactId: 'ART-100',
                versionId: 'VER-100',
                versionNumber: 1,
                name: 'Revenue Chart',
            }),
        ]);
    });

    it('includes governed touchedArtifacts in CreatedArtifacts and sets ArtifactID even without payload artifact', async () => {
        processAgentArtifactsMock.mockReset();
        processAgentArtifactsMock.mockResolvedValue(undefined);
        runAgentMock.mockResolvedValue({
            success: true,
            payload: null,
            touchedArtifacts: [
                {
                    ArtifactID: 'GOV-1',
                    ArtifactVersionID: 'GVER-1',
                    VersionNumber: 2,
                    Name: 'Q4 Deck',
                    ArtifactTypeName: 'Presentation',
                    Operation: 'created',
                },
            ],
            agentRun: circularAgentRun(),
        });

        const params = {
            Params: [{ Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' }] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        const r = await run(new ExecuteAgentAction(), params);

        expect(r).toMatchObject({ Success: true });
        expect(params.Params.find((p) => p.Name === 'ArtifactID')?.Value).toBe('GOV-1');
        expect(params.Params.find((p) => p.Name === 'ArtifactVersionNumber')?.Value).toBe(2);
        expect(params.Params.find((p) => p.Name === 'CreatedArtifacts')?.Value).toEqual([
            expect.objectContaining({ artifactId: 'GOV-1', versionNumber: 2, name: 'Q4 Deck', typeName: 'Presentation' }),
        ]);
    });

    it.each([
        ['false', [{ Name: 'PersistArtifacts', Type: 'Input', Value: false }]],
        ['not given', []],
    ])('saves no artifact when PersistArtifacts is %s', async (_label, persistParam) => {
        processAgentArtifactsMock.mockReset();
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { done: true },
            agentRun: circularAgentRun(),
        });

        const params = {
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' },
                ...persistParam,
            ] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        await run(new ExecuteAgentAction(), params);

        expect(processAgentArtifactsMock).not.toHaveBeenCalled();
    });

    it('reports the reason in Message when PersistArtifacts is true and artifact persistence fails', async () => {
        processAgentArtifactsMock.mockReset();
        processAgentArtifactsMock.mockRejectedValue(new Error('Storage quota exceeded'));
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { title: 'Revenue Chart', chart: { engine: 'echarts', option: { series: [{ type: 'bar', data: [1] }] } } },
            agentRun: circularAgentRun(),
        });

        const params = {
            Params: [
                { Name: 'AgentName', Type: 'Input', Value: 'Person Lifecycle Changed' },
                { Name: 'ConversationDetailID', Type: 'Input', Value: 'DETAIL-1' },
                { Name: 'PersistArtifacts', Type: 'Input', Value: true },
            ] as Param[],
            ContextUser: { ID: 'u-1' },
        };

        const r = await run(new ExecuteAgentAction(), params);

        expect(r.Success).toBe(true);
        expect(params.Params.find((p) => p.Name === 'ArtifactID')).toBeUndefined();
        expect(r.Message).toContain('Storage quota exceeded');
    });
});
