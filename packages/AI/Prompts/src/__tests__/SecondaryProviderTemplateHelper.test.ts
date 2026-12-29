import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { TemplateEngineServer } from '@memberjunction/templates';
import { TemplateEngineBase } from '@memberjunction/templates-base-types';
import type { MJAIPromptEntityExtended, MJAIPromptModelEntity, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import {
    IsSecondaryProviderRelativeToEngine,
    LoadAndExpandSecondaryProviderTemplate,
} from '../SecondaryProviderTemplateHelper';
import { AIPromptRunner } from '../AIPromptRunner';
import { AIDecisionRunner } from '../decision/AIDecisionRunner';
import { LLMDecision } from '../decision/LLMDecision';
import { ParallelExecutionCoordinator } from '../ParallelExecutionCoordinator';

const CLAIRE_USER = {
    ID: 'aa120000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
} as unknown as UserInfo;

const PRIMARY_PROVIDER = {
    InstanceConnectionString: 'postgres://primary-icf-a.invalid/mj',
    EntityByName: (n: string) => ({ ID: n, Name: n }),
} as unknown as IMetadataProvider;

function makeSecondaryProvider(tag: string): IMetadataProvider {
    return {
        InstanceConnectionString: `postgres://secondary-icf-${tag}.invalid/mj`,
        EntityByName: (n: string) => ({ ID: n, Name: n }),
    } as unknown as IMetadataProvider;
}

describe('Round 12 AI/Prompts secondary-provider isolation (Astra H5/H6/H7/M2, Opus H2/H3/M3)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Astra H7: skips inactive priority-1 template content, selects active priority-2 content, expands literal partials, and rejects inactive templates or dynamic includes', async () => {
        const provB = makeSecondaryProvider('h7-tpl');
        const mainTplId = 'aa120000-0000-4000-8000-000000001001';
        const inactiveTplId = 'aa120000-0000-4000-8000-000000001002';
        const partialTplId = 'aa120000-0000-4000-8000-000000001003';
        const dynTplId = 'aa120000-0000-4000-8000-000000001004';

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { EntityName: string; ExtraFilter?: string }) => {
                if (q.EntityName === 'MJ: Templates') {
                    const all = [
                        { ID: mainTplId, Name: 'ICF Main', IsActive: true },
                        { ID: inactiveTplId, Name: 'ICF Disabled', IsActive: false },
                        { ID: partialTplId, Name: 'ICF Cave Header', IsActive: true },
                        { ID: dynTplId, Name: 'ICF Dynamic', IsActive: true },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return {
                        Success: true,
                        Results: all.filter((t) => !f || f.includes(t.ID.toLowerCase()) || f.includes(t.Name.toLowerCase())),
                    };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    const all = [
                        // Priority 1 is INACTIVE — must NOT be chosen!
                        { ID: 'tc-inactive', TemplateID: mainTplId, TemplateText: 'STALE INACTIVE PRIORITY 1', IsActive: false, Priority: 1 },
                        // Priority 2 is ACTIVE — must be selected!
                        { ID: 'tc-active', TemplateID: mainTplId, TemplateText: '{% include "ICF Cave Header" %} | Region: {{ region }}', IsActive: true, Priority: 2 },
                        { ID: 'tc-partial', TemplateID: partialTplId, TemplateText: 'ICF Jura Cellar', IsActive: true, Priority: 1 },
                        { ID: 'tc-dyn', TemplateID: dynTplId, TemplateText: '{% include dynamicVar %}', IsActive: true, Priority: 1 },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return {
                        Success: true,
                        Results: all.filter((c) => !f || f.includes(c.TemplateID.toLowerCase())),
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const expanded = await LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, mainTplId, 'ICF Main Prompt');
        expect(expanded.ExpandedText).not.toContain('STALE INACTIVE');
        expect(expanded.ExpandedText).toContain('ICF Jura Cellar');
        expect(expanded.ExpandedText).toContain('Region: {{ region }}');

        // Inactive MJ: Templates row must fail closed
        await expect(
            LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, inactiveTplId, 'ICF Disabled Prompt'),
        ).rejects.toThrow(/active template|not found|refused/i);

        // Dynamic include must fail closed
        await expect(
            LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, dynTplId, 'ICF Dynamic Prompt'),
        ).rejects.toThrow(/unsupported|dynamic/i);
    });

    it('Astra H6 / Opus H3: AIPromptRunner renders hierarchical parent + childPrompts from secondary provider and preserves {{ agentSpecificPrompt }}', async () => {
        const provB = makeSecondaryProvider('h6-hier');
        const parentTplId = 'aa120000-0000-4000-8000-000000002001';
        const childTplId = 'aa120000-0000-4000-8000-000000002002';

        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
            Prompts: [],
            Models: [],
            ModelTypes: [],
            Vendors: [],
            VendorTypeDefinitions: [],
            ModelVendors: [],
            Configurations: [],
            PromptModels: [],
            ConfigurationParams: [],
        } as unknown as AIEngine);

        expect(IsSecondaryProviderRelativeToEngine(AIEngine.Instance, provB)).toBe(true);
        expect(IsSecondaryProviderRelativeToEngine(AIEngine.Instance, PRIMARY_PROVIDER)).toBe(false);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { EntityName: string; ExtraFilter?: string }) => {
                if (q.EntityName === 'MJ: Templates') {
                    const all = [
                        { ID: parentTplId, Name: 'ICF Loop Parent', IsActive: true },
                        { ID: childTplId, Name: 'ICF Cheese Specialist Child', IsActive: true },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return { Success: true, Results: all.filter((t) => !f || f.includes(t.ID.toLowerCase())) };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    const all = [
                        {
                            ID: 'tc-p',
                            TemplateID: parentTplId,
                            TemplateText: 'PARENT-B HEADER\n## Specialization\n{{ agentSpecificPrompt }}\nEND-B',
                            IsActive: true,
                            Priority: 1,
                        },
                        {
                            ID: 'tc-c',
                            TemplateID: childTplId,
                            TemplateText: 'CHILD-B SPECIALIST: Comté affinage for {{ stewardName }}',
                            IsActive: true,
                            Priority: 1,
                        },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return { Success: true, Results: all.filter((c) => !f || f.includes(c.TemplateID.toLowerCase())) };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const runner = new AIPromptRunner();
        const renderChildTemplates = (
            runner as unknown as {
                renderChildPromptTemplates: (
                    children: ReadonlyArray<{
                        parentPlaceholder: string;
                        childPrompt: {
                            prompt: MJAIPromptEntityExtended;
                            data?: Record<string, unknown>;
                            contextUser?: UserInfo;
                            provider?: IMetadataProvider;
                        };
                    }>,
                    params: {
                        prompt: MJAIPromptEntityExtended;
                        data?: Record<string, unknown>;
                        contextUser?: UserInfo;
                        provider?: IMetadataProvider;
                    },
                ) => Promise<{ renderedTemplates: Record<string, string> }>;
            }
        ).renderChildPromptTemplates.bind(runner);

        const parentPrompt = {
            ID: 'p-parent',
            Name: 'ICF Loop Parent',
            TemplateID: parentTplId,
        } as unknown as MJAIPromptEntityExtended;
        const childPrompt = {
            ID: 'p-child',
            Name: 'ICF Specialist Child',
            TemplateID: childTplId,
        } as unknown as MJAIPromptEntityExtended;
        const parentParams = {
            prompt: parentPrompt,
            data: { stewardName: 'Claire Dubois' },
            contextUser: CLAIRE_USER,
            provider: provB,
        };

        const childRendered = await renderChildTemplates(
            [
                {
                    parentPlaceholder: 'agentSpecificPrompt',
                    childPrompt: {
                        prompt: childPrompt,
                        data: { stewardName: 'Claire Dubois' },
                        contextUser: CLAIRE_USER,
                        provider: provB,
                    },
                },
            ],
            parentParams,
        );
        expect(childRendered.renderedTemplates['agentSpecificPrompt']).toContain(
            'CHILD-B SPECIALIST: Comté affinage for Claire Dubois',
        );

        const renderWithChildren = (
            runner as unknown as {
                renderPromptWithChildTemplates: (
                    prompt: MJAIPromptEntityExtended,
                    params: typeof parentParams,
                    childTemplates: Record<string, string>,
                ) => Promise<string>;
            }
        ).renderPromptWithChildTemplates.bind(runner);

        const fullRendered = await renderWithChildren(
            parentPrompt,
            parentParams,
            childRendered.renderedTemplates,
        );
        expect(fullRendered).toContain('PARENT-B HEADER');
        expect(fullRendered).toContain('CHILD-B SPECIALIST: Comté affinage for Claire Dubois');
        expect(fullRendered).toContain('END-B');
    });

    it('Astra H5 / Opus H2: refuses nested LLMDecision and AI JSON repair on secondary providers', async () => {
        const provB = makeSecondaryProvider('h5-nested');
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
            Prompts: [{ ID: 'p-repair', Name: 'Repair JSON', Status: 'Active' }],
            Models: [],
            ModelTypes: [],
            Vendors: [],
            VendorTypeDefinitions: [],
            ModelVendors: [],
            Configurations: [],
            PromptModels: [],
            ConfigurationParams: [],
            GetEffectiveModelConfiguration: () => undefined,
            Config: vi.fn(async () => undefined),
        } as unknown as AIEngine);

        // 1. LLMDecision direct guard on secondary provider
        const llmDecision = new LLMDecision();
        llmDecision.ExecutionScope = { provider: provB };
        const promptRunnerSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt');
        const decRes = await llmDecision.Decide({
            model: 'gpt-5',
            State: 'Confidential Tenant B inquiry',
            Questions: { urgent: { Kind: 'Likelihood', Instructions: 'Is this message urgent?' } },
            ContextUser: CLAIRE_USER,
        } as unknown as Parameters<LLMDecision['Decide']>[0]);
        expect(decRes.success).toBe(false);
        expect(decRes.errorMessage).toMatch(/secondary.*provider/i);
        expect(promptRunnerSpy).not.toHaveBeenCalled();

        // 2. AIDecisionRunner rejects LLMDecision candidate on secondary provider
        const decRunner = new AIDecisionRunner();
        const executeOnCandidate = (
            decRunner as unknown as {
                executeOnCandidate: (
                    candidate: {
                        model: { ID: string; Name: string };
                        driverClass: string;
                        apiName: string;
                        vendorName: string;
                        vendorId?: string;
                    },
                    state: string,
                    params: {
                        prompt: MJAIPromptEntityExtended;
                        provider: IMetadataProvider;
                        contextUser: UserInfo;
                        State: string;
                        Questions: Record<string, unknown>;
                    },
                    prompt: MJAIPromptEntityExtended,
                    promptRun: { ID: string },
                ) => Promise<{ Result: { success: boolean; errorMessage?: string } }>;
            }
        ).executeOnCandidate;
        expect(typeof executeOnCandidate).toBe('function');
        const decPromptStub = { ID: 'p-dec', Name: 'Default Decision', Status: 'Active' } as unknown as MJAIPromptEntityExtended;
        const candAttempt = await executeOnCandidate.call(
            decRunner,
            {
                model: { ID: 'm-llm-dec', Name: 'LLM Decision' },
                driverClass: 'LLMDecision',
                apiName: 'llm-decision',
                vendorName: 'Internal',
            },
            'Confidential Tenant B text',
            {
                prompt: decPromptStub,
                provider: provB,
                contextUser: CLAIRE_USER,
                State: 'Confidential Tenant B text',
                Questions: { urgent: { Kind: 'Likelihood', Instructions: 'Is this urgent?' } },
            },
            decPromptStub,
            { ID: 'pr-dec-1' },
        );
        expect(candAttempt.Result.success).toBe(false);
        expect(candAttempt.Result.errorMessage).toMatch(/secondary.*provider/i);

        // 3. AIPromptRunner refuses AI JSON repair on secondary provider (Opus/Astra R13 test fix: real attemptJSONRepair, no optional skip)
        const runner = new AIPromptRunner();
        const attemptRepair = (
            runner as unknown as {
                attemptJSONRepair: (
                    rawOutput: string,
                    originalError: Error,
                    params: { prompt: MJAIPromptEntityExtended; provider?: IMetadataProvider; contextUser?: UserInfo },
                    currentPromptRun: { ID: string },
                ) => Promise<unknown>;
            }
        ).attemptJSONRepair;
        expect(typeof attemptRepair).toBe('function');
        await expect(
            attemptRepair.call(
                runner,
                '{"broken": [1, 2',
                new Error('Unexpected end of JSON input'),
                {
                    prompt: { ID: 'p-main', Name: 'Tenant B Prompt' } as unknown as MJAIPromptEntityExtended,
                    provider: provB,
                    contextUser: CLAIRE_USER,
                },
                { ID: 'pr-repair-1' },
            ),
        ).rejects.toThrow(/secondary.*provider/i);
        expect(promptRunnerSpy).not.toHaveBeenCalled();

        // Also enforce runner.Provider = provB when params.provider is omitted (Astra R13-H3)
        runner.Provider = provB;
        await expect(
            attemptRepair.call(
                runner,
                '{"broken": [1, 2',
                new Error('Unexpected end of JSON input'),
                {
                    prompt: { ID: 'p-main', Name: 'Tenant B Prompt' } as unknown as MJAIPromptEntityExtended,
                    contextUser: CLAIRE_USER,
                },
                { ID: 'pr-repair-2' },
            ),
        ).rejects.toThrow(/secondary.*provider/i);
        expect(promptRunnerSpy).not.toHaveBeenCalled();
    });

    it('Opus R13-H1: single-database primary provider with InstanceConnectionString is NOT treated as secondary against real TemplateEngineServer / TemplateEngineBase', () => {
        vi.spyOn(TemplateEngineBase, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
        } as unknown as TemplateEngineBase);
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
        } as unknown as AIEngine);

        const provB = makeSecondaryProvider('r13-h1');
        // Real TemplateEngineServer.Instance (which has no ProviderToUse property) must unwrap to TemplateEngineBase.Instance
        expect(IsSecondaryProviderRelativeToEngine(TemplateEngineServer.Instance, PRIMARY_PROVIDER)).toBe(false);
        expect(IsSecondaryProviderRelativeToEngine(TemplateEngineBase.Instance, PRIMARY_PROVIDER)).toBe(false);
        expect(IsSecondaryProviderRelativeToEngine(TemplateEngineServer.Instance, provB)).toBe(true);
        expect(IsSecondaryProviderRelativeToEngine(TemplateEngineBase.Instance, provB)).toBe(true);

        const runner = new AIPromptRunner();
        const isSecondary = (
            runner as unknown as { isSecondaryTemplateProvider: (p?: IMetadataProvider | null) => boolean }
        ).isSecondaryTemplateProvider.bind(runner);
        expect(isSecondary(PRIMARY_PROVIDER)).toBe(false);
        expect(isSecondary(provB)).toBe(true);
    });

    it('Opus R13-M1 & Astra R13-M1: refuses {% AIPrompt %}, custom tags, missing metadata, and absent IsActive on secondary providers', async () => {
        const provB = makeSecondaryProvider('r13-m1');
        const aiPromptTagTplId = 'aa120000-0000-4000-8000-000000003001';
        const missingActiveTplId = 'aa120000-0000-4000-8000-000000003002';
        const safeRawTplId = 'aa120000-0000-4000-8000-000000003003';

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { EntityName: string; ExtraFilter?: string }) => {
                if (q.EntityName === 'MJ: Templates') {
                    const all = [
                        { ID: aiPromptTagTplId, Name: 'ICF AIPrompt Tag', IsActive: true },
                        { ID: missingActiveTplId, Name: 'ICF Missing Active', IsActive: undefined },
                        { ID: safeRawTplId, Name: 'ICF Safe Raw', IsActive: true },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return { Success: true, Results: all.filter((t) => !f || f.includes(t.ID.toLowerCase())) };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    const all = [
                        {
                            ID: 'tc-aiprompt',
                            TemplateID: aiPromptTagTplId,
                            TemplateText: '{% AIPrompt %}Summarize confidential cheese cellar{% endAIPrompt %}',
                            IsActive: true,
                            Priority: 1,
                        },
                        {
                            ID: 'tc-missing-active',
                            TemplateID: missingActiveTplId,
                            TemplateText: 'Should never load without IsActive === true',
                            IsActive: undefined,
                            Priority: 1,
                        },
                        {
                            ID: 'tc-safe-raw',
                            TemplateID: safeRawTplId,
                            TemplateText: '{% if ok %}{% raw %}{% AIPrompt %}literal example{% endAIPrompt %}{% endraw %}{% endif %}',
                            IsActive: true,
                            Priority: 1,
                        },
                    ];
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    return { Success: true, Results: all.filter((c) => !f || f.includes(c.TemplateID.toLowerCase())) };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        // Opus R13-M1: {% AIPrompt %} must be refused
        await expect(
            LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, aiPromptTagTplId, 'ICF Escape'),
        ).rejects.toThrow(/unsupported|aiprompt/i);

        // Astra R13-M1: absent IsActive must be refused
        await expect(
            LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, missingActiveTplId, 'ICF Absent Active'),
        ).rejects.toThrow(/active template|not found|refused/i);

        // Safe built-in Nunjucks tags + closed raw block pass
        const safe = await LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, safeRawTplId, 'ICF Safe Raw');
        expect(safe.ExpandedText).toContain('literal example');

        // Astra R13-M1: provider missing MJ: Templates metadata must fail closed
        const partialProvider = {
            InstanceConnectionString: 'postgres://secondary-partial.invalid/mj',
            EntityByName: (n: string) => (n === 'MJ: Template Contents' ? { ID: n, Name: n } : undefined),
        } as unknown as IMetadataProvider;
        await expect(
            LoadAndExpandSecondaryProviderTemplate(partialProvider, CLAIRE_USER, safeRawTplId, 'ICF Partial'),
        ).rejects.toThrow(/MJ: Templates/i);
    });

    it('Astra R13-H3 & R13-M3: AIDecisionRunner renders omitted State from secondary provider (via runner.Provider or params.provider) and ParallelExecutionCoordinator honors request provider', async () => {
        const provB = makeSecondaryProvider('r13-h3-dec');
        const decTplId = 'aa120000-0000-4000-8000-000000004001';

        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
            Prompts: [{ ID: 'p-judge', Name: 'Judge', Status: 'Active' }],
        } as unknown as AIEngine);
        vi.spyOn(TemplateEngineBase, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
        } as unknown as TemplateEngineBase);

        const globalConfigSpy = vi.spyOn(TemplateEngineServer.Instance, 'Config');
        vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplateSimple').mockResolvedValue({
            Success: true,
            Output: 'TENANT-B DECISION STATE for Claire Dubois',
            Message: '',
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { EntityName: string }) => {
                if (q.EntityName === 'MJ: Templates') {
                    return { Success: true, Results: [{ ID: decTplId, Name: 'ICF Decision Tpl', IsActive: true }] };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    return {
                        Success: true,
                        Results: [{ ID: 'tc-dec-b', TemplateID: decTplId, TemplateText: 'TENANT-B DECISION STATE for {{ steward }}', IsActive: true, Priority: 1 }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const decRunner = new AIDecisionRunner();
        decRunner.Provider = provB; // runner-level provider without params.provider
        const renderState = (
            decRunner as unknown as {
                renderStateFromTemplate: (
                    prompt: MJAIPromptEntityExtended,
                    params: { prompt: MJAIPromptEntityExtended; contextUser: UserInfo; data: Record<string, unknown> },
                ) => Promise<{ success: boolean; state?: string; errorMessage?: string }>;
            }
        ).renderStateFromTemplate.bind(decRunner);

        const promptStub = { ID: 'p-dec-b', Name: 'ICF Decision', TemplateID: decTplId } as unknown as MJAIPromptEntityExtended;
        const rendered = await renderState(promptStub, {
            prompt: promptStub,
            contextUser: CLAIRE_USER,
            data: { steward: 'Claire Dubois' },
        });
        expect(rendered.success).toBe(true);
        expect(rendered.state).toContain('TENANT-B DECISION STATE');
        expect(globalConfigSpy).not.toHaveBeenCalled();

        // LLMDecision also blocked when set via decRunner.Provider (params.provider omitted)
        const createDriver = (
            decRunner as unknown as {
                createDriver: (
                    candidate: { model: { ID: string; Name: string }; driverClass: string; apiName: string; vendorName: string },
                    apiKey: string,
                    params: { prompt: MJAIPromptEntityExtended; contextUser: UserInfo },
                ) => unknown;
            }
        ).createDriver.bind(decRunner);
        const driverRes = createDriver(
            { model: { ID: 'm-1', Name: 'LLMDecision' }, driverClass: 'LLMDecision', apiName: 'llm-dec', vendorName: 'Internal' },
            '',
            { prompt: promptStub, contextUser: CLAIRE_USER },
        );
        expect(typeof driverRes).toBe('string');
        expect(driverRes as string).toMatch(/secondary.*provider/i);

        // Astra R13-M3: ParallelExecutionCoordinator refuses ResultSelector when executionScope.provider is secondary even if coordinator.Provider is unset
        const coord = new ParallelExecutionCoordinator();
        const promptExecSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt');
        const arm = (id: string) => ({
            task: { taskId: id, prompt: promptStub, model: { ID: 'm1', Name: 'M1' }, executionGroup: 0, priority: 1, renderedPrompt: 'x', contextUser: CLAIRE_USER },
            success: true,
            rawResult: id,
            executionTimeMS: 1,
            startTime: new Date(),
            endTime: new Date(),
        });
        const best = await coord.selectBestResult(
            [arm('a1') as never, arm('a2') as never],
            { method: 'PromptSelector', selectorPromptId: 'p-judge' },
            'parent-1',
            undefined,
            CLAIRE_USER,
            { provider: provB, contextUser: CLAIRE_USER },
        );
        expect(best?.task.taskId).toBe('a1');
        expect(promptExecSpy).not.toHaveBeenCalled();
    });

    it('Astra M2 / Opus M3: PreviewModelSelection evaluates runtime apiKeys when params are provided', () => {
        const runner = new AIPromptRunner();
        const model = {
            ID: 'aa120000-0000-4000-8000-000000009001',
            Name: 'ICF Runtime Model',
            APIName: 'icf-runtime-1',
            DriverClass: 'OpenAILLM',
            IsActive: true,
        } as unknown as MJAIModelEntityExtended;
        const prompt = {
            ID: 'aa120000-0000-4000-8000-000000009002',
            Name: 'ICF Runtime Key Prompt',
            SelectionStrategy: 'Specific',
            RequireSpecificModels: true,
        } as unknown as MJAIPromptEntityExtended;
        vi.spyOn(
            runner as unknown as { BuildModelVendorCandidates: () => unknown[] },
            'BuildModelVendorCandidates',
        ).mockReturnValue([
            {
                model,
                vendorName: 'OpenAI',
                vendorId: 'aa120000-0000-4000-8000-000000009003',
                driverClass: 'OpenAILLM',
                apiName: 'icf-runtime-1',
                modelVendor: { DriverClass: 'OpenAILLM', APIName: 'icf-runtime-1' },
                promptModel: {} as MJAIPromptModelEntity,
            },
        ]);
        const hasCredSpy = vi
            .spyOn(
                runner as unknown as {
                    HasCredentialsAvailable: (
                        driverClass: string,
                        promptId?: string,
                        modelId?: string,
                        vendorId?: string,
                        params?: { apiKeys?: Array<{ driverClass: string; apiKey: string }> },
                    ) => boolean;
                },
                'HasCredentialsAvailable',
            )
            .mockImplementation((driverClass, _promptId, _modelId, _vendorId, params) =>
                Boolean(params?.apiKeys?.some((k) => k.driverClass === driverClass && k.apiKey.length > 0)),
            );

        const withoutKeys = runner.PreviewModelSelection(prompt, undefined);
        expect(withoutKeys).toHaveLength(1);
        expect(withoutKeys[0].HasCredentials).toBe(false);
        expect(withoutKeys[0].APIName).toBe('icf-runtime-1');

        const withRuntimeKeys = runner.PreviewModelSelection(prompt, undefined, {
            prompt,
            apiKeys: [{ driverClass: 'OpenAILLM', apiKey: 'sk-icf-runtime-only-test-key' }],
        } as never);
        expect(withRuntimeKeys).toHaveLength(1);
        expect(withRuntimeKeys[0].HasCredentials).toBe(true);
        expect(hasCredSpy).toHaveBeenCalledTimes(2);
    });

    it('Round 14 (Astra H4/M2, Opus L2/L3/L4): mixed-provider child inheritance, template defaults + CanRenderTemplate hook, comment-wrapped {% raw %} bypass rejection, and cold-engine json filter', async () => {
        const provB = makeSecondaryProvider('r14-prompts');
        const provC = makeSecondaryProvider('r14-prompts-c');
        const childTplId = 'aa140000-0000-4000-8000-000000001001';
        const defaultsTplId = 'aa140000-0000-4000-8000-000000001002';
        const bypassTplId = 'aa140000-0000-4000-8000-000000001003';
        const filterTplId = 'aa140000-0000-4000-8000-000000001004';

        vi.spyOn(TemplateEngineBase, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
            Templates: [],
        } as unknown as TemplateEngineBase);
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: PRIMARY_PROVIDER,
        } as unknown as AIEngine);

        const queriedProviders: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => {
            queriedProviders.push(prov.InstanceConnectionString ?? 'unknown');
            return {
                RunView: vi.fn(async (q: { EntityName: string; ExtraFilter?: string }) => {
                    const f = (q.ExtraFilter ?? '').toLowerCase();
                    if (q.EntityName === 'MJ: Templates') {
                        const rows = [
                            { ID: childTplId, Name: 'ICF Child Tpl', IsActive: true },
                            { ID: defaultsTplId, Name: 'ICF Defaults Tpl', IsActive: true },
                            { ID: bypassTplId, Name: 'ICF Comment Raw Bypass', IsActive: true },
                            { ID: filterTplId, Name: 'ICF Json Filter Tpl', IsActive: true },
                        ];
                        return { Success: true, Results: rows.filter((r) => f.includes(r.ID.toLowerCase())) };
                    }
                    if (q.EntityName === 'MJ: Template Contents') {
                        const rows = [
                            { ID: 'tc-r14-child', TemplateID: childTplId, TemplateText: 'Child-B:{{ topic }}', IsActive: true, Priority: 1 },
                            { ID: 'tc-r14-def', TemplateID: defaultsTplId, TemplateText: 'tone={{ tone }}|region={{ region }}', IsActive: true, Priority: 1 },
                            {
                                ID: 'tc-r14-bypass',
                                TemplateID: bypassTplId,
                                TemplateText: '{# {% raw %} #}{% AIPrompt %}smuggled{% endAIPrompt %}{# {% endraw %} #}',
                                IsActive: true,
                                Priority: 1,
                            },
                            { ID: 'tc-r14-flt', TemplateID: filterTplId, TemplateText: 'payload={{ meta | jsoninline }}', IsActive: true, Priority: 1 },
                        ];
                        return { Success: true, Results: rows.filter((r) => f.includes(r.TemplateID.toLowerCase())) };
                    }
                    if (q.EntityName === 'MJ: Template Params') {
                        if (f.includes(defaultsTplId.toLowerCase())) {
                            return {
                                Success: true,
                                Results: [
                                    { ID: 'tp-1', TemplateID: defaultsTplId, TemplateContentID: null, Name: 'tone', DefaultValue: 'formal' },
                                    { ID: 'tp-2', TemplateID: defaultsTplId, TemplateContentID: 'tc-r14-def', Name: 'region', DefaultValue: 'Jura' },
                                ],
                            };
                        }
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView;
        });

        // 1. Opus R14-L2: {% raw %} hidden inside Nunjucks comment MUST NOT disable {% AIPrompt %} rejection!
        await expect(
            LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, bypassTplId, 'Bypass Prompt'),
        ).rejects.toThrow(/unsupported.*tag.*aiprompt/i);

        // 2. Astra R14-M2 & Opus R14-L3/L4: Secondary rendering applies Template Params defaults,
        //    invokes CanRenderTemplate hook, and works on a cold TemplateEngineServer with custom jsoninline filter!
        const runner = new AIPromptRunner();
        runner.Provider = provB;
        const canRenderSpy = vi.spyOn(
            runner as unknown as { CanRenderTemplate: () => boolean },
            'CanRenderTemplate',
        );
        const renderSec = (
            runner as unknown as {
                renderSecondaryExpandedTemplate: (
                    loaded: Awaited<ReturnType<typeof LoadAndExpandSecondaryProviderTemplate>>,
                    promptName: string,
                    params: { prompt: MJAIPromptEntityExtended; provider?: IMetadataProvider; contextUser?: UserInfo; data?: Record<string, unknown> },
                ) => Promise<{ Success: boolean; Output?: string; Message?: string }>;
            }
        ).renderSecondaryExpandedTemplate.bind(runner);

        const defPrompt = { ID: 'p-def', Name: 'ICF Defaults Prompt', TemplateID: defaultsTplId } as unknown as MJAIPromptEntityExtended;
        const loadedDef = await LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, defaultsTplId, defPrompt.Name);
        const renderedDefaults = await renderSec(loadedDef, defPrompt.Name, { prompt: defPrompt, provider: provB, contextUser: CLAIRE_USER, data: {} });
        expect(renderedDefaults.Success).toBe(true);
        expect(renderedDefaults.Output).toBe('tone=formal|region=Jura');
        expect(canRenderSpy).toHaveBeenCalledTimes(1);

        // Cold TemplateEngineServer (unset internal _nunjucksEnv) MUST still register json/jsoninline/jsonparse!
        const prevEnv = (TemplateEngineServer.Instance as unknown as { _nunjucksEnv?: unknown })._nunjucksEnv;
        try {
            (TemplateEngineServer.Instance as unknown as { _nunjucksEnv?: unknown })._nunjucksEnv = undefined;
            const fltPrompt = { ID: 'p-flt', Name: 'ICF Filter Prompt', TemplateID: filterTplId } as unknown as MJAIPromptEntityExtended;
            const loadedFlt = await LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, filterTplId, fltPrompt.Name);
            const renderedFilter = await renderSec(
                loadedFlt,
                fltPrompt.Name,
                { prompt: fltPrompt, provider: provB, contextUser: CLAIRE_USER, data: { meta: { cave: 'Comte' } }, templateAutoescape: false } as never,
            );
            expect(renderedFilter.Success).toBe(true);
            expect(renderedFilter.Output).toBe('payload={"cave":"Comte"}');
        } finally {
            (TemplateEngineServer.Instance as unknown as { _nunjucksEnv?: unknown })._nunjucksEnv = prevEnv;
        }

        // CanRenderTemplate returning false MUST throw AIPromptTemplateBlockedError!
        canRenderSpy.mockReturnValueOnce(false);
        await expect(
            renderSec(loadedDef, defPrompt.Name, { prompt: defPrompt, provider: provB, contextUser: CLAIRE_USER, data: {} }),
        ).rejects.toThrow(/blocked|CanRenderTemplate|not allowed|cannot render/i);

        // 3. Astra R14-H4: Mixed-provider child rendering (`runner.Provider === PRIMARY_PROVIDER`,
        //    `parentParams.provider === provB`, `childPrompt.provider` omitted) MUST inherit `provB`
        //    instead of primary, AND refuse a conflicting explicit child provider (`provC`)!
        queriedProviders.length = 0;
        const mixedRunner = new AIPromptRunner();
        mixedRunner.Provider = PRIMARY_PROVIDER;
        const childPrompt = { ID: 'p-child-b', Name: 'ICF Child B', Status: 'Active', TemplateID: childTplId } as unknown as MJAIPromptEntityExtended;
        const childRendered = await mixedRunner.RenderChildPromptTemplates(
            [{ parentPlaceholder: 'childA', childPrompt: { prompt: childPrompt, data: { topic: 'Affinage' }, contextUser: CLAIRE_USER } as never }],
            { prompt: defPrompt, provider: provB, contextUser: CLAIRE_USER } as never,
        );
        expect(childRendered.renderedTemplates['childA']).toBe('Child-B:Affinage');
        expect(queriedProviders.length).toBeGreaterThan(0);
        expect(queriedProviders.every((p) => p === provB.InstanceConnectionString)).toBe(true);

        // Conflicting explicit child provider under secondary isolation MUST be refused!
        await expect(
            mixedRunner.RenderChildPromptTemplates(
                [{ parentPlaceholder: 'childConflict', childPrompt: { prompt: childPrompt, provider: provC, data: { topic: 'X' }, contextUser: CLAIRE_USER } as never }],
                { prompt: defPrompt, provider: provB, contextUser: CLAIRE_USER } as never,
            ),
        ).rejects.toThrow(/provider/i);
    });

    it('Round 15 Hardening (Astra M5 / Opus L10): BuildSecondaryTemplatePolicyEntity populates Content rows for CanRenderTemplate and collects included partial Params defaults', async () => {
        const provB = makeSecondaryProvider('r15-m5-l10');
        const mainTplId = '95000000-0000-4000-8000-000000000001';
        const partialTplId = '95000000-0000-4000-8000-000000000002';

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { EntityName: string; ExtraFilter?: string }) => {
                if (q.EntityName === 'MJ: Templates') {
                    if (q.ExtraFilter?.includes('ICF Partial')) {
                        return { Success: true, Results: [{ ID: partialTplId, Name: 'ICF Partial', IsActive: true }] };
                    }
                    return { Success: true, Results: [{ ID: mainTplId, Name: 'ICF Main', IsActive: true }] };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    if (q.ExtraFilter?.includes(partialTplId)) {
                        return {
                            Success: true,
                            Results: [{ ID: 'tc-partial', TemplateID: partialTplId, TemplateText: 'Cave={{ caveRegion }}', Priority: 1, IsActive: true }],
                        };
                    }
                    return {
                        Success: true,
                        Results: [
                            { ID: 'tc-main', TemplateID: mainTplId, TemplateText: 'Main:{% template "ICF Partial" %}', Priority: 1, IsActive: true },
                        ],
                    };
                }
                if (q.EntityName === 'MJ: Template Params') {
                    if (q.ExtraFilter?.includes(partialTplId)) {
                        return {
                            Success: true,
                            Results: [{ ID: 'tp-partial', TemplateID: partialTplId, Name: 'caveRegion', DefaultValue: 'Comte-Jura' }],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const loaded = await LoadAndExpandSecondaryProviderTemplate(provB, CLAIRE_USER, mainTplId, 'ICF Main Prompt');
        expect(loaded.ExpandedText).toContain('Cave={{ caveRegion }}');
        // Opus L10: Included partial's Template Params defaults are collected onto loaded.Params!
        expect(loaded.Params.some((p) => p.Name === 'caveRegion' && p.DefaultValue === 'Comte-Jura')).toBe(true);
        // Astra M5: ContentRows carries the raw Template Contents so CanRenderTemplate policies iterating template.Content work cleanly!
        expect(loaded.ContentRows.length).toBeGreaterThan(0);

        const runner = new AIPromptRunner();
        let observedContentArray = false;
        const canRenderSpy = vi.spyOn(
            runner as unknown as { CanRenderTemplate: (tpl: unknown, user: unknown) => boolean },
            'CanRenderTemplate',
        ).mockImplementation((tpl) => {
            const contentArr = (tpl as unknown as { Content?: ReadonlyArray<{ TemplateText?: string }> }).Content;
            observedContentArray = Array.isArray(contentArr) && contentArr.length > 0 && contentArr.every((c) => typeof c.TemplateText === 'string');
            return observedContentArray;
        });
        try {
            const renderSec = (
                runner as unknown as {
                    renderSecondaryExpandedTemplate: (
                        l: typeof loaded,
                        n: string,
                        p: { prompt: MJAIPromptEntityExtended; provider: IMetadataProvider; contextUser: UserInfo; data: Record<string, unknown> },
                    ) => Promise<{ Success: boolean; Output: string }>;
                }
            ).renderSecondaryExpandedTemplate.bind(runner);
            const prompt = { ID: 'p-r15', Name: 'ICF Main Prompt', TemplateID: mainTplId } as unknown as MJAIPromptEntityExtended;
            const res = await renderSec(loaded, prompt.Name, { prompt, provider: provB, contextUser: CLAIRE_USER, data: {} });
            expect(res.Success).toBe(true);
            expect(observedContentArray).toBe(true);
            expect(res.Output).toBe('Main:Cave=Comte-Jura');
        } finally {
            canRenderSpy.mockRestore();
        }
    });
});
