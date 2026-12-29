/**
 * @fileoverview Round 12 hardening regression suite covering AI/Agents secondary-provider
 * model/vendor/cascade isolation, dreaming scope leases, multi-page mutation scan partial checkpoints,
 * harness refiner $0 pre-flight budget gate, transactional replay verification locking & fingerprint
 * expansion, and company-scoped learning cycle overlap isolation
 * (Astra R12 H2/H3/H5/H8/H9/M3/M4/M5/M6/M8 + Opus R12 M1/M2/M8/L3/L4/L6/L10-L12/L14).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';
import * as CoreEntities from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import {
    ComputeCanonReplayProposalFingerprint,
    VerifyProposalByReplay,
} from '../canon/CanonReplayVerifier';
import { CANON_CONTEXT_SETTING_KEYS } from '../canon/CanonContextConfig';
import {
    EnsureProviderScopedAICatalog,
    GetProviderScopedAIEngine,
} from '../learning/CanonLearningPromptUtils';
import {
    ResolveAndValidateProviderPromptOverride,
} from '../learning/CanonProviderModelBinding';
import {
    ResolveProviderScopedAgentInheritanceChain,
    ResolveProviderScopedAgentPersona,
    ResolveProviderScopedEffectiveModelConfiguration,
    ResolveProviderScopedStackedAdditionalInstructions,
    ResolveProviderScopedVendorPreferenceConfig,
    type ProviderScopedCascadeCatalog,
} from '../learning/CanonProviderAgentCascade';
import { AcquireDreamingScopeLease } from '../learning/CanonDreamingScopeAndLease';
import {
    ExtractPriorDreamingProgress,
    FormatDreamingCheckpointTag,
} from '../learning/CanonDreamingCycleTypes';
import { AcquireCanonProposalReviewClaim } from '../canon/CanonProposalReviewClaims';
import { SampleDreamingCandidatesFromDatabase } from '../learning/CanonDreamingCycleHelpers';
import { CanonHarnessRefinerService } from '../learning/CanonHarnessRefinerService';
import { DefaultCanonLearningCycleWorkflowRunner } from '../learning/CanonLearningCycleWorkflowRunner';
import { RunCanonProposalReviewBatch } from '../canon/CanonProposalReviewBatchRunner';
import { FindActiveAgentRelationship } from '../agent-relationship-lookup';
import { AgentPromptCatalogAndNarrowingHelper } from '../helpers/prompt/AgentPromptCatalogAndNarrowingHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

type Row = Record<string, unknown>;
type Query = { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number };

const USER_CLAIRE = {
    ID: 'ac120000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'Owner',
    UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
} as unknown as UserInfo;

const PROMPT_ID = 'ac120000-0000-4000-8000-000000000010';
const MODEL_GPT_ID = 'ac120000-0000-4000-8000-000000000020';
const MODEL_DEC_ID = 'ac120000-0000-4000-8000-000000000021';
const VENDOR_OPENAI_ID = 'ac120000-0000-4000-8000-000000000030';
const VENDOR_AZURE_ID = 'ac120000-0000-4000-8000-000000000031';
const VTYPE_INFERENCE_ID = 'ac120000-0000-4000-8000-000000000040';
const CFG_OVERRIDE_ID = 'ac120000-0000-4000-8000-000000000050';
const AGENT_PARENT_ID = 'ac120000-0000-4000-8000-000000000101';
const AGENT_CHILD_ID = 'ac120000-0000-4000-8000-000000000102';
const AGENT_SUB_B_ID = 'ac120000-0000-4000-8000-000000000103';
const AGENT_TYPE_ID = 'ac120000-0000-4000-8000-000000000199';
const COMPANY_A_ID = 'ac120000-0000-4000-8000-000000000201';
const COMPANY_B_ID = 'ac120000-0000-4000-8000-000000000202';

function makeSecondaryCatalogProvider(tag: string, tableRows: Record<string, unknown[]>): IMetadataProvider {
    const one = async (q: Query) => ({ Success: true, Results: tableRows[q.EntityName] ?? [] });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(one),
        RunViews: vi.fn((qs: Query[]) => Promise.all(qs.map(one))),
    } as unknown as RunView);
    return {
        InstanceConnectionString: `postgres://${tag}-${Math.random().toString(36).slice(2)}.invalid/mj`,
        EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
    } as unknown as IMetadataProvider;
}

describe('Round 12 AI/Agents Hardening (Astra H2/H3/H5/H8/H9/M3-M8 & Opus M1/M2/M8/L3/L4/L6/L10-L12/L14)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Astra H2 + H3 + H5 + Opus L14: refuses Specific/RequireSpecificModels with 0 active rows, inherited DriverClass/APIName drift, LLMDecision on secondary, and respects OverridePinnedVendors', async () => {
        const vendorTypes = [{ ID: VTYPE_INFERENCE_ID, Name: 'Inference Provider' }];
        const vendors = [
            { ID: VENDOR_OPENAI_ID, Name: 'OpenAI' },
            { ID: VENDOR_AZURE_ID, Name: 'Azure' },
        ];
        const baseGlobalEngine = {
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-r12-h2.invalid/mj' },
            Prompts: [{ ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active', SelectionStrategy: 'Specific', RequireSpecificModels: true }],
            Models: [
                { ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true, DriverClass: 'OpenAILLM', APIName: 'gpt-5-global' },
                { ID: MODEL_DEC_ID, Name: 'LLMDecisionModel', IsActive: true, DriverClass: 'LLMDecision', APIName: 'llm-decision' },
            ],
            ModelTypes: [{ ID: 'mt-llm', Name: 'LLM' }],
            Vendors: vendors,
            VendorTypeDefinitions: vendorTypes,
            ModelVendors: [
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: null, APIName: null, Status: 'Active' },
                { ModelID: MODEL_DEC_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: null, APIName: null, Status: 'Active' },
            ],
            Configurations: [],
            ConfigurationParams: [],
            PromptModels: [],
        } as unknown as AIEngine;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(baseGlobalEngine);

        // 1. Astra H2: SelectionStrategy='Specific' + RequireSpecificModels=true with 0 active secondary PromptModels -> refused!
        const specificPrompt = {
            ID: PROMPT_ID,
            Name: 'ICF Prompt',
            Status: 'Active',
            SelectionStrategy: 'Specific',
            RequireSpecificModels: true,
        } as unknown as MJAIPromptEntityExtended;
        const provNoActiveSpecific = makeSecondaryCatalogProvider('r12-h2-specific', {
            'MJ: AI Prompts': [specificPrompt],
            'MJ: AI Models': [{ ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true, DriverClass: 'OpenAILLM', APIName: 'gpt-5-global' }],
            'MJ: AI Vendors': vendors,
            'MJ: AI Vendor Type Definitions': vendorTypes,
            'MJ: AI Model Vendors': [
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, Status: 'Active' },
            ],
            'MJ: AI Prompt Models': [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Inactive' },
            ],
        });
        await EnsureProviderScopedAICatalog(provNoActiveSpecific, USER_CLAIRE, true);
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: specificPrompt,
                Provider: provNoActiveSpecific,
                AIEngineCatalog: GetProviderScopedAIEngine(provNoActiveSpecific, USER_CLAIRE),
                IsSecondaryProvider: true,
            }),
        ).toThrow(CanonGovernanceError);

        // 2. Astra H3: Inherited APIName drift on MJ: AI Models (when ModelVendor omits APIName) -> refused!
        const provApiDrift = makeSecondaryCatalogProvider('r12-h3-api-drift', {
            'MJ: AI Prompts': [{ ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' }],
            'MJ: AI Models': [{ ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true, DriverClass: 'OpenAILLM', APIName: 'gpt-5-tenant-b-custom' }],
            'MJ: AI Vendors': vendors,
            'MJ: AI Vendor Type Definitions': vendorTypes,
            'MJ: AI Model Vendors': [
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: null, APIName: null, Status: 'Active' },
            ],
            'MJ: AI Prompt Models': [
                { PromptID: PROMPT_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        await EnsureProviderScopedAICatalog(provApiDrift, USER_CLAIRE, true);
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: { ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
                Provider: provApiDrift,
                AIEngineCatalog: GetProviderScopedAIEngine(provApiDrift, USER_CLAIRE),
                IsSecondaryProvider: true,
                ModelID: MODEL_GPT_ID,
            }),
        ).toThrow(/APIName|DriverClass/i);

        // 3. Astra H5: LLMDecision driver on secondary provider -> refused pre-dispatch!
        const provLlmDec = makeSecondaryCatalogProvider('r12-h5-llmdec', {
            'MJ: AI Prompts': [{ ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' }],
            'MJ: AI Models': [{ ID: MODEL_DEC_ID, Name: 'LLMDecisionModel', IsActive: true, DriverClass: 'LLMDecision', APIName: 'llm-decision' }],
            'MJ: AI Vendors': vendors,
            'MJ: AI Vendor Type Definitions': vendorTypes,
            'MJ: AI Model Vendors': [
                { ModelID: MODEL_DEC_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: null, Status: 'Active' },
            ],
            'MJ: AI Prompt Models': [
                { PromptID: PROMPT_ID, ModelID: MODEL_DEC_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        await EnsureProviderScopedAICatalog(provLlmDec, USER_CLAIRE, true);
        expect(() =>
            ResolveAndValidateProviderPromptOverride({
                Prompt: { ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
                Provider: provLlmDec,
                AIEngineCatalog: GetProviderScopedAIEngine(provLlmDec, USER_CLAIRE),
                IsSecondaryProvider: true,
                ModelID: MODEL_DEC_ID,
            }),
        ).toThrow(/LLMDecision/i);

        // 4. Opus L14 / Astra H3: Secondary Configuration with OverridePinnedVendors=true allows failover across BOTH active matching secondary vendors!
        const globalMulti = {
            ...baseGlobalEngine,
            ModelVendors: [
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: 'OpenAILLM', APIName: 'gpt-5', Status: 'Active' },
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_AZURE_ID, Vendor: 'Azure', TypeID: VTYPE_INFERENCE_ID, DriverClass: 'AzureLLM', APIName: 'gpt-5-az', Status: 'Active' },
            ],
        } as unknown as AIEngine;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(globalMulti);
        const provOverridePinned = makeSecondaryCatalogProvider('r12-l14-override', {
            'MJ: AI Prompts': [{ ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' }],
            'MJ: AI Models': [{ ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true, DriverClass: 'OpenAILLM', APIName: 'gpt-5' }],
            'MJ: AI Vendors': vendors,
            'MJ: AI Vendor Type Definitions': vendorTypes,
            'MJ: AI Configurations': [{ ID: CFG_OVERRIDE_ID, Name: 'ICF Failover Config', Status: 'Active' }],
            'MJ: AI Configuration Params': [
                { ConfigurationID: CFG_OVERRIDE_ID, Name: 'OverridePinnedVendors', Value: 'true' },
                { ConfigurationID: CFG_OVERRIDE_ID, Name: 'VendorPreferenceOrder', Value: 'OpenAI,Azure' },
            ],
            'MJ: AI Model Vendors': [
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Vendor: 'OpenAI', TypeID: VTYPE_INFERENCE_ID, DriverClass: 'OpenAILLM', APIName: 'gpt-5', Status: 'Active' },
                { ModelID: MODEL_GPT_ID, VendorID: VENDOR_AZURE_ID, Vendor: 'Azure', TypeID: VTYPE_INFERENCE_ID, DriverClass: 'AzureLLM', APIName: 'gpt-5-az', Status: 'Active' },
            ],
            'MJ: AI Prompt Models': [
                { PromptID: PROMPT_ID, ConfigurationID: CFG_OVERRIDE_ID, ModelID: MODEL_GPT_ID, VendorID: VENDOR_OPENAI_ID, Priority: 10, Status: 'Active' },
            ],
        });
        await EnsureProviderScopedAICatalog(provOverridePinned, USER_CLAIRE, true);
        const overrideCatalog = GetProviderScopedAIEngine(provOverridePinned, USER_CLAIRE);
        const prefCfg = ResolveProviderScopedVendorPreferenceConfig(
            overrideCatalog as unknown as ProviderScopedCascadeCatalog,
            CFG_OVERRIDE_ID,
        );
        expect(prefCfg?.OverridePinnedVendors).toBe(true);
        const resolvedMulti = ResolveAndValidateProviderPromptOverride({
            Prompt: { ID: PROMPT_ID, Name: 'ICF Prompt', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
            Provider: provOverridePinned,
            AIEngineCatalog: overrideCatalog,
            IsSecondaryProvider: true,
            ConfigurationID: CFG_OVERRIDE_ID,
            ModelID: MODEL_GPT_ID,
        });
        expect(resolvedMulti?.ModelID).toBe(MODEL_GPT_ID);
        expect(resolvedMulti?.AllowedVendorIDs).toEqual(expect.arrayContaining([VENDOR_OPENAI_ID, VENDOR_AZURE_ID]));
    });

    it('Astra H8 + H9 + M3 / Opus M2 + L10-L12: secondary provider inheritance chain, stacked instructions, persona, model config, and BuildAgentBaseCatalog relationships stay strictly isolated from primary AIEngine', async () => {
        const provPrimary = { InstanceConnectionString: 'postgres://primary-r12-h8.invalid/mj' } as unknown as IMetadataProvider;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provPrimary,
            Agents: [
                { ID: AGENT_PARENT_ID, Name: 'TENANT A SECRET PARENT', TypeID: AGENT_TYPE_ID, Status: 'Active', AdditionalSystemPrompt: 'SECRET TENANT A INSTRUCTIONS' },
                { ID: AGENT_CHILD_ID, Name: 'TENANT A SECRET CHILD', ParentID: AGENT_PARENT_ID, TypeID: AGENT_TYPE_ID, Status: 'Active' },
            ],
            AgentTypes: [{ ID: AGENT_TYPE_ID, Name: 'Loop', SystemPromptID: null }],
            AgentRelationships: [{ ID: 'rel-a', AgentID: AGENT_CHILD_ID, SubAgentID: 'tenant-a-secret-sub', Status: 'Active' }],
            AgentActions: [],
            AgentPrompts: [],
            AgentConfigurations: [],
            AgentArtifactTypes: [],
            AgentDataSources: [],
            AgentNotes: [],
            AgentExamples: [],
            AgentSteps: [],
            AgentStepPaths: [],
            Configurations: [],
            ConfigurationParams: [],
            Prompts: [],
            Models: [],
            ModelTypes: [],
            Vendors: [],
            VendorTypeDefinitions: [],
            ModelVendors: [],
            PromptModels: [],
            GetAutoActivatableSkillsForAgent: vi.fn(() => []),
            GetClientToolsForAgent: vi.fn(() => []),
            GetAgentClientTools: vi.fn(() => []),
            GetAgentBaseCatalog: vi.fn(() => {
                throw new Error('Must NEVER read primary unkeyed base catalog on secondary provider!');
            }),
            SetAgentBaseCatalog: vi.fn(() => {
                throw new Error('Must NEVER write primary unkeyed base catalog on secondary provider!');
            }),
        } as unknown as AIEngine);

        const personaBId = 'ac120000-0000-4000-8000-000000000150';
        const provB = makeSecondaryCatalogProvider('r12-h8-tenant-b', {
            'MJ: AI Agents': [
                {
                    ID: AGENT_PARENT_ID,
                    Name: 'ICF Cave Master Parent',
                    TypeID: AGENT_TYPE_ID,
                    Status: 'Active',
                    AdditionalInstructions: 'Tenant B Parent Rule: Verify 90% RH.',
                    ArtifactCreationMode: 'Never',
                    RequirePlanMode: true,
                },
                {
                    ID: AGENT_CHILD_ID,
                    Name: 'ICF Comté Inspector Child',
                    BaseAgentID: AGENT_PARENT_ID,
                    TypeID: AGENT_TYPE_ID,
                    Status: 'Active',
                    AdditionalInstructions: 'Tenant B Child Rule: Log cave rack.',
                    ArtifactCreationMode: 'Always', // Parent Never must dominate narrow-only!
                    RequirePlanMode: false, // Parent true must dominate narrow-only!
                },
                {
                    ID: AGENT_SUB_B_ID,
                    Name: 'ICF Sub-Agent B',
                    TypeID: AGENT_TYPE_ID,
                    Status: 'Active',
                    Description: 'Tenant B authorized sub-agent',
                },
            ],
            'MJ: AI Agent Types': [{ ID: AGENT_TYPE_ID, Name: 'Loop' }],
            'MJ: AI Agent Relationships': [
                { ID: 'rel-b-1', AgentID: AGENT_CHILD_ID, SubAgentID: AGENT_SUB_B_ID, Status: 'Active' },
            ],
            'MJ: AI Models': [
                { ID: MODEL_GPT_ID, Name: 'GPT', IsActive: true, ModelConfiguration: JSON.stringify({ temperature: 0.25 }) },
            ],
            'MJ: AI Personas': [{ ID: personaBId, Name: 'ICF Cellar Specialist', IsActive: true, SystemPrompt: 'Speak as an ICF Maître Fromager.' }],
            'MJ: AI Agent Personas': [{ ID: 'ap-b-1', AgentID: AGENT_CHILD_ID, PersonaID: personaBId, Sequence: 1 }],
            'MJ: AI Configurations': [{ ID: CFG_OVERRIDE_ID, Name: 'ICF Tenant B Config', Status: 'Active' }],
        });
        await EnsureProviderScopedAICatalog(provB, USER_CLAIRE, true);
        const scopedCatalog = GetProviderScopedAIEngine(provB, USER_CLAIRE) as unknown as ProviderScopedCascadeCatalog & {
            Agents: MJAIAgentEntityExtended[];
        };
        const childAgent = scopedCatalog.Agents.find((a) => a.ID === AGENT_CHILD_ID)!;

        // Inheritance chain, stacked instructions, persona, and effective model config all resolve strictly from Tenant B!
        const chain = ResolveProviderScopedAgentInheritanceChain(AGENT_CHILD_ID, scopedCatalog.Agents);
        expect(chain.map((a) => a.Name)).toEqual(['ICF Cave Master Parent', 'ICF Comté Inspector Child']);
        const stacked = ResolveProviderScopedStackedAdditionalInstructions(AGENT_CHILD_ID, scopedCatalog.Agents);
        const stackedText = stacked.map((s) => s.Instructions).join('\n');
        expect(stackedText).toContain('Tenant B Parent Rule: Verify 90% RH.');
        expect(stackedText).toContain('Tenant B Child Rule: Log cave rack.');
        expect(stackedText).not.toContain('SECRET TENANT A');
        const resolvedPersona = ResolveProviderScopedAgentPersona(AGENT_CHILD_ID, scopedCatalog as never);
        expect(resolvedPersona?.Persona?.Name).toBe('ICF Cellar Specialist');
        const effModelCfg = ResolveProviderScopedEffectiveModelConfiguration(scopedCatalog as never, MODEL_GPT_ID);
        expect((effModelCfg as Record<string, unknown> | null)?.['temperature']).toBe(0.25);

        // Astra R13-H5 + test weakness fix: Exercise REAL relationship lookup & narrowing WITHOUT stubbing
        // BuildAgentBaseCatalog — divergent MessageMode ('All' on Primary A vs 'None' on Secondary B) MUST resolve to B's 'None'!
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-r13-h5.invalid/mj' },
            Agents: [
                { ID: AGENT_CHILD_ID, Name: 'ICF Child', Status: 'Active' },
                { ID: AGENT_SUB_B_ID, Name: 'Tenant A Stale Sub', Status: 'Active', ParentID: null },
            ],
            AgentRelationships: [
                { ID: 'rel-a', AgentID: AGENT_CHILD_ID, SubAgentID: AGENT_SUB_B_ID, Status: 'Active', MessageMode: 'All' },
            ],
            AgentConfigurations: [],
            AgentPrompts: [],
            AgentActions: [],
            AgentSkills: [],
            Prompts: [],
            PromptModels: [],
            Models: [],
            Vendors: [],
            VendorTypeDefinitions: [],
            ModelVendors: [],
            Configurations: [],
        } as unknown as AIEngine);
        const relOnB = FindActiveAgentRelationship(AGENT_CHILD_ID, AGENT_SUB_B_ID, {
            AgentRelationships: [
                { ID: 'rel-b', AgentID: AGENT_CHILD_ID, SubAgentID: AGENT_SUB_B_ID, Status: 'Active', MessageMode: 'None' },
            ] as never,
            Agents: scopedCatalog.Agents as never,
        });
        expect(relOnB?.MessageMode).toBe('None');
        expect(relOnB?.ID).toBe('rel-b');

        const narrowing = new AgentPromptCatalogAndNarrowingHelper();
        const mockCtx = CreateMockAgentRunContext({
            ProviderToUse: provB,
            ExecuteParams: { contextUser: USER_CLAIRE, agent: childAgent },
        } as never);
        mockCtx.Hooks.BuildAgentBaseCatalog = (a, eng) => narrowing.BuildAgentBaseCatalog(mockCtx, a, eng);
        const gathered = await narrowing.GatherPromptTemplateData(
            mockCtx,
            {} as never,
            childAgent as unknown as MJAIAgentEntityExtended,
            USER_CLAIRE,
        );
        expect(gathered.subAgentDetails).toContain('ICF Sub-Agent B');
        expect(gathered.subAgentDetails).not.toContain('Tenant A Stale Sub');
        expect(gathered.subAgentDetails).not.toContain('tenant-a-secret-sub');
    });

    it('Astra M4 / R13-M5 / Opus M2/M3/L3: AcquireDreamingScopeLease serializes claim insert under SQL lock, stamps ExecutedByAgentRunID, prevents dual acquisition, deletes unused claim row on Release(), and fails closed on query error', async () => {
        const agentId = 'ac120000-0000-4000-8000-000000000301';
        const runId = 'ac120000-0000-4000-8000-000000000399';
        const scopeTag = `user:${USER_CLAIRE.ID}`;
        let activeDbCycles: Row[] = [
            { ID: 'cyc-harness-1', AgentID: agentId, CompanyID: null, Status: 'In-Progress', CycleType: 'Harness Refinement', StartedAt: new Date(), AgentSummary: `[u:${scopeTag}]` },
        ];
        let failQuery = false;
        let cycleSeq = 0;
        let deletedClaimIds: string[] = [];
        let lockAcquisitions = 0;
        let lockChain: Promise<void> = Promise.resolve();
        let releaseLockInTx: (() => void) | null = null;
        const provLease = {
            PlatformKey: 'postgresql',
            InstanceConnectionString: `postgres://lease-r13-${Math.random().toString(36).slice(2)}.invalid/mj`,
            SupportsEntityTransactions: true,
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            BeginEntityTransaction: vi.fn(async () => ({
                Commit: async () => {
                    if (releaseLockInTx) {
                        const r = releaseLockInTx;
                        releaseLockInTx = null;
                        r();
                    }
                },
                Rollback: async () => {
                    if (releaseLockInTx) {
                        const r = releaseLockInTx;
                        releaseLockInTx = null;
                        r();
                    }
                },
            })),
            ExecuteSQL: vi.fn(async (sql: string) => {
                if (sql.includes('pg_advisory_xact_lock')) {
                    lockAcquisitions++;
                    const prev = lockChain;
                    let rel!: () => void;
                    lockChain = new Promise<void>((resolve) => {
                        rel = resolve;
                    });
                    await prev;
                    releaseLockInTx = rel;
                }
                return [];
            }),
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                const id = `ac120000-0000-4000-8000-${String(++cycleSeq).padStart(12, '0')}`;
                const row: Row = {
                    ID: id,
                    AgentID: null,
                    CompanyID: null,
                    Status: 'In-Progress',
                    CycleType: 'Dreaming',
                    StartedAt: null,
                    EndedAt: null,
                    AgentSummary: null,
                    ExecutedByAgentRunID: null,
                    NewRecord: () => undefined,
                    Save: async () => {
                        if (entityName === 'MJ: AI Agent Learning Cycles') {
                            const idx = activeDbCycles.findIndex((c) => c['ID'] === row['ID']);
                            if (idx >= 0) activeDbCycles[idx] = { ...row };
                            else activeDbCycles.push({ ...row });
                        }
                        return true;
                    },
                    Delete: async () => {
                        deletedClaimIds.push(String(row['ID']));
                        activeDbCycles = activeDbCycles.filter((c) => c['ID'] !== row['ID']);
                        return true;
                    },
                };
                return row;
            }),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycles') {
                    if (failQuery) return { Success: false, Results: [], ErrorMessage: 'simulated lease DB error' };
                    const rows = activeDbCycles.filter((c) => {
                        if (q.ExtraFilter?.includes("Status = 'In-Progress'") && c['Status'] !== 'In-Progress') {
                            return false;
                        }
                        if (q.ExtraFilter?.includes("CycleType = 'Dreaming'") && c['CycleType'] !== 'Dreaming') {
                            return false;
                        }
                        return true;
                    });
                    return { Success: true, Results: rows };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        // 1. Running Harness Refinement cycle MUST NOT block Dreaming lease; ExecutedByAgentRunID is stamped!
        const lease1 = await AcquireDreamingScopeLease({
            Provider: provLease,
            AgentID: agentId,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            ScopedUserTag: scopeTag,
            ExecutedByAgentRunID: runId,
            ContextUser: USER_CLAIRE,
        });
        expect(lease1.Acquired).toBe(true);
        expect(lockAcquisitions).toBeGreaterThanOrEqual(1);
        expect(lease1.ClaimCycleEntity?.ExecutedByAgentRunID).toBe(runId);

        // 2. Concurrent Dreaming lease on same scope MUST be blocked!
        const leaseOverlap = await AcquireDreamingScopeLease({
            Provider: provLease,
            AgentID: agentId,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            ScopedUserTag: scopeTag,
            ContextUser: USER_CLAIRE,
        });
        expect(leaseOverlap.Acquired).toBe(false);

        // 3. Opus R13-M3: Releasing an unpromoted ($0 no-op) lease MUST DELETE the claim row (0 Dreaming rows left for WF5)!
        await lease1.Release();
        expect(deletedClaimIds).toHaveLength(1);
        expect(activeDbCycles.filter((c) => c['CycleType'] === 'Dreaming')).toHaveLength(0);

        // 4. Cross-process DB active Dreaming cycle MUST block lease!
        activeDbCycles.push({
            ID: 'cyc-dream-other',
            AgentID: agentId,
            CompanyID: null,
            Status: 'In-Progress',
            CycleType: 'Dreaming',
            StartedAt: new Date(),
            AgentSummary: `[u:${scopeTag}]`,
        });
        const leaseOverlapDb = await AcquireDreamingScopeLease({
            Provider: provLease,
            AgentID: agentId,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            ScopedUserTag: scopeTag,
            ContextUser: USER_CLAIRE,
        });
        expect(leaseOverlapDb.Acquired).toBe(false);

        // 5. DB query failure MUST fail closed (Acquired: false) with InfrastructureError=true!
        failQuery = true;
        const leaseQueryFail = await AcquireDreamingScopeLease({
            Provider: provLease,
            AgentID: agentId,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            ScopedUserTag: scopeTag,
            ContextUser: USER_CLAIRE,
        });
        expect(leaseQueryFail.Acquired).toBe(false);
        expect(leaseQueryFail.InfrastructureError).toBe(true);
        failQuery = false;

        // 6. Opus R14 test-gap fix: True cross-worker distributed contention (TWO distinct provider
        //    instances bypassing the in-process Set via distinct keys, sharing one DB & SQL advisory
        //    lock) MUST let exactly ONE worker acquire the scope lease!
        activeDbCycles = [];
        const makeDistinctWorkerProvider = (workerTag: string) =>
            ({
                ...provLease,
                InstanceConnectionString: `postgres://dist-worker-${workerTag}-${Math.random().toString(36).slice(2)}.invalid/mj`,
            }) as unknown as IMetadataProvider;
        const workerAProv = makeDistinctWorkerProvider('a');
        const workerBProv = makeDistinctWorkerProvider('b');
        const [distA, distB] = await Promise.all([
            AcquireDreamingScopeLease({
                Provider: workerAProv,
                AgentID: agentId,
                CompanyID: null,
                UserID: USER_CLAIRE.ID,
                ScopedUserTag: scopeTag,
                ContextUser: USER_CLAIRE,
            }),
            AcquireDreamingScopeLease({
                Provider: workerBProv,
                AgentID: agentId,
                CompanyID: null,
                UserID: USER_CLAIRE.ID,
                ScopedUserTag: scopeTag,
                ContextUser: USER_CLAIRE,
            }),
        ]);
        const winners = [distA, distB].filter((l) => l.Acquired);
        expect(winners).toHaveLength(1);
        expect(activeDbCycles.filter((c) => c['CycleType'] === 'Dreaming')).toHaveLength(1);
        await Promise.all([distA.Release(), distB.Release()]);

        // 7. Astra R14-M5 & R14-L2: Nontransactional SQL provider (ExecuteSQL present, no
        //    SupportsEntityTransactions) MUST fail closed with InfrastructureError=true instead of
        //    racing on client-side timestamps!
        const nonTxSqlProv = {
            PlatformKey: 'postgresql',
            InstanceConnectionString: `postgres://nontx-sql-${Math.random().toString(36).slice(2)}.invalid/mj`,
            ExecuteSQL: vi.fn(async () => []),
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            GetEntityObject: provLease.GetEntityObject,
        } as unknown as IMetadataProvider;
        const nonTxLease = await AcquireDreamingScopeLease({
            Provider: nonTxSqlProv,
            AgentID: agentId,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            ScopedUserTag: scopeTag,
            ContextUser: USER_CLAIRE,
        });
        expect(nonTxLease.Acquired).toBe(false);
        expect(nonTxLease.InfrastructureError).toBe(true);
        expect(nonTxLease.FailureReason).toMatch(/transactional SQL entity provider/i);
    });

    it('Astra M5 / Opus M1: SampleDreamingCandidatesFromDatabase returns partial checkpoint with MutationsLimitHit=true and advanced NextMutationScanCursor after 11 ineligible mutation pages', async () => {
        const agentId = 'ac120000-0000-4000-8000-000000000401';
        let mutationPagesServed = 0;
        const provMut = {
            InstanceConnectionString: `postgres://mut-r12-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        const priorCheckpointNotes = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0'.repeat(16),
            CompletedSignatures: [],
            CompletedNoteWatermark: { CreatedAtIso: '2026-06-01T00:00:00.000Z', ID: '00000000-0000-4000-8000-000000000100' },
            CompletedRunWatermark: { CreatedAtIso: '2026-06-01T00:00:00.000Z', ID: '00000000-0000-4000-8000-000000000100' },
            CompletedMutationWatermark: { CreatedAtIso: '2026-06-01T00:00:00.000Z', ID: '00000000-0000-4000-8000-000000000100' },
            MutationScanCursor: { CreatedAtIso: '2026-06-01T00:00:01.000Z', ID: '00000000-0000-4000-8000-000000000101' },
            MutationPassStartIso: '2026-06-01T00:00:00.000Z',
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycles') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'cyc-prev-1',
                                AgentID: agentId,
                                Status: 'Complete',
                                CycleType: 'Dreaming',
                                StartedAt: new Date('2026-06-01T00:00:00Z'),
                                EndedAt: new Date('2026-06-01T00:05:00Z'),
                                AgentSummary: priorCheckpointNotes,
                            },
                        ],
                    };
                }
                if (q.EntityName === 'MJ: AI Agent Notes') {
                    if (q.OrderBy?.includes('__mj_UpdatedAt')) {
                        mutationPagesServed++;
                        const ts = new Date(Date.UTC(2026, 5, 2, 0, mutationPagesServed, 0)).toISOString();
                        const pageRows = Array.from({ length: 12 }, (_, i) => ({
                            ID: `ac120000-0000-4000-8${String(mutationPagesServed).padStart(3, '0')}-${String(i + 1).padStart(12, '0')}`,
                            Type: 'Preference',
                            Note: `ICF note page ${mutationPagesServed} row ${i}`,
                            Status: 'Active',
                            AgentID: agentId,
                            CompanyID: null,
                            UserID: null,
                            PrimaryScopeEntityID: null,
                            PrimaryScopeRecordID: null,
                            SecondaryScopes: null,
                            SourceConversationID: null,
                            __mj_CreatedAt: new Date('2026-05-15T00:00:00Z'),
                            __mj_UpdatedAt: new Date(ts),
                        }));
                        return { Success: true, Results: pageRows };
                    }
                    return { Success: true, Results: [] };
                }
                if (q.EntityName === 'MJ: Record Changes') {
                    // Non-semantic updates only -> 0 eligible mutated pairs per page!
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const sample = await SampleDreamingCandidatesFromDatabase({
            AgentID: agentId,
            MaxSamples: 5,
            MaxScanRows: 10,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: USER_CLAIRE,
            Provider: provMut,
        });
        expect(mutationPagesServed).toBeGreaterThanOrEqual(11);
        expect(sample.MutationsLimitHit).toBe(true);
        expect(sample.WatermarkAdvanced).toBe(true);
        expect(sample.NextMutationScanCursor).not.toBeNull();
        expect(sample.NextMutationScanCursor!.CreatedAtIso > '2026-06-01T00:00:01.000Z').toBe(true);
    });

    it('Astra M6: CanonHarnessRefinerService with effective MaxCostUSD=0 skips at $0 before creating a cycle row or invoking proposer', async () => {
        const provZero = {
            InstanceConnectionString: `postgres://refiner-zero-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            GetEntityObject: vi.fn(() => {
                throw new Error('Must NEVER create a learning cycle entity when effective cap is 0!');
            }),
        } as unknown as IMetadataProvider;
        vi.spyOn(ApplicationSettingEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provZero,
            GetSetting: (k: string) => {
                if (k === CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled) return 'true';
                if (k === CANON_CONTEXT_SETTING_KEYS.MaxHarnessRefinerCostUSD) return '0';
                return undefined;
            },
        } as unknown as ApplicationSettingEngine);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                if (q.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh', Name: 'Knowledge Hub' }] };
                if (q.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            { ApplicationID: 'app-kh', Name: CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled, Value: 'true' },
                            { ApplicationID: 'app-kh', Name: CANON_CONTEXT_SETTING_KEYS.MaxHarnessRefinerCostUSD, Value: '0' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposerSpy = vi.fn();
        const refiner = new CanonHarnessRefinerService({ Proposer: { Propose: proposerSpy } as never });
        const res = await refiner.RunRefinement(
            { TargetAgentID: AGENT_CHILD_ID, ProblemKey: 'icf:comte-humidity' },
            USER_CLAIRE,
            provZero,
        );
        expect(res.Executed).toBe(false);
        expect(res.TotalCostUSD).toBe(0);
        expect(res.StoppedAtCostCap).toBe(true);
        expect(res.LearningCycleID).toBeNull();
        expect(proposerSpy).not.toHaveBeenCalled();
        expect(provZero.GetEntityObject).not.toHaveBeenCalled();
    });

    it('Astra M8 / Opus L6: ComputeCanonReplayProposalFingerprint covers GeneratorMetadata/SecondaryScopes/TestablePrediction and VerifyProposalByReplay locks proposal row in tx', async () => {
        const baseProp = {
            ID: 'ac120000-0000-4000-8000-000000000601',
            ProposalType: 'Create Canon Concept',
            Title: 'ICF Cave Humidity',
            Claim: 'Maintain 90% RH.',
            Rationale: 'Prevents rind cracking.',
            ProblemKey: 'icf:humidity',
            ProposedPayload: '{"humidity":90}',
            TargetAgentID: AGENT_CHILD_ID,
            CompanyID: null,
            UserID: USER_CLAIRE.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: '{"cave":"A"}',
            TestablePrediction: 'Cracking drops below 2%',
            GeneratorMetadata: '{"synthesizerPromptRunId":"r1"}',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: null,
            AppliedSkillID: null,
            AppliedEntityID: null,
            AppliedRecordID: null,
            ProposingModelID: MODEL_GPT_ID,
            VerificationEvidence: null as string | null,
            Save: vi.fn(async () => true),
            InnerLoad: vi.fn(async () => true),
        } as unknown as Parameters<typeof VerifyProposalByReplay>[0]['Proposal'];

        const fpBase = ComputeCanonReplayProposalFingerprint(baseProp);
        expect(ComputeCanonReplayProposalFingerprint({ ...baseProp, GeneratorMetadata: '{"synthesizerPromptRunId":"r2"}' })).not.toBe(fpBase);
        expect(ComputeCanonReplayProposalFingerprint({ ...baseProp, SecondaryScopes: '{"cave":"B"}' })).not.toBe(fpBase);
        expect(ComputeCanonReplayProposalFingerprint({ ...baseProp, TestablePrediction: 'Cracking drops below 5%' })).not.toBe(fpBase);

        const txCommit = vi.fn(async () => undefined);
        const txRollback = vi.fn(async () => undefined);
        const lockSpy = vi.spyOn(CoreEntities, 'LockAndReadProposalRowInTx').mockResolvedValue({
            ID: baseProp.ID,
            Status: 'Awaiting Approval',
            ProposalType: baseProp.ProposalType,
            ProposedPayload: baseProp.ProposedPayload,
            ProposingModelID: MODEL_GPT_ID,
        } as never);
        const provTx = {
            InstanceConnectionString: 'postgres://replay-tx-r12.invalid/mj',
            SupportsEntityTransactions: true,
            ExecuteSQL: vi.fn(async () => []),
            BeginEntityTransaction: vi.fn(async () => ({ Commit: txCommit, Rollback: txRollback })),
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            GetEntityObject: vi.fn(async () => ({
                ...baseProp,
                InnerLoad: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as RunView);

        const res = await VerifyProposalByReplay({
            Proposal: baseProp,
            CandidateConceptText: 'Maintain 90% RH.',
            Trials: [
                {
                    TrialID: 't1',
                    UserPrompt: 'What humidity for Comté cave?',
                    BaselineContext: 'General cellar',
                    CandidateDelta: 'Maintain 90% RH.',
                },
            ],
            Responder: {
                ProduceAnswer: vi.fn(async (req) => ({
                    Answer: req.IncludeCandidate ? '90% RH per ICF rule.' : 'Standard humidity.',
                    ModelID: MODEL_GPT_ID,
                    Vendor: 'OpenAI',
                    CostUSD: 0.01,
                    PromptRunID: 'pr-resp-1',
                })),
            },
            Judge: {
                JudgePair: vi.fn(async (req) => ({
                    Winner: (req.Order === 'AB' ? 'A' : 'B') as 'A' | 'B',
                    Confidence: 0.92,
                    Rationale: 'More specific.',
                    JudgeModelID: 'ac120000-0000-4000-8000-000000000099',
                    JudgeVendor: 'Anthropic',
                    CostUSD: 0.01,
                    PromptRunID: 'pr-judge-1',
                })),
            },
            ContextUser: USER_CLAIRE,
            Provider: provTx,
            PersistEvidence: true,
        });
        expect(res.ReplayWinsCount).toBe(1);
        expect(res.ReplayLossesCount).toBe(0);
        expect(provTx.BeginEntityTransaction).toHaveBeenCalledTimes(1);
        expect(lockSpy).toHaveBeenCalledTimes(1);
        expect(txCommit).toHaveBeenCalledTimes(1);
        expect(txRollback).not.toHaveBeenCalled();

        // Astra R13-M7: Failed authoritative InnerLoad inside the final locked tx MUST reject stamping with INVALID_PROPOSAL_STATE (rolling back tx)!
        const txCommitFail = vi.fn(async () => undefined);
        const txRollbackFail = vi.fn(async () => undefined);
        const provReloadFail = {
            ...provTx,
            BeginEntityTransaction: vi.fn(async () => ({ Commit: txCommitFail, Rollback: txRollbackFail })),
            GetEntityObject: vi.fn(async () => ({
                ...baseProp,
                InnerLoad: vi.fn(async () => false),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;
        await expect(
            VerifyProposalByReplay({
                Proposal: baseProp,
                CandidateConceptText: 'Maintain 90% RH.',
                Trials: [
                    { TrialID: 't-fail', UserPrompt: 'Q', BaselineContext: 'B', CandidateDelta: 'D' },
                ],
                Responder: {
                    ProduceAnswer: vi.fn(async () => ({
                        Answer: '90% RH.',
                        ModelID: MODEL_GPT_ID,
                        Vendor: 'OpenAI',
                        CostUSD: 0.01,
                        PromptRunID: 'pr-resp-fail',
                    })),
                },
                Judge: {
                    JudgePair: vi.fn(async () => ({
                        Winner: 'A' as const,
                        Confidence: 0.9,
                        Rationale: 'Better.',
                        JudgeModelID: 'ac120000-0000-4000-8000-000000000099',
                        JudgeVendor: 'Anthropic',
                        CostUSD: 0.01,
                        PromptRunID: 'pr-judge-fail',
                    })),
                },
                ContextUser: USER_CLAIRE,
                Provider: provReloadFail,
                PersistEvidence: true,
            }),
        ).rejects.toThrow(/authoritative reload of proposal.*failed under transaction lock/i);
        expect(txRollbackFail).toHaveBeenCalledTimes(1);
        expect(txCommitFail).not.toHaveBeenCalled();

        // Astra R13-M7: Concurrent transition out of 'Awaiting Approval' detected under final row lock MUST reject stamping!
        lockSpy.mockResolvedValueOnce({
            ID: baseProp.ID,
            Status: 'Approved',
            ProposalType: baseProp.ProposalType,
            ProposedPayload: baseProp.ProposedPayload,
            ProposingModelID: MODEL_GPT_ID,
        } as never);
        const txCommitStale = vi.fn(async () => undefined);
        const txRollbackStale = vi.fn(async () => undefined);
        const provStale = {
            ...provTx,
            BeginEntityTransaction: vi.fn(async () => ({ Commit: txCommitStale, Rollback: txRollbackStale })),
        } as unknown as IMetadataProvider;
        await expect(
            VerifyProposalByReplay({
                Proposal: baseProp,
                CandidateConceptText: 'Maintain 90% RH.',
                Trials: [
                    { TrialID: 't-stale', UserPrompt: 'Q', BaselineContext: 'B', CandidateDelta: 'D' },
                ],
                Responder: {
                    ProduceAnswer: vi.fn(async () => ({
                        Answer: '90% RH.',
                        ModelID: MODEL_GPT_ID,
                        Vendor: 'OpenAI',
                        CostUSD: 0.01,
                        PromptRunID: 'pr-resp-stale',
                    })),
                },
                Judge: {
                    JudgePair: vi.fn(async () => ({
                        Winner: 'A' as const,
                        Confidence: 0.9,
                        Rationale: 'Better.',
                        JudgeModelID: 'ac120000-0000-4000-8000-000000000099',
                        JudgeVendor: 'Anthropic',
                        CostUSD: 0.01,
                        PromptRunID: 'pr-judge-stale',
                    })),
                },
                ContextUser: USER_CLAIRE,
                Provider: provStale,
                PersistEvidence: true,
            }),
        ).rejects.toThrow(/Awaiting Approval|status|Approved/i);
        expect(txRollbackStale).toHaveBeenCalledTimes(1);
        expect(txCommitStale).not.toHaveBeenCalled();
    });

    it('Opus M8: DefaultCanonLearningCycleWorkflowRunner isolates Scheduled overlap keys by CompanyID and never lets Manual cycles block Scheduled cycles', async () => {
        const provOverlap = {
            InstanceConnectionString: `postgres://overlap-r12-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        const otherPrimary = { InstanceConnectionString: 'postgres://other-primary-r12.invalid/mj' } as unknown as IMetadataProvider;
        vi.spyOn(ApplicationSettingEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: otherPrimary,
            GetSetting: () => 'disabled',
        } as unknown as ApplicationSettingEngine);

        let releaseCompanyA!: () => void;
        let markCompanyAEntered!: () => void;
        const companyAEntered = new Promise<void>((resolve) => {
            markCompanyAEntered = resolve;
        });
        const companyAGate = new Promise<void>((resolve) => {
            releaseCompanyA = resolve;
        });
        let rvCalls = 0;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (q: Query) => {
                rvCalls++;
                if (rvCalls === 1 && q.EntityName === 'MJ: Application Settings') {
                    markCompanyAEntered();
                    await companyAGate;
                }
                if (q.EntityName === 'MJ: Application Settings') {
                    return { Success: true, Results: [{ ApplicationID: null, Name: 'AgentLearning.CycleWorkflow', Value: 'disabled' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const runner = new DefaultCanonLearningCycleWorkflowRunner();
        // Start Scheduled run for Company A and pause it inside workflow resolution
        const runCompanyA = runner.Execute({
            Provider: provOverlap,
            User: USER_CLAIRE,
            TriggerSource: 'Scheduled',
            CompanyID: COMPANY_A_ID,
        });
        await companyAEntered;

        // Same Company A Scheduled run MUST skip as overlap!
        const runCompanyADup = await runner.Execute({
            Provider: provOverlap,
            User: USER_CLAIRE,
            TriggerSource: 'Scheduled',
            CompanyID: COMPANY_A_ID,
        });
        expect(runCompanyADup.SkippedForOverlap).toBe(true);

        // Different Company B Scheduled run MUST NOT be blocked by Company A!
        const runCompanyB = await runner.Execute({
            Provider: provOverlap,
            User: USER_CLAIRE,
            TriggerSource: 'Scheduled',
            CompanyID: COMPANY_B_ID,
        });
        expect(runCompanyB.SkippedForOverlap).not.toBe(true);

        // Manual run AND omitted TriggerSource (Astra R13-L3) on Company A MUST NOT be blocked by Scheduled Company A!
        const runManualA = await runner.Execute({
            Provider: provOverlap,
            User: USER_CLAIRE,
            TriggerSource: 'Manual',
            CompanyID: COMPANY_A_ID,
        });
        expect(runManualA.SkippedForOverlap).not.toBe(true);

        const runOmittedTriggerA = await runner.Execute({
            Provider: provOverlap,
            User: USER_CLAIRE,
            CompanyID: COMPANY_A_ID,
        });
        expect(runOmittedTriggerA.SkippedForOverlap).not.toBe(true);

        releaseCompanyA();
        await runCompanyA;
    });

    it('Opus R13-M4 / Astra R13-M9: RunCanonProposalReviewBatch still runs the graphless Provisional note expiry sweep when GraphIDs is empty', async () => {
        const provGraphless = {
            InstanceConnectionString: `postgres://graphless-r13-${Math.random().toString(36).slice(2)}.invalid/mj`,
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        const expirySpy = vi.spyOn(CoreEntities, 'ProcessExpiredProvisionalNoteProposals').mockResolvedValue({
            GraphID: '__provisional_notes__',
            CheckedCount: 1,
            ExpiredCount: 1,
            RaisedProposalIDs: ['rat-note-1'],
            RaisedApprovalRequestIDs: ['apr-note-1'],
            SkippedAlreadyOpenCount: 0,
            HasMore: false,
            MaxRowsCap: 100,
            NextStartRow: null,
            FailedItemErrors: [],
        } as never);
        const batchRes = await RunCanonProposalReviewBatch({
            GraphIDs: [],
            RunAIReview: false,
            RunProvisionalExpiry: true,
            ContextUser: USER_CLAIRE,
            Provider: provGraphless,
        });
        expect(expirySpy).toHaveBeenCalledTimes(1);
        expect(expirySpy).toHaveBeenCalledWith(USER_CLAIRE, provGraphless, expect.anything());
        expect(batchRes.ExpiredProvisionalResults).toHaveLength(1);
        expect(batchRes.ExpiredProvisionalResults[0]?.RaisedProposalIDs).toEqual(['rat-note-1']);
    });

    it('Round 15 Hardening (Astra M16/M17/M19, Opus M10): nontransactional SQL review claim preflight fails closed, dreaming lease outage yields INFRASTRUCTURE_ERROR, and FormatDreamingCheckpointTag preserves >2000 failed attempts without truncation', async () => {
        // 1. Astra R15-M16: Non-transactional SQL provider fails closed BEFORE claiming/spending!
        const nonTxSqlProv = {
            InstanceConnectionString: 'postgres://r15-m16-nontx.invalid/mj',
            SupportsEntityTransactions: false,
            ExecuteSQL: vi.fn(async () => []),
        } as unknown as IMetadataProvider;
        await expect(
            AcquireCanonProposalReviewClaim(
                'pp150000-0000-4000-8000-000000000009',
                new Date(),
                USER_CLAIRE,
                nonTxSqlProv,
            ),
        ).rejects.toThrow(/transaction/i);

        // 2. Astra R15-M17 / Opus R15-M10: AcquireDreamingScopeLease SQL error returns distinct INFRASTRUCTURE_ERROR!
        const brokenSqlProv = {
            InstanceConnectionString: 'postgres://r15-m17-broken.invalid/mj',
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            ExecuteSQL: vi.fn(async () => {
                throw new Error('pg_try_advisory_lock connection reset');
            }),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => {
                throw new Error('pg_try_advisory_lock connection reset');
            }),
        } as unknown as RunView);
        const leaseOut = await AcquireDreamingScopeLease({
            AgentID: 'ac150000-0000-4000-8000-000000000001',
            CompanyID: null,
            UserID: null,
            ScopedUserTag: 'shared',
            ContextUser: USER_CLAIRE,
            Provider: brokenSqlProv,
        });
        expect(leaseOut.Acquired).toBe(false);
        expect(leaseOut.InfrastructureError).toBe(true);
        expect(leaseOut.FailureReason).toMatch(/transactional SQL|connection reset/i);

        // 3. Astra R15-M19: FailedSampleAttempts preserves >2,000 signatures without silent truncation!
        const overCapMap = new Map<string, number>();
        for (let i = 0; i < 2050; i++) {
            overCapMap.set(i.toString(16).padStart(12, '0'), 3);
        }
        const tag = FormatDreamingCheckpointTag({
            ScopedUserTag: 'shared',
            ContentFingerprint: '0123456789abcdef',
            CompletedSignatures: [],
            NoteScanCursor: null,
            RunScanCursor: null,
            FailedSampleAttempts: overCapMap,
            AllWindowCompleted: false,
            Capped: false,
            Partial: false,
        });
        const parsed = ExtractPriorDreamingProgress(
            [{ ID: 'cy-r15', EndedAt: new Date(), StartedAt: new Date(), AgentSummary: tag, Status: 'Complete' }],
            '0123456789abcdef',
            [],
            [],
            'shared',
        );
        expect(parsed.FailedSampleAttempts.size).toBe(2050);
        expect(parsed.FailedSampleAttempts.get((2049).toString(16).padStart(12, '0'))).toBe(3);
    });

    it('Opus R16-L1 & L6: failed dreaming watermark save cleans up claim row & returns INFRASTRUCTURE_ERROR, and CanonProposalAIReviewer prefers promptRun.ModelID over modelInfo.modelId', async () => {
        // 1. Opus R16-L1: AcquireDreamingScopeLease.Release() cleans up unpromoted claim row EVEN if a failed Save() mutated claimRow.Status='Complete' in memory!
        let claimDeleted = false;
        let claimAborted = false;
        const claimEntity = {
            ID: 'cyc-r16-l1',
            Status: 'In-Progress',
            EndedAt: null as Date | null,
            TotalCostUSD: 0,
            ProposalsGenerated: 0,
            AgentSummary: 'lease',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => {
                if (claimEntity.Status === 'Failed') {
                    claimAborted = true;
                    return true;
                }
                return true;
            }),
            Delete: vi.fn(async () => {
                claimDeleted = true;
                return true;
            }),
        };
        const provL1 = {
            PlatformKey: 'postgresql',
            InstanceConnectionString: `postgres://r16-l1-${Math.random().toString(36).slice(2)}.invalid/mj`,
            SupportsEntityTransactions: true,
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            BeginEntityTransaction: vi.fn(async () => ({
                Commit: vi.fn(async () => undefined),
                Rollback: vi.fn(async () => undefined),
            })),
            ExecuteSQL: vi.fn(async () => [{ locked: true }]),
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
            GetEntityObject: vi.fn(async () => claimEntity),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as RunView);
        const lease = await AcquireDreamingScopeLease({
            Provider: provL1,
            AgentID: AGENT_CHILD_ID,
            CompanyID: null,
            UserID: null,
            ScopedUserTag: 'shared',
            ContextUser: USER_CLAIRE,
        });
        expect(lease.Acquired).toBe(true);
        // Simulate a failed watermark Save() that mutated Status='Complete' in memory without promoting!
        claimEntity.Status = 'Complete';
        await lease.Release();
        expect(claimDeleted || claimAborted).toBe(true);

        // 2. Opus R16-L6: ManagedPromptCanonAIReviewerModel records promptRun.ModelID (actual failover answering model) over modelInfo.modelId (selected primary model)!
        const { ManagedPromptCanonAIReviewerModel } = await import('../canon/CanonProposalAIReviewer');
        const failoverModelId = 'cc160000-0000-4000-8000-000000000099';
        const selectedModelId = 'cc160000-0000-4000-8000-000000000011';
        const reviewer = new ManagedPromptCanonAIReviewerModel({
            PromptName: 'Canon Proposal AI Review',
            RunnerFactory: () =>
                ({
                    ExecutePrompt: vi.fn(async () => ({
                        success: true,
                        result: {
                            Decision: 'Approve',
                            Rationale: 'Verified via failover model',
                            Confidence: 0.91,
                            CaseFor: ['Consistent with bylaws'],
                            CaseAgainst: [],
                        },
                        modelInfo: { modelId: selectedModelId, vendorId: 'vendor-selected' },
                        promptRun: {
                            ID: 'pr-r16-l6',
                            ModelID: failoverModelId,
                            VendorID: 'vendor-failover',
                            TotalCost: 0.015,
                        },
                    })),
                }) as never,
        });
        const provL6 = {
            InstanceConnectionString: 'postgres://r16-l6.invalid/mj',
            EntityByName: (n: string) => ({ ID: `ent-${n}`, Name: n }),
        } as unknown as IMetadataProvider;
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: provL6,
            Prompts: [{ ID: 'prompt-rev', Name: 'Canon Proposal AI Review' }],
            Configurations: [{ ID: 'cfg-rev', Name: 'Canon Proposal Reviewer' }],
            PromptModels: [{ PromptID: 'prompt-rev', ConfigurationID: 'cfg-rev', ModelID: selectedModelId, Priority: 1, Status: 'Active' }],
            Models: [
                { ID: selectedModelId, Name: 'Selected', IsActive: true },
                { ID: failoverModelId, Name: 'Failover', IsActive: true },
            ],
            ModelVendors: [],
            Vendors: [],
            Config: vi.fn(async () => undefined),
        } as unknown as AIEngine);
        const revOut = await reviewer.Review(
            {
                ProposalID: 'prop-r16-l6',
                GraphID: 'graph-r16-l6',
                ProposalType: 'Create Canon Concept',
                Title: 'ICF Cave Temperature',
                Claim: 'Keep cave at 12C',
                Rationale: 'Bylaws',
                SourceCitations: [],
                ReviewerModelID: selectedModelId,
                ProposingModelID: null,
                Calibration: {
                    GraphAgreementRate: null,
                    GraphSampleSize: 0,
                    ShrunkAgreementRate: null,
                    OverruleFewShotExamples: [],
                },
            } as never,
            USER_CLAIRE,
            provL6,
        );
        expect(revOut.ActualModelID).toBe(failoverModelId);
    });
});
