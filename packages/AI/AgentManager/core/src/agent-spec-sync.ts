import {
    Metadata,
    RunInEntityTransaction,
    type IEntityDataProvider,
    RunView,
    UserInfo,
    LogError,
    IMetadataProvider
} from '@memberjunction/core';
import {
    MJAIAgentEntity,
    MJAIAgentPromptEntity,
    MJAIAgentActionEntity,
    MJAIAgentRelationshipEntity,
    MJAIAgentStepEntity,
    MJAIAgentStepPathEntity
} from '@memberjunction/core-entities';
import {
    AgentSpec,
    AgentActionSpec,
    AgentPromptSpec,
    AgentStep,
    AgentStepPath,
    DefaultInvocationModeForAgentType,
    SubAgentOutputMapping,
    SubAgentSpec
} from '@memberjunction/ai-core-plus';
import type { MJAIPromptEntityExtended, IFlowAgentTypeConfiguration } from '@memberjunction/ai-core-plus';
import { RemapWorkflowDiagramIdentifiers } from '@memberjunction/workflow-studio-core';
import { UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { ResolveAgentKind } from './agent-kind';
import { IsLoopStep, StepConfigurationText } from './flow-step-validation';
import { BindOwnedPrompt, CheckPromptConfiguration, LoadOwnedPromptText, ReadOwnedPrompt, StepConfigurationForSpec } from './step-owned-prompts';

/**
 * Represents a single database mutation performed by AgentSpecSync
 */
export interface AgentSpecSyncMutation {
    /** Entity name (e.g., "MJ: AI Agents", "MJ: AI Prompts", "AIAgentAction") */
    Entity: string;
    /** Operation type */
    Operation: 'Create' | 'Update' | 'Delete';
    /** Record ID */
    ID: string;
    /** Human-readable description of what was done */
    Description: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPersistedUUID(id: string | null | undefined): id is string {
    return typeof id === 'string' && UUID_REGEX.test(id.trim());
}

/** The seeded "Chat" AI Prompt Type that inline step prompts are created under. */
const CHAT_PROMPT_TYPE_ID = 'a6da423e-f36b-1410-8dac-00021f8b792e';

/** A Sub-Agent step, or a loop step whose body is a sub-agent. */
function stepRunsSubAgent(step: AgentStep): boolean {
    return step.StepType === 'Sub-Agent' || (IsLoopStep(step) && step.LoopBodyType === 'Sub-Agent');
}

/** A Prompt step, or a loop step whose body is a prompt. */
function stepRunsPrompt(step: AgentStep): boolean {
    return step.StepType === 'Prompt' || (IsLoopStep(step) && step.LoopBodyType === 'Prompt');
}

/** Names compare the way SQL Server's default collation does: trimmed, case-insensitive. */
function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
    return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/**
 * Where a step with an empty `SubAgentID` gets its sub-agent: one of this spec's own sub-agents
 * (whose ID exists only after `saveSubAgents`), or an existing active agent.
 */
type StepSubAgentLink = { Source: 'spec'; SubAgent: SubAgentSpec } | { Source: 'existing'; AgentID: string };

/**
 * Result of SaveToDatabase operation including all mutations performed
 */
export interface AgentSpecSyncResult {
    /** ID of the saved agent */
    agentId: string;
    /** Whether the operation succeeded */
    success: boolean;
    /** Error message when success is false */
    errorMessage?: string;
    /** Array of all database mutations performed */
    mutations: AgentSpecSyncMutation[];
}

/**
 * Represents the current state of agent-related records in the database.
 * Used for diffing against the AgentSpec to identify orphaned records.
 * @private
 */
interface DatabaseState {
    actions: MJAIAgentActionEntity[];
    prompts: MJAIAgentPromptEntity[]; // MJAIAgentPromptEntity (junction records)
    relationships: MJAIAgentRelationshipEntity[];
    steps: MJAIAgentStepEntity[];
    paths: MJAIAgentStepPathEntity[];
    childAgents: MJAIAgentEntity[];
}

/**
 * Represents records that exist in the database but not in the current AgentSpec.
 * These orphaned records need to be deleted or orphaned.
 * @private
 */
interface Orphans {
    actions: MJAIAgentActionEntity[];
    prompts: MJAIAgentPromptEntity[]; // MJAIAgentPromptEntity junctions (NOT the AIPrompt entities themselves)
    relationships: MJAIAgentRelationshipEntity[];
    steps: MJAIAgentStepEntity[];
    paths: MJAIAgentStepPathEntity[];
    childAgents: MJAIAgentEntity[]; // Will be orphaned (ParentID = NULL) not deleted
}

/**
 * AgentSpecSync provides a high-level interface for working with AI Agent metadata in MemberJunction.
 *
 * This class serves as a bi-directional bridge between the simple, serializable {@link AgentSpec}
 * format and the complex MemberJunction database metadata across three core entities:
 * - {@link MJAIAgentEntity} - Core agent configuration
 * - {@link MJAIAgentActionEntity} - Agent-action relationships
 * - {@link MJAIAgentRelationshipEntity} - Parent-child agent relationships
 *
 * ## Key Features
 *
 * - **Load from Database**: Load complete agent hierarchies including all sub-agents and actions
 * - **Save to Database**: Persist changes atomically with full validation
 * - **Recursive Support**: Handles n-level agent hierarchies automatically
 * - **Type Safety**: Full TypeScript typing with proper entity types
 * - **Dirty Tracking**: Knows when changes need to be saved
 * - **JSON Serialization**: Easy export for APIs and storage
 *
 * ## Usage Examples
 *
 * ### Load an existing agent
 * ```typescript
 * const spec = await AgentSpecSync.LoadFromDatabase('agent-uuid', contextUser);
 * console.log('Agent Name:', spec.spec.Name);
 * console.log('Actions:', spec.spec.Actions?.length);
 * ```
 *
 * ### Create a new agent
 * ```typescript
 * const newAgent = new AgentSpecSync({
 *     Name: 'My New Agent',
 *     Description: 'Does amazing things',
 *     IconClass: 'fa-robot',
 *     InvocationMode: 'Any'
 * }, contextUser);
 *
 * const agentId = await newAgent.SaveToDatabase();
 * ```
 *
 * ### Modify and save
 * ```typescript
 * const spec = await AgentSpecSync.LoadFromDatabase('agent-uuid', contextUser);
 * spec.spec.Description = 'Updated description';
 * spec.spec.MaxCostPerRun = 10.00;
 * spec.markDirty();
 * await spec.SaveToDatabase();
 * ```
 *
 * @module @memberjunction/ai-agent-manager
 */
export class AgentSpecSync {
    /**
     * The raw specification data structure containing all agent configuration
     */
    public Spec: AgentSpec;

    /** @deprecated Use {@link Spec}. */
    public get spec(): AgentSpec {
        return this.Spec;
    }
    /** @deprecated Use {@link Spec}. */
    public set spec(value: AgentSpec) {
        this.Spec = value;
    }

    /**
     * Tracks whether this spec has been loaded from the database
     * @private
     */
    private _isLoaded: boolean = false;

    /**
     * Tracks whether this spec has unsaved changes
     * @private
     */
    private _isDirty: boolean = false;

    /**
     * Context user for database operations (required for server-side operations)
     * @private
     */
    private _contextUser?: UserInfo;

    /**
     * Optional per-request metadata provider for multi-user server isolation.
     * When omitted, falls back to the global Metadata.Provider.
     * @private
     */
    private _provider?: IMetadataProvider;

    /**
     * Returns the metadata provider to use for entity operations. Prefers a
     * caller-supplied provider for server isolation; otherwise falls back to
     * the global Metadata.Provider.
     */
    private get providerToUse(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Tracks all database mutations performed during save operations
     * @private
     */
    private _mutations: AgentSpecSyncMutation[] = [];

    /**
     * Maps synthetic/pre-save step correlation IDs (e.g. 'wf-node-1') and step names to
     * their persisted database UUIDs so saveStepPaths can resolve OriginStepID and DestinationStepID.
     * @private
     */
    private _stepIdMap = new Map<string, string>();
    /** Exact original step ID → persisted step UUID pairs (never includes step Name aliases, §2.5.4). */
    private _stepExactIdMap = new Map<string, string>();

    /**
     * Sub-agent links for steps saved with an empty `SubAgentID`, keyed by the step spec. Resolved
     * before anything is written, so a step that names no sub-agent, or several, refuses the save.
     * @private
     */
    private _stepSubAgentLinks = new Map<AgentStep, StepSubAgentLink>();

    /**
     * Create a new AgentSpecSync instance.
     *
     * Note: This constructor is typically not called directly. Instead, use the static factory methods:
     * - {@link LoadFromDatabase} - Load existing agent from database
     * - {@link LoadByName} - Load agent by name
     * - {@link FromRawSpec} - Create from raw spec data
     *
     * @param spec - Optional initial spec data (for creating new agents or working with existing data)
     * @param contextUser - Optional context user (required for server-side operations)
     */
    constructor(spec?: Partial<AgentSpec>, contextUser?: UserInfo, provider?: IMetadataProvider) {
        if (spec) {
            this.Spec = this.initializeSpec(spec);
            this._isDirty = true;
        } else {
            // Create minimal empty spec
            this.Spec = {
                ID: '', // Will be set on save if empty
                Name: '',
                StartingPayloadValidationMode: 'Fail',
                Actions: [],
                SubAgents: []
            };
        }
        this._contextUser = contextUser;
        this._provider = provider;
    }

    // ===== MUTATION TRACKING METHODS =====

    /**
     * Track a database mutation performed during save operation
     * @private
     */
    private trackMutation(
        entity: string,
        operation: 'Create' | 'Update' | 'Delete',
        id: string,
        description: string
    ): void {
        this._mutations.push({
            Entity: entity,
            Operation: operation,
            ID: id,
            Description: description
        });
    }

    /**
     * Get all mutations tracked during the last save operation
     * @returns Array of mutations
     */
    public GetMutations(): AgentSpecSyncMutation[] {
        return [...this._mutations];
    }

    /** @deprecated Use {@link GetMutations}. */
    public getMutations(): AgentSpecSyncMutation[] {
        return this.GetMutations();
    }

    /**
     * Clear all tracked mutations
     */
    public ClearMutations(): void {
        this._mutations = [];
    }

    /** @deprecated Use {@link ClearMutations}. */
    public clearMutations(): void {
        return this.ClearMutations();
    }

    // ===== STATIC FACTORY METHODS =====

    /**
     * Load an agent and its complete hierarchy from the database by ID.
     *
     * This method efficiently loads the agent along with all its actions and sub-agents
     * using batched queries to minimize database round trips. When `includeSubAgents` is true,
     * it recursively loads the entire agent hierarchy.
     *
     * @param agentId - The unique ID of the agent to load
     * @param contextUser - Optional context user (required for server-side operations)
     * @param includeSubAgents - Whether to recursively load all sub-agents (default: true)
     * @returns Promise resolving to AgentSpecSync instance with loaded data
     * @throws {Error} If agent with specified ID is not found
     *
     * @example
     * ```typescript
     * // Load agent with all sub-agents
     * const spec = await AgentSpecSync.LoadFromDatabase(
     *     'agent-uuid-here',
     *     contextUser,
     *     true
     * );
     * ```
     */
    static async LoadFromDatabase(
        agentId: string,
        contextUser?: UserInfo,
        includeSubAgents: boolean = true,
        provider?: IMetadataProvider
    ): Promise<AgentSpecSync> {
        const instance = new AgentSpecSync(undefined, contextUser, provider);
        await instance.loadFromEntities(agentId, includeSubAgents);
        return instance;
    }

    /**
     * Load an agent by name (must be unique).
     *
     * Searches for an agent with the specified name and loads it. If multiple agents
     * have the same name, an error is thrown. Agent names should be unique within
     * the system for this method to work reliably.
     *
     * @param agentName - The name of the agent to load
     * @param contextUser - Optional context user (required for server-side operations)
     * @param includeSubAgents - Whether to recursively load sub-agents (default: true)
     * @returns Promise resolving to AgentSpecSync instance with loaded data
     * @throws {Error} If agent is not found or multiple agents have the same name
     *
     * @example
     * ```typescript
     * const spec = await AgentSpecSync.LoadByName('My Agent', contextUser);
     * ```
     */
    static async LoadByName(
        agentName: string,
        contextUser?: UserInfo,
        includeSubAgents: boolean = true,
        provider?: IMetadataProvider
    ): Promise<AgentSpecSync> {
        // Find agent by name
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJAIAgentEntity>({
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `Name='${agentName.replace(/'/g, "''")}'`,
            ResultType: 'entity_object'
        }, contextUser);

        if (!result.Success) {
            throw new Error(`Failed to find agent by name: ${result.ErrorMessage}`);
        }

        if (!result.Results || result.Results.length === 0) {
            throw new Error(`Agent with name '${agentName}' not found`);
        }

        if (result.Results.length > 1) {
            throw new Error(`Multiple agents found with name '${agentName}'. Use LoadFromDatabase with specific ID instead.`);
        }

        const agent = result.Results[0];
        return AgentSpecSync.LoadFromDatabase(agent.ID, contextUser, includeSubAgents, provider);
    }

    /**
     * Create a new agent spec from a raw specification.
     *
     * This creates an in-memory AgentSpecSync instance from raw data. The agent is not
     * saved to the database until {@link SaveToDatabase} is called.
     *
     * @param rawSpec - The raw spec data conforming to {@link AgentSpec} interface
     * @param contextUser - Optional context user (required when saving server-side)
     * @returns New AgentSpecSync instance (not yet saved to database)
     *
     * @example
     * ```typescript
     * const rawSpec: AgentSpec = {
     *     ID: '',
     *     Name: 'New Agent',
     *     Description: 'Agent description',
     *     InvocationMode: 'Any',
     *     Actions: [],
     *     SubAgents: []
     * };
     * const spec = AgentSpecSync.FromRawSpec(rawSpec, contextUser);
     * await spec.SaveToDatabase();
     * ```
     */
    static FromRawSpec(rawSpec: AgentSpec, contextUser?: UserInfo, provider?: IMetadataProvider): AgentSpecSync {
        return new AgentSpecSync(rawSpec, contextUser, provider);
    }

    // ===== LOADING METHODS =====

    /**
     * Load the complete agent specification from database entities.
     *
     * This method orchestrates loading from AIAgent, AIAgentAction, and AIAgentRelationship tables
     * using batched queries for optimal performance. It handles both child agents (ParentID-based)
     * and related agents (relationship-based).
     *
     * @private
     * @param agentId - The agent ID to load
     * @param includeSubAgents - Whether to recursively load sub-agents
     * @throws {Error} If agent is not found
     */
    private async loadFromEntities(agentId: string, includeSubAgents: boolean): Promise<void> {
        if (!isPersistedUUID(agentId)) {
            throw new Error('Agent ID must be a UUID');
        }
        const md = this.providerToUse;
        const rv = RunView.FromMetadataProvider(this._provider);

        // Step 1: Load the main agent entity
        const agentEntity = await md.GetEntityObject<MJAIAgentEntity>(
            'MJ: AI Agents',
            this._contextUser
        );
        const loaded = await agentEntity.Load(agentId);
        if (!loaded) {
            throw new Error(`Agent with ID ${agentId} not found`);
        }

        // Step 2: Batch load related entities using RunViews for optimal performance
        // Note: Load paths separately after steps to avoid hardcoded view name in subquery
        const [actionsResult, childAgentsResult, relatedAgentsResult, promptsResult, stepsResult] = await rv.RunViews([
            {
                EntityName: 'MJ: AI Agent Actions',
                ExtraFilter: `AgentID='${agentId}'`,
                OrderBy: 'Status, ActionID',
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `ParentID='${agentId}'`,
                OrderBy: 'ExecutionOrder, Name',
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Relationships',
                ExtraFilter: `AgentID='${agentId}' AND Status='Active'`,
                OrderBy: '__mj_CreatedAt',
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Prompts',
                ExtraFilter: `AgentID='${agentId}'`,
                OrderBy: 'ExecutionOrder',
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Steps',
                ExtraFilter: `AgentID='${agentId}'`,
                OrderBy: 'Name',
                BypassCache: true, ResultType: 'entity_object'
            }
        ], this._contextUser);

        // Check for errors
        if (!actionsResult.Success) {
            throw new Error(`Failed to load agent actions: ${actionsResult.ErrorMessage}`);
        }
        if (!childAgentsResult.Success) {
            throw new Error(`Failed to load child agents: ${childAgentsResult.ErrorMessage}`);
        }
        if (!relatedAgentsResult.Success) {
            throw new Error(`Failed to load related agents: ${relatedAgentsResult.ErrorMessage}`);
        }
        if (!promptsResult.Success) {
            throw new Error(`Failed to load agent prompts: ${promptsResult.ErrorMessage}`);
        }
        if (!stepsResult.Success) {
            throw new Error(`Failed to load agent steps: ${stepsResult.ErrorMessage}`);
        }

        // Step 2b: Load paths separately using step IDs to avoid hardcoded view name
        let pathsResult;
        const steps = stepsResult.Results || [];
        if (steps.length > 0) {
            const stepIds = steps.map((s: MJAIAgentStepEntity) => `'${s.ID}'`).join(',');
            pathsResult = await rv.RunView<MJAIAgentStepPathEntity>({
                EntityName: 'MJ: AI Agent Step Paths',
                ExtraFilter: `OriginStepID IN (${stepIds})`,
                OrderBy: 'Priority DESC',
                BypassCache: true, ResultType: 'entity_object'
            }, this._contextUser);

            if (!pathsResult.Success) {
                throw new Error(`Failed to load step paths: ${pathsResult.ErrorMessage}`);
            }
        } else {
            // No steps, so no paths
            pathsResult = {
                Success: true,
                Results: [],
                RowCount: 0
            };
        }

        // Step 2c: Load full AI Prompt records to get PromptText, PromptRole, PromptPosition
        let fullPromptsResult;
        const agentPrompts: MJAIAgentPromptEntity[] = promptsResult.Results || [];
        if (agentPrompts.length > 0) {
            const promptIds = agentPrompts.map((p) => `'${p.PromptID}'`).join(',');
            fullPromptsResult = await rv.RunView<MJAIPromptEntityExtended>({
                EntityName: 'MJ: AI Prompts',
                ExtraFilter: `ID IN (${promptIds})`,
                OrderBy: 'Name',
                BypassCache: true, ResultType: 'entity_object'
            }, this._contextUser);

            if (!fullPromptsResult.Success) {
                throw new Error(`Failed to load AI prompts: ${fullPromptsResult.ErrorMessage}`);
            }
        } else {
            // No prompts
            fullPromptsResult = {
                Success: true,
                Results: [],
                RowCount: 0
            };
        }

        // Step 3: Map entities to raw spec format
        this.Spec = this.mapEntitiesToRawSpec(
            agentEntity,
            actionsResult.Results || [],
            childAgentsResult.Results || [],
            relatedAgentsResult.Results || [],
            promptsResult.Results || [],
            fullPromptsResult.Results || [],
            stepsResult.Results || [],
            pathsResult.Results || []
        );

        await LoadOwnedPromptText(steps, this.Spec.Steps ?? [], md, this._contextUser);

        // Step 4: Recursively load sub-agents if requested
        if (includeSubAgents && this.Spec.SubAgents && this.Spec.SubAgents.length > 0) {
            // Recursively load complete specs for all sub-agents
            for (const subAgentSpec of this.Spec.SubAgents) {
                if (subAgentSpec.SubAgent && subAgentSpec.SubAgent.ID) {
                    try {
                        // Load the complete sub-agent spec recursively
                        const subAgentSync = await AgentSpecSync.LoadFromDatabase(
                            subAgentSpec.SubAgent.ID,
                            this._contextUser,
                            true, // Recursively load nested sub-agents too
                            this._provider
                        );

                        // Replace the minimal SubAgent with the complete spec
                        const fullSubAgentSpec = subAgentSync.toJSON();

                        // Preserve the relationship metadata while adding full spec details
                        subAgentSpec.SubAgent = {
                            ...fullSubAgentSpec,
                            // Ensure we preserve any relationship-specific overrides
                            StartingPayloadValidationMode: subAgentSpec.SubAgent.StartingPayloadValidationMode || fullSubAgentSpec.StartingPayloadValidationMode
                        };
                    } catch (error) {
                        LogError(`Failed to load sub-agent ${subAgentSpec.SubAgent.ID}: ${error instanceof Error ? error.message : String(error)}`);
                        if (subAgentSpec.Type === 'child') throw error;
                        // Related links only need their IDs and junction data.
                    }
                }
            }
        }

        this._isLoaded = true;
        this._isDirty = false;
    }

    /**
     * Map database entities to AgentSpec format.
     *
     * Transforms the normalized database entities into a single denormalized specification
     * object that's easy to work with in code. Handles JSON parsing for all structured fields.
     *
     * @private
     * @param agent - The main agent entity
     * @param actions - Array of agent action entities
     * @param childAgents - Array of child agent entities (ParentID-based)
     * @param relatedAgents - Array of related agent relationship entities
     * @param agentPrompts - Array of agent prompt junction entities
     * @param fullPrompts - Array of full AI Prompt entities with PromptText, PromptRole, PromptPosition
     * @param steps - Array of agent step entities (for Flow agents)
     * @param paths - Array of step path entities (for Flow agents)
     * @returns Fully populated AgentSpec object
     */
    private mapEntitiesToRawSpec(
        agent: MJAIAgentEntity,
        actions: MJAIAgentActionEntity[],
        childAgents: MJAIAgentEntity[],
        relatedAgents: MJAIAgentRelationshipEntity[],
        agentPrompts: MJAIAgentPromptEntity[],
        fullPrompts: MJAIPromptEntityExtended[],
        steps: MJAIAgentStepEntity[],
        paths: MJAIAgentStepPathEntity[]
    ): AgentSpec {
        // Map all agent fields to spec
        const spec: AgentSpec = {
            ID: agent.ID,
            Name: agent.Name || '',
            Description: agent.Description || undefined,
            CategoryID: agent.CategoryID || undefined,
            BaseAgentID: agent.BaseAgentID,
            TypeID: agent.TypeID || undefined,
            Status: agent.Status || undefined,
            IconClass: agent.IconClass || undefined,
            LogoURL: agent.LogoURL || undefined,
            ParentID: agent.ParentID || undefined,
            DriverClass: agent.DriverClass || undefined,
            ModelSelectionMode: agent.ModelSelectionMode,

            // Parse JSON array fields
            PayloadDownstreamPaths: this.parseJsonField<string[]>(agent.PayloadDownstreamPaths),
            PayloadUpstreamPaths: this.parseJsonField<string[]>(agent.PayloadUpstreamPaths),
            PayloadSelfReadPaths: this.parseJsonField<string[]>(agent.PayloadSelfReadPaths),
            PayloadSelfWritePaths: this.parseJsonField<string[]>(agent.PayloadSelfWritePaths),
            PayloadScope: agent.PayloadScope || undefined,

            // Validation fields
            FinalPayloadValidation: agent.FinalPayloadValidation || null,
            FinalPayloadValidationMode: agent.FinalPayloadValidationMode,
            FinalPayloadValidationMaxRetries: agent.FinalPayloadValidationMaxRetries || undefined,

            StartingPayloadValidation: agent.StartingPayloadValidation || null,
            StartingPayloadValidationMode: agent.StartingPayloadValidationMode,

            // Resource limits
            MaxCostPerRun: agent.MaxCostPerRun || null,
            MaxTokensPerRun: agent.MaxTokensPerRun || null,
            MaxIterationsPerRun: agent.MaxIterationsPerRun || null,
            MaxTimePerRun: agent.MaxTimePerRun || undefined,

            // Execution frequency
            MinExecutionsPerRun: agent.MinExecutionsPerRun || undefined,
            MaxExecutionsPerRun: agent.MaxExecutionsPerRun || undefined,

            // Other config
            DefaultPromptEffortLevel: agent.DefaultPromptEffortLevel || undefined,
            ChatHandlingOption: agent.ChatHandlingOption || undefined,
            MaxSubAgentConsultRounds: agent.MaxSubAgentConsultRounds ?? undefined,
            TypeConfiguration: agent.TypeConfiguration,
            AgentTypePromptParams: this.parseJsonField<Record<string, unknown>>(agent.AgentTypePromptParams) ?? undefined,
            Isolation: agent.Isolation ?? 'InProcess',
            DefaultArtifactTypeID: agent.DefaultArtifactTypeID || undefined,
            OwnerUserID: agent.OwnerUserID || undefined,
            InvocationMode: agent.InvocationMode,

            // Requirements and design documentation
            FunctionalRequirements: agent.FunctionalRequirements || undefined,
            TechnicalDesign: agent.TechnicalDesign || undefined,

            // Map actions
            Actions: actions.map(action => this.mapActionEntityToSpec(action)),

            // Map sub-agents (both child and related)
            SubAgents: [
                ...childAgents.map(child => this.mapChildAgentToSpec(child)),
                ...relatedAgents.map(rel => this.mapRelatedAgentToSpec(rel))
            ],

            // Map prompts (agent-level prompts for Loop agents)
            Prompts: agentPrompts.map(agentPrompt => this.mapPromptEntityToSpec(agentPrompt, fullPrompts)),

            // Map steps (for Flow agents)
            Steps: steps.map(step => this.mapStepEntityToSpec(step)),

            // Map paths (for Flow agents)
            Paths: paths.map(path => this.mapPathEntityToSpec(path))
        };

        return spec;
    }

    /**
     * Map MJAIAgentActionEntity to AgentActionSpec format.
     *
     * @private
     * @param action - The agent action entity from the database
     * @returns Mapped action spec
     */
    private mapActionEntityToSpec(action: MJAIAgentActionEntity): AgentActionSpec {
        return {
            AgentActionID: action.ID,
            ActionID: action.ActionID || '',
            Status: action.Status,
            MaxExecutionsPerRun: action.MaxExecutionsPerRun || undefined,
            ResultExpirationTurns: action.ResultExpirationTurns || undefined,
            ResultExpirationMode: action.ResultExpirationMode || undefined,
            CompactMode: action.CompactMode || undefined,
            CompactLength: action.CompactLength || undefined,
            CompactPromptID: action.CompactPromptID || null
        };
    }

    /**
     * Map child agent (ParentID-based) to SubAgentSpec format.
     *
     * @private
     * @param childAgent - The child agent entity
     * @returns Mapped sub-agent spec
     */
    private mapChildAgentToSpec(childAgent: MJAIAgentEntity): SubAgentSpec {
        return {
            Type: 'child',
            SubAgent: {
                ID: childAgent.ID,
                Name: childAgent.Name || '',
                StartingPayloadValidationMode: 'Fail'
            }
        };
    }

    /**
     * Map related agent (relationship-based) to SubAgentSpec format.
     *
     * @private
     * @param relationship - The agent relationship entity
     * @returns Mapped sub-agent spec
     */
    private mapRelatedAgentToSpec(relationship: MJAIAgentRelationshipEntity): SubAgentSpec {
        return {
            Type: 'related',
            SubAgent: {
                ID: relationship.SubAgentID,
                Name: relationship.SubAgent || '',
                StartingPayloadValidationMode: 'Fail'
            },
            AgentRelationshipID: relationship.ID,
            SubAgentInputMapping: this.parseJsonField<Record<string, string>>(relationship.SubAgentInputMapping),
            SubAgentOutputMapping: this.parseJsonField<SubAgentOutputMapping>(relationship.SubAgentOutputMapping),
            SubAgentContextPaths: this.parseJsonField<Record<string, string>>(relationship.SubAgentContextPaths),
            ChatHandlingOption: relationship.ChatHandlingOption || undefined,
            ConfigurationPresetID: relationship.ConfigurationPresetID || undefined
        };
    }

    /**
     * Map MJAIAgentPromptEntity junction to AgentPromptSpec format.
     *
     * @private
     * @param agentPrompt - The agent prompt junction entity (has PromptID, ExecutionOrder)
     * @param fullPrompts - Array of full AI Prompt entities
     * @returns Mapped prompt spec
     */
    private mapPromptEntityToSpec(agentPrompt: MJAIAgentPromptEntity, fullPrompts: MJAIPromptEntityExtended[]): AgentPromptSpec {
        const prompt = fullPrompts.find(p => UUIDsEqual(p.ID, agentPrompt.PromptID));
        return {
            ID: agentPrompt.ID,
            PromptID: agentPrompt.PromptID,
            PromptName: prompt?.Name ?? '',
            PromptDescription: prompt?.Description ?? '',
            PromptTypeID: prompt?.TypeID ?? '',
            PromptText: prompt?.TemplateText ?? '',
            PromptRole: prompt?.PromptRole ?? 'System',
            PromptPosition: prompt?.PromptPosition ?? 'First',
            ConfigurationID: agentPrompt.ConfigurationID ?? undefined,
        };
    }

    /**
     * Map MJAIAgentStepEntity to AgentStep format, preserving execution policy
     * (`TimeoutSeconds`, `RetryCount`, `OnErrorBehavior`) and canvas geometry
     * (`PositionX`, `PositionY`, `Width`, `Height`) across save/load round trips.
     *
     * @private
     * @param step - The agent step entity
     * @returns Mapped step spec
     */
    private mapStepEntityToSpec(step: MJAIAgentStepEntity): AgentStep {
        return {
            ID: step.ID,
            Name: step.Name,
            Description: step.Description || undefined,
            StepType: step.StepType,
            StepTypeID: step.StepTypeID,
            Status: step.Status,
            StartingStep: step.StartingStep,
            ActionID: step.ActionID || undefined,
            SubAgentID: step.SubAgentID || undefined,
            PromptID: step.PromptID || undefined,
            // Loop & Decision steps round-trip their configuration and bounds; without these, reading
            // a flow agent that contains a decision or loop and writing it back would silently strip
            // the step's logic or bounds.
            LoopBodyType: step.LoopBodyType || undefined,
            Configuration: StepConfigurationForSpec(step.Configuration),
            ActionInputMapping: this.parseJsonField<Record<string, unknown>>(step.ActionInputMapping),
            ActionOutputMapping: this.parseJsonField<Record<string, unknown>>(step.ActionOutputMapping),
            TimeoutSeconds: step.TimeoutSeconds ?? undefined,
            RetryCount: step.RetryCount ?? undefined,
            OnErrorBehavior: step.OnErrorBehavior || undefined,
            PositionX: step.PositionX ?? undefined,
            PositionY: step.PositionY ?? undefined,
            Width: step.Width ?? undefined,
            Height: step.Height ?? undefined
        };
    }

    /**
     * Map MJAIAgentStepPathEntity to AgentStepPath format, preserving canvas routing
     * (`PathPoints`) across save/load round trips.
     *
     * @private
     * @param path - The agent step path entity
     * @returns Mapped path spec
     */
    private mapPathEntityToSpec(path: MJAIAgentStepPathEntity): AgentStepPath {
        return {
            ID: path.ID,
            OriginStepID: path.OriginStepID,
            DestinationStepID: path.DestinationStepID,
            Condition: path.Condition || undefined,
            Description: path.Description || undefined,
            Priority: path.Priority,
            PathPoints: path.PathPoints || undefined
        };
    }

    // ===== SAVING METHODS =====

    /**
     * Save the current spec to the database.
     *
     * This will create new records or update existing ones based on whether IDs exist.
     * Uses the provider transaction when available. RequireTransaction rejects providers without one.
     *
     * Validation is performed before saving. All entity-level validations defined in the
     * database schema are executed, and any failures will prevent the save.
     *
     * @param validate - Whether to validate before saving (default: true)
     * @returns Promise resolving to result with agent ID, success flag, and all mutations performed
     * @throws {Error} If validation fails or save operation fails
     *
     * @example
     * ```typescript
     * const spec = new AgentSpecSync({
     *     Name: 'New Agent',
     *     InvocationMode: 'Any'
     * }, contextUser);
     *
     * const result = await spec.SaveToDatabase();
     * console.log('Saved with ID:', result.agentId);
     * console.log('Mutations:', result.mutations.length);
     * ```
     */
    public async SaveToDatabase(validate = true, options: { RequireTransaction?: boolean } = {}): Promise<AgentSpecSyncResult> {
        try {
            return await this.SaveToDatabaseOrThrow({ RequireTransaction: options.RequireTransaction, Validate: validate });
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`AgentSpecSync.SaveToDatabase failed: ${errorMessage}`);
            return { agentId: this.Spec.ID || '', success: false, errorMessage, mutations: this.GetMutations() };
        }
    }

    /** Throw through the provider scope so an enclosing publish can roll back the entire graph. */
    public async SaveToDatabaseOrThrow(options: {
        RequireTransaction?: boolean;
        Validate?: boolean;
        PreserveReferencedDefinitions?: boolean;
        /** Provided only by Workflow.Publish after authorizing the parent and every binding as the caller. */
        WorkflowChildWriter?: UserInfo;
    } = {}): Promise<AgentSpecSyncResult> {
        this.ClearMutations();
        if (options.WorkflowChildWriter && (!options.RequireTransaction || !options.PreserveReferencedDefinitions ||
            !this._contextUser?.ID || !options.WorkflowChildWriter.ID || options.Validate === false)) {
            throw new Error('Workflow child writes require an authorized transactional publication.');
        }
        const provider: IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> = this.providerToUse;
        const transactional = provider?.SupportsEntityTransactions === true && typeof provider.BeginEntityTransaction === 'function';
        if (options.RequireTransaction && !transactional) {
            throw new Error('Saving this agent requires a provider with entity transaction support.');
        }
        if (!this._isDirty && this._isLoaded) {
            return { agentId: this.Spec.ID, success: true, mutations: [] };
        }

        // Work on a copy. IDs allocated by a rolled-back save must never become update IDs on retry.
        const original = this.Spec;
        this.Spec = structuredClone(original);
        try {
            const agentId = await RunInEntityTransaction(provider, () =>
                this.persistGraph(options.Validate ?? true, options.PreserveReferencedDefinitions === true, options.WorkflowChildWriter)
            );
            this._isDirty = false;
            this._isLoaded = true;
            return { agentId, success: true, mutations: this.GetMutations() };
        } catch (error) {
            this.Spec = original;
            if (transactional) this.ClearMutations();
            throw error;
        }
    }

    /** Root and descendants share the same provider scope. No result-returning catches inside it. */
    private async persistGraph(validate: boolean, preserveDefinitions = false, childWriter?: UserInfo): Promise<string> {
        // Publication has already resolved and authorized IDs. Never silently bind a different agent by name.
        if (!childWriter) await this.resolveStepSubAgentLinks();
        const state = this._isLoaded && this.Spec.ID ? await this.loadCurrentDatabaseState(this.Spec.ID) : undefined;
        if (childWriter) this.requireOwnedChildren(state);
        if (state) {
            const orphans = this.identifyOrphans(state, this.Spec);
            // A workflow edits steps, never the agents or reusable prompts they refer to.
            if (preserveDefinitions) {
                orphans.childAgents = [];
                orphans.relationships = [];
                orphans.prompts = [];
            }
            await this.deleteOrphans(orphans, childWriter);
        }
        const agentId = await this.saveAgentEntity(validate);
        await this.saveActions(agentId, childWriter);
        if (!preserveDefinitions) {
            await this.saveSubAgents(agentId);
            await this.savePrompts(agentId);
        }
        await this.saveSteps(agentId, childWriter);
        const originalIDs = this.Spec.Paths?.map(p => p.ID) ?? [];
        await this.saveStepPaths(agentId, childWriter, state);
        await this.remapPathSettings(originalIDs, validate);
        return agentId;
    }

    /** Check privileged update identities against the fresh, caller-visible graph before the first write. */
    private requireOwnedChildren(state?: DatabaseState): void {
        const stepIDs = new UUIDSet(state?.steps.map(s => s.ID));
        const pathIDs = new UUIDSet(state?.paths.map(p => p.ID));
        const actionIDs = new UUIDSet(state?.actions.map(a => a.ID));
        const endpoints = new UUIDSet(this.Spec.Steps?.map(s => s.ID));
        for (const step of this.Spec.Steps ?? []) {
            if (isPersistedUUID(step.ID) && !stepIDs.Has(step.ID)) throw new Error('Step does not belong to the workflow.');
            if (stepRunsSubAgent(step) && !step.SubAgentID) throw new Error('Unresolved workflow sub-agent.');
        }
        for (const path of this.Spec.Paths ?? []) {
            if ((isPersistedUUID(path.ID) && !pathIDs.Has(path.ID)) ||
                !endpoints.Has(path.OriginStepID) || !endpoints.Has(path.DestinationStepID)) {
                throw new Error('Path does not belong to the workflow.');
            }
        }
        for (const action of this.Spec.Actions ?? []) {
            if (action.AgentActionID && !actionIDs.Has(action.AgentActionID)) throw new Error('Action link does not belong to the workflow.');
        }
    }

    /**
     * Save the main AIAgent entity.
     *
     * @private
     * @param validate - Whether to perform validation before saving
     * @returns Promise resolving to the saved agent ID
     * @throws {Error} If validation fails or save fails
     */
    private async saveAgentEntity(validate: boolean): Promise<string> {
        const md = this.providerToUse;
        const agentEntity = await md.GetEntityObject<MJAIAgentEntity>(
            'MJ: AI Agents',
            this._contextUser
        );

        // Only treat Spec.ID as an existing database record when it is a real UUID.
        // Callers such as WorkflowAgentWriter pass a correlation ID (e.g. 'workflow-...')
        // on a brand-new spec; calling Load() with a non-UUID fails SQL uniqueidentifier conversion.
        let isUpdate = false;
        if (isPersistedUUID(this.Spec.ID)) {
            const loaded = await agentEntity.Load(this.Spec.ID);
            if (!loaded) {
                throw new Error(`Cannot update non-existent agent with ID ${this.Spec.ID}`);
            }
            isUpdate = true;
        } else {
            agentEntity.NewRecord?.();
        }

        // Map spec to entity fields
        agentEntity.Name = this.Spec.Name;
        agentEntity.Description = this.Spec.Description || null;
        if (this.Spec.CategoryID !== undefined) {
            agentEntity.CategoryID = this.Spec.CategoryID || null;
        }
        if (this.Spec.BaseAgentID !== undefined) {
            agentEntity.BaseAgentID = this.Spec.BaseAgentID;
        }
        agentEntity.IconClass = this.Spec.IconClass || null;
        agentEntity.LogoURL = this.Spec.LogoURL || null;
        agentEntity.ParentID = this.Spec.ParentID || null;
        agentEntity.DriverClass = this.Spec.DriverClass || null;
        agentEntity.ModelSelectionMode = this.Spec.ModelSelectionMode || 'Agent Type';

        // Handle TypeID - supports lookup references or direct GUID
        if (this.Spec.TypeID) {
            agentEntity.TypeID = this.Spec.TypeID;
        }

        // Handle Status - defaults to Active if not specified. Typed rather than cast: the cast is
        // what let `'Inactive'` — a value the CHECK constraint rejects — reach the entity unchallenged.
        agentEntity.Status = this.Spec.Status ?? 'Active';

        // Serialize JSON fields
        agentEntity.PayloadDownstreamPaths = JSON.stringify(
            this.Spec.PayloadDownstreamPaths || ['*']
        );
        agentEntity.PayloadUpstreamPaths = JSON.stringify(
            this.Spec.PayloadUpstreamPaths || ['*']
        );
        agentEntity.PayloadSelfReadPaths = this.Spec.PayloadSelfReadPaths
            ? JSON.stringify(this.Spec.PayloadSelfReadPaths)
            : null;
        agentEntity.PayloadSelfWritePaths = this.Spec.PayloadSelfWritePaths
            ? JSON.stringify(this.Spec.PayloadSelfWritePaths)
            : null;
        agentEntity.PayloadScope = this.Spec.PayloadScope || null;

        // Validation fields
        agentEntity.FinalPayloadValidation = this.Spec.FinalPayloadValidation || null;
        agentEntity.FinalPayloadValidationMode = this.Spec.FinalPayloadValidationMode || 'Retry';
        agentEntity.FinalPayloadValidationMaxRetries = this.Spec.FinalPayloadValidationMaxRetries ?? 3;

        agentEntity.StartingPayloadValidation = this.Spec.StartingPayloadValidation || null;
        agentEntity.StartingPayloadValidationMode = this.Spec.StartingPayloadValidationMode || 'Fail';

        // Resource limits
        agentEntity.MaxCostPerRun = this.Spec.MaxCostPerRun ?? null;
        agentEntity.MaxTokensPerRun = this.Spec.MaxTokensPerRun ?? null;
        agentEntity.MaxIterationsPerRun = this.Spec.MaxIterationsPerRun ?? null;
        agentEntity.MaxTimePerRun = this.Spec.MaxTimePerRun ?? null;

        // Execution frequency
        agentEntity.MinExecutionsPerRun = this.Spec.MinExecutionsPerRun ?? null;
        agentEntity.MaxExecutionsPerRun = this.Spec.MaxExecutionsPerRun ?? null;

        // Other config
        agentEntity.DefaultPromptEffortLevel = this.Spec.DefaultPromptEffortLevel ?? null;
        agentEntity.ChatHandlingOption = this.Spec.ChatHandlingOption || null;
        agentEntity.MaxSubAgentConsultRounds = this.Spec.MaxSubAgentConsultRounds ?? null;
        if (this.Spec.TypeConfiguration !== undefined) agentEntity.TypeConfiguration = this.Spec.TypeConfiguration;
        if (this.Spec.AgentTypePromptParams !== undefined) {
            agentEntity.AgentTypePromptParams = this.Spec.AgentTypePromptParams === null
                ? null
                : typeof this.Spec.AgentTypePromptParams === 'string'
                    ? this.Spec.AgentTypePromptParams
                    : JSON.stringify(this.Spec.AgentTypePromptParams);
        }
        if (this.Spec.Isolation !== undefined) {
            agentEntity.Isolation = this.Spec.Isolation;
        }
        agentEntity.DefaultArtifactTypeID = this.Spec.DefaultArtifactTypeID || null;

        // Ownership is set once. An editor must never assume ownership of an existing workflow.
        if (!isUpdate && this._contextUser) {
            agentEntity.OwnerUserID = this._contextUser.ID;
        }

        if (this.Spec.InvocationMode) {
            agentEntity.InvocationMode = this.Spec.InvocationMode;
        } else if (!isUpdate) {
            agentEntity.InvocationMode = DefaultInvocationModeForAgentType(ResolveAgentKind(this.Spec.TypeID));
        }
        // An update that names no mode keeps the stored one: it may be its author's deliberate choice.

        // Requirements and design documentation
        agentEntity.FunctionalRequirements = this.Spec.FunctionalRequirements || null;
        agentEntity.TechnicalDesign = this.Spec.TechnicalDesign || null;

        // Validate if requested
        if (validate) {
            const validation = agentEntity.Validate();
            if (!validation.Success) {
                const errors = validation.Errors.map(e => e.Message).join(', ');
                throw new Error(`Agent validation failed: ${errors}`);
            }
        }

        // Save
        const saved = await agentEntity.Save();
        if (!saved) {
            throw new Error(`Failed to save agent entity: ${agentEntity.LatestResult?.CompleteMessage || this.Spec.Name}`);
        }

        // Update spec with saved ID
        this.Spec.ID = agentEntity.ID;

        // Track the mutation
        this.trackMutation(
            'MJ: AI Agents',
            isUpdate ? 'Update' : 'Create',
            agentEntity.ID,
            `${isUpdate ? 'Updated' : 'Created'} agent: ${this.Spec.Name}`
        );

        return agentEntity.ID;
    }

    /**
     * Save all actions for this agent.
     *
     * Creates or updates agent action records. Existing actions are updated, new actions
     * are created. This method does not delete actions that are no longer in the spec -
     * use a separate delete method for that.
     *
     * @private
     * @param agentId - The parent agent ID
     * @throws {Error} If any action save fails
     */
    private async saveActions(agentId: string, childWriter?: UserInfo): Promise<void> {
        if (!this.Spec.Actions || this.Spec.Actions.length === 0) {
            return;
        }

        const md = this.providerToUse;

        for (const actionSpec of this.Spec.Actions) {
            const actionEntity = await md.GetEntityObject<MJAIAgentActionEntity>(
                'MJ: AI Agent Actions',
                childWriter ?? this._contextUser
            );

            // Track if this is an update or create
            const isUpdate = !!actionSpec.AgentActionID;

            // Load existing if ID provided
            if (actionSpec.AgentActionID && !(await actionEntity.Load(actionSpec.AgentActionID))) {
                throw new Error(`Cannot load agent action ${actionSpec.AgentActionID}`);
            }

            if (childWriter && isUpdate && !UUIDsEqual(actionEntity.AgentID, agentId)) throw new Error('Action link ownership changed.');
            // Map fields
            actionEntity.AgentID = agentId;
            actionEntity.ActionID = actionSpec.ActionID;
            actionEntity.Status = actionSpec.Status;
            actionEntity.MaxExecutionsPerRun = actionSpec.MaxExecutionsPerRun || null;
            actionEntity.ResultExpirationTurns = actionSpec.ResultExpirationTurns || null;
            actionEntity.ResultExpirationMode = actionSpec.ResultExpirationMode || 'None';
            actionEntity.CompactMode = actionSpec.CompactMode || null;
            actionEntity.CompactLength = actionSpec.CompactLength || null;
            actionEntity.CompactPromptID = actionSpec.CompactPromptID || null;

            const saved = await actionEntity.Save();
            if (!saved) {
                throw new Error(`Failed to save action ${actionSpec.ActionID}: ${actionEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
            }

            // Update spec with saved ID
            actionSpec.AgentActionID = actionEntity.ID;

            // Track the mutation
            this.trackMutation(
                'MJ: AI Agent Actions',
                isUpdate ? 'Update' : 'Create',
                actionEntity.ID,
                `${isUpdate ? 'Updated' : 'Created'} action junction for action ${actionSpec.ActionID}`
            );
        }
    }

    /**
     * Save all sub-agents (both child and related types).
     *
     * Handles both ParentID-based child agents and relationship-based related agents.
     * For child agents, updates the ParentID on the sub-agent entity. For related agents,
     * creates or updates the relationship record.
     *
     * @private
     * @param agentId - The parent agent ID
     * @throws {Error} If any sub-agent save fails
     */
    private async saveSubAgents(agentId: string): Promise<void> {
        if (!this.Spec.SubAgents || this.Spec.SubAgents.length === 0) {
            return;
        }

        for (const SubAgentSpec of this.Spec.SubAgents) {
            if (SubAgentSpec.Type === 'child') {
                await this.saveChildSubAgent(agentId, SubAgentSpec);
            } else {
                await this.saveRelatedSubAgent(agentId, SubAgentSpec);
            }
        }
    }

    /**
     * Save a child sub-agent (ParentID-based relationship).
     *
     * For child agents, the relationship is established by setting the ParentID field
     * on the child agent entity. If the SubAgent.ID is empty, this creates a new
     * child agent recursively using AgentSpecSync.
     *
     * This enables creating complete agent hierarchies in one call - sub-agents are
     * created first (depth-first), then parent references them via ParentID.
     *
     * @private
     * @param parentId - The parent agent ID
     * @param SubAgentSpec - The sub-agent specification
     * @throws {Error} If child agent save fails
     */
    private async saveChildSubAgent(parentId: string, wrapper: SubAgentSpec): Promise<void> {
        // A non-recursive load returns a reference with no collections. It must not replace
        // the child's real contents with constructor defaults when only the parent is edited.
        const ref = wrapper.SubAgent;
        if (isPersistedUUID(ref.ID) && !ref.TypeID && !ref.Actions && !ref.Steps && !ref.Prompts && !ref.SubAgents) {
            const stored = await this.providerToUse.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this._contextUser);
            if (!await stored.Load(ref.ID) || !UUIDsEqual(stored.ParentID, parentId)) {
                throw new Error(`Cannot verify child agent ${ref.ID} for parent ${parentId}`);
            }
            return;
        }
        const child = new AgentSpecSync({ ...ref, ParentID: parentId }, this._contextUser, this.providerToUse);
        if (isPersistedUUID(child.Spec.ID)) child.MarkLoaded();
        const childId = await child.persistGraph(true);
        if (!childId) throw new Error(`Child agent "${child.Spec.Name}" saved without an ID`);
        wrapper.SubAgent = child.Spec;
        this._mutations.push(...child.GetMutations());
    }

    /**
     * Save a related sub-agent (relationship-based).
     *
     * Creates or updates an AIAgentRelationship record that links the parent and
     * sub-agent. This includes the input/output mapping and context path configurations.
     *
     * @private
     * @param agentId - The parent agent ID
     * @param SubAgentSpec - The sub-agent specification
     * @throws {Error} If relationship save fails
     */
    private async saveRelatedSubAgent(agentId: string, SubAgentSpec: SubAgentSpec): Promise<void> {
        const md = this.providerToUse;
        const relationshipEntity = await md.GetEntityObject<MJAIAgentRelationshipEntity>(
            'MJ: AI Agent Relationships',
            this._contextUser
        );

        // Load existing if ID provided
        const isUpdate = !!SubAgentSpec.AgentRelationshipID;
        if (SubAgentSpec.AgentRelationshipID && !(await relationshipEntity.Load(SubAgentSpec.AgentRelationshipID))) {
            throw new Error(`Cannot load agent relationship ${SubAgentSpec.AgentRelationshipID}`);
        }

        // Map fields
        relationshipEntity.AgentID = agentId;
        relationshipEntity.SubAgentID = SubAgentSpec.SubAgent.ID;
        relationshipEntity.Status = 'Active';
        relationshipEntity.ChatHandlingOption = SubAgentSpec.ChatHandlingOption ?? null;
        relationshipEntity.ConfigurationPresetID = SubAgentSpec.ConfigurationPresetID ?? null;

        // Serialize mapping fields
        if (SubAgentSpec.SubAgentInputMapping) {
            relationshipEntity.SubAgentInputMapping = JSON.stringify(SubAgentSpec.SubAgentInputMapping);
        } else {
            relationshipEntity.SubAgentInputMapping = null;
        }

        if (SubAgentSpec.SubAgentOutputMapping) {
            relationshipEntity.SubAgentOutputMapping = JSON.stringify(SubAgentSpec.SubAgentOutputMapping);
        } else {
            relationshipEntity.SubAgentOutputMapping = null;
        }

        if (SubAgentSpec.SubAgentContextPaths) {
            relationshipEntity.SubAgentContextPaths = JSON.stringify(SubAgentSpec.SubAgentContextPaths);
        } else {
            relationshipEntity.SubAgentContextPaths = null;
        }

        const saved = await relationshipEntity.Save();
        if (!saved) {
            throw new Error(`Failed to save relationship for sub-agent ${SubAgentSpec.SubAgent.ID}: ${relationshipEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
        }

        // Track mutation
        this.trackMutation(
            'MJ: AI Agent Relationships',
            isUpdate ? 'Update' : 'Create',
            relationshipEntity.ID,
            `${isUpdate ? 'Updated' : 'Created'} agent relationship for sub-agent ${SubAgentSpec.SubAgent.ID}`
        );

        // Update spec with saved ID
        SubAgentSpec.AgentRelationshipID = relationshipEntity.ID;
    }

    /**
     * Save all prompts for this agent.
     *
     * Creates AIPrompt records (with template) and AIAgentPrompt junction records.
     * Supports simplified prompt format from Architect Agent with just PromptText,
     * PromptRole, and PromptPosition.
     *
     * @private
     * @param agentId - The parent agent ID
     * @throws {Error} If any prompt save fails
     */
    private async savePrompts(agentId: string): Promise<void> {
        console.log(`💬 savePrompts: Called with agentId=${agentId}, Prompts=${this.Spec.Prompts ? this.Spec.Prompts.length : 'undefined'}`);

        if (!this.Spec.Prompts || this.Spec.Prompts.length === 0) {
            console.log('💬 savePrompts: No prompts to save, returning early');
            return;
        }

        console.log(`💬 savePrompts: Processing ${this.Spec.Prompts.length} prompt(s)...`);
        const md = this.providerToUse;
        const rv = RunView.FromMetadataProvider(this._provider);

        // Step 1: Create or update AIPrompt records
        for (let i = 0; i < this.Spec.Prompts.length; i++) {
            const promptSpec = this.Spec.Prompts[i];

            // Check if this is an update (has PromptID) or create (no PromptID)
            const promptEntity = await md.GetEntityObject<MJAIPromptEntityExtended>(
                'MJ: AI Prompts',
                this._contextUser
            );

            let isUpdate = false;
            if (promptSpec.PromptID && promptSpec.PromptID !== '') {
                // Load existing prompt for update
                const loaded = await promptEntity.Load(promptSpec.PromptID);
                if (loaded) {
                    isUpdate = true;
                    console.log(`💬 savePrompts: Updating existing prompt ID: ${promptSpec.PromptID}`);
                } else {
                    throw new Error(`Cannot load prompt ${promptSpec.PromptID}`);
                }
            }

            // Set all required fields (both create and update)
            promptEntity.Name = promptSpec.PromptName || `${this.Spec.Name} - Prompt ${i + 1}`;
            promptEntity.Description = promptSpec.PromptDescription ?? `Agent prompt ${i + 1} for ${this.Spec.Name}`;
            promptEntity.TypeID = promptSpec.PromptTypeID || CHAT_PROMPT_TYPE_ID;
            promptEntity.Status = 'Active';
            promptEntity.ResponseFormat = 'JSON';

            // Handle prompt text - supports both string and object formats
            if (typeof promptSpec.PromptText === 'string') {
                promptEntity.TemplateText = promptSpec.PromptText;
            } else if (typeof promptSpec.PromptText === 'object') {
                // Architect may send PromptText as {text: "...", json: {...}}
                const promptTextObj: { text?: string; json?: object } = promptSpec.PromptText;
                let combinedText = promptTextObj.text || '';
                if (promptTextObj.json) {
                    combinedText += '\n\n```json\n' + JSON.stringify(promptTextObj.json, null, 2) + '\n```';
                }
                promptEntity.TemplateText = combinedText;
            }

            // Set prompt role and position if provided
            if (promptSpec.PromptRole) {
                promptEntity.PromptRole = promptSpec.PromptRole;
            }
            if (promptSpec.PromptPosition) {
                promptEntity.PromptPosition = promptSpec.PromptPosition;
            }

            const saved = await promptEntity.Save();
            if (!saved) {
                throw new Error(`Failed to save prompt ${i + 1} for agent ${this.Spec.Name}: ${promptEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
            }

            // Track mutation
            this.trackMutation(
                'MJ: AI Prompts',
                isUpdate ? 'Update' : 'Create',
                promptEntity.ID,
                `${isUpdate ? 'Updated' : 'Created'} prompt: ${promptEntity.Name}`
            );

            // Update the spec with the saved/updated ID
            promptSpec.PromptID = promptEntity.ID;

            console.log(`✅ savePrompts: ${isUpdate ? 'Updated' : 'Created'} AIPrompt with ID: ${promptEntity.ID}`);

            // Step 2: Create or update AIAgentPrompt junction
            // Query for existing junction by AgentID + PromptID
            const existingJunctionResult = await rv.RunView<MJAIAgentPromptEntity>({
                EntityName: 'MJ: AI Agent Prompts',
                ExtraFilter: `AgentID='${agentId}' AND PromptID='${promptEntity.ID}'`,
                ResultType: 'entity_object'
            }, this._contextUser);

            if (!existingJunctionResult.Success) {
                throw new Error(`Failed to load agent prompt links: ${existingJunctionResult.ErrorMessage}`);
            }
            let agentPromptEntity: MJAIAgentPromptEntity;
            let isJunctionUpdate = false;

            if (existingJunctionResult.Success && existingJunctionResult.Results && existingJunctionResult.Results.length > 0) {
                // Junction exists - load it for update
                agentPromptEntity = existingJunctionResult.Results[0];
                isJunctionUpdate = true;
                console.log(`💬 savePrompts: Updating existing junction for prompt ${i + 1}`);
            } else {
                // Junction doesn't exist - create new one
                agentPromptEntity = await md.GetEntityObject<MJAIAgentPromptEntity>(
                    'MJ: AI Agent Prompts',
                    this._contextUser
                );
                agentPromptEntity.AgentID = agentId;
                agentPromptEntity.PromptID = promptEntity.ID;
                console.log(`💬 savePrompts: Creating new junction for prompt ${i + 1}`);
            }

            // Set/update common fields (ExecutionOrder might change)
            if (promptSpec.ConfigurationID !== undefined) agentPromptEntity.ConfigurationID = promptSpec.ConfigurationID;
            agentPromptEntity.ExecutionOrder = i;
            agentPromptEntity.Status = 'Active';

            const junctionSaved = await agentPromptEntity.Save();
            if (!junctionSaved) {
                throw new Error(`Failed to save agent-prompt junction for prompt ${i + 1}: ${agentPromptEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
            }

            promptSpec.ID = agentPromptEntity.ID;
            promptSpec.ID = agentPromptEntity.ID;
            // Track mutation
            this.trackMutation(
                'MJ: AI Agent Prompts',
                isJunctionUpdate ? 'Update' : 'Create',
                agentPromptEntity.ID,
                `${isJunctionUpdate ? 'Updated' : 'Created'} agent-prompt junction for prompt ${promptEntity.ID}`
            );

            console.log(`✅ savePrompts: ${isJunctionUpdate ? 'Updated' : 'Created'} AIAgentPrompt junction with ID: ${agentPromptEntity.ID}`);
        }

        console.log(`✅ savePrompts: Successfully saved all ${this.Spec.Prompts.length} prompt(s)`);
    }

    /**
     * Resolve the sub-agent of every step that runs one (a Sub-Agent step, or a loop whose body is a
     * sub-agent) and leaves `SubAgentID` empty. The step's Name links it: first to this spec's own
     * sub-agents, then to active agents in the database. Zero or several matches refuse the save
     * rather than leave the step unlinked or pick one arbitrarily.
     *
     * @private
     * @throws {Error} Listing every step that names no sub-agent, or several
     */
    private async resolveStepSubAgentLinks(): Promise<void> {
        this._stepSubAgentLinks.clear();
        const unlinked = (this.Spec.Steps ?? []).filter(step => stepRunsSubAgent(step) && !step.SubAgentID);
        if (unlinked.length === 0) {
            return;
        }

        const errors: string[] = [];
        for (const step of unlinked) {
            const link = await this.findStepSubAgent(step, errors);
            if (link) {
                this._stepSubAgentLinks.set(step, link);
            }
        }
        if (errors.length > 0) {
            throw new Error(`Cannot link sub-agent steps: ${errors.join('; ')}`);
        }
    }

    /**
     * Find the one sub-agent a step's Name links to, or record why there is none.
     * @private
     */
    private async findStepSubAgent(step: AgentStep, errors: string[]): Promise<StepSubAgentLink | null> {
        const specMatches = this.distinctSubAgents(
            (this.Spec.SubAgents ?? []).filter(sub => sameName(sub.SubAgent?.Name, step.Name))
        );
        if (specMatches.length === 1) {
            return { Source: 'spec', SubAgent: specMatches[0] };
        }
        if (specMatches.length > 1) {
            errors.push(`step "${step.Name}" matches ${specMatches.length} sub-agents in the spec; set its SubAgentID`);
            return null;
        }

        const existingIds = await this.findActiveAgentIdsByName(step.Name);
        if (existingIds.length === 1) {
            return { Source: 'existing', AgentID: existingIds[0] };
        }
        errors.push(existingIds.length === 0
            ? `step "${step.Name}" has no SubAgentID and no sub-agent in the spec or active agent has that name`
            : `step "${step.Name}" matches ${existingIds.length} active agents; set its SubAgentID`);
        return null;
    }

    /**
     * The spec sub-agents with duplicates removed: entries naming the same saved agent count once.
     * Entries not yet saved (empty ID) are each a separate agent to create.
     * @private
     */
    private distinctSubAgents(subAgents: SubAgentSpec[]): SubAgentSpec[] {
        const distinct: SubAgentSpec[] = [];
        const seen = new UUIDSet();
        for (const sub of subAgents) {
            const id = sub.SubAgent?.ID;
            if (id) {
                if (seen.Has(id)) continue;
                seen.Add(id);
            }
            distinct.push(sub);
        }
        return distinct;
    }

    /**
     * IDs of the active agents with this name, other than the agent being saved.
     * @private
     */
    private async findActiveAgentIdsByName(name: string): Promise<string[]> {
        const rv = RunView.FromMetadataProvider(this.providerToUse);
        const result = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `Name='${name.trim().replace(/'/g, "''")}' AND Status='Active'`,
            Fields: ['ID'],
            ResultType: 'simple'
        }, this._contextUser);
        if (!result.Success) {
            throw new Error(`Failed to look up agent "${name}": ${result.ErrorMessage}`);
        }
        const ids: string[] = [];
        const seen = new UUIDSet();
        for (const row of result.Results ?? []) {
            if (this.Spec.ID && UUIDsEqual(row.ID, this.Spec.ID)) continue;
            if (seen.Has(row.ID)) continue;
            seen.Add(row.ID);
            ids.push(row.ID);
        }
        return ids;
    }

    /**
     * The SubAgentID to save on a step: its own, or the one its Name resolved to.
     * @private
     */
    private stepSubAgentID(stepSpec: AgentStep): string | null {
        if (stepSpec.SubAgentID) {
            return stepSpec.SubAgentID;
        }
        const link = this._stepSubAgentLinks.get(stepSpec);
        if (!link) {
            return null;
        }
        const id = link.Source === 'spec' ? link.SubAgent.SubAgent?.ID : link.AgentID;
        if (!id) {
            throw new Error(`Sub-agent "${stepSpec.Name}" has no ID after saving sub-agents`);
        }
        stepSpec.SubAgentID = id; // Update spec too
        return id;
    }

    /** Update only a provider-verified owned prompt. A shared reference is never a mutation target. */
    private async saveInlineStepPrompt(
        step: AgentStep, owned: ReturnType<typeof ReadOwnedPrompt>, childWriter?: UserInfo
    ): Promise<MJAIPromptEntityExtended> {
        // fls-guard: server writes only the authorized step's own prompt. Receipt fields are read separately as the caller.
        const prompt = await this.providerToUse.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', childWriter ?? this._contextUser);
        if (owned) {
            if (!await prompt.Load(owned.PromptID) || !UUIDsEqual(prompt.TemplateID, owned.TemplateID)) {
                throw new Error('The linked inline prompt or its template changed.');
            }
        } else {
            prompt.NewRecord();
            prompt.TypeID = CHAT_PROMPT_TYPE_ID;
            prompt.Status = 'Active';
            prompt.ResponseFormat = 'JSON';
        }
        if (!step.PromptText?.trim()) throw new Error('Inline prompt instructions must not be empty.');
        // Studio edits only the instructions. Preserve metadata supplied by the original author.
        if (!owned || step.PromptName) prompt.Name = step.PromptName || `${step.Name} Prompt`;
        if (!owned || step.PromptDescription) prompt.Description = step.PromptDescription || `Prompt for step: ${step.Name}`;
        prompt.TemplateText = step.PromptText;
        if (!await prompt.Save()) {
            throw new Error(`Failed to save inline prompt for step "${step.Name}": ${prompt.LatestResult?.CompleteMessage ?? 'save failed'}`);
        }
        this.trackMutation('MJ: AI Prompts', owned ? 'Update' : 'Create', prompt.ID, `Saved inline prompt: ${prompt.Name}`);
        return prompt;
    }

    /**
     * Save all steps for this agent (Flow agents only).
     *
     * Creates AIAgentStep records for each step in the spec. Steps define the nodes
     * in a Flow agent's execution graph.
     *
     * @private
     * @param agentId - The parent agent ID
     * @throws {Error} If any step save fails
     */
    private async saveSteps(agentId: string, childWriter?: UserInfo): Promise<void> {
        console.log(`🔷 saveSteps: Called with agentId=${agentId}, Steps=${this.Spec.Steps ? this.Spec.Steps.length : 'undefined'}`);
        this._stepIdMap.clear();
        this._stepExactIdMap.clear();

        if (!this.Spec.Steps || this.Spec.Steps.length === 0) {
            console.log('🔷 saveSteps: No steps to save, returning early');
            return;
        }

        console.log(`🔷 saveSteps: Processing ${this.Spec.Steps.length} step(s)...`);
        const md = this.providerToUse;

        for (const stepSpec of this.Spec.Steps) {
            const originalStepId = stepSpec.ID;
            const stepEntity = await md.GetEntityObject<MJAIAgentStepEntity>(
                'MJ: AI Agent Steps',
                childWriter ?? this._contextUser
            );

            // Only load from DB when stepSpec.ID is a real persisted UUID; synthetic IDs
            // (such as 'wf-node-1' from ConvertTaskGraphToAgentSpec) are new step records.
            let isUpdate = false;
            if (isPersistedUUID(stepSpec.ID)) {
                isUpdate = await stepEntity.Load(stepSpec.ID);
                if (!isUpdate) throw new Error(`Cannot load step ${stepSpec.ID}`);
            }
            if (!isUpdate) {
                stepEntity.NewRecord?.();
            }

            if (childWriter && isUpdate && !UUIDsEqual(stepEntity.AgentID, agentId)) throw new Error('Step ownership changed.');
            const owned = isUpdate ? ReadOwnedPrompt(stepEntity) : undefined;
            // Map fields
            stepEntity.AgentID = agentId;
            stepEntity.Name = stepSpec.Name;
            stepEntity.Description = stepSpec.Description || null;
            stepEntity.StepType = stepSpec.StepType;
            stepEntity.StartingStep = stepSpec.StartingStep;
            stepEntity.ActionID = stepSpec.ActionID || null;
            stepEntity.SubAgentID = this.stepSubAgentID(stepSpec);
            if (!isUpdate || stepSpec.Status !== undefined) stepEntity.Status = stepSpec.Status ?? 'Active';
            if (stepSpec.StepType !== 'Custom') stepEntity.StepTypeID = null;
            else if (stepSpec.StepTypeID !== undefined) stepEntity.StepTypeID = stepSpec.StepTypeID;
            // Loop steps: the body type says which of Action/Prompt/Sub-Agent runs each pass, and
            // Configuration carries the bounds. Written for every step because a step that STOPS
            // being a loop must have these cleared, not left behind from its previous shape.
            stepEntity.LoopBodyType = stepSpec.LoopBodyType || null;
            // Stored as JSON text even when the model wrote an object, with a Decision step's aliases
            // normalized: the text the Architect's validator compiled.
            stepEntity.Configuration = StepConfigurationText(stepSpec);
            CheckPromptConfiguration(stepEntity.Configuration);

            // Map execution policy and canvas geometry when provided on the spec
            if (stepSpec.TimeoutSeconds !== undefined) {
                stepEntity.TimeoutSeconds = stepSpec.TimeoutSeconds ?? null;
            }
            if (stepSpec.RetryCount !== undefined) {
                stepEntity.RetryCount = stepSpec.RetryCount ?? null;
            }
            if (stepSpec.OnErrorBehavior !== undefined) {
                stepEntity.OnErrorBehavior = stepSpec.OnErrorBehavior ?? 'fail';
            }
            if (stepSpec.PositionX !== undefined) {
                stepEntity.PositionX = Math.round(stepSpec.PositionX);
            }
            if (stepSpec.PositionY !== undefined) {
                stepEntity.PositionY = Math.round(stepSpec.PositionY);
            }
            if (stepSpec.Width !== undefined) {
                stepEntity.Width = Math.round(stepSpec.Width);
            }
            if (stepSpec.Height !== undefined) {
                stepEntity.Height = Math.round(stepSpec.Height);
            }

            if (stepSpec.OwnedPromptID && (!owned || !UUIDsEqual(owned.PromptID, stepSpec.OwnedPromptID))) {
                throw new Error('The inline prompt does not belong to this step.');
            }
            if (stepRunsPrompt(stepSpec) && !stepSpec.PromptID && stepSpec.PromptText) {
                const prompt = await this.saveInlineStepPrompt(stepSpec, owned, childWriter);
                BindOwnedPrompt(stepEntity, prompt);
                stepSpec.OwnedPromptID = prompt.ID;
            } else {
                stepEntity.PromptID = stepSpec.PromptID || null;
            }

            // Map Action I/O mappings for Flow agent action steps
            // Handle ActionInputMapping - convert object to JSON string if needed
            if (stepSpec.ActionInputMapping) {
                stepEntity.ActionInputMapping = typeof stepSpec.ActionInputMapping === 'string'
                    ? stepSpec.ActionInputMapping
                    : JSON.stringify(stepSpec.ActionInputMapping);
            } else {
                stepEntity.ActionInputMapping = null;
            }

            // Handle ActionOutputMapping - convert object to JSON string if needed
            if (stepSpec.ActionOutputMapping) {
                stepEntity.ActionOutputMapping = typeof stepSpec.ActionOutputMapping === 'string'
                    ? stepSpec.ActionOutputMapping
                    : JSON.stringify(stepSpec.ActionOutputMapping);
            } else {
                stepEntity.ActionOutputMapping = null;
            }

            const saved = await stepEntity.Save();
            if (!saved) {
                throw new Error(`Failed to save step "${stepSpec.Name}" for agent ${this.Spec.Name}: ${stepEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
            }

            // Track mutation
            this.trackMutation(
                'MJ: AI Agent Steps',
                isUpdate ? 'Update' : 'Create',
                stepEntity.ID,
                `${isUpdate ? 'Updated' : 'Created'} step: ${stepSpec.Name}`
            );

            // Record both the pre-save correlation ID (e.g. 'wf-node-1') and the step Name
            // so saveStepPaths can resolve OriginStepID and DestinationStepID to the persisted UUID.
            // _stepExactIdMap intentionally records ONLY originalStepId -> stepEntity.ID so a new
            // step ('step_new' -> '<uuid>') does not collide with an extra self-mapping (<uuid> -> <uuid>)
            // inside RemapWorkflowDiagramIdentifiers while still catching genuine many-to-one collisions (F-1).
            if (originalStepId) {
                this._stepIdMap.set(originalStepId, stepEntity.ID);
                this._stepExactIdMap.set(originalStepId, stepEntity.ID);
            }
            if (stepSpec.Name) {
                if (!this._stepIdMap.has(stepSpec.Name)) this._stepIdMap.set(stepSpec.Name, stepEntity.ID);
            }
            this._stepIdMap.set(stepEntity.ID, stepEntity.ID);

            // Update the spec with the saved ID so paths can reference it
            stepSpec.ID = stepEntity.ID;

            console.log(`✅ saveSteps: Created AIAgentStep with ID: ${stepEntity.ID}`);
        }

        console.log(`✅ saveSteps: Successfully saved all ${this.Spec.Steps.length} step(s)`);
    }

    /**
     * Keep path ordering/dependency settings AND `config.diagram` visual identities aligned when
     * temporary step/path IDs become persisted UUIDs — including zero-path and no-`config.paths` cases (§2.5.4).
     */
    private async remapPathSettings(originalIDs: Array<AgentStepPath['ID']>, validate: boolean): Promise<void> {
        if (!this.Spec.TypeConfiguration) return;
        const config: IFlowAgentTypeConfiguration = JSON.parse(this.Spec.TypeConfiguration);
        let changed = false;

        const pathIdMap = new Map<string, string>();
        for (const [index, oldID] of originalIDs.entries()) {
            const id = this.Spec.Paths?.[index]?.ID;
            if (oldID && id) {
                pathIdMap.set(oldID, id);
            }
        }

        if (config.paths && originalIDs.length > 0) {
            for (const [index, oldID] of originalIDs.entries()) {
                const id = this.Spec.Paths?.[index]?.ID;
                const key = oldID?.toLowerCase();
                if (!key || !id || !Object.hasOwn(config.paths, key)) continue;
                const group = config.paths[key].exclusiveGroup;
                if (group && this._stepIdMap.has(group)) {
                    config.paths[key].exclusiveGroup = this._stepIdMap.get(group);
                    changed = true;
                }
                if (UUIDsEqual(oldID, id)) continue;
                config.paths[id.toLowerCase()] = config.paths[key];
                delete config.paths[key];
                changed = true;
            }
        }

        if (config.diagram) {
            const remapped = RemapWorkflowDiagramIdentifiers(config.diagram, {
                StepIDMap: this._stepExactIdMap,
                PathIDMap: pathIdMap,
            });
            if (remapped.Changed) {
                config.diagram = remapped.Overlay;
                changed = true;
            }
        }

        if (changed) {
            this.Spec.TypeConfiguration = JSON.stringify(config);
            await this.saveAgentEntity(validate);
        }
    }

    /**
     * Save all step paths for this agent (Flow agents only).
     *
     * Creates AIAgentStepPath records that define the edges in a Flow agent's
     * execution graph, including conditional branching logic.
     *
     * @private
     * @param agentId - The parent agent ID
     * @throws {Error} If any path save fails
     */
    private async saveStepPaths(agentId: string, childWriter?: UserInfo, state?: DatabaseState): Promise<void> {
        console.log(`🔶 saveStepPaths: Called with agentId=${agentId}, Paths=${this.Spec.Paths ? this.Spec.Paths.length : 'undefined'}`);

        if (!this.Spec.Paths || this.Spec.Paths.length === 0) {
            console.log('🔶 saveStepPaths: No paths to save, returning early');
            return;
        }

        console.log(`🔶 saveStepPaths: Processing ${this.Spec.Paths.length} path(s)...`);
        const md = this.providerToUse;

        // Combine _stepIdMap (populated during saveSteps, including synthetic IDs like 'wf-node-1')
        // with stepNameToId for any steps not saved in this pass.
        const stepRefToId = new Map<string, string>(this._stepIdMap);
        if (this.Spec.Steps) {
            for (const step of this.Spec.Steps) {
                if (step.ID) {
                    if (!stepRefToId.has(step.Name)) stepRefToId.set(step.Name, step.ID);
                    stepRefToId.set(step.ID, step.ID);
                }
            }
        }

        const priorSteps = new UUIDSet(state?.steps.map(s => s.ID));
        for (const pathSpec of this.Spec.Paths) {
            const pathEntity = await md.GetEntityObject<MJAIAgentStepPathEntity>(
                'MJ: AI Agent Step Paths',
                childWriter ?? this._contextUser
            );

            // Only load from DB when pathSpec.ID is a real persisted UUID; synthetic IDs
            // (such as 'wf-node-3') are new path records.
            let isUpdate = false;
            if (isPersistedUUID(pathSpec.ID)) {
                isUpdate = await pathEntity.Load(pathSpec.ID);
                if (!isUpdate) throw new Error(`Cannot load path ${pathSpec.ID}`);
                if (childWriter && !priorSteps.Has(pathEntity.OriginStepID)) throw new Error('Path ownership changed.');
            }
            if (!isUpdate) {
                pathEntity.NewRecord?.();
            }

            // Resolve step IDs from synthetic step IDs or step names
            const originStepId = stepRefToId.get(pathSpec.OriginStepID) ?? pathSpec.OriginStepID;
            const destinationStepId = stepRefToId.get(pathSpec.DestinationStepID) ?? pathSpec.DestinationStepID;

            // Map fields
            pathEntity.OriginStepID = originStepId;
            pathEntity.DestinationStepID = destinationStepId;
            pathEntity.Condition = pathSpec.Condition || null;
            pathEntity.Description = pathSpec.Description || null;
            pathEntity.Priority = pathSpec.Priority;
            if (pathSpec.PathPoints !== undefined) {
                pathEntity.PathPoints = pathSpec.PathPoints || null;
            }

            const saved = await pathEntity.Save();
            if (!saved) {
                throw new Error(`Failed to save path from "${pathSpec.OriginStepID}" to "${pathSpec.DestinationStepID}": ${pathEntity.LatestResult?.CompleteMessage ?? 'save failed'}`);
            }

            // Track mutation
            this.trackMutation(
                'MJ: AI Agent Step Paths',
                isUpdate ? 'Update' : 'Create',
                pathEntity.ID,
                `${isUpdate ? 'Updated' : 'Created'} path from "${pathSpec.OriginStepID}" to "${pathSpec.DestinationStepID}"`
            );

            // Update the spec with the saved IDs
            pathSpec.ID = pathEntity.ID;
            pathSpec.OriginStepID = originStepId;
            pathSpec.DestinationStepID = destinationStepId;

            console.log(`✅ saveStepPaths: Created AIAgentStepPath with ID: ${pathEntity.ID}`);
        }

        console.log(`✅ saveStepPaths: Successfully saved all ${this.Spec.Paths.length} path(s)`);
    }

    // ===== UTILITY METHODS =====

    /**
     * Parse a JSON string field, returning undefined if null/empty.
     *
     * Safely parses JSON fields from the database, handling null/undefined values
     * and logging errors if parsing fails.
     *
     * @private
     * @param jsonString - The JSON string to parse
     * @returns Parsed object or undefined if null/empty/invalid
     */
    private parseJsonField<T>(jsonString: string | null | undefined): T | undefined {
        if (!jsonString) return undefined;
        try {
            return JSON.parse(jsonString) as T;
        } catch (error) {
            LogError(`Failed to parse JSON field: ${error}`);
            return undefined;
        }
    }

    /**
     * Initialize a spec with defaults for any missing required fields.
     *
     * Takes a partial spec and fills in defaults for any missing fields to ensure
     * a valid AgentSpec structure.
     *
     * @private
     * @param partial - Partial agent specification
     * @returns Complete AgentSpec with defaults
     */
    private initializeSpec(partial: Partial<AgentSpec>): AgentSpec {
        return {
            ID: partial.ID || '',
            Name: partial.Name || '',
            Description: partial.Description,

            CategoryID: partial.CategoryID,
            BaseAgentID: partial.BaseAgentID,
            AgentTypePromptParams: partial.AgentTypePromptParams,
            TypeID: partial.TypeID,
            Status: partial.Status || 'Active',

            IconClass: partial.IconClass,
            LogoURL: partial.LogoURL,
            ParentID: partial.ParentID,
            DriverClass: partial.DriverClass,
            ModelSelectionMode: partial.ModelSelectionMode || 'Agent Type',
            PayloadDownstreamPaths: partial.PayloadDownstreamPaths,
            PayloadUpstreamPaths: partial.PayloadUpstreamPaths,
            PayloadSelfReadPaths: partial.PayloadSelfReadPaths,
            PayloadSelfWritePaths: partial.PayloadSelfWritePaths,
            PayloadScope: partial.PayloadScope,
            FinalPayloadValidation: partial.FinalPayloadValidation,
            FinalPayloadValidationMode: partial.FinalPayloadValidationMode || 'Retry',
            FinalPayloadValidationMaxRetries: partial.FinalPayloadValidationMaxRetries,
            MaxCostPerRun: partial.MaxCostPerRun,
            MaxTokensPerRun: partial.MaxTokensPerRun,
            MaxIterationsPerRun: partial.MaxIterationsPerRun,
            MaxTimePerRun: partial.MaxTimePerRun,
            MinExecutionsPerRun: partial.MinExecutionsPerRun,
            MaxExecutionsPerRun: partial.MaxExecutionsPerRun,
            StartingPayloadValidation: partial.StartingPayloadValidation,
            StartingPayloadValidationMode: partial.StartingPayloadValidationMode || 'Fail',
            DefaultPromptEffortLevel: partial.DefaultPromptEffortLevel,
            ChatHandlingOption: partial.ChatHandlingOption,
            MaxSubAgentConsultRounds: partial.MaxSubAgentConsultRounds,
            TypeConfiguration: partial.TypeConfiguration,
            Isolation: partial.Isolation,
            DefaultArtifactTypeID: partial.DefaultArtifactTypeID,
            OwnerUserID: partial.OwnerUserID,
            // An existing agent keeps its stored mode when the spec names none (see saveAgentEntity).
            InvocationMode: partial.InvocationMode || (isPersistedUUID(partial.ID)
                ? undefined
                : DefaultInvocationModeForAgentType(ResolveAgentKind(partial.TypeID))),
            FunctionalRequirements: partial.FunctionalRequirements,
            TechnicalDesign: partial.TechnicalDesign,
            Actions: partial.Actions || [],
            SubAgents: partial.SubAgents || [],
            Prompts: partial.Prompts || [],

            // Flow agent fields - critical for Flow agent support
            Steps: partial.Steps || [],
            Paths: partial.Paths || []
        };
    }

    /**
     * Get a clean serializable version of the spec.
     *
     * Returns a plain JavaScript object suitable for JSON serialization,
     * API responses, or storage. This is useful when you need to send the
     * agent spec over the wire or store it in a file.
     *
     * @returns Clean copy of the agent specification
     *
     * @example
     * ```typescript
     * const spec = await AgentSpecSync.LoadFromDatabase('agent-uuid', contextUser);
     * const json = spec.toJSON();
     * res.json(json); // Send as API response
     * ```
     */
    public toJSON(): AgentSpec {
        return { ...this.Spec };
    }

    /**
     * Check if this spec has unsaved changes.
     *
     * @returns True if there are unsaved changes, false otherwise
     */
    public get IsDirty(): boolean {
        return this._isDirty;
    }

    /** @deprecated Use {@link IsDirty}. */
    public get isDirty(): boolean {
        return this.IsDirty;
    }

    /**
     * Check if this spec has been loaded from the database.
     *
     * @returns True if loaded from database, false if created in memory
     */
    public get IsLoaded(): boolean {
        return this._isLoaded;
    }

    /** @deprecated Use {@link IsLoaded}. */
    public get isLoaded(): boolean {
        return this.IsLoaded;
    }

    /**
     * Mark the spec as having changes.
     *
     * Call this method after modifying the spec to indicate that changes need to be saved.
     * The spec is automatically marked dirty when created with the constructor, but if you
     * load a spec and then modify it, you should call this method.
     *
     * @example
     * ```typescript
     * const spec = await AgentSpecSync.LoadFromDatabase('agent-uuid', contextUser);
     * spec.spec.Description = 'New description';
     * spec.markDirty();
     * await spec.SaveToDatabase();
     * ```
     */
    public MarkDirty(): void {
        this._isDirty = true;
    }

    /** @deprecated Use {@link MarkDirty}. */
    public markDirty(): void {
        return this.MarkDirty();
    }

    /**
     * Mark the spec as having been loaded from the database.
     *
     * This is used internally when updating existing child agents to ensure the delete
     * logic runs correctly. When a child agent is updated via saveChildSubAgent(), we
     * create a new AgentSpecSync instance from the spec data (not loaded from DB), but
     * we need to mark it as loaded so orphaned records are properly deleted.
     *
     * @internal
     * @example
     * ```typescript
     * const childSync = new AgentSpecSync(existingChildSpec, contextUser);
     * childSync.markDirty();
     * childSync.markLoaded();  // Ensure delete logic runs for existing agent
     * await childSync.SaveToDatabase();
     * ```
     */
    public MarkLoaded(): void {
        this._isLoaded = true;
    }

    /** @deprecated Use {@link MarkLoaded}. */
    public markLoaded(): void {
        return this.MarkLoaded();
    }

    // ===== DELETE/ORPHAN METHODS =====

    /**
     * Load the current state of all agent-related records from the database.
     *
     * This method efficiently batches all queries using RunViews for optimal performance.
     * It loads all junction records and child agents for the specified agent.
     *
     * @private
     * @param agentId - The agent ID to load database state for
     * @returns Promise resolving to DatabaseState with all current records
     * @throws {Error} If any query fails
     */
    private async loadCurrentDatabaseState(agentId: string): Promise<DatabaseState> {
        if (!isPersistedUUID(agentId)) {
            throw new Error('Agent ID must be a UUID');
        }
        const rv = RunView.FromMetadataProvider(this._provider);

        // Batch load all related records for this agent
        const [actions, prompts, relationships, steps, childAgents] = await rv.RunViews([
            {
                EntityName: 'MJ: AI Agent Actions',
                ExtraFilter: `AgentID='${agentId}'`,
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Prompts',
                ExtraFilter: `AgentID='${agentId}'`,
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Relationships',
                ExtraFilter: `AgentID='${agentId}'`,
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agent Steps',
                ExtraFilter: `AgentID='${agentId}'`,
                BypassCache: true, ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `ParentID='${agentId}'`,
                BypassCache: true, ResultType: 'entity_object'
            }
        ], this._contextUser);

        // Check for errors
        if (!actions.Success || !prompts.Success || !relationships.Success ||
            !steps.Success || !childAgents.Success) {
            const errors = [actions, prompts, relationships, steps, childAgents]
                .filter(r => !r.Success)
                .map(r => r.ErrorMessage)
                .join('; ');
            throw new Error(`Failed to load database state: ${errors}`);
        }

        // Load paths separately after we have steps (to avoid subquery in ExtraFilter)
        let pathsResult;
        const stepRecords = steps.Results || [];
        if (stepRecords.length > 0) {
            const stepIds = stepRecords.map((s: MJAIAgentStepEntity) => `'${s.ID}'`).join(',');
            pathsResult = await rv.RunView<MJAIAgentStepPathEntity>({
                EntityName: 'MJ: AI Agent Step Paths',
                ExtraFilter: `OriginStepID IN (${stepIds})`,
                BypassCache: true, ResultType: 'entity_object'
            }, this._contextUser);

            if (!pathsResult.Success) {
                throw new Error(`Failed to load step paths: ${pathsResult.ErrorMessage}`);
            }
        } else {
            // No steps, so no paths
            pathsResult = { Success: true, Results: [] };
        }

        return {
            actions: actions.Results || [],
            prompts: prompts.Results || [],
            relationships: relationships.Results || [],
            steps: stepRecords,
            paths: pathsResult.Results || [],
            childAgents: childAgents.Results || []
        };
    }

    /**
     * Identify orphaned records by comparing database state to AgentSpec.
     *
     * An "orphan" is a database record that exists but is not represented in the
     * current AgentSpec. These records need to be deleted or orphaned.
     *
     * The diff logic matches by primary key ID:
     * - If a DB record's ID is found in the spec → KEEP (may be updated)
     * - If a DB record's ID is NOT in the spec → ORPHAN/DELETE
     *
     * @private
     * @param dbState - Current database state loaded from loadCurrentDatabaseState
     * @param spec - The new AgentSpec to compare against
     * @returns Orphans object containing all orphaned records
     */
    private identifyOrphans(dbState: DatabaseState, spec: AgentSpec): Orphans {
        return {
            // Orphaned actions: DB actions not in spec.Actions
            actions: dbState.actions.filter(dbAction =>
                !spec.Actions?.some(specAction => UUIDsEqual(specAction.AgentActionID, dbAction.ID))
            ),

            // Orphaned prompt junctions: DB prompts not in spec.Prompts
            prompts: dbState.prompts.filter(dbPrompt =>
                !spec.Prompts?.some(specPrompt => UUIDsEqual(specPrompt.ID, dbPrompt.ID))
            ),

            // Orphaned relationships: DB relationships not in spec.SubAgents (related type)
            relationships: dbState.relationships.filter(dbRel =>
                !spec.SubAgents?.some(specSub =>
                    specSub.Type === 'related' && UUIDsEqual(specSub.AgentRelationshipID, dbRel.ID)
                )
            ),

            // Orphaned steps: DB steps not in spec.Steps
            steps: dbState.steps.filter(dbStep =>
                !spec.Steps?.some(specStep => UUIDsEqual(specStep.ID, dbStep.ID))
            ),

            // Orphaned paths: DB paths not in spec.Paths
            paths: dbState.paths.filter(dbPath =>
                !spec.Paths?.some(specPath => UUIDsEqual(specPath.ID, dbPath.ID))
            ),

            // Orphaned child agents: DB children not in spec.SubAgents (child type)
            childAgents: dbState.childAgents.filter(dbChild =>
                !spec.SubAgents?.some(specSub =>
                    specSub.Type === 'child' && UUIDsEqual(specSub.SubAgent.ID, dbChild.ID)
                )
            )
        };
    }

    /**
     * Delete or orphan all orphaned records in the correct order.
     *
     * This method executes deletions in phases to maintain referential integrity:
     * - Phase 1: Leaf entities (paths, actions) - no other entities reference these
     * - Phase 2: Mid-level entities (steps, prompt junctions, relationships)
     * - Phase 3: Child agents (orphan by setting ParentID = NULL)
     *
     * IMPORTANT: We NEVER delete AIPrompt entities themselves, only AIAgentPrompt junctions.
     * IMPORTANT: We ORPHAN child agents instead of deleting them to avoid foreign key violations from run history.
     *
     * @private
     * @param orphans - The orphaned records identified by identifyOrphans
     * @throws {Error} If any delete operation fails
     */
    private async deleteOrphans(orphans: Orphans, childWriter?: UserInfo): Promise<void> {
        const md = this.providerToUse;

        // Phase 1: Leaf entities (Paths, Actions)
        console.log(`🗑️ Phase 1: Deleting ${orphans.paths.length} paths and ${orphans.actions.length} actions...`);

        for (const path of orphans.paths) {
            console.log(`🗑️ deleteOrphans: Deleting path ${path.ID}...`);
            const entity = await md.GetEntityObject<MJAIAgentStepPathEntity>(
                'MJ: AI Agent Step Paths',
                childWriter ?? this._contextUser
            );
            const loaded = await entity.Load(path.ID);
            if (!loaded) {
                throw new Error(`Failed to load path ${path.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            if (childWriter && !UUIDsEqual(entity.OriginStepID, path.OriginStepID)) throw new Error('Path ownership changed.');
            const deleted = await entity.Delete();
            if (!deleted) {
                throw new Error(`Failed to delete path ${path.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            console.log(`✅ deleteOrphans: Deleted path ${path.ID}`);
            this.trackMutation('MJ: AI Agent Step Paths', 'Delete', path.ID, `Deleted orphaned path`);
        }

        for (const action of orphans.actions) {
            console.log(`🗑️ deleteOrphans: Deleting action junction ${action.ID} (ActionID: ${action.ActionID})...`);
            const entity = await md.GetEntityObject<MJAIAgentActionEntity>(
                'MJ: AI Agent Actions',
                childWriter ?? this._contextUser
            );
            const loaded = await entity.Load(action.ID);
            if (!loaded) {
                throw new Error(`Failed to load action junction ${action.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            if (childWriter && !UUIDsEqual(entity.AgentID, this.Spec.ID)) throw new Error('Workflow child ownership changed.');
            const deleted = await entity.Delete();
            if (!deleted) {
                throw new Error(`Failed to delete action junction ${action.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            console.log(`✅ deleteOrphans: Deleted action junction ${action.ID}`);
            this.trackMutation('MJ: AI Agent Actions', 'Delete', action.ID, `Deleted orphaned action junction`);
        }

        // Phase 2: Mid-level entities (Steps, Prompt Junctions, Relationships)
        console.log(`🗑️ Phase 2: Deleting ${orphans.steps.length} steps, ${orphans.prompts.length} prompt junctions, ${orphans.relationships.length} relationships...`);

        for (const step of orphans.steps) {
            console.log(`🗑️ deleteOrphans: Deleting step ${step.ID} (${step.Name})...`);
            const entity = await md.GetEntityObject<MJAIAgentStepEntity>(
                'MJ: AI Agent Steps',
                childWriter ?? this._contextUser
            );
            const loaded = await entity.Load(step.ID);
            if (!loaded) {
                throw new Error(`Failed to load step ${step.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            if (childWriter && !UUIDsEqual(entity.AgentID, this.Spec.ID)) throw new Error('Workflow child ownership changed.');
            const deleted = await entity.Delete();
            if (!deleted) {
                throw new Error(`Failed to delete step ${step.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            console.log(`✅ deleteOrphans: Deleted step ${step.ID}`);
            this.trackMutation('MJ: AI Agent Steps', 'Delete', step.ID, `Deleted orphaned step`);
        }

        for (const promptJunction of orphans.prompts) {
            console.log(`🗑️ deleteOrphans: Deleting prompt junction ${promptJunction.ID} (PromptID: ${promptJunction.PromptID})...`);
            const entity = await md.GetEntityObject<MJAIAgentPromptEntity>(
                'MJ: AI Agent Prompts',
                this._contextUser
            );
            const loaded = await entity.Load(promptJunction.ID);
            if (!loaded) {
                throw new Error(`Failed to load prompt junction ${promptJunction.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            const deleted = await entity.Delete();
            if (!deleted) {
                throw new Error(`Failed to delete prompt junction ${promptJunction.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            console.log(`✅ deleteOrphans: Deleted prompt junction ${promptJunction.ID}`);
            this.trackMutation('MJ: AI Agent Prompts', 'Delete', promptJunction.ID, `Deleted orphaned prompt junction`);
            // NOTE: We do NOT delete the AIPrompt itself - it's a shared resource
        }

        for (const relationship of orphans.relationships) {
            console.log(`🗑️ deleteOrphans: Deleting relationship ${relationship.ID} (SubAgentID: ${relationship.SubAgentID})...`);
            const entity = await md.GetEntityObject<MJAIAgentRelationshipEntity>(
                'MJ: AI Agent Relationships',
                this._contextUser
            );
            const loaded = await entity.Load(relationship.ID);
            if (!loaded) {
                throw new Error(`Failed to load relationship ${relationship.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            const deleted = await entity.Delete();
            if (!deleted) {
                throw new Error(`Failed to delete relationship ${relationship.ID}: ${entity.LatestResult?.CompleteMessage ?? 'operation failed'}`);
            }
            console.log(`✅ deleteOrphans: Deleted relationship ${relationship.ID}`);
            this.trackMutation('MJ: AI Agent Relationships', 'Delete', relationship.ID, `Deleted orphaned relationship`);
        }

        // Phase 3: Orphan child agents (set ParentID = NULL)
        console.log(`🔗 Phase 3: Orphaning ${orphans.childAgents.length} child agents (set ParentID = NULL)...`);

        for (const childAgent of orphans.childAgents) {
            await this.orphanChildAgent(childAgent.ID);
            this.trackMutation('MJ: AI Agents', 'Update', childAgent.ID, `Orphaned child agent: ${childAgent.Name} (set ParentID = NULL)`);
        }
    }

    /**
     * Orphan a child agent by setting its ParentID to NULL.
     *
     * This removes the child from the parent's hierarchy without deleting it.
     * This approach is used instead of full deletion because:
     * - Child agent may have AIAgentRun records (execution history)
     * - AIAgentRun.AgentID is NOT NULL with NO CASCADE DELETE
     * - Deleting child would cause foreign key violation
     * - Orphaning preserves history and avoids violation
     * - Child becomes a standalone agent
     *
     * @private
     * @param childAgentId - The ID of the child agent to orphan
     * @throws {Error} If orphaning fails
     */
    private async orphanChildAgent(childAgentId: string): Promise<void> {
        console.log(`🔗 orphanChildAgent: Orphaning child agent ${childAgentId}...`);

        const md = this.providerToUse;
        const childAgent = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this._contextUser);

        const loaded = await childAgent.Load(childAgentId);
        if (!loaded) {
            throw new Error(`Failed to load child agent ${childAgentId} for orphaning`);
        }

        childAgent.ParentID = null; // Orphan the child
        const saved = await childAgent.Save();
        if (!saved) {
            throw new Error(`Failed to orphan child agent ${childAgentId}`);
        }

        console.log(`✅ orphanChildAgent: Orphaned child agent ${childAgentId} (ParentID = NULL)`);
    }
}
