import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    type AgentUserPolicySettingsSchema,
    type MJAIAgentEntityExtended,
    type MJAIAgentTypeEntity,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentPromptCatalogAndNarrowingHelper } from '../helpers/prompt/AgentPromptCatalogAndNarrowingHelper';
import { AgentPromptHelper } from '../helpers/prompt/AgentPromptHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

const BASE_AGENT_ID = '11111111-1111-4111-8111-111111111111';
const DERIVED_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

const COS_SCHEMA: AgentUserPolicySettingsSchema = {
    version: 1,
    settings: [
        {
            key: 'briefingTone',
            label: 'Briefing Style',
            type: 'enum',
            defaultValue: 'ExecutiveBullets',
            group: 'Briefings & Communication',
            options: [
                { value: 'Concise', label: 'Concise' },
                { value: 'ExecutiveBullets', label: 'Executive Bullets' },
                { value: 'Detailed', label: 'Detailed' },
            ],
        },
        {
            key: 'quietHoursRespect',
            label: 'Respect Quiet Hours',
            type: 'boolean',
            defaultValue: true,
            group: 'Focus & Escalation',
        },
    ],
};

function makeAgent(overrides: Partial<MJAIAgentEntityExtended>): MJAIAgentEntityExtended {
    return {
        ID: BASE_AGENT_ID,
        Name: 'Chief of Staff',
        Description: 'Executive assistant',
        BaseAgentID: null,
        ParentID: null,
        Parent: null,
        Configuration: null,
        TypeID: 't1',
        Status: 'Active',
        ...overrides,
    } as MJAIAgentEntityExtended;
}

function makeEmptyBaseCatalog(): Record<string, unknown> {
    return {
        uniqueActiveSubAgents: [],
        subAgentDetails: '',
        subAgentCount: 0,
        baseActionsRaw: [],
        activeActions: [],
        actionDetails: '',
        availableSkills: [],
        baseAgentTypePromptParams: {},
        agentTypePromptParams: {},
    };
}

describe('AgentPromptCatalogAndNarrowingHelper — UserPolicySettings prompt propagation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('injects resolved UserPolicySettings and renders them inside userPolicyContext for derived agents', async () => {
        const baseAgent = makeAgent({
            ID: BASE_AGENT_ID,
            Name: 'Chief of Staff',
            Configuration: JSON.stringify({ UserPolicySettingsSchema: COS_SCHEMA }),
        });
        const derivedAgent = makeAgent({
            ID: DERIVED_AGENT_ID,
            Name: 'Juan',
            BaseAgentID: BASE_AGENT_ID,
            Configuration: null,
        });

        const policy = {
            ID: 'p1',
            AgentID: DERIVED_AGENT_ID,
            UserID: USER_ID,
            Status: 'Active',
            OnboardingStatus: 'Completed',
            AgentDisplayName: 'Juan',
            DisplayNameOverride: 'Juan',
            CoordinationMode: 'Coordinator',
            DefaultDataAccessMode: 'UserCeiling',
            EmailChannelMode: 'DraftOnly',
            CalendarChannelMode: 'ProposeWithApproval',
            PhoneChannelMode: 'Disabled',
            MessagingChannelMode: 'DraftOnly',
            AllowInternalMessaging: true,
            AllowInterAgentCoordination: true,
            RequireApprovalForExternalComms: true,
            RequireApprovalForFinancials: true,
            RequireApprovalForDestructiveActions: true,
            Settings: JSON.stringify({
                UserPolicySettings: {
                    briefingTone: 'Concise',
                    quietHoursRespect: false,
                    unknownDroppedKey: 'ignored',
                },
            }),
        } as unknown as MJAIAgentUserPolicyEntity;

        const mockEngine = {
            Agents: [baseAgent, derivedAgent],
            AgentTypes: [{ ID: 't1', Name: 'Loop' } as unknown as MJAIAgentTypeEntity],
            AgentActions: [],
            AgentSkills: [],
            AgentRelationships: [],
            GetAgentBaseCatalog: vi.fn(() => makeEmptyBaseCatalog()),
            SetAgentBaseCatalog: vi.fn(),
            GetAgentInheritanceChain: vi.fn(() => [baseAgent, derivedAgent]),
            GetEffectiveAgentUserPolicySettingsSchema: vi.fn(() => COS_SCHEMA),
            GetAutoActivatableSkillsForAgent: vi.fn(() => []),
            GetUserRunnableAgentDirectory: vi.fn(() => []),
            GetAgentConfigurationPresets: vi.fn(() => []),
        };
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(mockEngine as unknown as AIEngine);
        vi.spyOn(AgentUserPolicyEngine.Instance, 'GetCachedEffectivePolicyForAgentChain').mockReturnValue(policy);

        const contextUser = { ID: USER_ID, Name: 'Alice', Email: 'alice@example.com' } as unknown as UserInfo;
        const ctx = CreateMockAgentRunContext({
            Depth: 0,
            EffectiveSkills: [],
            Hooks: {
                AvailableSkills: vi.fn(async (skills) => skills),
                FilterAvailableSkills: vi.fn(async (_a, skills) => skills),
                ResolveAgentTypePromptParams: vi.fn(() => ({})),
            },
        });
        vi.spyOn(ctx.ActionPolicyHelper, 'CallerContextSections').mockReturnValue({
            clientToolDetails: '',
            appContext: '',
        });

        const promptHelper = new AgentPromptHelper();
        const catalogHelper = new AgentPromptCatalogAndNarrowingHelper();
        const data = (await catalogHelper.GatherPromptTemplateData(
            ctx,
            promptHelper,
            derivedAgent,
            contextUser
        )) as Record<string, unknown>;

        expect(data['userPolicySettings']).toEqual({
            briefingTone: 'Concise',
            quietHoursRespect: false,
        });
        const policyBlock = String(data['userPolicyContext'] ?? '');
        expect(policyBlock).toContain('**Agent-Specific User Settings**:');
        expect(policyBlock).toContain('**Briefing Style** (`briefingTone`): `Concise`');
        expect(policyBlock).toContain('**Respect Quiet Hours** (`quietHoursRespect`): `Disabled`');
    });

    it('provides schema defaults in userPolicySettings even when no explicit user policy row exists yet', async () => {
        const baseAgent = makeAgent({
            ID: BASE_AGENT_ID,
            Name: 'Chief of Staff',
            Configuration: JSON.stringify({ UserPolicySettingsSchema: COS_SCHEMA }),
        });

        const mockEngine = {
            Agents: [baseAgent],
            AgentTypes: [{ ID: 't1', Name: 'Loop' } as unknown as MJAIAgentTypeEntity],
            AgentActions: [],
            AgentSkills: [],
            AgentRelationships: [],
            GetAgentBaseCatalog: vi.fn(() => makeEmptyBaseCatalog()),
            SetAgentBaseCatalog: vi.fn(),
            GetAgentInheritanceChain: vi.fn(() => [baseAgent]),
            GetEffectiveAgentUserPolicySettingsSchema: vi.fn(() => COS_SCHEMA),
            GetAutoActivatableSkillsForAgent: vi.fn(() => []),
            GetUserRunnableAgentDirectory: vi.fn(() => []),
            GetAgentConfigurationPresets: vi.fn(() => []),
        };
        vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(mockEngine as unknown as AIEngine);
        vi.spyOn(AgentUserPolicyEngine.Instance, 'GetCachedPolicy').mockReturnValue(null);

        const contextUser = { ID: USER_ID, Name: 'Alice', Email: 'alice@example.com' } as unknown as UserInfo;
        const ctx = CreateMockAgentRunContext({
            Depth: 0,
            EffectiveSkills: [],
            Hooks: {
                AvailableSkills: vi.fn(async (skills) => skills),
                FilterAvailableSkills: vi.fn(async (_a, skills) => skills),
                ResolveAgentTypePromptParams: vi.fn(() => ({})),
            },
        });
        vi.spyOn(ctx.ActionPolicyHelper, 'CallerContextSections').mockReturnValue({
            clientToolDetails: '',
            appContext: '',
        });

        const promptHelper = new AgentPromptHelper();
        const catalogHelper = new AgentPromptCatalogAndNarrowingHelper();
        const data = (await catalogHelper.GatherPromptTemplateData(
            ctx,
            promptHelper,
            baseAgent,
            contextUser
        )) as Record<string, unknown>;

        expect(data['userPolicySettings']).toEqual({
            briefingTone: 'ExecutiveBullets',
            quietHoursRespect: true,
        });
    });
});
