import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@memberjunction/core', async (original) => ({
  RunInEntityTransaction: (await original<typeof import('@memberjunction/core')>()).RunInEntityTransaction,
  Metadata: vi.fn().mockImplementation(() => ({
    GetEntityObject: vi.fn().mockResolvedValue({
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
      Delete: vi.fn().mockResolvedValue(true),
      NewRecord: vi.fn(),
      Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
      ID: 'saved-id-1',
      Name: '',
      Description: null,
      IconClass: null,
      LogoURL: null,
      ParentID: null,
      DriverClass: null,
      ModelSelectionMode: 'Agent Type',
      TypeID: null,
      Status: 'Active',
      PayloadDownstreamPaths: null,
      PayloadUpstreamPaths: null,
      PayloadSelfReadPaths: null,
      PayloadSelfWritePaths: null,
      PayloadScope: null,
      FinalPayloadValidation: null,
      FinalPayloadValidationMode: 'Retry',
      FinalPayloadValidationMaxRetries: 3,
      StartingPayloadValidation: null,
      StartingPayloadValidationMode: 'Fail',
      MaxCostPerRun: null,
      MaxTokensPerRun: null,
      MaxIterationsPerRun: null,
      MaxTimePerRun: null,
      MinExecutionsPerRun: null,
      MaxExecutionsPerRun: null,
      DefaultPromptEffortLevel: null,
      ChatHandlingOption: null,
      DefaultArtifactTypeID: null,
      OwnerUserID: null,
      InvocationMode: 'Any',
      FunctionalRequirements: null,
      TechnicalDesign: null,
    }),
  })),
  RunView: vi.fn().mockImplementation(() => ({
    RunView: vi.fn().mockResolvedValue({
      Success: true,
      Results: [],
      RowCount: 0,
    }),
    RunViews: vi.fn().mockResolvedValue([
      { Success: true, Results: [], RowCount: 0 },
      { Success: true, Results: [], RowCount: 0 },
      { Success: true, Results: [], RowCount: 0 },
      { Success: true, Results: [], RowCount: 0 },
      { Success: true, Results: [], RowCount: 0 },
    ]),
  })),
  UserInfo: vi.fn(),
  LogError: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
  MJAIAgentEntity: vi.fn(),
  MJAIAgentActionEntity: vi.fn(),
  MJAIAgentRelationshipEntity: vi.fn(),
  MJAIAgentStepEntity: vi.fn(),
  MJAIAgentStepPathEntity: vi.fn(),
}));

vi.mock('@memberjunction/ai-core-plus', () => ({
  AgentSpec: vi.fn(),
  AgentActionSpec: vi.fn(),
  SubAgentSpec: vi.fn(),
  // The real rule is tested in ai-core-plus (agent-invocation-mode.test.ts).
  DefaultInvocationModeForAgentType: (agentTypeName?: string) => (agentTypeName === 'Flow' ? 'Sub-Agent' : 'Any'),
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { AgentSpec } from '@memberjunction/ai-core-plus';
import { FLOW_AGENT_TYPE_ID, LOOP_AGENT_TYPE_ID } from '../agent-kind';
import { AgentSpecSync } from '../agent-spec-sync';

describe('AgentSpecSync', () => {
  const mockUser = { ID: 'user-1', Name: 'Claire Dubois' } as UserInfo;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    it('should create empty spec when no args provided', () => {
      const sync = new AgentSpecSync();
      expect(sync.spec).toBeDefined();
      expect(sync.spec.ID).toBe('');
      expect(sync.spec.Name).toBe('');
      expect(sync.spec.Actions).toEqual([]);
      expect(sync.spec.SubAgents).toEqual([]);
    });

    it('should initialize with partial spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Test Agent',
        Description: 'A test agent',
      });
      expect(sync.spec.Name).toBe('Test Agent');
      expect(sync.spec.Description).toBe('A test agent');
      expect(sync.isDirty).toBe(true);
    });

    it('should store context user', () => {
      const sync = new AgentSpecSync({ Name: 'Test' }, mockUser);
      expect(sync.isDirty).toBe(true);
    });
  });

  describe('isDirty / isLoaded', () => {
    it('should be dirty when created with spec', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.isDirty).toBe(true);
      expect(sync.isLoaded).toBe(false);
    });

    it('should not be dirty when created empty', () => {
      const sync = new AgentSpecSync();
      expect(sync.isDirty).toBe(false);
    });
  });

  describe('markDirty', () => {
    it('should set dirty flag', () => {
      const sync = new AgentSpecSync();
      expect(sync.isDirty).toBe(false);
      sync.markDirty();
      expect(sync.isDirty).toBe(true);
    });
  });

  describe('markLoaded', () => {
    it('should set loaded flag', () => {
      const sync = new AgentSpecSync();
      expect(sync.isLoaded).toBe(false);
      sync.markLoaded();
      expect(sync.isLoaded).toBe(true);
    });
  });

  describe('toJSON', () => {
    it('should return a copy of the spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Test Agent',
        Description: 'Description',
      });
      const json = sync.toJSON();
      expect(json.Name).toBe('Test Agent');
      expect(json.Description).toBe('Description');
    });

    it('should return a new object (not the same reference)', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      const json = sync.toJSON();
      json.Name = 'Modified';
      expect(sync.spec.Name).toBe('Test');
    });
  });

  describe('FromRawSpec', () => {
    it('should create instance from raw spec', () => {
      const rawSpec = {
        ID: 'raw-1',
        Name: 'Raw Agent',
        StartingPayloadValidationMode: 'Fail' as const,
        Actions: [],
        SubAgents: [],
      };
      const sync = AgentSpecSync.FromRawSpec(rawSpec, mockUser);
      expect(sync.spec.Name).toBe('Raw Agent');
      expect(sync.isDirty).toBe(true);
    });
  });

  describe('mutation tracking', () => {
    it('should start with no mutations', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.getMutations()).toEqual([]);
    });

    it('should clear mutations', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      sync.clearMutations();
      expect(sync.getMutations()).toEqual([]);
    });
  });

  describe('initializeSpec defaults', () => {
    it('should set default StartingPayloadValidationMode to Fail', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.StartingPayloadValidationMode).toBe('Fail');
    });

    it('should set default FinalPayloadValidationMode to Retry', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.FinalPayloadValidationMode).toBe('Retry');
    });

    it('should set default InvocationMode to Any', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.InvocationMode).toBe('Any');
    });

    it('keeps a new Flow out of chat unless its author says otherwise', () => {
      expect(new AgentSpecSync({ Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID }).spec.InvocationMode).toBe('Sub-Agent');
      expect(new AgentSpecSync({ Name: 'Loop', TypeID: LOOP_AGENT_TYPE_ID }).spec.InvocationMode).toBe('Any');
      expect(new AgentSpecSync({ Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID, InvocationMode: 'Any' }).spec.InvocationMode).toBe('Any');
    });

    it('should set default ModelSelectionMode to Agent Type', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.ModelSelectionMode).toBe('Agent Type');
    });

    it('should default Actions and SubAgents to empty arrays', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.Actions).toEqual([]);
      expect(sync.spec.SubAgents).toEqual([]);
    });

    it('should default Steps and Paths to empty arrays', () => {
      const sync = new AgentSpecSync({ Name: 'Test' });
      expect(sync.spec.Steps).toEqual([]);
      expect(sync.spec.Paths).toEqual([]);
    });

    it('should preserve provided values', () => {
      const sync = new AgentSpecSync({
        Name: 'Test',
        MaxCostPerRun: 10.0,
        MaxTokensPerRun: 5000,
        InvocationMode: 'Top-Level',
      });
      expect(sync.spec.MaxCostPerRun).toBe(10.0);
      expect(sync.spec.MaxTokensPerRun).toBe(5000);
      expect(sync.spec.InvocationMode).toBe('Top-Level');
    });
  });

  describe('SaveToDatabase', () => {
    it('should skip save when not dirty and loaded', async () => {
      const sync = new AgentSpecSync();
      // Mark as loaded but not dirty
      sync.markLoaded();
      sync.spec.ID = 'existing-id';
      // isDirty is false by default for empty constructor
      const result = await sync.SaveToDatabase();
      expect(result.success).toBe(true);
      expect(result.mutations).toEqual([]);
    });

    it('should attempt save when dirty and return result', async () => {
      const sync = new AgentSpecSync({ Name: 'New Agent' }, mockUser);
      const result = await sync.SaveToDatabase();
      // SaveToDatabase returns a result object with agentId, success, and mutations
      expect(result.agentId).toBeDefined();
      expect(typeof result.success).toBe('boolean');
      expect(Array.isArray(result.mutations)).toBe(true);
    });

    describe('InvocationMode', () => {
      const EXISTING_ID = '00000000-0000-4000-8000-000000000050';

      /** Saves `spec` over an agent stored with `storedMode`, and returns the mode written. */
      async function savedMode(spec: Partial<AgentSpec>, storedMode?: string): Promise<unknown> {
        const agentEntity: Record<string, unknown> = {
          ID: EXISTING_ID,
          InvocationMode: storedMode,
          Load: vi.fn().mockResolvedValue(true),
          Save: vi.fn().mockResolvedValue(true),
          NewRecord: vi.fn(),
        };
        const provider = { GetEntityObject: vi.fn().mockResolvedValue(agentEntity) } as never;
        const sync = new AgentSpecSync(spec, mockUser, provider);
        await (sync as unknown as { saveAgentEntity(validate: boolean): Promise<string> }).saveAgentEntity(false);
        expect(agentEntity.Save).toHaveBeenCalledOnce();
        return agentEntity.InvocationMode;
      }

      it('is Sub-Agent for a new Flow and Any for a new Loop', async () => {
        expect(await savedMode({ Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID })).toBe('Sub-Agent');
        // Workflow authoring passes a correlation ID, which is still a new agent.
        expect(await savedMode({ ID: 'workflow-1', Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID })).toBe('Sub-Agent');
        expect(await savedMode({ Name: 'Loop', TypeID: LOOP_AGENT_TYPE_ID })).toBe('Any');
      });

      it('is what the author chose, on a new Flow or an existing one', async () => {
        expect(await savedMode({ Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID, InvocationMode: 'Any' })).toBe('Any');
        expect(await savedMode({ ID: EXISTING_ID, Name: 'Flow', InvocationMode: 'Top-Level' }, 'Sub-Agent')).toBe('Top-Level');
      });

      it('stays as stored when an update does not mention it', async () => {
        expect(await savedMode({ ID: EXISTING_ID, Name: 'Flow', TypeID: FLOW_AGENT_TYPE_ID }, 'Any')).toBe('Any');
        expect(await savedMode({ ID: EXISTING_ID, Name: 'Loop', TypeID: LOOP_AGENT_TYPE_ID }, 'Sub-Agent')).toBe('Sub-Agent');
      });
    });

    it('creates agent, steps, and paths when spec carries synthetic correlation IDs (e.g. from ConvertTaskGraphToAgentSpec)', async () => {
      const createdEntities: Array<{ entityName: string; entity: Record<string, unknown> }> = [];
      let uuidSeq = 0;
      const customProvider = {
        GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
          const id = `00000000-0000-0000-0000-00000000000${++uuidSeq}`;
          const entity: Record<string, unknown> = {
            ID: id,
            Load: vi.fn().mockRejectedValue(new Error('Load must not be called for synthetic non-UUID IDs')),
            NewRecord: vi.fn(),
            Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
            Save: vi.fn().mockResolvedValue(true),
          };
          createdEntities.push({ entityName, entity });
          return entity;
        }),
      };

      const sync = AgentSpecSync.FromRawSpec(
        {
          ID: 'workflow-1792442000-0',
          Name: 'Revenue Concentration Analysis',
          Status: 'Disabled',
          StartingPayloadValidationMode: 'Warn',
          Steps: [
            {
              ID: 'wf-node-1',
              Name: 'Top 5 Products',
              StepType: 'Sub-Agent',
              SubAgentID: '204FF1D6-A6E9-4B54-B3D8-2B7F82B8D3A2',
              StartingStep: true,
              PositionX: 120.4,
              PositionY: 40.6,
            },
            {
              ID: 'wf-node-2',
              Name: 'Render Chart',
              StepType: 'Sub-Agent',
              SubAgentID: '304FF1D6-A6E9-4B54-B3D8-2B7F82B8D3A2',
              StartingStep: false,
            },
          ],
          Paths: [
            {
              ID: 'wf-node-3',
              OriginStepID: 'wf-node-1',
              DestinationStepID: 'wf-node-2',
              Priority: 0,
            },
          ],
        },
        mockUser,
        customProvider as never,
      );

      const result = await sync.SaveToDatabase();
      expect(result.success).toBe(true);
      expect(result.agentId).toBe('00000000-0000-0000-0000-000000000001');

      const step1 = createdEntities[1].entity;
      const step2 = createdEntities[2].entity;
      const path1 = createdEntities[3].entity;

      expect(step1.PositionX).toBe(120);
      expect(step1.PositionY).toBe(41);
      expect(path1.OriginStepID).toBe(step1.ID);
      expect(path1.DestinationStepID).toBe(step2.ID);
    });
  });

  describe('spec with actions', () => {
    it('should initialize actions from partial spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Test Agent',
        Actions: [
          {
            AgentActionID: 'aa-1',
            ActionID: 'action-1',
            Status: 'Active',
          },
        ],
      });
      expect(sync.spec.Actions).toHaveLength(1);
      expect(sync.spec.Actions![0].ActionID).toBe('action-1');
    });
  });

  describe('spec with sub-agents', () => {
    it('should initialize sub-agents from partial spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Parent Agent',
        SubAgents: [
          {
            Type: 'child',
            SubAgent: {
              ID: 'child-1',
              Name: 'Child Agent',
              StartingPayloadValidationMode: 'Fail',
            },
          },
        ],
      });
      expect(sync.spec.SubAgents).toHaveLength(1);
      expect(sync.spec.SubAgents![0].Type).toBe('child');
    });

    it('should round-trip ConfigurationPresetID on a related sub-agent', async () => {
      const savedRelEntity: Record<string, unknown> = {
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        NewRecord: vi.fn(),
        ID: 'rel-1',
        AgentID: null,
        SubAgentID: null,
        Status: null,
        SubAgentOutputMapping: null,
        SubAgentInputMapping: null,
        SubAgentContextPaths: null,
        ConfigurationPresetID: null,
      };
      const mockProvider = {
        GetEntityObject: vi.fn().mockResolvedValue(savedRelEntity),
      } as never;

      const sync = new AgentSpecSync({ Name: 'Parent Agent' }, mockUser, mockProvider);
      const internals = sync as unknown as {
        mapRelatedAgentToSpec: (rel: Record<string, unknown>) => Record<string, unknown>;
        saveRelatedSubAgent: (agentId: string, subSpec: Record<string, unknown>) => Promise<void>;
      };

      const mapped = internals.mapRelatedAgentToSpec({
        ID: 'rel-1',
        SubAgentID: 'sub-1',
        Status: 'Active',
        SubAgentOutputMapping: '{"*":"result"}',
        SubAgentInputMapping: '{"*":"input"}',
        SubAgentContextPaths: '["*"]',
        ConfigurationPresetID: 'preset-uuid-123',
      });
      expect(mapped.ConfigurationPresetID).toBe('preset-uuid-123');

      await internals.saveRelatedSubAgent('parent-uuid-1', mapped);
      expect(savedRelEntity.ConfigurationPresetID).toBe('preset-uuid-123');
      expect(savedRelEntity.Save).toHaveBeenCalled();
    });

    it('should round-trip ChatHandlingOption on a related sub-agent and MaxSubAgentConsultRounds (including 0) on the agent', async () => {
      const savedAgentEntity: Record<string, unknown> = {
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        NewRecord: vi.fn(),
        Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
        ID: 'agent-1',
        Name: 'Parent Agent',
        ChatHandlingOption: null,
        MaxSubAgentConsultRounds: 3,
      };
      const savedRelEntity: Record<string, unknown> = {
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        NewRecord: vi.fn(),
        ID: 'rel-1',
        AgentID: null,
        SubAgentID: null,
        Status: null,
        SubAgentOutputMapping: null,
        SubAgentInputMapping: null,
        SubAgentContextPaths: null,
        ChatHandlingOption: null,
        ConfigurationPresetID: null,
      };
      const mockProvider = {
        GetEntityObject: vi.fn().mockImplementation((entityName: string) =>
          Promise.resolve(entityName === 'MJ: AI Agent Relationships' ? savedRelEntity : savedAgentEntity)
        ),
      } as never;

      const sync = new AgentSpecSync(
        {
          Name: 'Parent Agent',
          ChatHandlingOption: 'Consult',
          MaxSubAgentConsultRounds: 5,
        },
        mockUser,
        mockProvider
      );
      expect(sync.spec.ChatHandlingOption).toBe('Consult');
      expect(sync.spec.MaxSubAgentConsultRounds).toBe(5);

      const internals = sync as unknown as {
        mapEntitiesToRawSpec: (
          agent: Record<string, unknown>,
          actions: unknown[],
          childAgents: unknown[],
          relatedAgents: unknown[],
          agentPrompts: unknown[],
          fullPrompts: unknown[],
          steps: unknown[],
          paths: unknown[]
        ) => Record<string, unknown>;
        mapRelatedAgentToSpec: (rel: Record<string, unknown>) => Record<string, unknown>;
        saveAgentEntity: (validate?: boolean) => Promise<Record<string, unknown>>;
        saveRelatedSubAgent: (agentId: string, subSpec: Record<string, unknown>) => Promise<void>;
      };

      await internals.saveAgentEntity(false);
      expect(savedAgentEntity.ChatHandlingOption).toBe('Consult');
      expect(savedAgentEntity.MaxSubAgentConsultRounds).toBe(5);

      const loadedSpec = internals.mapEntitiesToRawSpec(
        {
          ID: 'agent-1',
          Name: 'Parent Agent',
          Status: 'Active',
          InvocationMode: 'Any',
          ChatHandlingOption: 'Consult',
          MaxSubAgentConsultRounds: 5,
        },
        [],
        [],
        [],
        [],
        [],
        [],
        []
      );
      expect(loadedSpec.ChatHandlingOption).toBe('Consult');
      expect(loadedSpec.MaxSubAgentConsultRounds).toBe(5);

      // Entity with MaxSubAgentConsultRounds: null -> spec -> save keeps MaxSubAgentConsultRounds as null
      const nullRoundsSpec = internals.mapEntitiesToRawSpec(
        {
          ID: 'agent-2',
          Name: 'Null Rounds Agent',
          Status: 'Active',
          InvocationMode: 'Any',
          ChatHandlingOption: 'Consult',
          MaxSubAgentConsultRounds: null,
        },
        [],
        [],
        [],
        [],
        [],
        [],
        []
      );
      expect(nullRoundsSpec.MaxSubAgentConsultRounds).toBeUndefined();
      const nullSync = new AgentSpecSync(nullRoundsSpec, mockUser, mockProvider);
      await (nullSync as unknown as typeof internals).saveAgentEntity(false);
      expect(savedAgentEntity.MaxSubAgentConsultRounds).toBeNull();

      const mappedRel = internals.mapRelatedAgentToSpec({
        ID: 'rel-1',
        SubAgentID: 'sub-1',
        Status: 'Active',
        ChatHandlingOption: 'Consult',
      });
      expect(mappedRel.ChatHandlingOption).toBe('Consult');

      await internals.saveRelatedSubAgent('agent-1', mappedRel);
      expect(savedRelEntity.ChatHandlingOption).toBe('Consult');
    });

    it('writes constructor-supplied category, base and prompt parameters without preloaded values and keeps the owner', async () => {
      const savedAgentEntity: Partial<import('@memberjunction/core-entities').MJAIAgentEntity> = {
        ID: '00000000-0000-4000-8000-000000000010',
        OwnerUserID: '00000000-0000-4000-8000-000000000040',
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
      };
      const mockProvider = Object.assign({} as IMetadataProvider, {
        GetEntityObject: vi.fn().mockResolvedValue(savedAgentEntity),
      });
      const saveSync = new AgentSpecSync({
        ID: savedAgentEntity.ID, Name: 'ICF Draft Agent',
        BaseAgentID: '00000000-0000-4000-8000-000000000030',
        CategoryID: '00000000-0000-4000-8000-000000000020',
        AgentTypePromptParams: { enableBindingRequests: true },
      }, mockUser, mockProvider);
      await saveSync.SaveToDatabaseOrThrow();
      expect(savedAgentEntity.Save).toHaveBeenCalledOnce();
      expect(savedAgentEntity.OwnerUserID).toBe('00000000-0000-4000-8000-000000000040');
      expect(savedAgentEntity.BaseAgentID).toBe('00000000-0000-4000-8000-000000000030');
      expect(savedAgentEntity.CategoryID).toBe('00000000-0000-4000-8000-000000000020');
      expect(savedAgentEntity.AgentTypePromptParams).toBe(JSON.stringify({ enableBindingRequests: true }));

      // Omitting CategoryID and AgentTypePromptParams on an update must preserve existing entity values
      const updateWithoutOptional = new AgentSpecSync(
        {
          ID: '00000000-0000-4000-8000-000000000010',
          Name: 'ICF Draft Agent Renamed',
          StartingPayloadValidationMode: 'Fail',
        },
        mockUser,
        mockProvider,
      );
      await updateWithoutOptional.SaveToDatabaseOrThrow();
      expect(savedAgentEntity.OwnerUserID).toBe('00000000-0000-4000-8000-000000000040');
      expect(savedAgentEntity.BaseAgentID).toBe('00000000-0000-4000-8000-000000000030');
      expect(savedAgentEntity.CategoryID).toBe('00000000-0000-4000-8000-000000000020');
      expect(savedAgentEntity.AgentTypePromptParams).toBe(JSON.stringify({ enableBindingRequests: true }));
    });
  });

  describe('spec with prompts', () => {
    it('should initialize prompts from partial spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Test Agent',
        Prompts: [
          { ID: '', PromptName: 'ICF review', PromptTypeID: '', PromptDescription: '', PromptID: 'p-1', PromptText: 'ICF', PromptRole: 'System', PromptPosition: 'First' },
        ],
      });
      expect(sync.spec.Prompts).toHaveLength(1);
    });
  });

  describe('spec with steps and paths', () => {
    it('should initialize steps from partial spec', () => {
      const sync = new AgentSpecSync({
        Name: 'Flow Agent',
        Steps: [
          { ID: 'step-1', Name: 'Start', StepType: 'Action', StartingStep: true },
        ],
        Paths: [
          { ID: 'path-1', OriginStepID: 'step-1', DestinationStepID: 'step-2', Priority: 1 },
        ],
      });
      expect(sync.spec.Steps).toHaveLength(1);
      expect(sync.spec.Paths).toHaveLength(1);
    });
  });
});
