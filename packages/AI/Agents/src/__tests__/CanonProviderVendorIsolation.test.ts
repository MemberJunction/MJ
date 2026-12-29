/**
 * @fileoverview Round 10 regression suite verifying provider-scoped model/vendor isolation,
 * principal-scoped secondary catalogs, effective action inheritance, authoritative Flow action IDs,
 * scope-aware Dreaming mutation detection, and bounded mutation anchor budgets
 * (Opus R10-H1/H2/H3/M1/M2/M3/L1 + Astra R10-H1/H2/H4/H5/H6/M1/M2/M3/M4).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIDecisionRunner, type AIPromptRunner } from '@memberjunction/ai-prompts';
import { ActionEngineBase, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer } from '@memberjunction/actions';
import { AgentContextAssembler } from '../AgentContextAssembler';
import { AgentContextInjector } from '../agent-context-injector';
import { AgentSubAgentExecutionHelper } from '../helpers/subagents/AgentSubAgentExecutionHelper';
import { AgentSubAgentValidationHelper } from '../helpers/subagents/AgentSubAgentValidationHelper';
import { ComputeSubAgentUpstreamDownstreamPaths } from '../helpers/subagents/SubAgentPayloadPathHelper';
import {
    AssertSameDatabaseForAgentExecution,
    GetProviderScopedActionParams,
    GetProviderScopedActions,
} from '../learning/CanonProviderCatalogCache';
import {
    ResolveProviderScopedAgentInheritanceChain,
    ResolveProviderScopedEffectiveAgentActions,
} from '../learning/CanonProviderAgentCascade';
import { LoadSecondaryProviderNotesAndTypes } from '../learning/CanonProviderMemoryLoader';
import { MemoryWriteManager } from '../MemoryWriteManager';
import { AgentRunner } from '../AgentRunner';
import type { MJAIAgentActionEntity, MJAIModelVendorEntity, MJAIPromptModelEntity } from '@memberjunction/core-entities';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import {
    ManagedPromptCanonReplayJudge,
    ManagedPromptCanonReplayResponder,
    type ManagedPromptCanonReplayResponderOptions,
} from '../canon/CanonReplayVerifierRuntime';
import {
    ComputeCanonReplayProposalFingerprint,
    ResolveAuthoritativeProposingVendorForReplay,
    ResolveExcludedProposingVendorsForReplay,
    VerifyProposalByReplay,
    type CanonReplayResponderInput,
} from '../canon/CanonReplayVerifier';
import {
    CANON_CONTEXT_SETTING_KEYS,
    ResolveCanonContextConfig,
} from '../canon/CanonContextConfig';
import {
    NoCredentialedReviewerModelError,
    ResolveIndependentReviewerModelSelection,
    CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME,
    CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
} from '../canon/CanonProposalAIReviewerModels';
import {
    EnsureProviderScopedAICatalog,
    ExecuteLearningManagedPrompt,
    HasSufficientDistinctLearningModels,
    LearningPromptExecutionError,
    ResolveSecondaryProviderPromptIsolation,
} from '../learning/CanonLearningPromptUtils';
import {
    IsInferenceProviderModelVendor,
    MatchPreviewSelectionToProviderCatalog,
    ResolveAndValidateProviderPromptOverride,
    ResolveProviderScopedEffectiveAgentCascade,
    ResolveProviderScopedEffectiveAgentPrompts,
} from '../learning/CanonProviderModelBinding';
import {
    ExecuteDecisionWithSecondaryIsolation,
    ExecutePromptWithSecondaryIsolation,
    GenerateIsolatedConversationName,
    RenderSecondaryProviderPromptTemplate,
    RunInProviderCatalogExecutionScope,
    ValidateSecondaryProviderPromptTemplateGraph,
} from '../learning/CanonProviderSecondaryTemplate';
import {
    AcquireDreamingScopeLease,
    ValidateDreamingNoteEvidenceScope,
} from '../learning/CanonDreamingScopeAndLease';
import { ResolveAgentHelperPluginsForRun } from '../helpers/AgentHelperResolver';
import { AgentDecisionService } from '../AgentDecisionService';
import { AgentPromptExecutionHelper } from '../helpers/prompt/AgentPromptExecutionHelper';
import { AgentPromptCatalogAndNarrowingHelper } from '../helpers/prompt/AgentPromptCatalogAndNarrowingHelper';
import { MemoryManagerAgent } from '../memory-manager-agent';
import {
    BuildDistantNotePairs,
    CANON_DREAMING_FALSIFIER_PROMPT_NAME,
    CANON_DREAMING_SYNTHESIZER_PROMPT_NAME,
    ComputeDreamingSampleFingerprint,
    FormatDreamingCheckpointTag,
    type DreamingNoteRow,
} from '../learning/CanonDreamingCycleTypes';
import {
    ComputeDreamingNoteContentHash,
    FilterSemanticallyMutatedNotes,
    FilterSemanticallyMutatedNotesWithRecordChanges,
    NormalizeDreamingNoteScopeKey,
    ShortDreamingNoteKey,
} from '../learning/CanonDreamingD61Screener';
import { SampleDreamingCandidatesFromDatabase } from '../learning/CanonDreamingCycleHelpers';
import { CanonDreamingCycleService } from '../learning/CanonDreamingCycleService';
import { ResolveScopedActionEntity } from '../agent-types/flow-graph-adapters';
import { AgentPromptContextAndDiscoveryHelper } from '../helpers/prompt/AgentPromptContextAndDiscoveryHelper';
import { AgentActionsHelper } from '../helpers/actions/AgentActionsHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

type Row = Record<string, unknown>;
type Query = { EntityName: string; ExtraFilter?: string; OrderBy?: string };

const USER_CLAIRE = { ID: 'aa000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org' } as unknown as UserInfo;
const USER_READER = { ID: 'aa000000-0000-4000-8000-000000000099', Name: 'Henri Laurent', Email: 'henri.laurent@cheese-federation.org' } as unknown as UserInfo;
const USER_EMPTY = { ID: '', Name: 'Anonymous' } as unknown as UserInfo;

const PROMPT_ID = 'bb000000-0000-4000-8000-000000000001';
const CONFIG_REV_ID = 'bb000000-0000-4000-8000-000000000002';
const MODEL_GPT_ID = 'bb000000-0000-4000-8000-000000000010';
const MODEL_CLAUDE_ID = 'bb000000-0000-4000-8000-000000000011';
const VENDOR_OPENAI_ID = 'bb000000-0000-4000-8000-000000000020';
const VENDOR_AZURE_ID = 'bb000000-0000-4000-8000-000000000021';
const VENDOR_ANTHROPIC_ID = 'bb000000-0000-4000-8000-000000000022';
const VTYPE_INFERENCE_ID = 'bb000000-0000-4000-8000-000000000030';
const VTYPE_DEVELOPER_ID = 'bb000000-0000-4000-8000-000000000031';

const PROMPT_ENTITY = {
    ID: PROMPT_ID,
    Name: 'ICF Managed Prompt',
    Status: 'Active',
} as unknown as Parameters<typeof ExecuteLearningManagedPrompt>[0]['Prompt'];

const mvRow = (
    ModelID: string,
    VendorID: string,
    Status: 'Active' | 'Inactive' = 'Active',
    TypeID: string = VTYPE_INFERENCE_ID,
    DriverClass?: string,
): Row => ({
    ModelID,
    VendorID,
    Vendor: VendorID,
    DriverClass: DriverClass ?? VendorID,
    Status,
    TypeID,
});

const VENDOR_TYPE_DEFS: Row[] = [
    { ID: VTYPE_INFERENCE_ID, Name: 'Inference Provider' },
    { ID: VTYPE_DEVELOPER_ID, Name: 'Model Developer' },
];

const VENDOR_ROWS: Row[] = [
    { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
    { ID: VENDOR_AZURE_ID, Name: 'Azure' },
    { ID: VENDOR_ANTHROPIC_ID, Name: 'Anthropic' },
];

async function setupSecondaryProvider(opts: {
    GlobalModelVendors: Row[];
    SecondaryModelVendors: Row[];
    SecondaryPromptModels: Row[];
    ExtraSecondaryRows?: Record<string, unknown[]>;
    PromptName?: string;
    User?: UserInfo;
}): Promise<IMetadataProvider> {
    const promptObj = opts.PromptName ? { ...PROMPT_ENTITY, Name: opts.PromptName } : PROMPT_ENTITY;
    vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
        Loaded: true,
        ProviderToUse: { InstanceConnectionString: 'postgres://primary-a.invalid/mj' },
        Prompts: [promptObj],
        Models: [
            { ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true },
            { ID: MODEL_CLAUDE_ID, Name: 'Claude', IsActive: true },
        ],
        ModelTypes: [{ ID: 'mt-llm', Name: 'LLM' }],
        Vendors: VENDOR_ROWS,
        VendorTypeDefinitions: VENDOR_TYPE_DEFS,
        ModelVendors: opts.GlobalModelVendors,
        Configurations: [{ ID: CONFIG_REV_ID, Name: CANON_PROPOSAL_REVIEWER_CONFIG_NAME }],
        PromptModels: [],
    } as unknown as AIEngine);

    const rows: Record<string, unknown[]> = {
        'MJ: AI Prompts': [promptObj],
        'MJ: AI Models': [
            { ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true },
            { ID: MODEL_CLAUDE_ID, Name: 'Claude', IsActive: true },
        ],
        'MJ: AI Model Types': [{ ID: 'mt-llm', Name: 'LLM' }],
        'MJ: AI Vendors': VENDOR_ROWS,
        'MJ: AI Vendor Type Definitions': VENDOR_TYPE_DEFS,
        'MJ: AI Model Vendors': opts.SecondaryModelVendors,
        'MJ: AI Prompt Models': opts.SecondaryPromptModels,
        'MJ: AI Configurations': [{ ID: CONFIG_REV_ID, Name: CANON_PROPOSAL_REVIEWER_CONFIG_NAME }],
        ...(opts.ExtraSecondaryRows ?? {}),
    };
    const one = async (q: Query) => ({ Success: true, Results: rows[q.EntityName] ?? [] });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: one,
        RunViews: (qs: Query[]) => Promise.all(qs.map(one)),
    } as unknown as RunView);
    const providerB = {
        InstanceConnectionString: `postgres://secondary-b-${Math.random().toString(36).slice(2)}.invalid/mj`,
        EntityByName: (n: string) => ({ ID: n, Name: n }),
    } as unknown as IMetadataProvider;
    await EnsureProviderScopedAICatalog(providerB, opts.User ?? USER_CLAIRE, true);
    return providerB;
}

function makeFakeRunner(ModelID: string, VendorID: string | null) {
    const execute = vi.fn(async (_params: { override?: Row }) => ({
        success: true,
        result: { ok: 1 },
        rawResult: '{"ok":1}',
        promptRun: { ID: 'pr-r10', ModelID, VendorID, TotalCost: 0.01 },
    }));
    return {
        execute,
        RunnerFactory: () =>
            ({
                ExecutePrompt: execute,
                PreviewModelSelection: () => [],
            }) as unknown as AIPromptRunner,
    };
}

describe('Round 10 Hardening — Provider Vendor Isolation, Principal Catalogs, Action Inheritance & Dreaming Bounds', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Opus H1 + Astra M1 + R12-H3: runs pinned prompt while ignoring Model Developer attribution rows, and blocks unpinned global inference failover vendors', async () => {
        const singleInferenceWithDev = [
            mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
            // Active Model Developer attribution row MUST NOT block inference execution (Astra M1).
            mvRow(MODEL_GPT_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_DEVELOPER_ID, 'DevOnly'),
        ];
        const b = await setupSecondaryProvider({
            GlobalModelVendors: singleInferenceWithDev,
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute, RunnerFactory } = makeFakeRunner(MODEL_GPT_ID, VENDOR_OPENAI_ID);
        await ExecuteLearningManagedPrompt({
            Prompt: PROMPT_ENTITY,
            Data: {},
            ContextUser: USER_CLAIRE,
            Provider: b,
            ModelID: MODEL_GPT_ID,
            RunnerFactory,
            ContextLabel: 'r10-h1',
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0]?.[0]?.override).toEqual({
            modelId: MODEL_GPT_ID,
            vendorId: VENDOR_OPENAI_ID,
        });

        // Astra R12-H3: When global exposes a second active inference vendor (Azure) while secondary
        // PromptModel pins ONLY OpenAI (without OverridePinnedVendors), refuse failover to unpinned vendor!
        const bPinnedUnapproved = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute: execBlocked, RunnerFactory: facBlocked } = makeFakeRunner(MODEL_GPT_ID, VENDOR_OPENAI_ID);
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: bPinnedUnapproved,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facBlocked,
                ContextLabel: 'r12-h3-pinned-failover-block',
            }),
        ).rejects.toThrow(/unapproved active inference VendorID/i);
        expect(execBlocked).not.toHaveBeenCalled();
    });

    it('Opus H1 readiness gates: incompatible secondary provider skips at $0 in HasSufficientDistinctLearningModels & ResolveIndependentReviewerModelSelection', async () => {
        const b = await setupSecondaryProvider({
            PromptName: CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME,
            // Global A exposes OpenAI, while Secondary B authorizes ONLY Azure (incompatible fallback!).
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ConfigurationID: CONFIG_REV_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_AZURE_ID, Priority: 10, Status: 'Active' },
                { PromptID: PROMPT_ID, ConfigurationID: CONFIG_REV_ID, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_AZURE_ID, Priority: 5, Status: 'Active' },
            ],
        });
        const previewRunner = {
            PreviewModelSelection: () => [
                { ModelID: MODEL_GPT_ID, ModelName: 'GPT', VendorName: 'Azure', DriverClass: 'AzureLLM', HasCredentials: true },
                { ModelID: MODEL_CLAUDE_ID, ModelName: 'Claude', VendorName: 'Azure', DriverClass: 'AzureLLM', HasCredentials: true },
            ],
        } as unknown as AIPromptRunner;

        const ready = HasSufficientDistinctLearningModels({
            SynthesizerPrompt: { ...PROMPT_ENTITY, Name: CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME },
            FalsifierPrompt: { ...PROMPT_ENTITY, Name: CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME },
            RequireDistinctPair: true,
            ConfigurationID: CONFIG_REV_ID,
            Runner: previewRunner,
            Provider: b,
            ContextUser: USER_CLAIRE,
        });
        expect(ready).toBe(false);

        await expect(
            ResolveIndependentReviewerModelSelection(null, USER_CLAIRE, {
                Provider: b,
                PreviewRunner: previewRunner,
            }),
        ).rejects.toThrow(NoCredentialedReviewerModelError);
    });

    it('Opus H2 + Astra H1: unspecified model on secondary provider names explicit {modelId, vendorId}; vendorless mismatch throws CanonGovernanceError pre-dispatch; missing actualVendorId fails post-exec', async () => {
        const b = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute, RunnerFactory } = makeFakeRunner(MODEL_GPT_ID, VENDOR_OPENAI_ID);
        await ExecuteLearningManagedPrompt({
            Prompt: PROMPT_ENTITY,
            Data: {},
            ContextUser: USER_CLAIRE,
            Provider: b,
            ModelID: null,
            RunnerFactory,
            ContextLabel: 'r10-h2',
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0]?.[0]?.override).toEqual({
            modelId: MODEL_GPT_ID,
            vendorId: VENDOR_OPENAI_ID,
        });

        // Missing actual VendorID on secondary provider MUST fail post-execution check (Astra H1).
        const { RunnerFactory: missingVendorFactory } = makeFakeRunner(MODEL_GPT_ID, null);
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: b,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: missingVendorFactory,
                ContextLabel: 'r10-h1-post',
            }),
        ).rejects.toThrow(LearningPromptExecutionError);

        // Vendorless binding on B where global A has NO matching active inference vendor throws typed CanonGovernanceError BEFORE dispatch!
        const bUnbound = await setupSecondaryProvider({
            GlobalModelVendors: [],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: null, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute: execNever, RunnerFactory: neverFactory } = makeFakeRunner(MODEL_GPT_ID, VENDOR_AZURE_ID);
        let caught: unknown = null;
        try {
            await ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: bUnbound,
                ModelID: null,
                RunnerFactory: neverFactory,
                ContextLabel: 'r10-h1-pre',
            });
        } catch (err: unknown) {
            caught = err;
        }
        expect(execNever).not.toHaveBeenCalled();
        expect(caught).toBeInstanceOf(CanonGovernanceError);
        expect((caught as CanonGovernanceError).Code).toBe('PROVIDER_MODEL_BINDING_UNSUPPORTED');
    });

    it('Opus H3 + Astra H2: counterfactual replay responder & judge never dispatch to a vendor B deactivated on the model', async () => {
        const b = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Inactive', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_AZURE_ID, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute, RunnerFactory } = makeFakeRunner(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID);
        const responder = new ManagedPromptCanonReplayResponder({
            PromptName: PROMPT_ENTITY.Name,
            Provider: b,
            RunnerFactory,
            Resolver: { Resolve: async () => ({ PromptText: '' }) },
        } as unknown as ManagedPromptCanonReplayResponderOptions);
        const input = {
            Trial: { TrialID: 't1', Question: 'What is the ICF aging humidity target?' },
            ContextUser: USER_CLAIRE,
        } as unknown as CanonReplayResponderInput;
        await expect(responder.ProduceAnswer(input)).rejects.toThrow(/vendor/i);
        expect(execute).not.toHaveBeenCalled();

        const judge = new ManagedPromptCanonReplayJudge({
            PromptName: PROMPT_ENTITY.Name,
            RunnerFactory,
        });
        await expect(
            judge.JudgePair({
                Trial: { TrialID: 't1', Question: 'What is the ICF aging humidity target?' },
                AnswerA: 'A',
                AnswerB: 'B',
                Order: 'AB',
                ExcludedVendors: ['OpenAI'],
                ContextUser: USER_CLAIRE,
                Provider: b,
            }),
        ).rejects.toThrow(/vendor/i);
        expect(execute).not.toHaveBeenCalled();
    });

    it('Opus M1: primary provider permits failover to alternate inference vendor and OverridePinnedVendors=true', async () => {
        const primaryEngine = {
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-a.invalid/mj' },
            Prompts: [PROMPT_ENTITY],
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ] as unknown as MJAIModelVendorEntity[],
            PromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ] as unknown as MJAIPromptModelEntity[],
        } as unknown as AIEngine;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(primaryEngine);

        // OverridePinnedVendors=true: preview proposes Azure (active inference vendor) while prompt pins OpenAI -> accepted on primary!
        const matched = MatchPreviewSelectionToProviderCatalog({
            Preview: [
                { ModelID: MODEL_GPT_ID, ModelName: 'GPT', VendorName: 'Azure', DriverClass: 'AzureLLM', HasCredentials: true },
            ],
            Prompt: PROMPT_ENTITY,
            AIEngineCatalog: primaryEngine,
            RequireCredentials: true,
            IsSecondaryProvider: false,
        });
        expect(matched).toHaveLength(1);
        expect(matched[0]?.VendorID).toBe(VENDOR_AZURE_ID);

        // Failover execution: pinned OpenAI fails over to Azure on primary provider -> succeeds without discarding paid result!
        const primaryProvider = { InstanceConnectionString: 'postgres://primary-a.invalid/mj' } as unknown as IMetadataProvider;
        const { execute, RunnerFactory } = makeFakeRunner(MODEL_GPT_ID, VENDOR_AZURE_ID);
        const res = await ExecuteLearningManagedPrompt({
            Prompt: PROMPT_ENTITY,
            Data: {},
            ContextUser: USER_CLAIRE,
            Provider: primaryProvider,
            ModelID: MODEL_GPT_ID,
            RunnerFactory,
            ContextLabel: 'r10-m1-primary',
        });
        expect(execute).toHaveBeenCalledOnce();
        expect(res.CostUSD).toBe(0.01);
        expect(ResolveAndValidateProviderPromptOverride({
            Prompt: PROMPT_ENTITY,
            ModelID: MODEL_GPT_ID,
            AIEngineCatalog: primaryEngine,
            IsSecondaryProvider: false,
        }).AllowedVendorIDs).toEqual([]);
    });

    it('Astra M2: pre-dispatch PROVIDER_MODEL_BINDING_UNSUPPORTED does not consume quarantine attempts or mark StoppedForUnknownCost', async () => {
        const svc = new CanonDreamingCycleService();
        const note1: DreamingNoteRow = {
            ID: 'cc000000-0000-4000-8000-000000000001',
            AgentID: 'cc000000-0000-4000-8000-0000000000aa',
            Note: 'ICF Comté cellar minimum maturation is 120 days.',
            Type: 'Context',
            Status: 'Active',
            UserID: null,
            CompanyID: null,
            SourceConversationID: 'cc000000-0000-4000-8000-00000000c001',
            __mj_CreatedAt: '2026-06-01T01:00:00.000Z',
            __mj_UpdatedAt: '2026-06-01T01:00:00.000Z',
        };
        const note2: DreamingNoteRow = {
            ...note1,
            ID: 'cc000000-0000-4000-8000-000000000002',
            Type: 'Preference',
            Note: 'ICF Brie affinage target humidity is 85% across all caves.',
            SourceConversationID: 'cc000000-0000-4000-8000-00000000c002',
            __mj_CreatedAt: '2026-06-01T02:00:00.000Z',
            __mj_UpdatedAt: '2026-06-01T02:00:00.000Z',
        };
        const synthPromptId = 'cc000000-0000-4000-8000-0000000000b1';
        const falsPromptId = 'cc000000-0000-4000-8000-0000000000b2';
        const b = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: synthPromptId, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
                { PromptID: falsPromptId, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Priority: 10, Status: 'Active' },
            ],
            ExtraSecondaryRows: {
                'MJ: AI Prompts': [
                    { ID: synthPromptId, Name: CANON_DREAMING_SYNTHESIZER_PROMPT_NAME, Status: 'Active' },
                    { ID: falsPromptId, Name: CANON_DREAMING_FALSIFIER_PROMPT_NAME, Status: 'Active' },
                ],
                'MJ: AI Agent Notes': [note1, note2],
                'MJ: AI Agent Runs': [],
                'MJ: AI Agent Learning Cycles': [],
                'MJ: Record Changes': [
                    { RecordID: note1.ID, UserID: USER_CLAIRE.ID, Type: 'Create' },
                    { RecordID: note2.ID, UserID: USER_READER.ID, Type: 'Create' },
                ],
                'MJ: Users': [
                    { ID: USER_CLAIRE.ID, Name: 'Claire Dubois', Email: 'claire.dubois@cheese-federation.org', Type: 'User', IsActive: true },
                    { ID: USER_READER.ID, Name: 'Henri Laurent', Email: 'henri.laurent@cheese-federation.org', Type: 'User', IsActive: true },
                ],
            },
        });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: 'aa000000-0000-4000-8000-0000000000ff',
            Name: 'System',
            Type: 'System',
        } as unknown as UserInfo);
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: async () => undefined,
            GetSetting: (name: string) => {
                if (name === 'canon.learning.dreamingEnabled') return 'true';
                if (name === 'canon.learning.maxDreamCycleCostUSD') return '1.0';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);
        let savedSummary = '';
        const providerWithEntity = Object.assign(b, {
            GetEntityObject: async () => ({
                ID: 'cyc-m2',
                NewRecord: () => true,
                Save: async () => true,
                set AgentSummary(v: string) {
                    savedSummary = v;
                },
                get AgentSummary() {
                    return savedSummary;
                },
            }),
        });
        const m2RunnerFactory = () =>
            ({
                PreviewModelSelection: (p: { ID: string }) =>
                    p.ID === synthPromptId
                        ? [{ ModelID: MODEL_GPT_ID, ModelName: 'GPT', VendorName: 'OpenAI', DriverClass: 'OpenAILLM', HasCredentials: true }]
                        : [{ ModelID: MODEL_CLAUDE_ID, ModelName: 'Claude', VendorName: 'Anthropic', DriverClass: 'AnthropicLLM', HasCredentials: true }],
                ExecutePrompt: async () => {
                    throw new CanonGovernanceError(
                        'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                        'Pre-dispatch secondary vendor mismatch',
                    );
                },
            }) as unknown as AIPromptRunner;
        await expect(
            svc.RunCycle(
                {
                    AgentID: note1.AgentID,
                    MaxCostUSD: 1.0,
                    PromptRunnerFactory: m2RunnerFactory,
                },
                USER_CLAIRE,
                providerWithEntity,
            ),
        ).rejects.toThrow(CanonGovernanceError);
        // Checkpoint MUST NOT have quarantined the sample or marked failed attempts!
        expect(savedSummary).not.toContain('failed_attempts');
    });

    it('Astra H4 + H5 + H6 + Opus L1: secondary effective-action inheritance, principal-keyed catalog isolation, authoritative actionId, and exact-name precedence', async () => {
        const baseAgentId = 'dd000000-0000-4000-8000-000000000001';
        const derivedAgentId = 'dd000000-0000-4000-8000-000000000002';
        const allowedActionId = 'dd000000-0000-4000-8000-000000000010';
        const unauthorizedChildActionId = 'dd000000-0000-4000-8000-000000000011';
        const disabledActionId = 'dd000000-0000-4000-8000-000000000012';
        const fuzzyActionId = 'dd000000-0000-4000-8000-000000000013';

        const providerB = {
            InstanceConnectionString: 'postgres://secondary-h4-h5.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;

        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-a.invalid/mj' },
            Agents: [],
            AgentActions: [],
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [],
        } as unknown as AIEngine);

        const adminRows: Record<string, unknown[]> = {
            'MJ: AI Agents': [
                { ID: baseAgentId, Name: 'ICF Base Agent', Status: 'Active', BaseAgentID: null },
                { ID: derivedAgentId, Name: 'ICF Derived Agent', Status: 'Active', BaseAgentID: baseAgentId },
            ],
            'MJ: AI Agent Actions': [
                { AgentID: baseAgentId, ActionID: allowedActionId, Status: 'Active' },
                // Derived agent adds an action WITHOUT allowWidenFromBase -> MUST be blocked by inheritance!
                { AgentID: derivedAgentId, ActionID: unauthorizedChildActionId, Status: 'Active' },
            ],
            'MJ: Actions': [{ ID: allowedActionId, Name: 'Send Receipt', Status: 'Active' }],
        };
        const readerRows: Record<string, unknown[]> = {
            'MJ: AI Agents': [],
            'MJ: AI Agent Actions': [],
            'MJ: Actions': [],
        };
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query, ctxUser?: UserInfo) => ({
                Success: true,
                Results: (ctxUser?.ID === USER_READER.ID ? readerRows : adminRows)[q.EntityName] ?? [],
            })),
        } as unknown as RunView);

        // H4: Secondary provider effective actions enforce base inheritance & block unwidened child action!
        await EnsureProviderScopedAICatalog(providerB, USER_CLAIRE, true);
        const discovery = new AgentPromptContextAndDiscoveryHelper();
        const effectiveActions = discovery.GetEffectiveAgentActions(derivedAgentId, providerB, USER_CLAIRE);
        expect(effectiveActions.map((a: MJAIAgentActionEntity) => a.ActionID)).toEqual([allowedActionId]);

        // H5: Restricted reader MUST NOT see Claire's cached admin agents/actions (triggers fresh query for reader)!
        const restrictedCatalog = await EnsureProviderScopedAICatalog(providerB, USER_READER);
        expect(restrictedCatalog.Agents).toHaveLength(0);
        expect(restrictedCatalog.Actions).toHaveLength(0);
        // Empty user ID bypasses caching completely (never reads or poisons cache).
        const anonCatalog1 = await EnsureProviderScopedAICatalog(providerB, USER_EMPTY);
        const callCountAfterFirstAnon = rvSpy.mock.results[0]?.value.RunView.mock.calls.length ?? 0;
        await EnsureProviderScopedAICatalog(providerB, USER_EMPTY);
        const callCountAfterSecondAnon = rvSpy.mock.results[0]?.value.RunView.mock.calls.length ?? 0;
        expect(anonCatalog1.Loaded).toBe(true);
        expect(callCountAfterSecondAnon).toBeGreaterThan(callCountAfterFirstAnon);

        // H6 + Opus L1: Explicit disabled actionId MUST return undefined (NEVER fuzzy-match 'Send Receipt');
        // and name-only exact match in effectiveActions beats fuzzy match in flowStepActions!
        const fuzzyAction = { ID: fuzzyActionId, Name: 'Send Email To All Contacts', Status: 'Active' } as unknown as MJActionEntityExtended;
        const exactAction = { ID: allowedActionId, Name: 'Send Email', Status: 'Active' } as unknown as MJActionEntityExtended;
        const resolver = (name: string, pool: MJActionEntityExtended[]) =>
            pool.find((a) => a.Name.toLowerCase().includes(name.toLowerCase()));

        expect(
            ResolveScopedActionEntity(
                { actionId: disabledActionId, name: 'Send', params: {} },
                [fuzzyAction],
                [exactAction],
                resolver,
            ),
        ).toBeUndefined();

        expect(
            ResolveScopedActionEntity(
                { name: 'Send Email', params: {} },
                [fuzzyAction],
                [exactAction],
                resolver,
            )?.ID,
        ).toBe(allowedActionId);

        // ValidateActionsNextStep also rejects explicit disabled actionId (Astra H6).
        const agentParams = {
            agent: { ID: baseAgentId, Name: 'ICF Base Agent' } as unknown as MJAIAgentEntityExtended,
            contextUser: USER_CLAIRE,
        } as unknown as Parameters<typeof CreateMockAgentRunContext>[0]['ExecuteParams'];
        const ctx = CreateMockAgentRunContext({
            ActiveProvider: providerB,
            ExecuteParams: agentParams,
            Hooks: {
                GetEffectiveActionsForValidation: () => [exactAction],
            },
        });
        const actionsHelper = new AgentActionsHelper();
        const validation = await actionsHelper.ValidateActionsNextStep(
            ctx,
            agentParams!,
            {
                step: 'Actions',
                actions: [{ actionId: disabledActionId, name: 'Send', params: {} }],
                terminate: false,
            },
            {},
            {} as unknown as Parameters<AgentActionsHelper['ValidateActionsNextStep']>[4],
            {} as unknown as Parameters<AgentActionsHelper['ValidateActionsNextStep']>[5],
        );
        expect(validation.step).toBe('Retry');
        expect(validation.errorMessage).toMatch(/not found or not active/i);
    });

    it('Astra M3 + Opus M2 + Astra M4 + Opus M3: scope-only mutation hash/fingerprint/pairs, multi-page SinceIso, and bounded anchor cap', async () => {
        // M3: Scope-only change (shared UserID=null -> scoped USER_CLAIRE) on cached note MUST mutate hash, fingerprint, and pair signature!
        const sharedNote: DreamingNoteRow = {
            ID: 'ee000000-0000-4000-8000-000000000001',
            AgentID: 'ee000000-0000-4000-8000-0000000000aa',
            Note: 'ICF Brie temperature must stay at 11C during ripening.',
            Type: 'Fact',
            Status: 'Active',
            UserID: null,
            CompanyID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            __mj_CreatedAt: '2026-06-01T01:00:00.000Z',
            __mj_UpdatedAt: '2026-06-01T01:00:00.000Z',
        };
        const scopedNote: DreamingNoteRow = {
            ...sharedNote,
            UserID: USER_CLAIRE.ID,
            __mj_UpdatedAt: '2026-06-01T02:00:00.000Z',
        };
        expect(NormalizeDreamingNoteScopeKey(sharedNote)).not.toBe(NormalizeDreamingNoteScopeKey(scopedNote));
        const sharedHash = ComputeDreamingNoteContentHash(sharedNote);
        const scopedHash = ComputeDreamingNoteContentHash(scopedNote);
        expect(scopedHash).not.toBe(sharedHash);
        const priorHashes = new Map<string, string>([[ShortDreamingNoteKey(sharedNote.ID), sharedHash]]);
        expect(FilterSemanticallyMutatedNotes([scopedNote], priorHashes)).toHaveLength(1);
        // Same shared note unchanged -> NOT mutated.
        expect(FilterSemanticallyMutatedNotes([sharedNote], priorHashes)).toHaveLength(0);

        const peerNote: DreamingNoteRow = {
            ...sharedNote,
            ID: 'ee000000-0000-4000-8000-000000000002',
            Note: 'ICF Roquefort caves target 92% relative humidity.',
        };
        expect(ComputeDreamingSampleFingerprint([sharedNote, peerNote], [])).not.toBe(
            ComputeDreamingSampleFingerprint([scopedNote, peerNote], []),
        );
        const pairsShared = BuildDistantNotePairs([sharedNote, peerNote]);
        const pairsScoped = BuildDistantNotePairs([scopedNote, peerNote]);
        expect(pairsScoped[0]?.SignatureMaterial).not.toBe(pairsShared[0]?.SignatureMaterial);

        // Opus M2: Multi-page Record Changes SinceIso stays anchored at priorMutationWatermark (01:00) even on page 2 (02:30)!
        const observedSinceFilters: string[] = [];
        const page2RescopedNote: DreamingNoteRow = {
            ...sharedNote,
            ID: 'ee000000-0000-4000-8000-000000000099',
            __mj_CreatedAt: '2026-05-01T00:00:00.000Z',
            __mj_UpdatedAt: '2026-06-01T03:00:00.000Z',
        };
        const providerSince = {
            EntityByName: (n: string) => ({ ID: `id-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: Query) => {
                if (p.EntityName === 'MJ: Record Changes') {
                    observedSinceFilters.push(p.ExtraFilter ?? '');
                    return {
                        Success: true,
                        Results: [
                            {
                                RecordID: page2RescopedNote.ID,
                                ChangesJSON: JSON.stringify({ AgentID: { oldValue: 'old', newValue: sharedNote.AgentID } }),
                                ChangedAt: '2026-06-01T02:00:00.000Z',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const mutRes = await FilterSemanticallyMutatedNotesWithRecordChanges({
            Notes: [page2RescopedNote],
            PriorHashes: new Map<string, string>(),
            SinceIso: '2026-06-01T01:00:00.000Z',
            ContextUser: USER_CLAIRE,
            Provider: providerSince,
        });
        expect(mutRes).toHaveLength(1);
        expect(observedSinceFilters[0]).toContain('2026-06-01T01:00:00.000Z');

        // Astra M4 + Opus M3: 200 mutated notes + 212 anchors caps distinct anchors at overlapCap (12) -> <= 22,300 < 25,000 pairs!
        // And 1 edited note + 39 score-decayed notes on the same page produces ONLY <= overlapCap pairs (NOT 39+ inflated anchors!).
        const makeNote = (idx: number, updatedIso: string, text: string): DreamingNoteRow => ({
            ID: `ef000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
            AgentID: sharedNote.AgentID,
            Note: text,
            Type: 'Fact',
            Status: 'Active',
            UserID: null,
            CompanyID: null,
            __mj_CreatedAt: `2026-05-01T00:${String(Math.floor(idx / 60)).padStart(2, '0')}:${String(idx % 60).padStart(2, '0')}.000Z`,
            __mj_UpdatedAt: updatedIso,
        });
        const mutated200 = Array.from({ length: 200 }, (_, i) =>
            makeNote(i + 1, '2026-06-01T05:00:00.000Z', `ICF mutated cellar rule #${i + 1} updated`),
        );
        const anchors212 = Array.from({ length: 212 }, (_, i) =>
            makeNote(500 + i, '2026-05-15T00:00:00.000Z', `ICF baseline anchor rule #${i + 1}`),
        );
        const priorTagM4 = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            CompletedNoteWatermark: { CreatedAtIso: '2026-06-01T04:00:00.000Z', ID: 'ef000000-0000-4000-8000-000000000999' },
            CompletedMutationWatermark: { CreatedAtIso: '2026-06-01T04:00:00.000Z', ID: 'ef000000-0000-4000-8000-000000000000' },
            NoteContentHashes: new Map(
                mutated200.map((n) => [ShortDreamingNoteKey(n.ID), ComputeDreamingNoteContentHash({ ...n, Note: `Prior unedited text ${n.ID}` })]),
            ),
        });
        const providerM4 = {
            EntityByName: (n: string) => ({ ID: `id-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        const sysUserM4 = { ID: '00000000-0000-4000-8000-000000000000', Name: 'System', Type: 'System', IsActive: true } as unknown as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUserM4);
        const allM4NoteIds = [...mutated200, ...anchors212].map((n) => n.ID);
        const makeProvenance = (ids: string[]) => ({
            rc: ids.map((id, idx) => ({ RecordID: id, UserID: idx % 2 === 0 ? USER_CLAIRE.ID : USER_READER.ID, Type: 'Create' })),
            users: [
                { ID: USER_CLAIRE.ID, Name: 'Claire Dubois', Type: 'User', IsActive: true },
                { ID: USER_READER.ID, Name: 'Henri Laurent', Type: 'User', IsActive: true },
            ],
        });
        const provM4 = makeProvenance(allM4NoteIds);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return { Success: true, Results: [{ ID: 'cyc-m4', AgentSummary: priorTagM4, __mj_CreatedAt: '2026-06-01T04:00:00.000Z' }] };
                }
                if (q.EntityName === 'MJ: Record Changes') {
                    return { Success: true, Results: provM4.rc };
                }
                if (q.EntityName === 'MJ: Users') {
                    return { Success: true, Results: provM4.users };
                }
                if (q.EntityName === 'MJ: AI Agent Notes') {
                    if (q.ExtraFilter?.includes('__mj_UpdatedAt')) {
                        return { Success: true, Results: mutated200 };
                    }
                    if (q.OrderBy?.includes('DESC')) {
                        return { Success: true, Results: anchors212 };
                    }
                    if (q.ExtraFilter?.includes('__mj_CreatedAt')) {
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: anchors212 };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const collectedM4 = await SampleDreamingCandidatesFromDatabase({
            AgentID: sharedNote.AgentID,
            MaxSamples: 25_000,
            MaxScanRows: 200,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: USER_CLAIRE,
            Provider: providerM4,
        });
        // Astra R11-L1: Verify REAL non-empty sample counts (previously masked by ActionSummary typo!)
        expect(collectedM4.Samples.length).toBeGreaterThan(1_000);
        // 200*199/2 (19,900) + 200*12 (2,400) = 22,300 <= 25,000 checkpoint capacity!
        expect(collectedM4.Samples.length).toBeLessThanOrEqual(22_300);
        expect(collectedM4.Samples.length).toBeLessThan(25_000);

        // Opus M3: 1 genuinely edited note + 39 score-decayed notes -> stays capped at overlapCap (6 for scan=40), NOT 26+ pairs!
        const edited1 = makeNote(1001, '2026-06-01T06:00:00.000Z', 'ICF edited note content changed');
        const decayed39 = Array.from({ length: 39 }, (_, i) =>
            makeNote(1002 + i, '2026-06-01T06:00:00.000Z', `ICF unchanged score-decayed note #${i + 1}`),
        );
        const priorTagM3 = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            CompletedNoteWatermark: { CreatedAtIso: '2026-06-01T05:00:00.000Z', ID: 'ef000000-0000-4000-8000-000000009999' },
            CompletedMutationWatermark: { CreatedAtIso: '2026-06-01T05:00:00.000Z', ID: 'ef000000-0000-4000-8000-000000000000' },
            NoteContentHashes: new Map<string, string>([
                [ShortDreamingNoteKey(edited1.ID), ComputeDreamingNoteContentHash({ ...edited1, Note: 'Old unedited cellar rule' })],
                ...decayed39.map((n): [string, string] => [ShortDreamingNoteKey(n.ID), ComputeDreamingNoteContentHash(n)]),
            ]),
        });
        const provM3 = makeProvenance([edited1.ID, ...decayed39.map((n) => n.ID)]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return { Success: true, Results: [{ ID: 'cyc-m3', AgentSummary: priorTagM3, __mj_CreatedAt: '2026-06-01T05:00:00.000Z' }] };
                }
                if (q.EntityName === 'MJ: Record Changes') {
                    return { Success: true, Results: provM3.rc };
                }
                if (q.EntityName === 'MJ: Users') {
                    return { Success: true, Results: provM3.users };
                }
                if (q.EntityName === 'MJ: AI Agent Notes') {
                    if (q.ExtraFilter?.includes('__mj_UpdatedAt')) {
                        return { Success: true, Results: [edited1, ...decayed39] };
                    }
                    if (q.OrderBy?.includes('DESC')) {
                        return { Success: true, Results: [edited1, ...decayed39] };
                    }
                    if (q.ExtraFilter?.includes('__mj_CreatedAt')) {
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: [edited1, ...decayed39] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const collectedM3 = await SampleDreamingCandidatesFromDatabase({
            AgentID: sharedNote.AgentID,
            MaxSamples: 200,
            MaxScanRows: 40,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: USER_CLAIRE,
            Provider: providerM4,
        });
        expect(collectedM3.Samples.length).toBeGreaterThan(0);
        expect(collectedM3.Samples.length).toBeLessThanOrEqual(12);
    });

    it('Round 11 Wave A (Astra H1/H2/H3/M1/M2 + Opus H1/H2/H3/M1/L2/L3): strict vendor/model/template/settings/catalog isolation & cascade narrowing', async () => {
        // 1. Astra H1 + Opus H2: inactive local ModelVendor with active PromptModel pin refused;
        //    unknown TypeID refused; inactive local Model refused; ambiguous vendorless multi-vendor refused;
        //    mismatched secondary driver in global multi-vendor set refused; 2nd compatible priority candidate succeeds (Opus M1)!
        expect(
            IsInferenceProviderModelVendor(
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', 'bb000000-0000-4000-8000-00000000ffff') as unknown as MJAIModelVendorEntity,
                VENDOR_TYPE_DEFS as unknown as Array<{ ID: string; Name: string }>,
                true,
            ),
        ).toBe(false);
        expect(
            IsInferenceProviderModelVendor(
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Status: 'Active' } as unknown as MJAIModelVendorEntity,
                [],
                true,
            ),
        ).toBe(false);

        // 1a. Inactive local MJ: AI Model Vendors row + active prompt pin -> refused!
        const provInactiveMV = await setupSecondaryProvider({
            GlobalModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Inactive', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryPromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }],
        });
        const { execute: execInactiveMV, RunnerFactory: facInactiveMV } = makeFakeRunner(MODEL_GPT_ID, VENDOR_OPENAI_ID);
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: provInactiveMV,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facInactiveMV,
                ContextLabel: 'r11-h1-inactive-mv',
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(execInactiveMV).not.toHaveBeenCalled();

        // 1b. Inactive local MJ: AI Models row (real boolean IsActive: false) -> refused!
        const provInactiveModel = await setupSecondaryProvider({
            GlobalModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryPromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }],
            ExtraSecondaryRows: {
                'MJ: AI Models': [{ ID: MODEL_GPT_ID, Name: 'GPT', IsActive: false }],
            },
        });
        const { execute: execInactiveModel, RunnerFactory: facInactiveModel } = makeFakeRunner(MODEL_GPT_ID, VENDOR_OPENAI_ID);
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: provInactiveModel,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facInactiveModel,
                ContextLabel: 'r11-h1-inactive-model',
            }),
        ).rejects.toThrow(/missing or inactive/i);
        expect(execInactiveModel).not.toHaveBeenCalled();

        // 1c. Ambiguous vendorless multi-vendor on secondary DB -> refused!
        const provAmbiguous = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            SecondaryPromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: null, Priority: 10, Status: 'Active' }],
        });
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: provAmbiguous,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facInactiveMV,
                ContextLabel: 'r11-h1-ambiguous',
            }),
        ).rejects.toThrow(/ambiguous|multiple active inference/i);

        // 1d. Mismatched secondary DriverClass for pinned inference vendor -> refused!
        const provDriverDrift = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'CustomICFOpenAIDriver'),
            ],
            SecondaryPromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }],
        });
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: provDriverDrift,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facInactiveMV,
                ContextLabel: 'r11-h1-driver-drift',
            }),
        ).rejects.toThrow(/DriverClass/i);

        // 1e. Opus R11-M1: Priority-1 candidate incompatible with primary global catalog falls through cleanly to Priority-2 compatible candidate!
        const provFallback = await setupSecondaryProvider({
            GlobalModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
                mvRow(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID, 'Active', VTYPE_INFERENCE_ID, 'AnthropicLLM'),
            ],
            SecondaryPromptModels: [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_AZURE_ID, Priority: 20, Status: 'Active' },
                { PromptID: PROMPT_ID, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_ANTHROPIC_ID, Priority: 10, Status: 'Active' },
            ],
        });
        const { execute: execFallback, RunnerFactory: facFallback } = makeFakeRunner(MODEL_CLAUDE_ID, VENDOR_ANTHROPIC_ID);
        await ExecuteLearningManagedPrompt({
            Prompt: PROMPT_ENTITY,
            Data: {},
            ContextUser: USER_CLAIRE,
            Provider: provFallback,
            ModelID: null,
            RunnerFactory: facFallback,
            ContextLabel: 'r11-opus-m1-fallback',
        });
        expect(execFallback).toHaveBeenCalledOnce();
        expect(execFallback.mock.calls[0]?.[0]?.override).toEqual({ modelId: MODEL_CLAUDE_ID, vendorId: VENDOR_ANTHROPIC_ID });

        // 2. Astra H2 / R12-M1: Execution-scoped refresh observes revoked secondary vendor even during OVERLAPPING execution scopes!
        let allowVendorInDb = true;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-h2.invalid/mj' },
            Prompts: [PROMPT_ENTITY],
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }],
            ModelTypes: [{ ID: 'mt-llm', Name: 'LLM' }],
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            Configurations: [],
            PromptModels: [],
        } as unknown as AIEngine);
        const h2Provider = {
            InstanceConnectionString: `postgres://secondary-h2-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        // Hold the FIRST provider read (`MJ: AI Model Vendors`) in flight with a deferred promise while
        // revoking the vendor and launching overlapping Execution 2 (Astra R13 test weakness #2)!
        let vendorReadSeq = 0;
        let markFirstVendorReadInFlight!: () => void;
        let releaseFirstVendorRead!: () => void;
        const firstVendorReadInFlight = new Promise<void>((resolve) => {
            markFirstVendorReadInFlight = resolve;
        });
        const firstVendorReadGate = new Promise<void>((resolve) => {
            releaseFirstVendorRead = resolve;
        });
        const rvH2 = async (q: Query) => {
            if (q.EntityName === 'MJ: AI Prompts') return { Success: true, Results: [PROMPT_ENTITY] };
            if (q.EntityName === 'MJ: AI Models') return { Success: true, Results: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }] };
            if (q.EntityName === 'MJ: AI Vendors') return { Success: true, Results: VENDOR_ROWS };
            if (q.EntityName === 'MJ: AI Vendor Type Definitions') return { Success: true, Results: VENDOR_TYPE_DEFS };
            if (q.EntityName === 'MJ: AI Prompt Models') {
                return { Success: true, Results: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }] };
            }
            if (q.EntityName === 'MJ: AI Model Vendors') {
                const callNum = ++vendorReadSeq;
                if (callNum === 1) {
                    const snapAllowed = allowVendorInDb;
                    markFirstVendorReadInFlight();
                    await firstVendorReadGate;
                    return {
                        Success: true,
                        Results: snapAllowed ? [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')] : [],
                    };
                }
                return {
                    Success: true,
                    Results: allowVendorInDb ? [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')] : [],
                };
            }
            return { Success: true, Results: [] };
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: rvH2,
            RunViews: (qs: Query[]) => Promise.all(qs.map(rvH2)),
        } as unknown as RunView);
        const execH2 = vi.fn(async (_params: { override?: Row }) => ({
            success: true,
            result: { ok: 1 },
            rawResult: '{"ok":1}',
            promptRun: { ID: 'pr-r12-overlap', ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, TotalCost: 0.01 },
        }));
        const facH2 = () => ({ ExecutePrompt: execH2, PreviewModelSelection: () => [] }) as unknown as AIPromptRunner;
        // Start Execution 1 while vendor is allowed and pause its FIRST provider RunView read in flight
        const exec1Promise = RunInProviderCatalogExecutionScope(() =>
            ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: h2Provider,
                ModelID: MODEL_GPT_ID,
                RunnerFactory: facH2,
                ContextLabel: 'r12-overlap-exec1',
            }),
        );
        await firstVendorReadInFlight;
        // Revoke vendor on Tenant B WHILE Execution 1's catalog read is STILL in flight -> overlapping Execution 2 MUST read fresh & refuse!
        allowVendorInDb = false;
        await expect(
            RunInProviderCatalogExecutionScope(() =>
                ExecuteLearningManagedPrompt({
                    Prompt: PROMPT_ENTITY,
                    Data: {},
                    ContextUser: USER_CLAIRE,
                    Provider: h2Provider,
                    ModelID: MODEL_GPT_ID,
                    RunnerFactory: facH2,
                    ContextLabel: 'r12-overlap-exec2',
                }),
            ),
        ).rejects.toThrow(CanonGovernanceError);
        releaseFirstVendorRead();
        const exec1Res = await exec1Promise;
        expect(exec1Res.PromptRunID).toBe('pr-r12-overlap');
        expect(vendorReadSeq).toBe(2);
        expect(execH2).toHaveBeenCalledTimes(1);

        // 3. Astra H3 + H11 + Opus H1: ResolveCanonContextConfig honors Knowledge Hub app-scoped settings on Tenant B
        //    AND fails safe (DreamingEnabled: false, MaxDreamCycleCostUSD: 0) when MJ: Applications lookup fails!
        const khAppId = 'aa110000-0000-4000-8000-000000000077';
        const tenantAProvider = { InstanceConnectionString: 'postgres://tenant-a-h3.invalid/mj' } as unknown as IMetadataProvider;
        const tenantBProvider = {
            InstanceConnectionString: 'postgres://tenant-b-h3.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(ApplicationSettingEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: tenantAProvider,
            GetSetting: (k: string) => {
                if (k === CANON_CONTEXT_SETTING_KEYS.DreamingEnabled) return 'true';
                if (k === CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD) return '9.90';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);
        let failApplicationsQuery = false;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: Applications') {
                    if (failApplicationsQuery) {
                        return { Success: false, Results: [], ErrorMessage: 'simulated MJ: Applications timeout' };
                    }
                    return { Success: true, Results: [{ ID: khAppId, Name: 'Knowledge Hub' }] };
                }
                if (q.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            // Global says enabled $5.00, while Knowledge Hub app-scoped row disables dreaming and caps cost at $0!
                            { ApplicationID: null, Name: CANON_CONTEXT_SETTING_KEYS.DreamingEnabled, Value: 'true' },
                            { ApplicationID: null, Name: CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD, Value: '5.00' },
                            { ApplicationID: khAppId, Name: CANON_CONTEXT_SETTING_KEYS.DreamingEnabled, Value: 'false' },
                            { ApplicationID: khAppId, Name: CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD, Value: '0' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const cfgB = await ResolveCanonContextConfig(USER_CLAIRE, tenantBProvider);
        expect(cfgB.DreamingEnabled).toBe(false);
        expect(cfgB.MaxDreamCycleCostUSD).toBe(0);
        expect(ApplicationSettingEngine.Instance.ProviderToUse).toBe(tenantAProvider);
        // Astra R12-H11: MJ: Applications lookup failure MUST fail safe instead of falling back to global enabled/$5.00!
        failApplicationsQuery = true;
        const cfgFailSafe = await ResolveCanonContextConfig(USER_CLAIRE, tenantBProvider);
        expect(cfgFailSafe.DreamingEnabled).toBe(false);
        expect(cfgFailSafe.MaxDreamCycleCostUSD).toBe(0);

        // 4. Astra M1: RenderSecondaryProviderPromptTemplate loads & renders Provider B's template (+ literal include) and rejects dynamic includes!
        const tplMainId = 'cc000000-0000-4000-8000-000000000001';
        const tplIncId = 'cc000000-0000-4000-8000-000000000002';
        const tplDynId = 'cc000000-0000-4000-8000-000000000003';
        const tplProviderB = {
            InstanceConnectionString: 'postgres://tenant-b-tpl-m1.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: Templates') {
                    const allTpls = [
                        { ID: tplMainId, Name: 'ICF Main Prompt Template', IsActive: true },
                        { ID: tplIncId, Name: 'ICF Cellar Snippet', IsActive: true },
                        { ID: tplDynId, Name: 'ICF Dynamic Template', IsActive: true },
                    ];
                    const f = q.ExtraFilter ?? '';
                    const filtered = allTpls.filter(
                        (t) => !f || f.toLowerCase().includes(t.ID.toLowerCase()) || f.toLowerCase().includes(t.Name.toLowerCase()),
                    );
                    return { Success: true, Results: filtered };
                }
                if (q.EntityName === 'MJ: Template Contents') {
                    const allContents = [
                        { ID: 'tc-1', TemplateID: tplMainId, TemplateText: 'Tenant B Policy: {{ region }} — {% include "ICF Cellar Snippet" %}', IsActive: true, Priority: 1 },
                        { ID: 'tc-2', TemplateID: tplIncId, TemplateText: 'Cave {{ caveName }}', IsActive: true, Priority: 1 },
                        { ID: 'tc-3', TemplateID: tplDynId, TemplateText: '{% include dynamicPartialName %}', IsActive: true, Priority: 1 },
                    ];
                    const f = q.ExtraFilter ?? '';
                    const filtered = allContents.filter((c) => !f || f.toLowerCase().includes(c.TemplateID.toLowerCase()));
                    return { Success: true, Results: filtered };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const renderedB = await RenderSecondaryProviderPromptTemplate({
            Prompt: { ...PROMPT_ENTITY, TemplateID: tplMainId } as unknown as Parameters<typeof RenderSecondaryProviderPromptTemplate>[0]['Prompt'],
            Data: { region: 'Comté', caveName: 'Fort Saint-Antoine' },
            ContextUser: USER_CLAIRE,
            Provider: tplProviderB,
        });
        expect(renderedB).toContain('Tenant B Policy: Comté');
        expect(renderedB).toContain('Cave Fort Saint-Antoine');
        await expect(
            RenderSecondaryProviderPromptTemplate({
                Prompt: { ...PROMPT_ENTITY, TemplateID: tplDynId } as unknown as Parameters<typeof RenderSecondaryProviderPromptTemplate>[0]['Prompt'],
                Data: { dynamicPartialName: 'Other' },
                ContextUser: USER_CLAIRE,
                Provider: tplProviderB,
            }),
        ).rejects.toThrow(/unsupported|dynamic/i);

        // 5. Opus H3: ExecutePromptWithSecondaryIsolation, ExecuteDecisionWithSecondaryIsolation, AgentPromptExecutionHelper, & AgentDecisionService refuse unapproved secondary vendor!
        const badSecProv = await setupSecondaryProvider({
            GlobalModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryModelVendors: [],
            SecondaryPromptModels: [],
        });
        const badPromptSpy = vi.fn();
        await expect(
            ExecutePromptWithSecondaryIsolation({
                Runner: { ExecutePrompt: badPromptSpy },
                Params: { prompt: PROMPT_ENTITY, data: {}, contextUser: USER_CLAIRE, provider: badSecProv } as never,
                ResolveIsolation: ResolveSecondaryProviderPromptIsolation,
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(badPromptSpy).not.toHaveBeenCalled();

        const badDecSpy = vi.fn();
        await expect(
            ExecuteDecisionWithSecondaryIsolation({
                Runner: { ExecuteDecision: badDecSpy },
                Params: { prompt: PROMPT_ENTITY, questions: [], contextUser: USER_CLAIRE, provider: badSecProv } as never,
                ResolveIsolation: ResolveSecondaryProviderPromptIsolation,
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(badDecSpy).not.toHaveBeenCalled();

        // Direct AgentDecisionService.Ask & AgentPromptExecutionHelper.ExecutePrompt wiring check (Astra R12-H2 & R12-H4)
        const decSvc = new AgentDecisionService();
        const directDecSpy = vi.spyOn(AIDecisionRunner.prototype, 'ExecuteDecision').mockResolvedValue({
            success: true,
            Answers: {},
        });
        const askRes = await decSvc.Ask({
            State: 'ICF cellar temperature check',
            Questions: { q1: { Kind: 'Likelihood', Instructions: 'Is this urgent?' } },
            ContextUser: USER_CLAIRE,
            PromptName: PROMPT_ENTITY.Name,
            Provider: badSecProv,
        });
        expect(askRes.success).toBe(false);
        expect(askRes.errorMessage).toMatch(/secondary|vendor|model/i);
        expect(directDecSpy).not.toHaveBeenCalled();

        // Astra R12-H2: Disabled secondary decision prompt is refused before ExecuteDecision
        const disabledPromptProv = await setupSecondaryProvider({
            GlobalModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            SecondaryPromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }],
            ExtraSecondaryRows: {
                'MJ: AI Prompts': [{ ...PROMPT_ENTITY, Status: 'Disabled' }],
            },
        });
        const disabledAskRes = await decSvc.Ask({
            State: 'ICF cellar check',
            Questions: { q1: { Kind: 'Likelihood', Instructions: 'Is this urgent?' } },
            ContextUser: USER_CLAIRE,
            PromptName: PROMPT_ENTITY.Name,
            Provider: disabledPromptProv,
        });
        expect(disabledAskRes.success).toBe(false);
        expect(disabledAskRes.errorMessage).toMatch(/not found|disabled|active/i);
        expect(directDecSpy).not.toHaveBeenCalled();

        // Astra R12-H4: Conflicting Provider vs ExecutionScope.provider is refused before ExecuteDecision
        const conflictingScopeProv = {
            InstanceConnectionString: 'postgres://tenant-c-conflict.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        const conflictAskRes = await decSvc.Ask({
            State: 'ICF conflict test',
            Questions: { q1: { Kind: 'Likelihood', Instructions: 'Urgent?' } },
            ContextUser: USER_CLAIRE,
            PromptName: PROMPT_ENTITY.Name,
            Provider: badSecProv,
            ExecutionScope: { provider: conflictingScopeProv } as never,
        });
        expect(conflictAskRes.success).toBe(false);
        expect(conflictAskRes.errorMessage).toMatch(/conflicting providers/i);
        expect(directDecSpy).not.toHaveBeenCalled();
        directDecSpy.mockRestore();

        const execHelper = new AgentPromptExecutionHelper();
        const mockCtx = CreateMockAgentRunContext({
            ProviderToUse: badSecProv,
            ContextUser: USER_CLAIRE,
        } as never);
        await expect(
            execHelper.ExecutePrompt(mockCtx, { prompt: PROMPT_ENTITY, data: {}, contextUser: USER_CLAIRE } as never),
        ).rejects.toThrow(CanonGovernanceError);

        // 6. Opus L2 + L3 + Astra M2: narrow-only Isolation/RequirePlanMode/SearchScopeAccess/ArtifactCreationMode,
        //    secondary MJ: AI Agent Prompts resolution, and ResolveAgentHelperPluginsForRun provider threading!
        const parentAgentId = 'dd000000-0000-4000-8000-000000000001';
        const childAgentId = 'dd000000-0000-4000-8000-000000000002';
        const agentTypeId = 'dd000000-0000-4000-8000-000000000099';
        const cascadeCatalog = {
            Agents: [
                {
                    ID: parentAgentId,
                    Name: 'ICF Parent Strict Agent',
                    TypeID: agentTypeId,
                    Status: 'Active',
                    Isolation: 'Container',
                    RequirePlanMode: true,
                    SearchScopeAccess: 'None',
                    ArtifactCreationMode: 'Never',
                    Configuration: JSON.stringify({
                        helperPlugins: [{ seam: 'prompt', driverClass: 'ICFCustomPromptHelper' }],
                    }),
                },
                {
                    ID: childAgentId,
                    Name: 'ICF Child Attempted Widener',
                    BaseAgentID: parentAgentId,
                    TypeID: agentTypeId,
                    Status: 'Active',
                    Isolation: 'InProcess',
                    RequirePlanMode: false,
                    SearchScopeAccess: 'All',
                    ArtifactCreationMode: 'Always',
                },
            ],
            AgentTypes: [{ ID: agentTypeId, Name: 'Loop', SystemPromptID: null }],
            AgentPrompts: [
                { ID: 'ap-1', AgentID: childAgentId, PromptID: PROMPT_ID, ExecutionOrder: 1, Status: 'Active' },
            ],
            AgentActions: [],
        } as unknown as Parameters<typeof ResolveProviderScopedEffectiveAgentCascade>[1];
        const childAgent = (cascadeCatalog.Agents ?? [])[1]!;
        const effective = ResolveProviderScopedEffectiveAgentCascade(childAgent, cascadeCatalog);
        // Narrow-only invariant: child CANNOT weaken parent's Isolation='Container', RequirePlanMode=true, SearchScopeAccess='None', ArtifactCreationMode='Never'!
        expect(effective.Isolation).toBe('Container');
        expect(effective.RequirePlanMode).toBe(true);
        expect(effective.SearchScopeAccess).toBe('None');
        expect(effective.ArtifactCreationMode).toBe('Never');

        const effectivePrompts = ResolveProviderScopedEffectiveAgentPrompts(childAgentId, cascadeCatalog);
        expect(effectivePrompts.map((p) => p.PromptID)).toEqual([PROMPT_ID]);

        // Astra M2: ResolveAgentHelperPluginsForRun reads secondary provider's cascade rather than global AIEngine!
        const provM2 = await setupSecondaryProvider({
            GlobalModelVendors: [],
            SecondaryModelVendors: [],
            SecondaryPromptModels: [],
            ExtraSecondaryRows: {
                'MJ: AI Agents': cascadeCatalog.Agents as unknown[],
                'MJ: AI Agent Types': cascadeCatalog.AgentTypes as unknown[],
            },
        });
        const pluginsFromB = ResolveAgentHelperPluginsForRun(childAgent, undefined, provM2, USER_CLAIRE);
        expect(pluginsFromB.some((p) => p.driverClass === 'ICFCustomPromptHelper')).toBe(true);
    });

    it('Round 11 Waves B & C (Astra H5/H6/M3/M4/M5/M6/M7/M8): base catalog isolation, dreaming evidence scope & lease, multi-page mutation watermark, mid-dispatch abort unknown cost, replay D34 provenance & fingerprint, and MemoryManager cancellation', async () => {
        // 1. Astra H5: AgentPromptCatalogAndNarrowingHelper bypasses process-wide GetAgentBaseCatalog on secondary provider!
        const secAgentId = 'de000000-0000-4000-8000-000000000001';
        const getBaseSpy = vi.fn(() => ({
            subAgents: [{ ID: 'tenant-a-leaked-subagent', Name: 'Tenant A Secret Subagent' }],
            actions: [],
            agentTypes: [],
        }));
        const setBaseSpy = vi.fn();
        const provH5 = await setupSecondaryProvider({
            GlobalModelVendors: [],
            SecondaryModelVendors: [],
            SecondaryPromptModels: [],
            ExtraSecondaryRows: {
                'MJ: AI Agents': [
                    { ID: secAgentId, Name: 'ICF B Root', Status: 'Active', TypeID: 'at-b' },
                    { ID: 'de000000-0000-4000-8000-000000000002', Name: 'ICF B Subagent', ParentID: secAgentId, Status: 'Active', TypeID: 'at-b' },
                ],
                'MJ: AI Agent Types': [{ ID: 'at-b', Name: 'Loop' }],
                'MJ: Actions': [],
            },
        });
        Object.assign(AIEngine.Instance, {
            GetAgentBaseCatalog: getBaseSpy,
            SetAgentBaseCatalog: setBaseSpy,
            GetAutoActivatableSkillsForAgent: () => [],
            GetAgentSkills: () => [],
            GetClientToolsForAgent: () => [],
            Agents: [],
            AgentTypes: [],
            AgentActions: [],
            AgentPrompts: [],
            Actions: [],
            Skills: [],
        });
        const catalogHelper = new AgentPromptCatalogAndNarrowingHelper();
        const ctxH5 = CreateMockAgentRunContext({
            agent: { ID: secAgentId, Name: 'ICF B Root', TypeID: 'at-b' } as unknown as MJAIAgentEntityExtended,
            providerToUse: provH5,
            contextUser: USER_CLAIRE,
        });
        await catalogHelper.GatherPromptTemplateData(
            ctxH5,
            { ID: secAgentId, Name: 'ICF B Root', TypeID: 'at-b' } as unknown as MJAIAgentEntityExtended,
            USER_CLAIRE,
        );
        expect(getBaseSpy).not.toHaveBeenCalled();
        expect(setBaseSpy).not.toHaveBeenCalled();

        // 2. Astra H6: ValidateDreamingNoteEvidenceScope blocks user-private and entity-scoped note evidence from widening into shared pending notes!
        const notePrivateId = 'df000000-0000-4000-8000-000000000001';
        const noteEntityScopedId = 'df000000-0000-4000-8000-000000000002';
        const noteSharedId = 'df000000-0000-4000-8000-000000000003';
        const scopeAgentId = 'df000000-0000-4000-8000-0000000000aa';
        const scopeProvider = {
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Notes') {
                    const all = [
                        { ID: notePrivateId, AgentID: scopeAgentId, CompanyID: null, UserID: USER_CLAIRE.ID, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null },
                        { ID: noteEntityScopedId, AgentID: scopeAgentId, CompanyID: null, UserID: null, PrimaryScopeEntityID: 'ent-deals', PrimaryScopeRecordID: 'deal-99', SecondaryScopes: null },
                        { ID: noteSharedId, AgentID: scopeAgentId, CompanyID: null, UserID: null, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null },
                    ];
                    return { Success: true, Results: all.filter((r) => !q.ExtraFilter || q.ExtraFilter.toLowerCase().includes(r.ID.toLowerCase())) };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const privateToShared = await ValidateDreamingNoteEvidenceScope({
            Sources: [{ Kind: 'Note', NoteID: notePrivateId, TrustTier: 'Verified Active' }],
            TargetAgentID: scopeAgentId,
            TargetUserID: null,
            ContextUser: USER_CLAIRE,
            Provider: scopeProvider,
        });
        expect(privateToShared.Eligible).toBe(false);
        const entityScopedToShared = await ValidateDreamingNoteEvidenceScope({
            Sources: [{ Kind: 'Note', NoteID: noteEntityScopedId, TrustTier: 'Verified Active' }],
            TargetAgentID: scopeAgentId,
            TargetUserID: null,
            ContextUser: USER_CLAIRE,
            Provider: scopeProvider,
        });
        expect(entityScopedToShared.Eligible).toBe(false);
        const sharedToUser = await ValidateDreamingNoteEvidenceScope({
            Sources: [{ Kind: 'Note', NoteID: noteSharedId, TrustTier: 'Verified Active' }],
            TargetAgentID: scopeAgentId,
            TargetUserID: USER_CLAIRE.ID,
            ContextUser: USER_CLAIRE,
            Provider: scopeProvider,
        });
        expect(sharedToUser.Eligible).toBe(true);

        // 3. Astra M8: AcquireDreamingScopeLease blocks overlapping automatic dreaming on same (Provider, AgentID, CompanyID, UserID) regardless of GraphName!
        const leaseProvider = {
            InstanceConnectionString: 'postgres://lease-m8.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        const lease1 = await AcquireDreamingScopeLease({
            AgentID: scopeAgentId,
            CompanyID: null,
            UserID: null,
            ScopedUserTag: 'shared',
            ContextUser: USER_CLAIRE,
            Provider: leaseProvider,
        });
        expect(lease1.Acquired).toBe(true);
        const lease2 = await AcquireDreamingScopeLease({
            AgentID: scopeAgentId,
            CompanyID: null,
            UserID: null,
            ScopedUserTag: 'shared',
            ContextUser: USER_CLAIRE,
            Provider: leaseProvider,
        });
        expect(lease2.Acquired).toBe(false);
        lease1.Release();
        const lease3 = await AcquireDreamingScopeLease({
            AgentID: scopeAgentId,
            CompanyID: null,
            UserID: null,
            ScopedUserTag: 'shared',
            ContextUser: USER_CLAIRE,
            Provider: leaseProvider,
        });
        expect(lease3.Acquired).toBe(true);
        lease3.Release();

        // 4. Astra M7: Multi-page mutation pass preserves MutationPassStartIso (ms:) across page 1 -> page 2 without advancing mwm prematurely!
        const mutNotes3: DreamingNoteRow[] = [
            { ID: 'e7000000-0000-4000-8000-000000000001', AgentID: scopeAgentId, Note: 'ICF edited rule 1', Type: 'Fact', Status: 'Active', UserID: null, CompanyID: null, __mj_CreatedAt: '2026-05-01T00:00:00.000Z', __mj_UpdatedAt: '2026-06-02T01:00:00.000Z' },
            { ID: 'e7000000-0000-4000-8000-000000000002', AgentID: scopeAgentId, Note: 'ICF edited rule 2', Type: 'Fact', Status: 'Active', UserID: null, CompanyID: null, __mj_CreatedAt: '2026-05-01T00:01:00.000Z', __mj_UpdatedAt: '2026-06-02T02:00:00.000Z' },
            { ID: 'e7000000-0000-4000-8000-000000000003', AgentID: scopeAgentId, Note: 'ICF edited rule 3', Type: 'Fact', Status: 'Active', UserID: null, CompanyID: null, __mj_CreatedAt: '2026-05-01T00:02:00.000Z', __mj_UpdatedAt: '2026-06-02T03:00:00.000Z' },
        ];
        const anchorBase: DreamingNoteRow = {
            ID: 'e7000000-0000-4000-8000-000000000099', AgentID: scopeAgentId, Note: 'ICF baseline anchor', Type: 'Fact', Status: 'Active', UserID: null, CompanyID: null, __mj_CreatedAt: '2026-05-01T00:00:00.000Z', __mj_UpdatedAt: '2026-05-01T00:00:00.000Z',
        };
        const m7PriorTag = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            CompletedNoteWatermark: { CreatedAtIso: '2026-06-01T00:00:00.000Z', ID: anchorBase.ID },
            CompletedMutationWatermark: { CreatedAtIso: '2026-06-01T00:00:00.000Z', ID: '00000000-0000-4000-8000-000000000000' },
            NoteContentHashes: new Map(
                mutNotes3.map((n) => [ShortDreamingNoteKey(n.ID), ComputeDreamingNoteContentHash({ ...n, Note: `Prior unedited ${n.ID}` })]),
            ),
        });
        let storedCycleTag = m7PriorTag;
        let mutationCallIndex = 0;
        const observedPage2Filters: string[] = [];
        const sysUserM7 = { ID: '00000000-0000-4000-8000-000000000000', Name: 'System', Type: 'System', IsActive: true } as unknown as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUserM7);
        const m7Rc = [...mutNotes3, anchorBase].map((n, idx) => ({
            RecordID: n.ID,
            UserID: idx % 2 === 0 ? USER_CLAIRE.ID : USER_READER.ID,
            Type: 'Create',
        }));
        const m7Users = [
            { ID: USER_CLAIRE.ID, Name: 'Claire Dubois', Type: 'User', IsActive: true },
            { ID: USER_READER.ID, Name: 'Henri Laurent', Type: 'User', IsActive: true },
        ];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return { Success: true, Results: [{ ID: 'cyc-m7', AgentSummary: storedCycleTag, __mj_CreatedAt: '2026-06-01T00:00:00.000Z' }] };
                }
                if (q.EntityName === 'MJ: Record Changes') {
                    return { Success: true, Results: m7Rc };
                }
                if (q.EntityName === 'MJ: Users') {
                    return { Success: true, Results: m7Users };
                }
                if (q.EntityName === 'MJ: AI Agent Notes') {
                    if (q.ExtraFilter?.includes('__mj_UpdatedAt')) {
                        mutationCallIndex++;
                        if (mutationCallIndex === 1) {
                            return { Success: true, Results: mutNotes3 };
                        }
                        observedPage2Filters.push(q.ExtraFilter ?? '');
                        return { Success: true, Results: [mutNotes3[2]] };
                    }
                    if (q.OrderBy?.includes('DESC')) return { Success: true, Results: [anchorBase] };
                    if (q.ExtraFilter?.includes('__mj_CreatedAt')) return { Success: true, Results: [] };
                    return { Success: true, Results: [anchorBase] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const pass1 = await SampleDreamingCandidatesFromDatabase({
            AgentID: scopeAgentId,
            MaxSamples: 20,
            MaxScanRows: 2,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: USER_CLAIRE,
            Provider: scopeProvider,
        });
        expect(pass1.MutationsLimitHit).toBe(true);
        expect(pass1.MutationPassStartIso).toBe('2026-06-01T00:00:00.000Z');
        // Persist page-1 checkpoint with MutationPassStartIso and unchanged CompletedMutationWatermark -> pass 2 uses ms: (06-01), NOT 06-02T02:00!
        storedCycleTag = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: pass1.ContentFingerprint,
            CompletedSignatures: [],
            CompletedNoteWatermark: pass1.PriorCompletedNoteWatermark,
            CompletedMutationWatermark: pass1.PriorCompletedMutationWatermark,
            MutationScanCursor: pass1.NextMutationScanCursor,
            MutationPassStartIso: pass1.MutationPassStartIso,
            NoteContentHashes: pass1.NoteContentHashes,
            Partial: true,
        });
        const pass2 = await SampleDreamingCandidatesFromDatabase({
            AgentID: scopeAgentId,
            MaxSamples: 20,
            MaxScanRows: 2,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: USER_CLAIRE,
            Provider: scopeProvider,
        });
        expect(pass2.Samples.length).toBeGreaterThan(0);
        expect(observedPage2Filters[0]).toContain('2026-06-02T02:00:00.000Z');
        expect(pass2.MutationPassStartIso).toBe('2026-06-01T00:00:00.000Z');

        // 5. Astra M5: Mid-dispatch AbortSignal in ExecuteLearningManagedPrompt wraps into LearningPromptExecutionError with HasUnknownCost=true!
        const m5Ctrl = new AbortController();
        const m5Prov = { InstanceConnectionString: 'postgres://primary-m5.invalid/mj' } as unknown as IMetadataProvider;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: m5Prov,
            Prompts: [PROMPT_ENTITY],
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active' }],
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM')],
            PromptModels: [{ PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' }],
            Configurations: [],
        } as unknown as AIEngine);
        let caughtM5: unknown;
        try {
            await ExecuteLearningManagedPrompt({
                Prompt: PROMPT_ENTITY,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: m5Prov,
                ModelID: MODEL_GPT_ID,
                AbortSignal: m5Ctrl.signal,
                RunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async () => {
                            m5Ctrl.abort();
                            throw new Error('HTTP stream aborted mid-dispatch');
                        }),
                    }) as unknown as AIPromptRunner,
                ContextLabel: 'r11-m5-abort',
            });
        } catch (err: unknown) {
            caughtM5 = err;
        }
        expect(caughtM5).toBeInstanceOf(LearningPromptExecutionError);
        expect((caughtM5 as LearningPromptExecutionError).HasUnknownCost).toBe(true);

        // 6. Astra M3 + R12-M7 / Opus R12-L5: Replay D34 reads immutable MJ: AI Prompt Runs.VendorID over mutable payload,
        //    refuses multi-vendor model without provenance, and NEVER falls back to falsifierPromptRunId when synthesizerPromptRunId is missing!
        const prProvenanceId = 'e3000000-0000-4000-8000-000000000001';
        const prMissingSynthId = 'e3000000-0000-4000-8000-000000000002';
        const prFalsifierId = 'e3000000-0000-4000-8000-000000000003';
        const provM3 = {
            InstanceConnectionString: 'postgres://primary-m3.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provM3,
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
        } as unknown as AIEngine);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Prompt Runs') {
                    const filter = (q.ExtraFilter ?? '').toLowerCase();
                    const allRuns = [
                        { ID: prProvenanceId, VendorID: VENDOR_AZURE_ID, ModelID: MODEL_GPT_ID },
                        { ID: prFalsifierId, VendorID: VENDOR_OPENAI_ID, ModelID: MODEL_GPT_ID },
                    ];
                    return {
                        Success: true,
                        Results: allRuns.filter((r) => filter.includes(r.ID.toLowerCase())),
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        // Opus R15-H8: Multi-vendor proposing model ALWAYS excludes ALL inference vendors (Azure + OpenAI)
        // so sibling-vendor self-judging is impossible; single-vendor legacy wrapper fails closed on multi-vendor!
        const multiVendorExcluded = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-m3-1',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: JSON.stringify({ synthesizerPromptRunId: prProvenanceId }),
                ProposedPayload: JSON.stringify({ proposingVendorName: 'OpenAI' }),
            },
            USER_CLAIRE,
            provM3,
        );
        expect(multiVendorExcluded).toContain('Azure');
        expect(multiVendorExcluded).toContain('OpenAI');
        await expect(
            ResolveAuthoritativeProposingVendorForReplay(
                {
                    ID: 'prop-m3-1',
                    ProposingModelID: MODEL_GPT_ID,
                    GeneratorMetadata: JSON.stringify({ synthesizerPromptRunId: prProvenanceId }),
                    ProposedPayload: JSON.stringify({ proposingVendorName: 'OpenAI' }),
                },
                USER_CLAIRE,
                provM3,
            ),
        ).rejects.toThrow(CanonGovernanceError);

        // Astra R12-M7 / Opus R12-L5: Missing synthesizer prompt run + surviving falsifier prompt run MUST fail closed
        // and NEVER attribute the falsifier's vendor as the proposing vendor!
        await expect(
            ResolveAuthoritativeProposingVendorForReplay(
                {
                    ID: 'prop-r12-m7-missing-synth',
                    ProposingModelID: MODEL_GPT_ID,
                    GeneratorMetadata: JSON.stringify({
                        synthesizerPromptRunId: prMissingSynthId,
                        falsifierPromptRunId: prFalsifierId,
                    }),
                    ProposedPayload: '{}',
                },
                USER_CLAIRE,
                provM3,
            ),
        ).rejects.toThrow(CanonGovernanceError);

        await expect(
            ResolveAuthoritativeProposingVendorForReplay(
                {
                    ID: 'prop-m3-ambig',
                    ProposingModelID: MODEL_GPT_ID,
                    GeneratorMetadata: null,
                    ProposedPayload: '{}',
                },
                USER_CLAIRE,
                provM3,
            ),
        ).rejects.toThrow(CanonGovernanceError);

        // 7. Astra M4: VerifyProposalByReplay refuses stamping stale verification evidence if proposal Claim changed mid-replay!
        const origProposal = {
            ID: 'prop-m4-fp',
            ProposalType: 'Create Canon Concept',
            Title: 'ICF Cave Humidity',
            Claim: 'Original claim 90% RH',
            Rationale: 'Verified',
            ProblemKey: 'icf:humidity',
            ProposedPayload: '{"humidity":90}',
            TargetAgentID: null,
            CompanyID: null,
            UserID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: null,
            AppliedSkillID: null,
            AppliedEntityID: null,
            AppliedRecordID: null,
            ProposingModelID: null,
            Save: vi.fn(async () => true),
        } as unknown as Parameters<typeof VerifyProposalByReplay>[0]['Proposal'];
        const mutatedReload = { ...origProposal, Claim: 'TAMPERED CLAIM 10% RH' } as unknown as typeof origProposal;
        expect(ComputeCanonReplayProposalFingerprint(origProposal)).not.toBe(ComputeCanonReplayProposalFingerprint(mutatedReload));
        await expect(
            VerifyProposalByReplay({
                Proposal: origProposal,
                CandidateConceptText: 'Original claim 90% RH',
                Trials: [{ TrialID: 't1', Question: 'What humidity?' }],
                Responder: {
                    ProduceAnswer: async () => ({ Answer: '90% RH', ModelID: MODEL_GPT_ID, Vendor: 'OpenAI', CostUSD: 0.01 }),
                },
                Judge: {
                    JudgePair: async ({ Order }) => ({
                        Winner: Order === 'AB' ? 'A' : 'B',
                        Rationale: 'Better',
                        JudgeModelID: MODEL_CLAUDE_ID,
                        JudgeVendor: 'Anthropic',
                        CostUSD: 0.01,
                    }),
                },
                ReloadAndVerifyBeforeSave: async () => mutatedReload,
                ContextUser: USER_CLAIRE,
            }),
        ).rejects.toThrow(/content\/targets changed/i);
        expect(mutatedReload.Save).not.toHaveBeenCalled();

        // 8. Astra M6: MemoryManagerAgent stops cleanly when CancellationToken is aborted without executing extraction LLM prompts!
        const mmCtrl = new AbortController();
        mmCtrl.abort();
        const mmAgent = new MemoryManagerAgent();
        const extractNotesSpy = vi.spyOn(
            mmAgent as unknown as { extractNotesFromConversations: () => Promise<unknown[]> },
            'extractNotesFromConversations',
        );
        vi.spyOn(
            mmAgent as unknown as { getLastRunTime: () => Promise<Date | null> },
            'getLastRunTime',
        ).mockResolvedValue(null);
        vi.spyOn(
            mmAgent as unknown as { getLastMaintenanceRunTime: () => Promise<Date | null> },
            'getLastMaintenanceRunTime',
        ).mockResolvedValue(null);
        vi.spyOn(
            mmAgent as unknown as { loadAgentsUsingMemory: () => Promise<Array<{ ID: string; Name: string }>> },
            'loadAgentsUsingMemory',
        ).mockResolvedValue([{ ID: scopeAgentId, Name: 'ICF Memory Agent' }]);
        vi.spyOn(
            mmAgent as unknown as { createRunStep: () => Promise<null> },
            'createRunStep',
        ).mockResolvedValue(null);
        vi.spyOn(
            mmAgent as unknown as { loadConversationsWithNewActivity: () => Promise<Array<{ conversationId: string; messages: Array<{ id: string; role: string; message: string; createdAt: Date }> }>> },
            'loadConversationsWithNewActivity',
        ).mockResolvedValue([{ conversationId: 'conv-1', messages: [{ id: 'm1', role: 'user', message: 'ICF note', createdAt: new Date() }] }]);
        vi.spyOn(
            mmAgent as unknown as { loadHighValueAgentRuns: () => Promise<unknown[]> },
            'loadHighValueAgentRuns',
        ).mockResolvedValue([]);
        vi.spyOn(
            mmAgent as unknown as { loadInstructiveFailedAgentRuns: () => Promise<unknown[]> },
            'loadInstructiveFailedAgentRuns',
        ).mockResolvedValue([]);
        Object.assign(AIEngine.Instance, { Config: vi.fn(async () => undefined), AgentTypes: [] });
        const mmLoopRes = await (
            mmAgent as unknown as {
                executeAgentInternal: (
                    p: Record<string, unknown>,
                    c: Record<string, unknown>,
                ) => Promise<{ finalStep: { step: string; message?: string } }>;
            }
        ).executeAgentInternal(
            {
                agent: { ID: 'ag-mm', Name: 'Memory Manager' },
                contextUser: USER_CLAIRE,
                conversationMessages: [],
                cancellationToken: mmCtrl.signal,
            },
            {},
        );
        expect(mmLoopRes.finalStep.step).toBe('Failed');
        expect(mmLoopRes.finalStep.message ?? '').toMatch(/cancelled by AbortSignal/i);
        expect(extractNotesSpy).not.toHaveBeenCalled();
    });

    it('Round 13 Hardening (Opus H2, Astra H1/H2/H4/M2/M6/L1): mandatory Specific override guard, case-sensitive APIName & BaseURL parity, isolated conversation naming, secondary file/artifact policy, multi-vendor replay exclusion & proposerPromptRunId attribution, and original-error preservation', async () => {
        const provPrimary = {
            InstanceConnectionString: 'postgres://primary-r13-a.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        const provB = {
            InstanceConnectionString: `postgres://secondary-r13-b-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;

        const primaryMultiVendorCatalog = {
            Loaded: true,
            ProviderToUse: provPrimary,
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }],
            Vendors: [
                { ID: VENDOR_OPENAI_ID, Name: 'OpenAI', Status: 'Active', IsActive: true },
                { ID: VENDOR_AZURE_ID, Name: 'Azure OpenAI', Status: 'Active', IsActive: true },
            ],
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                {
                    ID: 'mv-gpt-openai-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_OPENAI_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'OpenAILLM',
                    APIName: 'GPT-4o-Prod',
                    ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://primary-a.invalid/v1' } } }),
                },
                {
                    ID: 'mv-gpt-azure-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_AZURE_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'AzureLLM',
                    APIName: 'gpt-4o-azure',
                },
            ],
            Prompts: [PROMPT_ENTITY],
            PromptModels: [],
            Configurations: [],
        } as unknown as AIEngine;
        const aiEngineSpy = vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(primaryMultiVendorCatalog);

        // 1. Astra R13-H1: Explicit ModelID override MUST STILL fail closed when SelectionStrategy='Specific' & RequireSpecificModels=true has 0 active prompt models!
        const specificPrompt = {
            ...PROMPT_ENTITY,
            SelectionStrategy: 'Specific',
            RequireSpecificModels: true,
            Status: 'Active',
        } as unknown as MJAIPromptEntityExtended;
        const catalogNoPromptModels = {
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }],
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                {
                    ID: 'mv-gpt-openai-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_OPENAI_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'OpenAILLM',
                    APIName: 'GPT-4o-Prod',
                    ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://primary-a.invalid/v1' } } }),
                },
            ],
            Prompts: [specificPrompt],
            PromptModels: [],
            Configurations: [],
        };
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: specificPrompt,
                Provider: provB,
                AIEngineCatalog: catalogNoPromptModels as never,
                IsSecondaryProvider: true,
                ModelID: MODEL_GPT_ID,
            }),
        ).toThrow(CanonGovernanceError);

        // 2. Astra R13-H2 (R14 strengthened fixture: IDENTICAL eligible vendor bindings on primary & secondary
        //    so rejection proves exact APIName case parity and OpenAICompatible BaseURL parity — not an extra vendor!):
        const defaultPrompt = { ...PROMPT_ENTITY, SelectionStrategy: 'Default', RequireSpecificModels: false, Status: 'Active' } as unknown as MJAIPromptEntityExtended;
        aiEngineSpy.mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }],
            Vendors: [{ ID: VENDOR_OPENAI_ID, Name: 'OpenAI', Status: 'Active', IsActive: true }],
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                {
                    ID: 'mv-gpt-openai-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_OPENAI_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'OpenAILLM',
                    APIName: 'GPT-4o-Prod',
                    ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://primary-a.invalid/v1' } } }),
                },
            ],
            Prompts: [defaultPrompt],
            PromptModels: [],
            Configurations: [],
        } as unknown as AIEngine);
        // Control: identical APIName + BaseURL succeeds!
        expect(
            ResolveAndValidateProviderPromptOverride({
                Prompt: defaultPrompt,
                Provider: provB,
                AIEngineCatalog: { ...catalogNoPromptModels, Prompts: [defaultPrompt] } as never,
                IsSecondaryProvider: true,
                ModelID: MODEL_GPT_ID,
            }).ModelID,
        ).toBe(MODEL_GPT_ID);

        const catalogCaseMismatch = {
            ...catalogNoPromptModels,
            Prompts: [defaultPrompt],
            ModelVendors: [
                {
                    ID: 'mv-gpt-openai-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_OPENAI_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'OpenAILLM',
                    APIName: 'gpt-4o-prod', // lowercase mismatch vs primary 'GPT-4o-Prod'
                    ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://primary-a.invalid/v1' } } }),
                },
            ],
        };
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: defaultPrompt,
                Provider: provB,
                AIEngineCatalog: catalogCaseMismatch as never,
                IsSecondaryProvider: true,
                ModelID: MODEL_GPT_ID,
            }),
        ).toThrow(/DriverClass\/APIName\/configuration mismatch/i);

        const catalogDivergentBaseUrl = {
            ...catalogNoPromptModels,
            Prompts: [defaultPrompt],
            ModelVendors: [
                {
                    ID: 'mv-gpt-openai-1',
                    ModelID: MODEL_GPT_ID,
                    VendorID: VENDOR_OPENAI_ID,
                    Status: 'Active',
                    TypeID: VTYPE_INFERENCE_ID,
                    DriverClass: 'OpenAILLM',
                    APIName: 'GPT-4o-Prod',
                    ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://tenant-b-private.invalid/v1' } } }),
                },
            ],
        };
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: defaultPrompt,
                Provider: provB,
                AIEngineCatalog: catalogDivergentBaseUrl as never,
                IsSecondaryProvider: true,
                ModelID: MODEL_GPT_ID,
            }),
        ).toThrow(/DriverClass\/APIName\/configuration mismatch/i);
        aiEngineSpy.mockReturnValue(primaryMultiVendorCatalog);

        // 3. Astra R13-M2 & R14-L1/H3: ResolveProviderScopedEffectiveAgentCascade walks BaseAgentID inheritance
        //    (NOT ParentID!), defaults omitted AcceptUnregisteredFiles to false (matching primary), and narrows PayloadDownstreamPaths!
        const baseAgId = 'b1300000-0000-4000-8000-000000000001';
        const derivedAgId = 'b1300000-0000-4000-8000-000000000002';
        const artTypeBId = 'b1300000-0000-4000-8000-000000000099';
        const derivedAgentRow = {
            ID: derivedAgId,
            BaseAgentID: baseAgId,
            AcceptUnregisteredFiles: null,
            DefaultArtifactTypeID: artTypeBId,
            PayloadDownstreamPaths: JSON.stringify(['icf.cellar', 'icf.secret']),
        };
        const effProps = ResolveProviderScopedEffectiveAgentCascade(
            derivedAgentRow as never,
            {
                Agents: [
                    {
                        ID: baseAgId,
                        BaseAgentID: null,
                        AcceptUnregisteredFiles: false,
                        DefaultArtifactTypeID: null,
                        PayloadDownstreamPaths: JSON.stringify(['icf.cellar']),
                    },
                    derivedAgentRow,
                ] as never,
                AgentConfigurations: [],
            },
        );
        expect(effProps.AcceptUnregisteredFiles).toBe(false);
        expect(effProps.DefaultArtifactTypeID).toBe(artTypeBId);
        expect(effProps.PayloadDownstreamPaths).toEqual(['icf.cellar']);
        const omittedAcceptProps = ResolveProviderScopedEffectiveAgentCascade(
            { ID: 'b1300000-0000-4000-8000-000000000009', BaseAgentID: null } as never,
            { Agents: [{ ID: 'b1300000-0000-4000-8000-000000000009', BaseAgentID: null }] as never, AgentConfigurations: [] },
        );
        expect(omittedAcceptProps.AcceptUnregisteredFiles).toBe(false);

        // 4. Astra R13-H4: GenerateIsolatedConversationName skips cleanly when secondary catalog has no naming prompt (never calling primary!)
        const ensureSecondarySpy = vi.fn(async () => ({ Prompts: [] }));
        const resolveIsolationSpy = vi.fn(async () => {
            throw new Error('Must not run isolation when secondary has no Name Conversation prompt');
        });
        const isolatedName = await GenerateIsolatedConversationName({
            Provider: provB,
            ContextUser: USER_CLAIRE,
            UserMessage: 'ICF Comté aging note question',
            EnsureSecondaryCatalog: ensureSecondarySpy,
            ResolveCatalogAndIsolation: resolveIsolationSpy,
        });
        expect(ensureSecondarySpy).toHaveBeenCalledTimes(1);
        expect(ensureSecondarySpy).toHaveBeenCalledWith(provB, USER_CLAIRE);
        expect(resolveIsolationSpy).not.toHaveBeenCalled();
        expect(isolatedName).toBeNull();

        // 5. Astra R13-L1: Failed secondary prompt execution with partial/missing model metadata preserves original upstream error!
        const failRv = async (q: Query) => {
            if (q.EntityName === 'MJ: AI Prompts') return { Success: true, Results: [defaultPrompt] };
            if (q.EntityName === 'MJ: AI Models') return { Success: true, Results: [{ ID: MODEL_GPT_ID, Name: 'GPT', Status: 'Active', IsActive: true }] };
            if (q.EntityName === 'MJ: AI Vendors') return { Success: true, Results: VENDOR_ROWS };
            if (q.EntityName === 'MJ: AI Vendor Type Definitions') return { Success: true, Results: VENDOR_TYPE_DEFS };
            if (q.EntityName === 'MJ: AI Model Vendors') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'mv-gpt-openai-1',
                            ModelID: MODEL_GPT_ID,
                            VendorID: VENDOR_OPENAI_ID,
                            Status: 'Active',
                            TypeID: VTYPE_INFERENCE_ID,
                            DriverClass: 'OpenAILLM',
                            APIName: 'GPT-4o-Prod',
                            ModelConfiguration: JSON.stringify({ LLM: { OpenAICompatible: { BaseURL: 'https://primary-a.invalid/v1' } } }),
                        },
                        {
                            ID: 'mv-gpt-azure-1',
                            ModelID: MODEL_GPT_ID,
                            VendorID: VENDOR_AZURE_ID,
                            Status: 'Active',
                            TypeID: VTYPE_INFERENCE_ID,
                            DriverClass: 'AzureLLM',
                            APIName: 'gpt-4o-azure',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: failRv,
            RunViews: (qs: Query[]) => Promise.all(qs.map(failRv)),
        } as unknown as RunView);
        await expect(
            ExecuteLearningManagedPrompt({
                Prompt: defaultPrompt,
                Data: {},
                ContextUser: USER_CLAIRE,
                Provider: provB,
                ModelID: MODEL_GPT_ID,
                VendorID: VENDOR_OPENAI_ID,
                RunnerFactory: () =>
                    ({
                        ExecutePrompt: vi.fn(async () => ({
                            success: false,
                            errorMessage: 'Upstream provider gateway timed out after 30s',
                            // Partial/absent model/vendor metadata on failed run
                            promptRun: { ID: 'pr-timeout-1' },
                        })),
                        PreviewModelSelection: () => [],
                    }) as unknown as AIPromptRunner,
                ContextLabel: 'r13-l1-preserve-timeout',
            }),
        ).rejects.toThrow(/Upstream provider gateway timed out after 30s/);

        // 6. Opus R13-H2 / Astra R13-M6: ResolveExcludedProposingVendorsForReplay reads `proposerPromptRunId`,
        //    excludes ALL active inference vendors for unattributed multi-vendor graph proposals, and fails closed
        //    when explicit author run metadata cannot be verified!
        const runIdAuthor = 'b1300000-0000-4000-8000-000000000701';
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Prompt Runs' && q.ExtraFilter?.includes(runIdAuthor)) {
                    return { Success: true, Results: [{ ID: runIdAuthor, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID }] };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (qs: Query[]) => qs.map(() => ({ Success: true, Results: [] }))),
        } as unknown as RunView);

        // 6a. Harness Refiner `proposerPromptRunId` validates author run AND (Opus R15-H8) excludes ALL inference vendors of ProposingModelID!
        const attributedVendors = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-r13-1',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: JSON.stringify({ proposerPromptRunId: runIdAuthor }),
            } as never,
            USER_CLAIRE,
            provPrimary,
        );
        expect(attributedVendors.sort()).toEqual(['Azure OpenAI', 'OpenAI']);

        // 6b. Unattributed graph proposal on a multi-vendor model excludes ALL active inference vendors (instead of throwing MODEL_SEPARATION_VIOLATION!)
        const unattributedVendors = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-r13-2',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: null,
            } as never,
            USER_CLAIRE,
            provPrimary,
        );
        expect(unattributedVendors.sort()).toEqual(['Azure OpenAI', 'OpenAI']);

        // 6c. Opus R14-M1 + Astra R14-H8:
        //     (i) Non-system caller blocked by RLS on MJ: AI Prompt Runs STILL resolves author run via system user!
        const sysUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner' } as unknown as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const rlsPromptRunId = 'b1300000-0000-4000-8000-000000000702';
        const mismatchedModelRunId = 'b1300000-0000-4000-8000-000000000703';
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query, actor?: UserInfo) => {
                if (q.EntityName === 'MJ: AI Prompt Runs') {
                    // Only system user can see rlsPromptRunId (simulating shipped prompt-run RLS for UI/Developer users!)
                    if (q.ExtraFilter?.includes(rlsPromptRunId)) {
                        return actor?.ID === sysUser.ID
                            ? { Success: true, Results: [{ ID: rlsPromptRunId, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID }] }
                            : { Success: true, Results: [] };
                    }
                    if (q.ExtraFilter?.includes(mismatchedModelRunId)) {
                        return { Success: true, Results: [{ ID: mismatchedModelRunId, ModelID: MODEL_CLAUDE_ID, VendorID: VENDOR_OPENAI_ID }] };
                    }
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (qs: Query[]) => qs.map(() => ({ Success: true, Results: [] }))),
        } as unknown as RunView);

        const rlsResolved = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-r14-rls',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: JSON.stringify({ proposingPromptRunId: rlsPromptRunId }),
            } as never,
            USER_CLAIRE,
            provPrimary,
        );
        expect(rlsResolved.sort()).toEqual(['Azure OpenAI', 'OpenAI']);

        //     (ii) Purged author run (not found even as system user) conservatively excludes ALL model inference vendors!
        const purgedResolved = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-r14-purged',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: JSON.stringify({ proposerPromptRunId: 'b1300000-0000-4000-8000-000000000999' }),
            } as never,
            USER_CLAIRE,
            provPrimary,
        );
        expect(purgedResolved.sort()).toEqual(['Azure OpenAI', 'OpenAI']);

        //     (iii) Tampered ExplicitVendorName CANNOT narrow exclusions away from the model's real inference vendors!
        const spoofedVendorResolved = await ResolveExcludedProposingVendorsForReplay(
            {
                ID: 'prop-r14-spoof',
                ProposingModelID: MODEL_GPT_ID,
                GeneratorMetadata: JSON.stringify({ proposingVendorName: 'UnrelatedSpoofedVendor' }),
            } as never,
            USER_CLAIRE,
            provPrimary,
        );
        expect(spoofedVendorResolved).toContain('OpenAI');
        expect(spoofedVendorResolved).toContain('Azure OpenAI');

        //     (iv) Persisted prompt run whose ModelID contradicts ProposingModelID fails closed!
        await expect(
            ResolveExcludedProposingVendorsForReplay(
                {
                    ID: 'prop-r14-mismatch',
                    ProposingModelID: MODEL_GPT_ID,
                    GeneratorMetadata: JSON.stringify({ proposerPromptRunId: mismatchedModelRunId }),
                } as never,
                USER_CLAIRE,
                provPrimary,
            ),
        ).rejects.toThrow(CanonGovernanceError);
    });

    it('Round 14 Hardening (Astra H1/H2/H3/M1/M3/M4/M6, Opus H1/L1/L7): secondary memory isolation, Flow sub-agent/preset/client-tool/payload-path isolation, missing secondary Actions fail-closed, root prompt drift rejection, and Draft replay parity', async () => {
        const provPrimary = {
            InstanceConnectionString: 'postgres://primary-r14-all.invalid/mj',
            EntityByName: (n: string) => ({ ID: n, Name: n }),
        } as unknown as IMetadataProvider;
        const provB = {
            InstanceConnectionString: `postgres://secondary-r14-all-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => (n === 'MJ: Actions' ? null : { ID: n, Name: n }),
        } as unknown as IMetadataProvider;

        const parentBId = 'b1400000-0000-4000-8000-000000000001';
        const subBId = 'b1400000-0000-4000-8000-000000000002';
        const primaryOnlySubId = 'b1400000-0000-4000-8000-000000000009';
        const presetBConfigId = 'b1400000-0000-4000-8000-000000000033';
        const toolDefBId = 'b1400000-0000-4000-8000-000000000044';
        const rootPromptId = 'b1400000-0000-4000-8000-000000000055';
        const authTplId = 'b1400000-0000-4000-8000-000000000056';
        const staleTplId = 'b1400000-0000-4000-8000-000000000057';

        const subAgentB = {
            ID: subBId,
            Name: 'ICF Cellar Specialist B',
            Description: 'Secondary-only sub-agent',
            Status: 'Active',
            ParentID: null,
            BaseAgentID: 'b1400000-0000-4000-8000-000000000099', // intentionally missing secondary ancestor
            ExecutionMode: 'Sequential',
            ExecutionOrder: 1,
        } as unknown as MJAIAgentEntityExtended;
        const parentAgentB = {
            ID: parentBId,
            Name: 'ICF Coordinator B',
            Status: 'Active',
            ParentID: null,
            BaseAgentID: null,
        } as unknown as MJAIAgentEntityExtended;

        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Agents: [{ ID: primaryOnlySubId, Name: 'Tenant A Secret Sub', Status: 'Active', ParentID: parentBId }],
            AgentNotes: [
                {
                    ID: 'note-primary-secret-1',
                    AgentID: parentBId,
                    UserID: null,
                    CompanyID: null,
                    Status: 'Active',
                    Note: 'TENANT_A_CONFIDENTIAL_FORMULA',
                    Type: 'Preference',
                },
            ],
            AgentExamples: [],
            AgentNoteTypes: [{ ID: 'nt-a', Name: 'Preference', Priority: 1 }],
            AgentSteps: [],
            AgentRelationships: [],
            GetAgentSteps: () => [{ ID: 'step-a', AgentID: parentBId, StepType: 'Sub-Agent', SubAgentID: primaryOnlySubId, Status: 'Active' }],
            GetSubAgents: () => [{ ID: primaryOnlySubId, Name: 'Tenant A Secret Sub', Status: 'Active' }],
            GetClientToolsForAgent: () => [{ ID: 'td-a', Name: 'TenantAPrimaryTool', Description: 'Secret A tool' }],
            GetAgentConfigurationPresets: () => [{ ID: 'pr-a', AgentID: subBId, Name: 'PrimaryOnlyPreset', Status: 'Active', AIConfigurationID: 'cfg-a' }],
            FindActiveAgentConfigurationPreset: () => ({ ID: 'pr-a', AgentID: subBId, Name: 'PrimaryOnlyPreset', Status: 'Active', AIConfigurationID: 'cfg-a' }),
            GetAgentInheritanceChain: () => [subAgentB],
        } as unknown as AIEngine);

        vi.spyOn(ActionEngineBase, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Actions: [{ ID: 'act-primary-only', Name: 'Tenant A Secret Action', Status: 'Active' }],
            ActionParams: [{ ID: 'ap-primary-only', ActionID: 'act-primary-only', Name: 'SecretParam' }],
        } as unknown as ActionEngineBase);
        vi.spyOn(ActionEngineServer, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Actions: [{ ID: 'act-primary-only', Name: 'Tenant A Secret Action', Status: 'Active' }],
            ActionParams: [{ ID: 'ap-primary-only', ActionID: 'act-primary-only', Name: 'SecretParam' }],
        } as unknown as ActionEngineServer);

        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((prov) => ({
            RunView: vi.fn(async (q: { EntityName: string }) => {
                if (prov !== provB) return { Success: true, Results: [] };
                switch (q.EntityName) {
                    case 'MJ: AI Agents':
                        return { Success: true, Results: [parentAgentB, subAgentB] };
                    case 'MJ: AI Agent Steps':
                        return { Success: true, Results: [{ ID: 'step-b-1', AgentID: parentBId, StepType: 'Sub-Agent', SubAgentID: subBId, Status: 'Active' }] };
                    case 'MJ: AI Agent Relationships':
                        return {
                            Success: true,
                            Results: [{ ID: 'rel-b-1', AgentID: parentBId, SubAgentID: subBId, Status: 'Active', ConfigurationPresetID: 'preset-b-1' }],
                        };
                    case 'MJ: AI Agent Configurations':
                        return {
                            Success: true,
                            Results: [
                                { ID: 'preset-b-1', AgentID: subBId, Name: 'FastCellar', Description: 'Secondary preset', Status: 'Active', IsDefault: true, Priority: 1, AIConfigurationID: presetBConfigId },
                            ],
                        };
                    case 'MJ: AI Agent Client Tools':
                        return {
                            Success: true,
                            Results: [{ ID: 'act-b-1', AgentID: parentBId, ClientToolDefinitionID: toolDefBId, Priority: 1 }],
                        };
                    case 'MJ: AI Client Tool Definitions':
                        return {
                            Success: true,
                            Results: [{ ID: toolDefBId, Name: 'ICFSecondaryTool', Description: 'Tenant B static tool', InputSchemaJSON: '{}', Category: 'ICF' }],
                        };
                    case 'MJ: AI Agent Notes':
                        return {
                            Success: true,
                            Results: [{ ID: 'note-b-1', AgentID: parentBId, UserID: null, CompanyID: null, Status: 'Active', Note: 'TENANT_B_CELLAR_HUMIDITY_88', Type: 'Preference' }],
                        };
                    case 'MJ: AI Agent Note Types':
                        return { Success: true, Results: [{ ID: 'nt-b', Name: 'Preference', Priority: 1 }] };
                    default:
                        return { Success: true, Results: [] };
                }
            }),
            RunViews: vi.fn(async (qs: Array<{ EntityName: string }>) => qs.map(() => ({ Success: true, Results: [] }))),
        }) as unknown as RunView);

        await RunInProviderCatalogExecutionScope(async () => {
            await EnsureProviderScopedAICatalog(provB, USER_CLAIRE, true);

            // 1. Astra R14-H1: Secondary memory injection loads Tenant B's note and NEVER leaks Tenant A's shared note!
            const injector = new AgentContextInjector();
            const memNotes = await injector.GetNotesForContext({
                agentId: parentBId,
                strategy: 'All',
                maxNotes: 10,
                contextUser: USER_CLAIRE,
                provider: provB,
            });
            const joinedNotes = memNotes.map((n) => n.Note).join(' ');
            expect(joinedNotes).toContain('TENANT_B_CELLAR_HUMIDITY_88');
            expect(joinedNotes).not.toContain('TENANT_A_CONFIDENTIAL_FORMULA');

            // 2. Astra R14-H2: AgentSubAgentValidationHelper resolves Flow step sub-agents strictly from provB!
            const valHelper = new AgentSubAgentValidationHelper();
            const fakeCtx = {
                ProviderToUse: provB,
                ActiveProvider: provB,
                EffectiveCatalogComputed: false,
                EffectiveSubAgents: [],
                ExecuteParams: { contextUser: USER_CLAIRE, provider: provB },
                Hooks: { LogError: vi.fn(), LogStatus: vi.fn() },
            } as never;
            const flowSubs = valHelper.GetFlowStepSubAgents(parentBId, fakeCtx);
            expect(flowSubs.map((s) => s.ID)).toEqual([subBId]);
            expect(flowSubs.map((s) => s.ID)).not.toContain(primaryOnlySubId);

            // 3. Astra R14-H3: ComputeSubAgentUpstreamDownstreamPaths fails closed ([]) on missing secondary BaseAgentID ancestor!
            const paths = ComputeSubAgentUpstreamDownstreamPaths(
                fakeCtx,
                { agent: parentAgentB, provider: provB, contextUser: USER_CLAIRE } as never,
                subAgentB,
                { name: subAgentB.Name } as never,
            );
            expect(paths.downstreamPaths).toEqual([]);
            expect(paths.upstreamPaths).toEqual([]);

            // 4. Astra R14-M3: Secondary static client tools AND configuration presets resolve cleanly from provB (NOT empty & NOT Tenant A)!
            const assembler = new AgentContextAssembler();
            const resolvedTools = assembler.ResolveClientToolsForRun(parentAgentB, undefined, provB, USER_CLAIRE);
            expect(resolvedTools.map((t) => t.Name)).toEqual(['ICFSecondaryTool']);
            expect(resolvedTools.map((t) => t.Name)).not.toContain('TenantAPrimaryTool');

            const formattedSubs = assembler.FormatSubAgentDetails([subAgentB], provB, USER_CLAIRE);
            expect(formattedSubs).toContain('FastCellar');
            expect(formattedSubs).not.toContain('PrimaryOnlyPreset');

            const execHelper = new AgentSubAgentExecutionHelper();
            const resolvedPreset = execHelper.ResolveSubAgentConfiguration(
                fakeCtx,
                { agent: parentAgentB, provider: provB, contextUser: USER_CLAIRE } as never,
                { name: subAgentB.Name, presetName: 'FastCellar' } as never,
                subAgentB,
            );
            expect(resolvedPreset.configurationId).toBe(presetBConfigId);
            expect(resolvedPreset.presetName).toBe('FastCellar');

            // 5. Astra R14-M4: Missing secondary MJ: Actions metadata returns [] (NEVER falls back to primary global actions!)
            expect(GetProviderScopedActions(provB, USER_CLAIRE)).toEqual([]);
            expect(GetProviderScopedActionParams(provB, USER_CLAIRE)).toEqual([]);
        });

        // 6. Astra R14-M1: ValidateSecondaryProviderPromptTemplateGraph validates ROOT prompt status AND authoritative TemplateID!
        await expect(
            ValidateSecondaryProviderPromptTemplateGraph({
                Prompt: { ID: rootPromptId, Name: 'ICF Root Prompt', Status: 'Active', TemplateID: authTplId },
                Provider: provB,
                ContextUser: USER_CLAIRE,
                SecondaryPrompts: [{ ID: rootPromptId, Name: 'ICF Root Prompt', Status: 'Disabled', TemplateID: authTplId }],
                RequireCatalogLookup: true,
            }),
        ).rejects.toThrow(/root prompt.*not active/i);

        await expect(
            ValidateSecondaryProviderPromptTemplateGraph({
                Prompt: { ID: rootPromptId, Name: 'ICF Root Prompt', Status: 'Active', TemplateID: staleTplId },
                Provider: provB,
                ContextUser: USER_CLAIRE,
                SecondaryPrompts: [{ ID: rootPromptId, Name: 'ICF Root Prompt', Status: 'Active', TemplateID: authTplId }],
                RequireCatalogLookup: true,
            }),
        ).rejects.toThrow(/TemplateID.*does not match authoritative/i);

        // 7. Opus R14-H1, Astra R14-M6 & Opus R14-L7:
        //    (a) Draft proposal succeeds through VerifyProposalByReplay under locked settlement & populates ProposingModelVendor from multi-vendor exclusions;
        //    (b) Applied proposal is rejected BEFORE spending a cent!
        const draftProposal = {
            ID: 'b1400000-0000-4000-8000-000000000701',
            Status: 'Draft' as const,
            ProposalType: 'Graph Concept',
            Title: 'ICF Draft Concept',
            Claim: 'Age Comte 18 months minimum',
            ProposedPayload: '{"name":"ICF Draft Concept"}',
            VerificationMethod: null as string | null,
            ReplayTrialsCount: null as number | null,
            ReplayWinsCount: null as number | null,
            ReplayLossesCount: null as number | null,
            ReplayWinDelta: null as number | null,
            VerificationEvidence: null as string | null,
            ContextCurrentUser: USER_CLAIRE,
            Save: vi.fn(async () => true),
        };
        const replayTxProv = {
            InstanceConnectionString: 'postgres://replay-draft-r14.invalid/mj',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({ Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) })),
            ExecuteSQL: vi.fn(async () => [
                {
                    ID: draftProposal.ID,
                    Status: 'Draft',
                },
            ]),
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ConfigData: { MJCoreSchemaName: '__mj' },
            GetEntityObject: vi.fn(async () => ({
                ...draftProposal,
                InnerLoad: vi.fn(async () => true),
                Save: draftProposal.Save,
            })),
        } as unknown as IMetadataProvider;

        const replayResponder = {
            ProduceAnswer: vi.fn(async (_input: CanonReplayResponderInput) => ({
                Answer: 'Aged Comte answer',
                ModelID: MODEL_GPT_ID,
                Vendor: 'OpenAI',
                CostUSD: 0.001,
            })),
        };
        const replayJudge = {
            JudgePair: vi.fn(async (input: { Order: 'AB' | 'BA' }) => ({
                Winner: (input.Order === 'AB' ? 'A' : 'B') as 'A' | 'B' | 'Tie',
                JudgeModelID: MODEL_CLAUDE_ID,
                JudgeVendor: 'Anthropic',
                CostUSD: 0.001,
            })),
        };

        const draftReplayRes = await VerifyProposalByReplay({
            Proposal: draftProposal as never,
            CandidateConceptText: 'Age Comte 18 months minimum',
            Trials: [{ TrialID: 't-draft-1', Question: 'How long should Comte age?' }],
            Responder: replayResponder,
            Judge: replayJudge,
            ProposingModelVendor: null,
            ProposingModelVendors: ['OpenAI', 'Azure OpenAI'],
            ContextUser: USER_CLAIRE,
            Provider: replayTxProv,
        });
        expect(draftReplayRes.ReplayTrialsCount).toBe(1);
        expect(draftReplayRes.ReplayWinsCount).toBe(1);
        expect(draftReplayRes.Evidence.ProposingModelVendor).toBe('OpenAI, Azure OpenAI');
        expect(draftProposal.Save).toHaveBeenCalledTimes(1);

        // Applied proposal rejected BEFORE any responder/judge call!
        replayResponder.ProduceAnswer.mockClear();
        await expect(
            VerifyProposalByReplay({
                Proposal: { ...draftProposal, Status: 'Applied' } as never,
                CandidateConceptText: 'Age Comte 18 months minimum',
                Trials: [{ TrialID: 't-applied-1', Question: 'Should fail pre-spend?' }],
                Responder: replayResponder,
                Judge: replayJudge,
                ContextUser: USER_CLAIRE,
                Provider: replayTxProv,
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(replayResponder.ProduceAnswer).not.toHaveBeenCalled();
    });

    it('Round 15 Hardening (Opus H1-H5/H8, Astra H1-H4/H10/H11/M1/M2/M14/M15): cross-DB agent refusal, broken ancestry fail-closed, entity_object secondary notes, MemoryWriteManager secondary guard, multi-vendor & same-model replay separation, AB/BA judge pinning, and nontransactional SQL replay preflight', async () => {
        const makeTestProv = (conn: string): IMetadataProvider =>
            ({
                InstanceConnectionString: conn,
                EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            }) as unknown as IMetadataProvider;
        const provPrimary = makeTestProv('sqlserver://primary-r15.invalid/mj');
        const provSameDb = makeTestProv('sqlserver://primary-r15.invalid/mj');
        const provOtherDb = makeTestProv('postgres://tenant-b-r15.invalid/mj');

        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Models: [{ ID: MODEL_GPT_ID, Name: 'GPT-4o' }, { ID: MODEL_CLAUDE_ID, Name: 'Claude-Sonnet' }],
            Vendors: VENDOR_ROWS,
            VendorTypeDefinitions: VENDOR_TYPE_DEFS,
            ModelVendors: [
                mvRow(MODEL_GPT_ID, VENDOR_OPENAI_ID, 'Active', VTYPE_INFERENCE_ID, 'OpenAILLM'),
                mvRow(MODEL_GPT_ID, VENDOR_AZURE_ID, 'Active', VTYPE_INFERENCE_ID, 'AzureLLM'),
            ],
            Prompts: [],
            PromptModels: [],
            Configurations: [],
            ConfigurationParams: [],
            AgentNotes: [],
            AgentNoteTypes: [],
            AgentExamples: [],
            Agents: [],
        } as unknown as AIEngine);

        // 1. Opus H1-H5 / Astra H1-H4: Same-DB request provider passes; cross-DB provider fails closed!
        expect(() => AssertSameDatabaseForAgentExecution(provSameDb, 'TestSameDB')).not.toThrow();
        expect(() => AssertSameDatabaseForAgentExecution(provOtherDb, 'TestCrossDB')).toThrow(/different database/i);
        await expect(
            new AgentRunner(provOtherDb).RunAgent({
                agent: { ID: 'ag-r15-1', Name: 'ICF CrossDB Agent' } as never,
                conversationMessages: [],
                contextUser: USER_CLAIRE,
                provider: provOtherDb,
            }),
        ).rejects.toThrow(/different database/i);

        // 2. Astra M2: MemoryWriteManager fails closed on cross-DB secondary provider!
        const memWriteRes = await new MemoryWriteManager().ExecuteWrite(
            { note: 'ICF cellar rule', type: 'Preference' },
            {
                agentId: 'ag-r15-1',
                userId: USER_CLAIRE.ID,
                contextUser: USER_CLAIRE,
                provider: provOtherDb,
            },
        );
        expect(memWriteRes.disposition).toBe('error');
        expect(memWriteRes.reason).toMatch(/different database|secondary/i);

        // 3. Astra H3: Broken grandparent ancestry & cycles fail closed ([]) in provider-scoped cascade!
        const orphanLeaf = { ID: 'aa150000-0000-4000-8000-000000000003', Name: 'Leaf', BaseAgentID: 'aa150000-0000-4000-8000-000000000002' };
        const orphanParent = { ID: 'aa150000-0000-4000-8000-000000000002', Name: 'Parent', BaseAgentID: 'aa150000-0000-4000-8000-000000000001' };
        expect(ResolveProviderScopedAgentInheritanceChain(orphanLeaf.ID, [orphanLeaf, orphanParent] as never)).toEqual([]);
        expect(
            ResolveProviderScopedEffectiveAgentActions(orphanLeaf.ID, {
                Agents: [orphanLeaf, orphanParent] as never,
                AgentActions: [{ ID: 'aa-1', AgentID: orphanLeaf.ID, ActionID: 'act-1', Status: 'Active' }] as never,
            }),
        ).toEqual([]);

        // 4. Astra M1: LoadSecondaryProviderNotesAndTypes queries ResultType: 'entity_object'!
        const seenResultTypes: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: { ResultType?: string }) => {
                if (q.ResultType) seenResultTypes.push(q.ResultType);
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (qs: Array<{ ResultType?: string }>) => {
                for (const q of qs) {
                    if (q.ResultType) seenResultTypes.push(q.ResultType);
                }
                return qs.map(() => ({ Success: true, Results: [] }));
            }),
        } as unknown as RunView);
        await LoadSecondaryProviderNotesAndTypes(provOtherDb, USER_CLAIRE);
        expect(seenResultTypes.length).toBeGreaterThan(0);
        expect(seenResultTypes.every((rt) => rt === 'entity_object')).toBe(true);

        // 5. Opus H8 + Astra M15 + Astra H10 + Astra H11:
        //    (a) Non-transactional SQL provider fails preflight BEFORE spending a single replay trial!
        const nonTxSqlProv = {
            InstanceConnectionString: 'postgres://nontx-r15.invalid/mj',
            SupportsEntityTransactions: false,
            ExecuteSQL: vi.fn(async () => []),
        } as unknown as IMetadataProvider;
        const propBase = {
            ID: 'pp150000-0000-4000-8000-000000000001',
            Status: 'Draft' as const,
            ProposalType: 'Create Canon Concept' as const,
            Title: 'ICF Cave Airflow',
            Claim: 'Keep airflow steady',
            Rationale: 'Prevents rind cracks',
            ProblemKey: 'icf:airflow',
            ProposedPayload: '{"name":"ICF Cave Airflow"}',
            TargetAgentID: null,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: null,
            AppliedSkillID: null,
            AppliedEntityID: null,
            AppliedRecordID: null,
            ProposingModelID: MODEL_GPT_ID,
            Save: vi.fn(async () => true),
        };
        const responderSpy = {
            ProduceAnswer: vi.fn(async () => ({ Answer: 'ok', ModelID: MODEL_GPT_ID, Vendor: 'OpenAI', CostUSD: 0.001 })),
        };
        const judgeSpy = {
            JudgePair: vi.fn(async (input: { Order: 'AB' | 'BA'; PinnedModelID?: string; PinnedVendorName?: string; ExcludedModelIDs?: readonly string[] }) => ({
                Winner: (input.Order === 'AB' ? 'A' : 'B') as 'A' | 'B' | 'Tie',
                Rationale: 'ok',
                JudgeModelID: MODEL_CLAUDE_ID,
                JudgeVendor: 'Anthropic',
                CostUSD: 0.001,
            })),
        };
        await expect(
            VerifyProposalByReplay({
                Proposal: propBase as never,
                CandidateConceptText: 'Keep airflow steady',
                Trials: [{ TrialID: 't-r15-1', Question: 'What airflow?' }],
                Responder: responderSpy,
                Judge: judgeSpy,
                ContextUser: USER_CLAIRE,
                Provider: nonTxSqlProv,
            }),
        ).rejects.toThrow(/transaction/i);
        expect(responderSpy.ProduceAnswer).not.toHaveBeenCalled();

        //    (b) Same-model judge across a different vendor is REFUSED (Opus H8)!
        const sameModelJudge = {
            JudgePair: vi.fn(async () => ({
                Winner: 'A' as const,
                Rationale: 'self-judge attempt',
                JudgeModelID: MODEL_GPT_ID,
                JudgeVendor: 'DifferentVendor',
                CostUSD: 0.001,
            })),
        };
        await expect(
            VerifyProposalByReplay({
                Proposal: propBase as never,
                CandidateConceptText: 'Keep airflow steady',
                Trials: [{ TrialID: 't-r15-2', Question: 'What airflow?' }],
                Responder: responderSpy,
                Judge: sameModelJudge,
                SaveProposal: false,
                ContextUser: USER_CLAIRE,
            }),
        ).rejects.toThrow(/ProposingModelID|ResponderModelID|same model|D34/i);

        //    (c) BA judge receives AB's PinnedModelID + PinnedVendorName (Astra M15) and Evidence stamps VerifiedContentFingerprint (Astra H11)!
        const cleanRes = await VerifyProposalByReplay({
            Proposal: propBase as never,
            CandidateConceptText: 'Keep airflow steady',
            Trials: [{ TrialID: 't-r15-3', Question: 'What airflow?' }],
            Responder: responderSpy,
            Judge: judgeSpy,
            SaveProposal: false,
            ContextUser: USER_CLAIRE,
        });
        expect(judgeSpy.JudgePair).toHaveBeenCalledTimes(2);
        const baCall = judgeSpy.JudgePair.mock.calls[1]?.[0];
        expect(baCall?.Order).toBe('BA');
        expect(baCall?.PinnedModelID).toBe(MODEL_CLAUDE_ID);
        expect(baCall?.PinnedVendorName).toBe('Anthropic');
        expect(baCall?.ExcludedModelIDs).toContain(MODEL_GPT_ID);
        expect(cleanRes.Evidence.VerifiedContentFingerprint).toBe(ComputeCanonReplayProposalFingerprint(propBase as never));
    });
});
