/**
 * This interface defines a simple serializable structure that represents the 
 * raw specification of an agent including its actions, sub-agents, etc. It pairs with
 * the AgentSpec class which provides methods to manipulate and synchronize this spec with
 * the underlying agent metadata in the database.
 */
import type {
    MJAIAgentEntity, MJAIAgentActionEntity, MJAIAgentRelationshipEntity, MJAIAgentStepEntity, MJAIPromptEntity,
} from '@memberjunction/core-entities';
import type { SubAgentOutputMapping } from './sub-agent-output-mapping';

export interface AgentSpec {
    /** Serialized type-specific JSON, e.g. IFlowAgentTypeConfiguration for Flow agents. */
    TypeConfiguration?: string | null;

    /**
     * Optional `MJ: AI Agent Categories` ID grounding the agent into a real category.
     */
    CategoryID?: string;

    /** Root or intermediate template from which this personal agent derives. */
    BaseAgentID?: string | null;

    /**
     * Agent-type prompt parameter overrides (e.g. `{ enableBindingRequests: true }` for Loop
     * agents that surface `#8305` Universal Binding Request Cards inline in chat). Accepts
     * either an object or its serialized JSON string; persisted as JSON text.
     */
    AgentTypePromptParams?: string | Record<string, unknown> | null;
    /**
     * Detailed markdown formatted requirements that explain the business goals of the agent without
     * specific technical implementation details.
     */
    FunctionalRequirements?: string;

    /**
     * Detailed markdown that explains the structure of the agent including agent architecture,
     * actions, sub-agents, prompts, and payload structure. Information will include:
     * - Agent architecture overview - basic top level info like name, description, agent type
     * - Actions included in the agent
     * - Sub-agents included in the agent
     * - Prompt(s) for the agent
     * - Payload structure including input and output JSON example
     */
    TechnicalDesign?: string;

    // Stuff below here is metadata that goes directly into the AI Agents entity
    ID: string;
    Name: string;
    Description?: string;

    /**
     * Agent type ID - references MJ: AI Agent Types entity. Common values:
     * - Loop: for iterative, LLM-driven agents
     * - Flow: for deterministic, graph-based workflows
     */
    TypeID?: string;

    /**
     * Agent status.
     *
     * Derived from the entity rather than restated, because a hand-copied union silently drifts from
     * the CHECK constraint that actually decides what saves. This one had drifted: it read
     * `'Inactive'`, which is not a value `AIAgent.Status` accepts, so every caller that set it —
     * the Architect's validator, `WorkflowAgentWriter`'s Draft/Paused mapping — was writing a value
     * the database rejects.
     */
    Status?: MJAIAgentEntity['Status'];

    /**
    * Font Awesome icon class (e.g., fa-robot, fa-brain) for the agent. Used as fallback when LogoURL is not set or fails to load.
    */
    IconClass?: string;

    /**
     * URL to an image file or base64 data URI (e.g., data:image/png;base64,...) for the agent logo. Takes precedence over IconClass in UI display.
     */
    LogoURL?: string;

    /**
     * Used only when this agent is a child sub-agent of another agent. Specifies the parent agent's ID.
     */
    ParentID?: string;

    /**
    * Optional override for the class name used by the MemberJunction class factory to instantiate this specific agent. If specified, this overrides the agent type's DriverClass. Useful for specialized agent implementations.
    */
    DriverClass?: string; 

    /**
    * Controls whether model selection is driven by the Agent Type's system prompt or the Agent's specific prompt. Default is Agent Type for backward compatibility.
    */
    ModelSelectionMode?: MJAIAgentEntity['ModelSelectionMode'];
    
    /**
    * Array of paths that define which parts of the payload should be sent downstream to sub-agents. Use ["*"] to send entire payload, or specify paths like ["customer.id", "campaign.*", "analysis.sentiment"]
    */
    PayloadDownstreamPaths?: string[]; 

    /**
    * Array of paths that define which parts of the payload sub-agents are allowed to write back upstream. Use ["*"] to allow all writes, or specify paths like ["analysis.results", "recommendations.*"]
    */
    PayloadUpstreamPaths?: string[];

    /**
    * Array of paths that specify what parts of the payload the agent's own prompt can read. Controls downstream data flow when the agent executes its own prompt step.
    */
    PayloadSelfReadPaths?: string[]; 

    /**
    * Array of paths that specify what parts of the payload the agent's own prompt can write back. Controls upstream data flow when the agent executes its own prompt step.
    */
    PayloadSelfWritePaths?: string[];

    /**
    * Defines the scope/path within the parent payload that this sub-agent operates on. When set, the sub-agent receives only this portion of the payload and all change requests are relative to this scope. Format: /path/to/scope (e.g. /PropA/SubProp1)
    */
    PayloadScope?: string;

    /**
    * Optional JSON schema or requirements that define the expected structure and content of the agent's final payload. Used to validate the output when the agent declares success. Similar to OutputExample in AI Prompts.
    */
    FinalPayloadValidation?: string | null; 

    /**
    * Determines how to handle validation failures when FinalPayloadValidation is specified. Options: Retry (default) - retry the agent with validation feedback, Fail - fail the agent run immediately, Warn - log a warning but allow success.
    */
    FinalPayloadValidationMode?: MJAIAgentEntity['FinalPayloadValidationMode'];

    /** 
    * Maximum number of retry attempts allowed when FinalPayloadValidation fails with Retry mode. After reaching this limit, the validation will fail permanently.
    */
    FinalPayloadValidationMaxRetries?: number;

    /**
    * Maximum cost in dollars allowed for a single agent run. Run will be terminated if this limit is exceeded.
    */
    MaxCostPerRun?: number | null;

    /**
    * Maximum total tokens (input + output) allowed for a single agent run. Run will be terminated if this limit is exceeded.
    */
    MaxTokensPerRun?: number | null; 

    /**
    * Maximum number of prompt iterations allowed for a single agent run. Run will be terminated if this limit is exceeded.
    */
    MaxIterationsPerRun?: number | null;

    /**
    * Maximum time in seconds allowed for a single agent run. Run will be terminated if this limit is exceeded.
    */
    MaxTimePerRun?: number;

    /**
    * When acting as a sub-agent, minimum number of times this agent must be executed per parent agent run
    */
    MinExecutionsPerRun?: number;

    /**
    * When acting as a sub-agent, maximum number of times this agent can be executed per parent agent run
    */
    MaxExecutionsPerRun?: number;

    /**
    * Optional JSON schema validation to apply to the input payload before agent execution begins. Uses the same JSONValidator format as FinalPayloadValidation.
    */
    StartingPayloadValidation?: string | null;
 
    /**
    * Determines how to handle StartingPayloadValidation failures. Fail = reject invalid input, Warn = log warning but proceed.
    */
    StartingPayloadValidationMode: MJAIAgentEntity['StartingPayloadValidationMode'];

    /**
    * Default effort level for all prompts executed by this agent (1-100, where 1=minimal effort, 100=maximum effort). Takes precedence over individual prompt EffortLevel settings but can be overridden by runtime parameters. Inherited by sub-agents unless explicitly overridden.
    */
    DefaultPromptEffortLevel?: number;

    /**
    * Controls how Chat next steps are handled. NULL (default): Chat propagates to the caller. Success, Failed or Retry: the Chat is remapped to that step. Consult: when a sub-agent of this agent returns Chat, this agent answers it itself (or asks its own caller) instead of ending its run; this agent's own Chat still goes to its caller. AIAgentRelationship.ChatHandlingOption overrides this per sub-agent.
    */
    ChatHandlingOption?: NonNullable<MJAIAgentEntity['ChatHandlingOption']>;

    /**
    * Maximum number of times a single sub-agent may return a Chat step and be answered by this agent (when ChatHandlingOption resolves to Consult) within one run of this agent (> 0; absent uses the framework default (3)). After this many consult rounds for that sub-agent, the next Chat from it escalates to this agent's caller.
    */
    MaxSubAgentConsultRounds?: number;

    /**
     * Execution isolation level for workflows and graphs backed by this agent. Derived from `MJAIAgentEntity['Isolation']` (`'Container' | 'InProcess' | 'Process' | 'Worker'`).
     */
    Isolation?: MJAIAgentEntity['Isolation'];

    /**
    * Default artifact type produced by this agent. This is the primary artifact type; additional artifact types can be linked via AIAgentArtifactType junction table. Can be NULL if agent does not produce artifacts by default.
    */
    DefaultArtifactTypeID?: string;
    
    /**
    * The user who owns and created this AI agent. Automatically set to the current user if not specified. Owner has full permissions (view, run, edit, delete) regardless of ACL entries.
    */
    OwnerUserID?: string;

    /**
     * Controls how the agent can be invoked. Derived from `MJAIAgentEntity['InvocationMode']`
     * so valid values stay in lockstep with the database CHECK constraint.
     */
    InvocationMode?: MJAIAgentEntity['InvocationMode'];

    /**
     * Array of actions that are included within this agent
     */
    Actions?: Array<AgentActionSpec>;
    /**
     * Array of sub-agents that are included within this agent
     */
    SubAgents?: Array<SubAgentSpec>;

    /**
     * At least one prompt is mandatory for Loop agents, and prompts are optional for flow
     * agents
     */
    Prompts?: Array<AgentPromptSpec>;

    /**
     * For flow agents only, this defines the steps that make up the flow
     */
    Steps?: Array<AgentStep>;

    /**
     * For flow agents only, this defines the paths between steps
     */
    Paths?: Array<AgentStepPath>;
}

/**
 * Details of an action within an agent
 */
export interface AgentActionSpec {
    /**
     * The unique ID of the AIAgentAction record in the database
     */
    AgentActionID: string;
    /**
     * The unique ID of the Action that this agent action maps to
     */
    ActionID: string;

    /**
     * Status of Active means 
     */
    Status: MJAIAgentActionEntity['Status'];

    /**
    * Maximum number of times this action can be executed per agent run
    */
    MaxExecutionsPerRun?: number; 

    /**
    * Description: Number of conversation turns before action results expire from conversation context. NULL = never expire (default). 0 = expire immediately after next turn.
    */
    ResultExpirationTurns?: number; 

    /**
    * How to handle expired action results: None (no expiration, default), Remove (delete message entirely), Compact (reduce size via CompactMode while preserving key information).
    */
    ResultExpirationMode?: MJAIAgentActionEntity['ResultExpirationMode'];

    /**
    * How to compact results when ResultExpirationMode=Compact: FirstNChars (truncate to CompactLength characters, fast and free), AISummary (use LLM to intelligently summarize with CompactPromptID or Action.DefaultCompactPromptID).
    */
    CompactMode?: NonNullable<MJAIAgentActionEntity['CompactMode']>;

    /**
    * Number of characters to keep when CompactMode=FirstNChars. Required when CompactMode is FirstNChars, ignored otherwise.
    */
    CompactLength?: number;

    /**
    * Optional override for AI summarization prompt when CompactMode=AISummary. Lookup hierarchy: this field -> Action.DefaultCompactPromptID -> system default. Allows agent-specific summarization focus (e.g., technical vs. marketing perspective).
    */
    CompactPromptID?: string | null; 
}

/**
 * Details of a sub-agent that is included within a parent agent. Sub-agents can either be 'child' agents
 * which have a direct parent-child relationship via ParentID, or 'related' agents which are linked via
 * the AIAgentRelationship table.
 */
export interface SubAgentSpec {
    /**
     * When Type == 'child' this means that the sub-agent has a ParentID set to the parent's ID, in comparison when Type=='related'
     * there is no ParentID relationship and instead the relationship is done via the AIAgentRelationship table where the AgentID and SubAgentID are
     * specified. Child sub-agents use the same paylaod structure as the parent and use PayloadDownstreamPaths and 
     * PayloadUpstreamPaths to define how data flows between the parent and child. Related agents do not have this relationship and instead
     * use SubAgentInputMapping, SubAgentOutputMapping and SubAgentContextPaths for mapping data from the parent agent
     * payload to the sub-agent for execution and back. 
     */
    Type: 'child' | 'related';

    SubAgent: AgentSpec;

    /**
     * Only used when type=='related'. This is the ID of the AIAgentRelationship that links the parent and sub-agent.
     */
    AgentRelationshipID?: string;
    /**
     * Used when type =='related', this defines how data from the parent agent's payload is mapped to the sub-agent's payload
     */
    SubAgentInputMapping?: Record<string, string>;
    /**
     * Used when type =='related', this defines how data from the sub-agent's payload is mapped back to the parent agent's payload.
     * Each value is a parent path, or `{ "to": "<path>", "merge": "replace" }` to overwrite instead of merging.
     */
    SubAgentOutputMapping?: SubAgentOutputMapping;
    /**
     * Used when type =='related', this defines data that does **not** go to the sub-agents payload but **instead** goes into a user message
     * that is shared with the sub-agent to add to its context during execution. If a sub-agent needs more info but it is semi-structured or just
     * doesn't fit the sub-agent's payload structure, this is where that info can go.
     */
    SubAgentContextPaths?: Record<string, string>;
    /**
     * Only used when Type === 'related'. Optional per-relationship override for how Chat next steps from this sub-agent
     * are handled by the parent. When absent, inherits `AIAgent.ChatHandlingOption` from the parent agent.
     */
    ChatHandlingOption?: NonNullable<MJAIAgentRelationshipEntity['ChatHandlingOption']>;
    /**
     * Only used when Type === 'related'. Optional ID of an `MJ: AI Agent Configurations` preset on the sub-agent
     * to use by default when the parent invokes this sub-agent without an explicit `presetName`.
     */
    ConfigurationPresetID?: string;
}

/**
 * Details of a prompt within an agent
 */
export interface AgentPromptSpec {
    ID: string;
    PromptID: string;
    PromptName: string;
    PromptDescription: string;

    /**
     * Text that will end up going into the Prompt.TemplateText property
     */
    PromptText: string;

    /**
     * 
     */
    PromptTypeID: string;
    PromptRole?: MJAIPromptEntity['PromptRole'];
    PromptPosition?: MJAIPromptEntity['PromptPosition'];

    /**
     * Optional configuration ID that specifies 
     * which AI configuration to use when executing 
     * this prompt.
     */
    ConfigurationID?: string;
}

/**
 * For flow agents, this defines a single step
 */
export interface AgentStep {
    ID: string;
    Name: string;
    Description?: string;
    /**
     * Derived from the entity rather than restated. The hand-copied union here read
     * `'Prompt' | 'Action' | 'Sub-Agent'` and had already drifted: `AIAgentStep.StepType` also accepts
     * `ForEach` and `While`, so anything authoring an agent through this spec — the Agent Manager
     * above all — could not express a loop at all, even though the runner has executed them for
     * releases. Deriving the type is what makes the next value CodeGen adds flow through for free.
     */
    StepType: MJAIAgentStepEntity['StepType'];
    StepTypeID?: MJAIAgentStepEntity['StepTypeID'];
    Status?: MJAIAgentStepEntity['Status'];
    /**
     * If this is the first step of the flow agent or not
     */
    StartingStep: boolean;

    ActionID?: string;
    SubAgentID?: string;
    PromptID?: string;
    /** Inline instructions backed by this step's own prompt. Shared references use PromptID instead. */
    OwnedPromptID?: string;
    PromptText?: string;
    PromptName?: string;
    PromptDescription?: string;

    /**
     * Maps a step's inputs and outputs, as JSON text **or** as the object it parses to.
     *
     * Both shapes, because both are already in use and pretending otherwise made the type a lie:
     * `AgentSpecSync` parses these into objects when reading a step back out and stringifies them
     * when writing, the Architect's validator explicitly accepts either, and the prompt documents
     * them as `string | object`. Declaring only `string` meant the one honest place — the read
     * path — had to be typed `any` to compile.
     */
    ActionOutputMapping?: string | Record<string, unknown>;
    ActionInputMapping?: string | Record<string, unknown>;

    /**
     * What runs on each pass of a `ForEach` or `While` step.
     *
     * A loop step is a *wrapper*: `LoopBodyType` says which of `ActionID` / `PromptID` / `SubAgentID`
     * is the body, and the loop's own bounds live in {@link AgentStep.Configuration}. Ignored for the
     * non-loop step types.
     */
    LoopBodyType?: MJAIAgentStepEntity['LoopBodyType'];

    /**
     * Step-specific settings, as JSON text **or** as the object it parses to.
     *
     * For a loop step: `{ type, collectionPath?, itemVariable?, indexVariable?, maxIterations?,
     * continueOnError?, condition? }`. For a Decision step: `{ key, state?, questions }`.
     *
     * Both shapes for the same reason as the mappings: the Architect's prompt documents this field
     * as `string | object`, so a model sends either, and the Architect's validator accepts either.
     * The column stores JSON text, and that is what the runner parses, so `AgentSpecSync` writes an
     * object as text. A spec read back from the database always carries text.
     */
    Configuration?: string | Record<string, unknown>;

    /**
     * Per-step execution policy, mirroring the entity's `TimeoutSeconds` / `RetryCount` /
     * `OnErrorBehavior` columns.
     *
     * Optional and additive: added so a compiled workflow can round-trip back to a flow without
     * silently losing these settings. Behaviour for a compiled flow comes from the graph's
     * `failureSemantics`, not from `OnErrorBehavior` — a flow's real error handling is its recovery
     * paths — but the values still have to survive the trip.
     */
    TimeoutSeconds?: number;
    RetryCount?: number;
    OnErrorBehavior?: MJAIAgentStepEntity['OnErrorBehavior'];

    /**
     * Canvas geometry. Presentation only — nothing about execution reads it.
     *
     * Carried so reopening a saved workflow puts the boxes back where its author left them instead
     * of re-running auto-layout, which discards the arrangement they made.
     */
    PositionX?: number;
    PositionY?: number;
    Width?: number;
    Height?: number;

    Paths?: Array<AgentStepPath>
}

export interface AgentStepPath {
    ID: string;
    OriginStepID: string;
    DestinationStepID: string;
    /**
     * Boolean expression to evaluate. If null, path is always taken. Evaluated against payload and step results.
     */
    Condition?: string;
    Description?: string;
    /**
     * Path evaluation priority. Higher values are evaluated first. Use 0 or negative values for default/fallback paths that execute when no other conditions match.
     */
    Priority: number;

    /** Edge routing for a canvas. Presentation only, same rules as the step's geometry. */
    PathPoints?: string;
}