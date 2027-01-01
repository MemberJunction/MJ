import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, type UserInfo, type RunViewParams } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentPermissionEntity, MJActionEntity } from '@memberjunction/core-entities';
import { AgentSpecSync, FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import { WorkflowPreviewServerOperation } from '../preview/WorkflowPreviewServerOperation';
import { AIDecisionRunner, AIPromptRunner, type AIDecisionRunResult, type ModelVendorCandidate } from '@memberjunction/ai-prompts';
import { AIEngineBase, PerMillionTokensPriceUnitType } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIModelCostEntity } from '@memberjunction/core-entities';
import { PreviewDecisionRunner, PreviewPromptRunner } from '../preview/WorkflowPreviewPricing';
import {
    type WorkflowPreviewInput,
    type AIPromptRunResult,
    type WorkflowPublishInput,
    type WorkflowOpenDraftInput,
} from '@memberjunction/ai-core-plus';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { WorkflowCatalog } from '../operations/workflow-live-state';
import { WorkflowContentHash, WorkflowDraftStore } from '../operations/workflow-draft-store';
import {
    WorkflowOpenDraftServerOperation,
    WorkflowPreparePublishServerOperation,
    WorkflowPublishServerOperation,
} from '../operations/WorkflowDraftOperations';

const artifact = '395eea1a-8a30-4c8a-800b-b7233d4e9388';
const version = 'ff793941-9aae-446c-9419-e8f770a9032d';
const agent = '2513162d-0513-409f-b021-9631a05de552';
const action = '68ea0153-8e66-4e09-9db9-432c191162ff';
const user = { ID: 'ed608966-4266-4133-b438-69798e569ee7', Type: 'User', UserRoles: [], Name: 'Claire Dubois' } as UserInfo;
class Open extends WorkflowOpenDraftServerOperation {
    public Invoke(input: WorkflowOpenDraftInput, db: DatabaseProviderBase) {
        return this.InternalExecute(input, db, user);
    }
}
class Preview extends WorkflowPreviewServerOperation {
    public Invoke(input: WorkflowPreviewInput, db: DatabaseProviderBase) {
        return this.InternalExecute(input, db, user);
    }
}
class Prepare extends WorkflowPreparePublishServerOperation {
    public Invoke(db: DatabaseProviderBase) {
        return this.InternalExecute({ ArtifactID: artifact }, db, user);
    }
}
class Publish extends WorkflowPublishServerOperation {
    public Invoke(input: WorkflowPublishInput, db: DatabaseProviderBase) {
        return this.InternalExecute(input, db, user);
    }
}

function harness() {
    const events: string[] = [];
    const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype, {
        Authorizations: { value: [] },
        SupportsEntityTransactions: { value: true },
        PlatformKey: { value: 'sqlserver' },
        BeginEntityTransaction: {
            value: async () => {
                events.push('begin');
                return { Commit: async () => events.push('commit'), Rollback: async () => events.push('rollback') };
            },
        },
        BuildParameterPlaceholder: { value: () => '@p0' },
        ExecuteSQL: {
            value: async () => {
                events.push('lock');
                return [{ LockResult: 0 }];
            },
        },
        RunViews: {
            value: async (requests: RunViewParams[], actor: UserInfo) => {
                expect(actor).toBe(user);
                expect(requests.map((r) => r.EntityName)).toEqual(['MJ: Actions', 'MJ: Action Authorizations']);
                return [
                    { Success: true, Results: [{ ID: action, Name: 'ICF' }] },
                    { Success: true, Results: [] },
                ];
            },
        },
        RunView: {
            value: async (p: RunViewParams, actor: UserInfo) => {
                // With no owned jobs, all trigger discovery stays under the caller.
                expect(actor).toBe(user);
                const Results = p.EntityName === 'MJ: Scheduled Job Types' ? [{ ID: action }] : [];
                return { Success: true, Results };
            },
        },
    });
    const template = {
        ID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
        TypeID: FLOW_AGENT_TYPE_ID,
        Status: 'Active',
        InstantiationMode: 'Required',
    } as MJAIAgentEntity;
    const live = { ID: agent, TypeID: FLOW_AGENT_TYPE_ID, Status: 'Active', OwnerUserID: user.ID } as MJAIAgentEntity;
    const reader = new WorkflowDraftStore(provider, user);
    // The shipped template's Everyone grant: a user may instantiate it only through a grant.
    const templateGrant = {
        AgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, Type: 'Everyone', UserID: null, RoleID: null,
        CanView: true, CanRun: true, CanInstantiate: true, CanEdit: false, CanDelete: false,
    } as MJAIAgentPermissionEntity;
    const catalog = new WorkflowCatalog(reader, [template, live], [templateGrant], [{ ID: action, Name: 'ICF' } as MJActionEntity], []);
    const draft = CreateWorkflowDraft({ Name: 'ICF', TypeID: FLOW_AGENT_TYPE_ID, Status: 'Disabled', BaseAgentID: template.ID });
    draft.StepsByID.cup = { Name: 'Cup', StepType: 'Human', StartingStep: true };
    const candidate = {
        ArtifactID: artifact,
        ArtifactVersionID: version,
        VersionNumber: 1,
        Draft: draft,
        ContentHash: WorkflowContentHash(JSON.stringify(draft)),
    };
    const store = WorkflowDraftStore.prototype;
    const systemWriter = { ID: agent } as UserInfo;
    vi.spyOn(store, 'SystemWriter').mockResolvedValue(systemWriter);
    vi.spyOn(store, 'Catalog').mockResolvedValue(catalog);
    vi.spyOn(store, 'Read').mockResolvedValue(candidate);
    const link = vi.spyOn(store, 'Link').mockResolvedValue(undefined);
    vi.spyOn(store, 'Version').mockResolvedValue(candidate);
    const readLive = vi.spyOn(store, 'Live').mockResolvedValue({
        Draft: { ...draft, Base: { AgentID: agent, LiveFingerprint: 'new' } },
        Spec: { ID: agent, Name: 'ICF', TypeID: FLOW_AGENT_TYPE_ID, StartingPayloadValidationMode: 'Fail' },
        Fingerprint: 'new',
    });
    const append = vi.spyOn(store, 'Append').mockImplementation(async (id, Draft, VersionNumber) => {
        events.push('append');
        return { ...candidate, ArtifactID: id, Draft, VersionNumber, ArtifactVersionID: action };
    });
    const pin = vi.spyOn(store, 'Pin').mockImplementation(async () => {
        events.push('pin');
    });
    const save = vi.spyOn(AgentSpecSync.prototype, 'SaveToDatabaseOrThrow').mockImplementation(async () => {
        events.push('save');
        return { success: true, agentId: agent, mutations: [] };
    });
    return { provider, store, events, template, candidate, readLive, link, append, pin, save };
}

function pricedPreview() {
    const { provider, store, candidate, save, pin } = harness();
    candidate.Draft.StepsByID.cup = { Name: 'ICF', StepType: 'Prompt', StartingStep: true, PromptText: 'Describe the coffee.' };
    const prompt = { ID: 'B2219A43-3DD7-4977-9A44-7351B54EFA94', MaxRetries: 3, FailoverStrategy: 'NextBestModel', ParallelizationMode: 'StaticCount' };
    const rows = vi.spyOn(store, 'Rows').mockResolvedValue([prompt]);
    const model = { ID: agent, ModelVendors: [{ VendorID: action.toUpperCase(), Status: 'Active', MaxOutputTokens: 2000 }] };
    const selection = { model, vendorId: action, driverClass: 'GeminiLLM' } as ModelVendorCandidate;
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue();
    vi.spyOn(PreviewPromptRunner.prototype, 'Select').mockReturnValue(selection);
    const catalog = AIEngineBase.Instance;
    vi.spyOn(catalog, 'IsInferenceProvider').mockReturnValue(true);
    const tariff = vi.spyOn(catalog, 'GetActiveModelCost').mockReturnValue({
        InputPricePerUnit: 10, OutputPricePerUnit: 20, Currency: 'USD',
    } as MJAIModelCostEntity);
    vi.spyOn(catalog, 'GetPriceCalculator').mockReturnValue(new PerMillionTokensPriceUnitType());
    const render = vi.spyOn(AIPromptRunner.prototype, 'RenderChildPromptTemplates')
        .mockResolvedValue({ renderedTemplates: { preview: 'Rendered coffee instructions ☕' } });
    const run = { success: true, result: { Roast: 'ICF' }, promptRun: { Cost: 0.01, TotalCost: 0 }, cost: 0 };
    const execute = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue(run as AIPromptRunResult);
    const preview = new Preview();
    return { preview, provider, candidate, save, pin, prompt, rows, render, execute, tariff, selection, run };
}

describe('workflow publication through the registered server paths', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });
    it('previews inline instructions as data under the consenting caller with tools off', async () => {
        const { provider, save, pin, prompt, rows, execute, preview } = pricedPreview();
        expect((await preview.Invoke({ ArtifactID: artifact }, provider)).Status).toBe('NeedsAIConsent');
        expect(execute).not.toHaveBeenCalled();
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 1 }, provider);
        expect(result.Status, result.Message).toBe('Completed');
        expect(rows).toHaveBeenCalledWith(expect.objectContaining({ Parameters: { id: prompt.ID } }));
        const params = execute.mock.calls[0][0];
        expect(params.contextUser).toBe(user);
        expect(params.provider).toBe(provider);
        expect(params.tools).toEqual([]);
        expect(params.data).toMatchObject({ PreviewInstructions: 'Describe the coffee.', PreviewPayload: '{}', WorkflowPreview: true });
        expect(params.data).not.toHaveProperty('_CURRENT_PAYLOAD');
        expect(result.ActualCostUSD).toBe(0.01);
        expect(result.Trace[0].CanPin).toBe(true);
        expect(save).not.toHaveBeenCalled();
        expect(pin).not.toHaveBeenCalled();
    });

    it('prices rendered input with the active vendor token tariff, then limits output to affordable tokens', async () => {
        const { preview, provider, tariff, execute, prompt } = pricedPreview();
        const quote = await preview.Invoke({ ArtifactID: artifact }, provider);
        expect(quote.Status, quote.Message).toBe('NeedsAIConsent');
        expect(tariff).toHaveBeenCalledWith(agent, action, 'Realtime', 'Tokens');
        const messages = [{ role: 'system', content: 'Rendered coffee instructions ☕' }, { role: 'user', content: 'Please proceed with the above instructions.' }];
        const inputUSD = Buffer.byteLength(JSON.stringify({ messages })) * 10 / 1_000_000;
        expect(quote.EstimatedCostUSD).toBeCloseTo(inputUSD + 2000 * 20 / 1_000_000, 9);
        expect(execute).not.toHaveBeenCalled();
        const budget = inputUSD + 510.5 * 20 / 1_000_000;
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: budget }, provider);
        expect(result.Status, result.Message).toBe('Completed');
        expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            override: { modelId: agent, vendorId: action },
            additionalParameters: { maxOutputTokens: 510 },
            systemPromptOverride: 'Rendered coffee instructions ☕',
        }));
        expect(prompt).toMatchObject({ MaxRetries: 0, ParallelizationMode: 'None', FailoverStrategy: 'None' });
    });

    it('refuses paid work before the first call if input alone consumes the budget', async () => {
        const { preview, provider, execute } = pricedPreview();
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 0.00001 }, provider);
        expect(result.Status).toBe('BudgetExceeded');
        expect(execute).not.toHaveBeenCalled();
    });

    it('re-renders after each step and subtracts its Cost from the next output allowance', async () => {
        const { preview, provider, candidate, execute, render } = pricedPreview();
        candidate.Draft.StepsByID.next = { Name: 'Next', StepType: 'Prompt', StartingStep: false, PromptText: 'Next instructions.' };
        candidate.Draft.PathsByID.path = { OriginStepID: 'cup', DestinationStepID: 'next', Priority: 0, Sequence: 0 };
        render.mockImplementation(async (_children, params) => ({
            renderedTemplates: { preview: String(params.data.PreviewPayload) },
        }));
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 0.025 }, provider);
        expect(result.Status, result.Message).toBe('Completed');
        expect(execute).toHaveBeenCalledTimes(2);
        const second = execute.mock.calls[1][0];
        expect(second.systemPromptOverride).toContain('Roast');
        expect(second.additionalParameters?.maxOutputTokens).toBeLessThan((0.025 - 0.01) * 1_000_000 / 20);
        expect(result.ActualCostUSD).toBe(0.02);
    });

    it.each([null, undefined])('stops on missing Cost (%s) even when TotalCost and provider fallback are zero', async (Cost) => {
        const { preview, provider, execute, run } = pricedPreview();
        execute.mockResolvedValue({ ...run, promptRun: { Cost, TotalCost: 0 } } as AIPromptRunResult);
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 1 }, provider);
        expect(result.Status).toBe('Failed');
        expect(result.Message).toBe('Missing AI cost.');
        expect(result.Trace).toEqual([]);
    });

    it('returns an unknown estimate and refuses all consented executions with no active price', async () => {
        const { preview, provider, tariff, execute } = pricedPreview();
        tariff.mockReturnValue(null);
        const quote = await preview.Invoke({ ArtifactID: artifact }, provider);
        expect(quote.EstimatedCostUSD).toBeNull();
        expect(quote.Message).toContain('Unknown price — cannot auto-estimate');
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 1 }, provider);
        expect(result.Status).toBe('BudgetExceeded');
        expect(execute).not.toHaveBeenCalled();
    });

    it('prices a native input-only decision and refuses it when the budget cannot cover its questions', async () => {
        const { preview, provider, candidate, selection, tariff } = pricedPreview();
        candidate.Draft.StepsByID.cup = {
            Name: 'Categorize', StepType: 'Decision', StartingStep: true,
            Configuration: { key: 'ready', questions: { approved: { kind: 'Likelihood', instructions: 'Is this approved?' } } },
        };
        selection.driverClass = 'GeminiDecision';
        selection.model.ModelVendors[0].MaxOutputTokens = null;
        vi.spyOn(PreviewDecisionRunner.prototype, 'Select').mockReturnValue(selection);
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue(null);
        tariff.mockReturnValue({ InputPricePerUnit: 10, OutputPricePerUnit: 0, Currency: 'USD' } as MJAIModelCostEntity);
        const decide = vi.spyOn(AIDecisionRunner.prototype, 'ExecuteDecision').mockResolvedValue({
            success: true, promptRun: { Cost: 0.0004 } as AIDecisionRunResult['promptRun'],
            Answers: { approved: { Kind: 'Likelihood', Probability: 0.99 } },
        });
        const input = { ArtifactID: artifact, Payload: { approved: true }, AllowAIExecution: true };
        const denied = await preview.Invoke({ ...input, MaxBudgetUSD: 0.00001 }, provider);
        expect(denied.Status, denied.Message).toBe('BudgetExceeded');
        expect(decide).not.toHaveBeenCalled();
        const result = await preview.Invoke({ ...input, MaxBudgetUSD: 0.02 }, provider);
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.EstimatedCostUSD).toBeGreaterThan(0);
        expect(result.ActualCostUSD).toBe(0.0004);
        expect(decide).toHaveBeenCalledOnce();
    });

    it('fails closed when the provider cannot enforce a reduced output token cap', async () => {
        const { preview, provider, selection, execute } = pricedPreview();
        selection.driverClass = 'WholeResponseOnly';
        const result = await preview.Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 0.02 }, provider);
        expect(result.Status).toBe('BudgetExceeded');
        expect(execute).not.toHaveBeenCalled();
    });

    it('enforces the environment ceiling before loading the requested artifact', async () => {
        vi.stubEnv('MAX_PREVIEW_AI_BUDGET_USD', '0.25');
        const { provider, store } = harness();
        await expect(new Preview().Invoke({ ArtifactID: artifact, AllowAIExecution: true, MaxBudgetUSD: 0.26 }, provider))
            .rejects.toThrow(/Server limit/);
        expect(store.Read).not.toHaveBeenCalled();
    });

    it('checks a non-admin template with the server entity and never links a new draft', async () => {
        const { provider, store, template, candidate, pin } = harness();
        const validate = vi.spyOn(store, 'ValidateInstantiation').mockResolvedValue();
        const create = vi.spyOn(store, 'Create').mockResolvedValue(candidate);
        await new Open().Invoke({ Name: 'ICF' }, provider);
        expect(validate).toHaveBeenCalledWith(
            expect.objectContaining({ Agent: expect.objectContaining({ BaseAgentID: template.ID }) })
        );
        expect(create).toHaveBeenCalledOnce();
        expect(pin).not.toHaveBeenCalled();
        template.InstantiationMode = 'None';
        await expect(new Open().Invoke({ Name: 'ICF' }, provider)).rejects.toThrow(/instantiation/);
        expect(create).toHaveBeenCalledOnce();
    });
    it('rechecks saved content and refuses stale approvals before persistence', async () => {
        const { provider, save, pin } = harness();
        const candidate = await new Prepare().Invoke(provider);
        expect(candidate.CanPublish, JSON.stringify(candidate.Diagnostics)).toBe(true);
        await expect(new Publish().Invoke({ ...candidate, ContentHash: 'changed' }, provider)).rejects.toThrow(/version changed/);
        expect(save).not.toHaveBeenCalled();
        expect(pin).not.toHaveBeenCalled();
    });
    it('refuses an unauthorized body action under the caller before writing', async () => {
        const { provider, candidate, save } = harness();
        candidate.Draft.StepsByID.cup = {
            Name: 'Cup',
            StepType: 'ForEach',
            StartingStep: true,
            LoopBodyType: 'Action',
            ActionID: action,
            Configuration: { collectionPath: 'payload.cups', itemVariable: 'cup' },
        };
        const result = await new Prepare().Invoke(provider);
        expect(result.CanPublish).toBe(false);
        expect(result.Diagnostics.map((d) => d.Message).join(' ')).toContain('Not authorized');
        await expect(new Publish().Invoke(result, provider)).rejects.toThrow(/Not authorized/);
        expect(save).not.toHaveBeenCalled();
    });
    it('reports live drift against the server pin and rejects publication', async () => {
        const { provider, candidate, link, readLive, save } = harness();
        link.mockResolvedValue({ RecordID: agent, PinnedArtifactVersionID: version } as Awaited<
            ReturnType<WorkflowDraftStore['Link']>
        >);
        candidate.Draft.Base.LiveFingerprint = 'old';
        const current = structuredClone(candidate.Draft);
        current.Agent.Name = 'International Coffee Federation';
        readLive.mockResolvedValue({
            Draft: current,
            Spec: { ID: agent, Name: current.Agent.Name, StartingPayloadValidationMode: 'Fail' },
            Fingerprint: 'new',
        });
        const result = await new Prepare().Invoke(provider);
        expect(result.Drift).toContainEqual(expect.objectContaining({ Key: 'Name', Before: 'ICF', After: current.Agent.Name }));
        await expect(new Publish().Invoke(result, provider)).rejects.toThrow(/International Coffee Federation/);
        expect(save).not.toHaveBeenCalled();
    });
    it.each([true, false])('keeps agent, strict trigger reconciliation and pin inside the lock, pin failure %s', async (fails) => {
        const { provider, save, pin, events, append } = harness();
        if (fails) pin.mockRejectedValue(new Error('Pin unavailable'));
        const approval = await new Prepare().Invoke(provider);
        const result = new Publish().Invoke(approval, provider);
        if (fails) await expect(result).rejects.toThrow('Pin unavailable');
        else await expect(result).resolves.toMatchObject({ AgentID: agent, ArtifactVersionID: action });
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ RequireTransaction: true }));
        expect(append).toHaveBeenCalledOnce();
        expect(events).toEqual(['begin', 'lock', 'begin', 'save', 'commit', 'append', ...(fails ? ['rollback'] : ['pin', 'commit'])]);
    });
});
