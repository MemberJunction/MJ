import { PermissionConstrainedError } from '@memberjunction/core';
import { BaseEngine, BaseEnginePropertyConfig, BaseEntity, BaseEntityEvent, CompositeFilterDescriptor, IMetadataProvider, LogError, LogStatus, Metadata, RunView, UserInfo } from "@memberjunction/core";
import { IsBrowser, UUIDsEqual, NormalizeUUID, MJGlobal, IndexByUUID, UUIDSet } from "@memberjunction/global";
import { AIModelConfiguration, ApplyPlattCalibration, BaseDecision, BaseReranker, DecisionCalibrationEntry, ModelUsage, PlattCalibration, ModelUsageUnitKind, ParseModelConfiguration, ParseVendorConfiguration, RegisterAIPrivacyDefaultRequirementsProvider, RegisterAIPrivacyViolationFactory, ResolveEffectiveModelConfiguration } from "@memberjunction/ai";
import { MJAIActionEntity, MJAIAgentActionEntity, MJAIAgentNoteEntity, MJAIAgentNoteTypeEntity, MJScopedPromptPartEntity, MJScopedPromptConfigEntity,
         MJAIModelActionEntity,
         MJAIPromptModelEntity, MJAIPromptTypeEntity, MJAIResultCacheEntity, MJAIVendorTypeDefinitionEntity,
         MJArtifactTypeEntity, MJEntityAIActionEntity, MJVectorDatabaseEntity, MJVectorIndexEntity,
         MJAIAgentPromptEntity,
         MJAIAgentTypeEntity,
         MJAIAgentRequestTypeEntity,
         MJAIVendorEntity,
         MJAIModelVendorEntity,
         MJAIModelTypeEntity,
         MJAIModelCostEntity,
         MJAIModelPriceTypeEntity,
         MJAIModelPriceUnitTypeEntity,
         MJAIUsageTypeEntity,
         MJAIConfigurationEntity,
         MJAIConfigurationParamEntity,
         MJAIAgentStepEntity,
         MJAIAgentStepPathEntity,
         MJAIAgentStepTypeEntity,
         MJAIAgentRelationshipEntity,
         MJAIAgentPermissionEntity,
         MJAIAgentDataSourceEntity,
         MJAIAgentConfigurationEntity,
         MJAIAgentExampleEntity,
         MJAICredentialBindingEntity,
         MJAIModalityEntity,
         MJAIAgentModalityEntity,
         MJAIModelModalityEntity,
         MJAIClientToolDefinitionEntity,
         MJAIAgentClientToolEntity,
         MJAIAgentCategoryEntity,
         MJAIAgentCoAgentEntity,
         MJAIAgentChannelEntity,
         MJAISkillEntity,
         MJAISkillActionEntity,
         MJAISkillSubAgentEntity,
         MJAIAgentSkillEntity,
         MJAISkillPermissionEntity,
         MJAIPersonaEntity,
         MJAIPersonaVendorEntity,
         MJAIModelPersonaEntity,
         MJAIAgentPersonaEntity,
         MJAIVendorAgreementEntity,
         MJAIVendorAgreementTermEntity,
         MJAIVendorAgreementCredentialEntity,
         MJAIPrivacyRequirementEntity,
         MJApplicationSettingEntity,
         ArtifactMetadataEngine, FileStorageEngineBase, type MJAIAgentEntity} from "@memberjunction/core-entities";
import { AIPrivacyPolicyEvaluator, AIPrivacyViolationError, ReadPrivacyRequirementID } from "./AIPrivacyPolicyEvaluator";
import { BasePriceUnitType, NormalizedUsage } from "./PriceUnitTypes";
import { AIAgentPermissionHelper, EffectiveAgentPermissions } from "./AIAgentPermissionHelper";
import { AISkillPermissionHelper, EffectiveSkillPermissions } from "./AISkillPermissionHelper";
import { ResolveVendorPreferenceFromChain, type ResolvedVendorPreferenceConfig } from "./VendorPreferenceResolver";
import { TemplateEngineBase } from "@memberjunction/templates-base-types";
import {
    MJAIPromptEntityExtended,
    MJAIPromptCategoryEntityExtended,
    MJAIModelEntityExtended,
    MJAIAgentEntityExtended,
    MAX_AGENT_INHERITANCE_DEPTH,
    AGENT_ACCEPTS_SKILLS_RANK,
    AGENT_ARTIFACT_CREATION_MODE_RANK,
    AGENT_FINAL_VALIDATION_MODE_RANK,
    AGENT_ISOLATION_RANK,
    AGENT_MESSAGE_MODE_RANK,
    AGENT_SEARCH_SCOPE_ACCESS_RANK,
    AGENT_SKILL_ACTIVATION_RANK,
    AGENT_STARTING_VALIDATION_MODE_RANK,
    BuildAgentTypeConfigurationFromLegacyFields,
    DeepMergeAgentConfigObjects,
    DeepMergeAgentConfigurations,
    DoesAgentAllowWidenFromBase,
    FoldRebaseAwareChain,
    HasPathTraversalSegment,
    IntersectPayloadPathSets,
    NARROW_ONLY_PROMPT_PARAM_GATES,
    NarrowAttachmentRootPath,
    NarrowPayloadScope,
    NarrowScopeConfigObjects,
    ParseAgentConfigJsonObject,
    ParseAgentConfiguration,
    ParseAgentHelperPlugins,
    ParseAgentInstantiationConfig,
    ResolveAgentUserPolicySettingsSchemaFromChain,
    type AgentConfigJsonObject,
    type AgentHelperPluginEntry,
    type AgentUserPolicySettingsSchema,
    type IAgentConfiguration,
    type DecisionAnsweringModel,
    type DecisionCalibrationKey
} from "@memberjunction/ai-core-plus";
import { IStartupSink, RegisterForStartup } from "@memberjunction/core";

/**
 * One layer of standing instructions accumulated down an agent's `BaseAgentID` prototype chain
 * (ordered `[rootAgent, ..., leafAgent]`).
 */
export interface StackedAdditionalInstruction {
    AgentID: string;
    AgentName: string;
    IsRootOrTemplate: boolean;
    Instructions: string;
}

/**
 * Effective scalar and merged JSON properties for an agent after walking its `BaseAgentID`
 * prototype inheritance chain (`[rootAgent, ..., leafAgent]`).
 */
export interface EffectiveAgentProperties {
    TypeID: string | null;
    DriverClass: string | null;
    ModelSelectionMode: MJAIAgentEntity['ModelSelectionMode'];
    Isolation: MJAIAgentEntity['Isolation'];
    ContextWindowMaxTokens: number | null;
    CompactionTriggerPercent: number | null;
    CompactionTargetPercent: number | null;
    ConversationSummaryPromptID: string | null;
    EnableContextCompression: boolean;
    ContextCompressionMessageThreshold: number | null;
    ContextCompressionPromptID: string | null;
    ContextCompressionMessageRetentionCount: number | null;
    RerankerConfiguration: string | null;
    ScopeConfig: string | null;
    DefaultPromptEffortLevel: number | null;
    ChatHandlingOption: MJAIAgentEntity['ChatHandlingOption'];
    DefaultArtifactTypeID: string | null;
    ArtifactCreationMode: MJAIAgentEntity['ArtifactCreationMode'];
    DeclareActionsAsNativeTools: boolean;
    SupportsPlanMode: boolean;
    RequirePlanMode: boolean;
    AcceptsSkills: MJAIAgentEntity['AcceptsSkills'];
    SkillActivationMode: MJAIAgentEntity['SkillActivationMode'];
    SearchScopeAccess: MJAIAgentEntity['SearchScopeAccess'];
    AllowMemoryWrite: boolean;
    InjectNotes: boolean;
    MaxNotesToInject: number | null;
    NoteInjectionStrategy: MJAIAgentEntity['NoteInjectionStrategy'];
    InjectExamples: boolean;
    MaxExamplesToInject: number | null;
    ExampleInjectionStrategy: MJAIAgentEntity['ExampleInjectionStrategy'];
    NoteRetentionDays: number | null;
    ExampleRetentionDays: number | null;
    AutoArchiveEnabled: boolean;
    PayloadDownstreamPaths: string[];
    PayloadUpstreamPaths: string[];
    PayloadSelfReadPaths: string[] | null;
    PayloadSelfWritePaths: string[] | null;
    PayloadScope: string | null;
    StartingPayloadValidation: string | null;
    StartingPayloadValidationSchemas: string[];
    StartingPayloadValidationMode: MJAIAgentEntity['StartingPayloadValidationMode'];
    FinalPayloadValidation: string | null;
    FinalPayloadValidationSchemas: string[];
    FinalPayloadValidationMode: MJAIAgentEntity['FinalPayloadValidationMode'];
    FinalPayloadValidationMaxRetries: number;
    ExecutionMode: MJAIAgentEntity['ExecutionMode'];
    MinExecutionsPerRun: number | null;
    MaxExecutionsPerRun: number | null;
    MaxSubAgentConsultRounds: number | null;
    MessageMode: MJAIAgentEntity['MessageMode'];
    MaxMessages: number | null;
    AttachmentRootPath: string | null;
    InlineStorageThresholdBytes: number | null;
    AcceptUnregisteredFiles: boolean;
    AllowEphemeralClientTools: boolean;
    RecordingDefault: MJAIAgentEntity['RecordingDefault'];
    LogoURL: string | null;
    IconClass: string | null;
    TypeConfiguration: string | null;
    AgentTypePromptParams: string | null;
    /**
     * Raw merged 3-table cascade JSON snapshot (`Instance -> BaseAgent Chain -> Categories -> AgentType`).
     * Note: this field preserves raw last-writer-wins merged JSON; always read the narrowed scalar
     * properties on `EffectiveAgentProperties` (e.g. `RequirePlanMode`, `AllowMemoryWrite`,
     * `SearchScopeAccess`, `MaxSubAgentConsultRounds`) for security and narrow-only decisions.
     */
    Configuration: IAgentConfiguration;
    /** Merged admin-configured `helperPlugins` across AgentType -> Category -> BaseAgent chain -> Agent. */
    HelperPlugins: AgentHelperPluginEntry[];
    /** Monotonic list of `AIPrivacyRequirement.ID` values accumulated down the `BaseAgentID` inheritance chain (root -> leaf). */
    PrivacyRequirementIDs: ReadonlyArray<string>;
}

/**
 * Represents the effective limits for a specific modality (e.g., Image, Audio).
 * These limits are resolved using the precedence chain: Agent → Model → System → Defaults.
 */
export interface ModalityLimits {
    /** Maximum size in bytes for this modality. Null means no limit. */
    maxSizeBytes: number | null;
    /** Maximum count of items per message for this modality. Null means no limit. */
    maxCountPerMessage: number | null;
    /** Maximum dimension (width/height for images). Only applicable for image modality. Null means no limit. */
    maxDimension: number | null;
    /** Supported formats as a comma-delimited string (e.g., "image/png, image/jpeg"). Null means all formats. */
    supportedFormats: string | null;
    /** Indicates whether this modality is allowed/supported. */
    isAllowed: boolean;
    /** The source of the limits ('Agent', 'Model', 'System', or 'Default') */
    source: 'Agent' | 'Model' | 'System' | 'Default';
}

/**
 * Aggregated attachment limits for an agent, combining all relevant input modalities.
 */
export interface AgentAttachmentLimits {
    /** Whether attachments are enabled for this agent */
    enabled: boolean;
    /** Maximum total attachments per message across all modalities */
    maxAttachments: number;
    /** Maximum size in bytes for any single attachment */
    maxAttachmentSizeBytes: number;
    /** Accepted file types as a pattern (e.g., "image/*" or "image/*,audio/*") */
    acceptedFileTypes: string;
    /** Individual modality limits */
    modalities: Map<string, ModalityLimits>;
}

/**
 * A resolved model persona: the abstract persona entity paired with its concrete vendor binding
 * and optional model-level override.
 */
export interface ResolvedModelPersona {
    /** The resolved persona entity */
    Persona: MJAIPersonaEntity;
    /** The active vendor binding for this persona */
    PersonaVendor: MJAIPersonaVendorEntity;
    /** The model persona override record, if explicitly configured */
    ModelPersona?: MJAIModelPersonaEntity;
}

/**
 * An agent persona junction mapping: the agent-persona record paired with its resolved persona.
 */
export interface ResolvedAgentPersona {
    /** The agent persona junction record */
    AgentPersona: MJAIAgentPersonaEntity;
    /** The resolved persona entity */
    Persona: MJAIPersonaEntity;
}

/**
 * The effective persona configuration for an agent after resolving precedence and style overrides.
 */
export interface EffectiveAgentPersona {
    /** The resolved persona entity */
    Persona: MJAIPersonaEntity;
    /** The active vendor binding for the agent's resolved model/vendor */
    PersonaVendor?: MJAIPersonaVendorEntity;
    /** The agent persona junction record, if present */
    AgentPersona?: MJAIAgentPersonaEntity;
    /** Effective tone, incorporating any agent-level style override */
    Tone: string | null;
    /** Effective speaking style, incorporating any agent-level style override */
    SpeakingStyle: string | null;
}

/**
 * The tier that supplied an agent's resolved file storage account.
 */
export type AgentStorageAccountSource = 'Override' | 'Agent' | 'Category' | 'AgentType' | 'Fallback' | 'None';

/**
 * Result of resolving the file storage account for an agent via {@link AIEngineBase.ResolveAgentStorageAccount}.
 */
export interface AgentStorageAccountResolution {
    /** Resolved storage account ID, or `null` when no account is configured or active */
    AccountID: string | null;
    /** Tier in the resolution chain that supplied the account */
    Source: AgentStorageAccountSource;
    /** True when `Source === 'Fallback'` and multiple active accounts existed */
    Ambiguous: boolean;
}

/**
 * Compact summary entry for a directly discoverable, user-runnable AI agent.
 * Cached per user on AIEngineBase so orchestrator prompts and task-graph validators
 * can access a user's permitted agent directory in O(1) without recomputing permissions.
 */
export interface UserRunnableAgentSummary {
    ID: string;
    Name: string;
    Description: string;
}

// Default fallback values when no metadata is configured
const DEFAULT_MAX_SIZE_BYTES = 20 * 1024 * 1024; // 20MB
const DEFAULT_MAX_COUNT_PER_MESSAGE = 10;
const DEFAULT_MAX_DIMENSION = 4096;

/**
 * The client+server AI metadata engine — the base of the AI catalog surface (models, model types,
 * vendors, prompts, agents, modalities) and the home of every metadata-only helper.
 *
 * 🚨 **ADDING A PUBLIC MEMBER HERE IS ONLY HALF THE JOB — PROXY IT IN `AIEngine`.**
 *
 * `AIEngine` (`@memberjunction/aiengine`, `packages/AI/Engine/src/AIEngine.ts`) is the SERVER-SIDE
 * engine, and it deliberately **does NOT extend this class**. It is a `BaseSingleton` facade that
 * holds `AIEngineBase.Instance` as {@link AIEngine.Base} and re-exposes the base surface member by
 * member. That is intentional: the two engines have different load profiles and dependency graphs
 * (the server engine pulls in actions/sub-agent domain objects this class must not depend on, so it
 * stays usable in the browser), and composition keeps the server-only concerns from leaking down.
 *
 * The cost of that design is that inheritance does **not** carry new members across. A getter or
 * method added here is invisible to every caller that reaches the engine as `AIEngine.Instance` —
 * and most server-side callers do. It fails at COMPILE time, not at runtime
 * (`Property 'X' does not exist on type 'AIEngine'`), so it is cheap to catch but easy to be
 * surprised by if you assumed a subclass relationship.
 *
 * So when you add a public member to this class, add the one-line delegate alongside the others in
 * `AIEngine`:
 *
 * ```typescript
 * // in packages/AI/Engine/src/AIEngine.ts
 * public get MyNewThing(): MyType[] { return this.Base.MyNewThing; }
 * public MyNewHelper(id: string): MyResult | null { return this.Base.MyNewHelper(id); }
 * ```
 *
 * (Members intended to be reached ONLY through `AIEngineBase.Instance` — e.g. internals another
 * base-layer package consumes — need no delegate; the rule is about the server-side call path.)
 */
@RegisterForStartup({ deferred: IsBrowser() })
export class AIEngineBase extends BaseEngine<AIEngineBase> {
    private _models: MJAIModelEntityExtended[] = [];
    private _modelTypes: MJAIModelTypeEntity[] = [];
    private _vectorDatabases: MJVectorDatabaseEntity[] = [];
    private _vectorIndexes: MJVectorIndexEntity[] = [];
    private _prompts: MJAIPromptEntityExtended[] = [];
    private _promptModels: MJAIPromptModelEntity[] = [];
    private _promptTypes: MJAIPromptTypeEntity[] = [];
    private _promptCategories: MJAIPromptCategoryEntityExtended[] = [];
    private _agentActions: MJAIAgentActionEntity[] = [];
    private _agentPrompts: MJAIAgentPromptEntity[] = [];
    private _agentNoteTypes: MJAIAgentNoteTypeEntity[] = [];
    protected _agentNotes: MJAIAgentNoteEntity[] = [];
    private _scopedPromptParts: MJScopedPromptPartEntity[] = [];
    private _scopedPromptConfigs: MJScopedPromptConfigEntity[] = [];
    private _agentExamples: MJAIAgentExampleEntity[] = [];
    private _agentDataSources: MJAIAgentDataSourceEntity[] = [];
    protected _agents: MJAIAgentEntityExtended[] = [];
    private _agentRelationships: MJAIAgentRelationshipEntity[] = [];
    private _agentTypes: MJAIAgentTypeEntity[] = [];
    private _agentStepTypes: MJAIAgentStepTypeEntity[] = [];
    private _agentRequestTypes: MJAIAgentRequestTypeEntity[] = [];
    private _vendorTypeDefinitions: MJAIVendorTypeDefinitionEntity[] = [];
    private _vendors: MJAIVendorEntity[] = [];
    private _modelVendors: MJAIModelVendorEntity[] = [];
    private _modelCosts: MJAIModelCostEntity[] = [];
    private _modelPriceTypes: MJAIModelPriceTypeEntity[] = [];
    private _modelPriceUnitTypes: MJAIModelPriceUnitTypeEntity[] = [];
    private _usageTypes: MJAIUsageTypeEntity[] = [];
    private _configurations: MJAIConfigurationEntity[] = [];
    private _configurationParams: MJAIConfigurationParamEntity[] = [];
    private _agentSteps: MJAIAgentStepEntity[] = [];
    private _agentStepPaths: MJAIAgentStepPathEntity[] = [];
    private _agentPermissions: MJAIAgentPermissionEntity[] = [];
    private _agentConfigurations: MJAIAgentConfigurationEntity[] = [];
    private _credentialBindings: MJAICredentialBindingEntity[] = [];
    private _vendorAgreements: MJAIVendorAgreementEntity[] = [];
    private _vendorAgreementTerms: MJAIVendorAgreementTermEntity[] = [];
    private _vendorAgreementCredentials: MJAIVendorAgreementCredentialEntity[] = [];
    private _privacyRequirements: MJAIPrivacyRequirementEntity[] = [];
    private _privacyApplicationSettings: MJApplicationSettingEntity[] = [];
    private _modalities: MJAIModalityEntity[] = [];
    private _agentModalities: MJAIAgentModalityEntity[] = [];
    private _modelModalities: MJAIModelModalityEntity[] = [];
    private _clientToolDefinitions: MJAIClientToolDefinitionEntity[] = [];
    private _agentClientTools: MJAIAgentClientToolEntity[] = [];
    private _agentCategories: MJAIAgentCategoryEntity[] = [];
    private _agentCoAgents: MJAIAgentCoAgentEntity[] = [];
    private _agentChannels: MJAIAgentChannelEntity[] = [];
    private _skills: MJAISkillEntity[] = [];
    private _skillActions: MJAISkillActionEntity[] = [];
    private _skillSubAgents: MJAISkillSubAgentEntity[] = [];
    private _agentSkills: MJAIAgentSkillEntity[] = [];
    private _skillPermissions: MJAISkillPermissionEntity[] = [];
    private _personas: MJAIPersonaEntity[] = [];
    private _personaVendors: MJAIPersonaVendorEntity[] = [];
    private _modelPersonas: MJAIModelPersonaEntity[] = [];
    private _agentPersonas: MJAIAgentPersonaEntity[] = [];

    /**
     * Cache for configuration inheritance chains.
     * Key: configurationId, Value: array of MJAIConfigurationEntity from child to root
     */
    private _configurationChainCache: Map<string, MJAIConfigurationEntity[]> = new Map();

    /**
     * Per-user cache of directly discoverable, active, user-runnable agent summaries.
     * Key: normalized user ID. Invalidated whenever agents or agent permissions change.
     */
    private _userRunnableAgentDirectoryCache: Map<string, UserRunnableAgentSummary[]> = new Map();
    private _userRunnableAgentsRef: MJAIAgentEntityExtended[] | null = null;
    private _userRunnableAgentsLen = -1;
    private _userRunnablePermissionsRef: MJAIAgentPermissionEntity[] | null = null;
    private _userRunnablePermissionsLen = -1;

    /**
     * Memoized ID of the "Inference Provider" vendor-type definition. `undefined` means
     * "not yet computed"; `null` means "computed and not found". Reset on every (re)load
     * via {@link AdditionalLoading}. Vendor-type definitions are static seed data, so this
     * is safe to cache for the lifetime of a loaded engine.
     */
    private _inferenceProviderTypeID: string | null | undefined = undefined;
    /** Memoized ID of the "Model Developer" vendor-type definition (fallback path). */
    private _modelDeveloperTypeID: string | null | undefined = undefined;

    /**
     * Lazily-built O(1) lookup indexes over the cached metadata arrays. These replace the
     * repeated linear `.find()` / `.filter()` scans that previously ran on every prompt
     * execution. All are reset in {@link AdditionalLoading} so they rebuild against fresh
     * data after a reload. `null` = not yet built.
     */
    private _modelsByID: Map<string, MJAIModelEntityExtended> | null = null;
    private _vendorsByID: Map<string, MJAIVendorEntity> | null = null;
    private _modelTypesByID: Map<string, MJAIModelTypeEntity> | null = null;
    private _configurationsByID: Map<string, MJAIConfigurationEntity> | null = null;
    private _modelVendorsByModelID: Map<string, MJAIModelVendorEntity[]> | null = null;
    private _promptModelsByPromptID: Map<string, MJAIPromptModelEntity[]> | null = null;
    private _privacyRequirementsByID: Map<string, MJAIPrivacyRequirementEntity> | null = null;
    private _vendorAgreementsByID: Map<string, MJAIVendorAgreementEntity> | null = null;
    private _activeStandardAgreementByVendorID: Map<string, MJAIVendorAgreementEntity> | null = null;
    private _activeAgreementCredentialByCredentialID: Map<string, MJAIVendorAgreementCredentialEntity> | null = null;
    private _termsByAgreementID: Map<string, MJAIVendorAgreementTermEntity[]> | null = null;
    private _modelDevelopersByModelID: Map<string, MJAIModelVendorEntity[]> | null = null;
    private _privacyEvaluator: AIPrivacyPolicyEvaluator | null = null;

    private _agentsByID: Map<string, MJAIAgentEntityExtended> | null = null;
    private _agentsByName: Map<string, MJAIAgentEntityExtended> | null = null;
    private _childAgentsByParentID: Map<string, MJAIAgentEntityExtended[]> | null = null;
    private _agentInheritanceChainCache: Map<string, MJAIAgentEntityExtended[]> = new Map();
    private _agentsIndexedRef: MJAIAgentEntityExtended[] | null = null;
    private _agentsIndexedLen = -1;
    /** Tracks the most recently saved/invalidated primary agent ID per `(OwnerUserID, RootBaseAgentID)` group. */
    private _preferredPrimaryByGroup: Map<string, string> = new Map();

    private _agentRelationshipsByAgentID: Map<string, MJAIAgentRelationshipEntity[]> | null = null;
    private _agentRelationshipsIndexedRef: MJAIAgentRelationshipEntity[] | null = null;
    private _agentRelationshipsIndexedLen = -1;

    private _modelPriceUnitTypesByID: Map<string, MJAIModelPriceUnitTypeEntity> | null = null;
    private _modelPriceUnitTypesIndexedRef: MJAIModelPriceUnitTypeEntity[] | null = null;
    private _modelPriceUnitTypesIndexedLen = -1;

    private _agentConfigurationsByAgentID: Map<string, MJAIAgentConfigurationEntity[]> | null = null;
    private _agentConfigurationsIndexedRef: MJAIAgentConfigurationEntity[] | null = null;
    private _agentConfigurationsIndexedLen = -1;

    private _configurationParamsByConfigID: Map<string, MJAIConfigurationParamEntity[]> | null = null;
    private _configurationParamsIndexedRef: MJAIConfigurationParamEntity[] | null = null;
    private _configurationParamsIndexedLen = -1;

    private _modalitiesByID: Map<string, MJAIModalityEntity> | null = null;
    private _modalitiesByName: Map<string, MJAIModalityEntity> | null = null;
    private _modalitiesIndexedRef: MJAIModalityEntity[] | null = null;
    private _modalitiesIndexedLen = -1;

    private _agentStepsByID: Map<string, MJAIAgentStepEntity> | null = null;
    private _agentStepsByAgentID: Map<string, MJAIAgentStepEntity[]> | null = null;
    private _agentStepsIndexedRef: MJAIAgentStepEntity[] | null = null;
    private _agentStepsIndexedLen = -1;

    private _agentStepPathsByOriginStepID: Map<string, MJAIAgentStepPathEntity[]> | null = null;
    private _agentStepPathsIndexedRef: MJAIAgentStepPathEntity[] | null = null;
    private _agentStepPathsIndexedLen = -1;

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider) {
        const params: Array<Partial<BaseEnginePropertyConfig>> = [
            {
                PropertyName: '_models',
                EntityName: 'MJ: AI Models',
                CacheLocal: true

            },
            {
                PropertyName: '_modelTypes',
                EntityName: 'MJ: AI Model Types',
                CacheLocal: true
            },
            {
                PropertyName: '_prompts',
                EntityName: 'MJ: AI Prompts',
                CacheLocal: true
            },
            {
                PropertyName: '_promptModels',
                EntityName: 'MJ: AI Prompt Models',
                CacheLocal: true
            },
            {
                PropertyName: '_promptTypes',
                EntityName: 'MJ: AI Prompt Types',
                CacheLocal: true
            },
            {
                PropertyName: '_promptCategories',
                EntityName: 'MJ: AI Prompt Categories',
                CacheLocal: true
            },
            {
                PropertyName: '_vectorDatabases',
                EntityName: 'MJ: Vector Databases',
                CacheLocal: true
            },
            {
                PropertyName: '_vectorIndexes',
                EntityName: 'MJ: Vector Indexes',
                CacheLocal: true
            },
            {
                PropertyName: '_agentActions',
                EntityName: 'MJ: AI Agent Actions',
                CacheLocal: true
            },
            {
                PropertyName: '_agentNoteTypes',
                EntityName: 'MJ: AI Agent Note Types',
                CacheLocal: true
            },
            {
                PropertyName: '_agentNotes',
                EntityName: 'MJ: AI Agent Notes',
                CacheLocal: true,
                Filter: AIEngineBase.INJECTABLE_NOTE_FILTER,
                // Binary vector column: loaded server-side (the AIEngine reads it), skipped over the wire.
                IncludeBinaryFields: 'DatabaseProviderOnly',
            },
            {
                PropertyName: '_scopedPromptParts',
                EntityName: 'MJ: Scoped Prompt Parts',
                CacheLocal: true
            },
            {
                PropertyName: '_scopedPromptConfigs',
                EntityName: 'MJ: Scoped Prompt Configs',
                CacheLocal: true
            },
            {
                PropertyName: '_agentExamples',
                EntityName: 'MJ: AI Agent Examples',
                CacheLocal: true,
                // Binary vector column: loaded server-side (the AIEngine reads it), skipped over the wire.
                IncludeBinaryFields: 'DatabaseProviderOnly',
            },
            {
                PropertyName: '_agents',
                EntityName: 'MJ: AI Agents',
                CacheLocal: true
            },
            {
                PropertyName: '_agentRelationships',
                EntityName: 'MJ: AI Agent Relationships',
                CacheLocal: true
            },
            {
                PropertyName: '_agentTypes',
                EntityName: 'MJ: AI Agent Types',
                CacheLocal: true
            },
            {
                PropertyName: '_agentRequestTypes',
                EntityName: 'MJ: AI Agent Request Types',
                CacheLocal: true
            },
            {
                PropertyName: '_vendorTypeDefinitions',
                EntityName: 'MJ: AI Vendor Type Definitions',
                CacheLocal: true
            }, 
            {
                PropertyName: '_vendors',
                EntityName: 'MJ: AI Vendors',
                CacheLocal: true
            }, 
            {
                PropertyName: '_modelVendors',
                EntityName: 'MJ: AI Model Vendors',
                CacheLocal: true
            }, 
            {
                PropertyName: '_agentPrompts',
                EntityName: 'MJ: AI Agent Prompts',
                CacheLocal: true
            },
            {
                PropertyName: '_modelCosts',
                EntityName: 'MJ: AI Model Costs',
                CacheLocal: true
            },
            {
                PropertyName: '_modelPriceTypes',
                EntityName: 'MJ: AI Model Price Types',
                CacheLocal: true
            },
            {
                PropertyName: '_modelPriceUnitTypes',
                EntityName: 'MJ: AI Model Price Unit Types',
                CacheLocal: true
            },
            {
                PropertyName: '_usageTypes',
                EntityName: 'MJ: AI Usage Types',
                CacheLocal: true
            },
            {
                PropertyName: '_configurations',
                EntityName: 'MJ: AI Configurations',
                CacheLocal: true
            },
            {
                PropertyName: '_configurationParams',
                EntityName: 'MJ: AI Configuration Params',
                CacheLocal: true
            },
            {
                PropertyName: '_agentSteps',
                EntityName: 'MJ: AI Agent Steps',
                CacheLocal: true
            },
            {
                PropertyName: '_agentStepPaths',
                EntityName: 'MJ: AI Agent Step Paths',
                CacheLocal: true
            },
            {
                PropertyName: '_agentPermissions',
                EntityName: 'MJ: AI Agent Permissions',
                CacheLocal: true
            },
            {
                PropertyName: '_agentDataSources',
                EntityName: 'MJ: AI Agent Data Sources',
                CacheLocal: true
            },
            {
                PropertyName: '_agentConfigurations',
                EntityName: 'MJ: AI Agent Configurations',
                CacheLocal: true
            },
            {
                PropertyName: '_credentialBindings',
                EntityName: 'MJ: AI Credential Bindings',
                CacheLocal: true
            },
            {
                PropertyName: '_vendorAgreements',
                EntityName: 'MJ: AI Vendor Agreements',
                CacheLocal: true
            },
            {
                PropertyName: '_vendorAgreementTerms',
                EntityName: 'MJ: AI Vendor Agreement Terms',
                CacheLocal: true
            },
            {
                PropertyName: '_vendorAgreementCredentials',
                EntityName: 'MJ: AI Vendor Agreement Credentials',
                CacheLocal: true
            },
            {
                PropertyName: '_privacyRequirements',
                EntityName: 'MJ: AI Privacy Requirements',
                CacheLocal: true
            },
            {
                PropertyName: '_privacyApplicationSettings',
                EntityName: 'MJ: Application Settings',
                CacheLocal: true,
                Filter: { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'AI.DefaultPrivacyRequirementID' }] }
            },
            {
                PropertyName: '_modalities',
                EntityName: 'MJ: AI Modalities',
                CacheLocal: true
            },
            {
                PropertyName: '_agentModalities',
                EntityName: 'MJ: AI Agent Modalities',
                CacheLocal: true
            },
            {
                PropertyName: '_modelModalities',
                EntityName: 'MJ: AI Model Modalities',
                CacheLocal: true
            },
            {
                PropertyName: '_clientToolDefinitions',
                EntityName: 'MJ: AI Client Tool Definitions',
                CacheLocal: true
            },
            {
                PropertyName: '_agentClientTools',
                EntityName: 'MJ: AI Agent Client Tools',
                CacheLocal: true
            },
            {
                PropertyName: '_agentCategories',
                EntityName: 'MJ: AI Agent Categories',
                CacheLocal: true
            },
            {
                PropertyName: '_skills',
                EntityName: 'MJ: AI Skills',
                CacheLocal: true
            },
            {
                PropertyName: '_skillActions',
                EntityName: 'MJ: AI Skill Actions',
                CacheLocal: true
            },
            {
                PropertyName: '_skillSubAgents',
                EntityName: 'MJ: AI Skill Sub Agents',
                CacheLocal: true
            },
            {
                PropertyName: '_agentSkills',
                EntityName: 'MJ: AI Agent Skills',
                CacheLocal: true
            },
            {
                PropertyName: '_skillPermissions',
                EntityName: 'MJ: AI Skill Permissions',
                CacheLocal: true
            },
            // NOTE: the realtime registry datasets below are CONDITIONAL — appended by
            // appendRealtimeRegistryConfigs() only when their entities exist in metadata.
            // They are NEW in the v5.41 schema, and CodeGen itself boots this engine for
            // advanced generation BEFORE it has generated the new entities on a clean
            // database — a hard reference here would deadlock the bootstrap (BaseEngine
            // rightly throws on unknown entity names). Skipped datasets leave their
            // getters returning [] — for pairings that means every co-agent resolves as
            // UNIVERSAL, and for channels that no channel surfaces attach — both safe
            // degraded defaults until the next engine refresh after CodeGen completes.
        ];
        this.appendRealtimeRegistryConfigs(params, provider);

        // Load dependent engines in parallel with our own entity configs so AIEngineBase's
        // 51 entity configs coalesce into the initial startup RunViews batch instead of
        // waiting for TemplateEngineBase/ArtifactMetadataEngine to finish first.
        const [, , loadResult] = await Promise.all([
            TemplateEngineBase.Instance.Config(false, contextUser, provider),
            ArtifactMetadataEngine.Instance.Config(false, contextUser, provider),
            this.Load(params, provider, forceRefresh, contextUser)
        ]);
        return loadResult;
    }

    /**
     * Appends the realtime registry datasets (interactive channels; co-agent pairings once
     * the renamed `MJ: AI Agent Co Agents` entity ships) to the Config() dataset list — but
     * ONLY when the entity actually exists in the provider's metadata. See the note at the
     * call site: these entities are created by CodeGen, and CodeGen boots this engine, so a
     * hard reference would deadlock a clean-database bootstrap.
     */
    private appendRealtimeRegistryConfigs(
        params: Array<Partial<BaseEnginePropertyConfig>>,
        provider?: IMetadataProvider
    ): void {
        const md = provider ?? Metadata.Provider;
        const conditional: Array<Partial<BaseEnginePropertyConfig>> = [
            {
                PropertyName: '_agentChannels',
                EntityName: 'MJ: AI Agent Channels',
                CacheLocal: true
            },
            {
                PropertyName: '_agentCoAgents',
                EntityName: 'MJ: AI Agent Co Agents',
                CacheLocal: true
            },
            {
                PropertyName: '_personas',
                EntityName: 'MJ: AI Personas',
                CacheLocal: true
            },
            {
                PropertyName: '_personaVendors',
                EntityName: 'MJ: AI Persona Vendors',
                CacheLocal: true
            },
            {
                PropertyName: '_modelPersonas',
                EntityName: 'MJ: AI Model Personas',
                CacheLocal: true
            },
            {
                PropertyName: '_agentPersonas',
                EntityName: 'MJ: AI Agent Personas',
                CacheLocal: true
            },
            {
                PropertyName: '_agentStepTypes',
                EntityName: 'MJ: AI Agent Step Types',
                CacheLocal: true
            }
        ];
        for (const config of conditional) {
            if (md?.EntityByName?.(config.EntityName!)) {
                params.push(config);
            } else {
                LogStatus(
                    `AIEngineBase: entity '${config.EntityName}' not found in metadata — dataset skipped ` +
                    `(expected only during a clean-install CodeGen bootstrap; the registry loads on the next engine refresh).`
                );
            }
        }
    }

    /**
     * Configs that {@link AdditionalLoading} never reads, so a save or delete can update them in place.
     *
     * BaseEngine refuses in-place updates for every config of an engine that overrides
     * AdditionalLoading, because that method may derive state from the rows. Those configs instead
     * reload in full after a 1.5 s debounce, and a caller that saves a row and reads it back inside
     * that window misses it. AdditionalLoading here only rebuilds model, vendor, configuration and
     * prompt state, so these configs don't need the full reload.
     *
     * If AdditionalLoading starts deriving anything from one of these, remove it from this set.
     */
    private static readonly INJECTABLE_NOTE_STATUSES: ReadonlyArray<MJAIAgentNoteEntity['Status']> = [
        'Active',
        'Provisional',
    ];

    /**
     * Structured status filter limiting `_agentNotes` to injectable statuses (`Active` and `Provisional`)
     * so `BaseEngine` can both filter startup `RunView` loads and evaluate in-place immediate mutations.
     */
    protected static readonly INJECTABLE_NOTE_FILTER: CompositeFilterDescriptor = {
        logic: 'or',
        filters: AIEngineBase.INJECTABLE_NOTE_STATUSES.map(status => ({
            field: 'Status',
            operator: 'eq',
            value: status
        }))
    };

    /**
     * Config property names whose mutations can be applied immediately in memory without waiting for
     * a full-table reload. `_agentNotes` is maintained alongside per-agent `agent.Notes` slices via
     * `syncAgentNotesCollections()` inside `NotifyDataChange()`.
     */
    private static readonly IMMEDIATE_MUTATION_PROPERTIES: ReadonlySet<string> = new Set([
        '_vectorIndexes',
        '_agentPersonas',
        '_agentPermissions',
        '_agentNotes',
        '_vendorAgreements',
        '_vendorAgreementTerms',
        '_vendorAgreementCredentials',
        '_privacyRequirements',
        '_privacyApplicationSettings',
    ]);

    private static readonly PRIVACY_INDEX_PROPERTIES: ReadonlySet<string> = new Set([
        '_vendorAgreements',
        '_vendorAgreementTerms',
        '_vendorAgreementCredentials',
        '_privacyRequirements',
        '_privacyApplicationSettings',
        '_modelVendors',
    ]);

    protected invalidatePrivacyLookupIndexes(): void {
        this._privacyRequirementsByID = null;
        this._vendorAgreementsByID = null;
        this._activeStandardAgreementByVendorID = null;
        this._activeAgreementCredentialByCredentialID = null;
        this._termsByAgreementID = null;
        this._modelDevelopersByModelID = null;
    }

    protected override canUseImmediateMutation(config: BaseEnginePropertyConfig, skipAdditionalLoadingCheck: boolean = false): boolean {
        const independent = AIEngineBase.IMMEDIATE_MUTATION_PROPERTIES.has(config.PropertyName);
        return super.canUseImmediateMutation(config, skipAdditionalLoadingCheck || independent);
    }

    protected override NotifyDataChange(
        config: BaseEnginePropertyConfig,
        data: Parameters<BaseEngine<AIEngineBase>['NotifyDataChange']>[1],
        changeType: 'refresh' | 'add' | 'update' | 'delete' = 'refresh',
        affectedEntity?: BaseEntity
    ): void {
        if (config.PropertyName === '_agentNotes' && changeType !== 'refresh') {
            this.syncAgentNotesCollections();
        }
        if (AIEngineBase.PRIVACY_INDEX_PROPERTIES.has(config.PropertyName)) {
            this.invalidatePrivacyLookupIndexes();
        }
        super.NotifyDataChange(config, data, changeType, affectedEntity);
    }

    /**
     * Maximum element count passed to `Array.prototype.splice(...items)` in a single spread call.
     * V8 enforces an argument-stack cap (~65k–125k args depending on frame size); capping spread
     * splices at 30,000 avoids `RangeError: Maximum call stack size exceeded` on large collections
     * while keeping normal in-place swaps atomic.
     */
    private static readonly MAX_SPREAD_SPLICE_LENGTH = 30_000;

    /**
     * Re-synchronizes each cached agent's `.Notes` array from `this._agentNotes` in memory after an
     * immediate or remote `_agentNotes` mutation without triggering a full-table reload.
     */
    private syncAgentNotesCollections(): void {
        const notesByAgent = new Map<string, MJAIAgentNoteEntity[]>();
        for (const note of this._agentNotes) {
            const key = note.AgentID ? NormalizeUUID(note.AgentID) : '';
            const bucket = notesByAgent.get(key);
            if (bucket) {
                bucket.push(note);
            } else {
                notesByAgent.set(key, [note]);
            }
        }
        for (const agent of this._agents) {
            if (!agent.Notes) continue;
            const nextNotes = notesByAgent.get(NormalizeUUID(agent.ID)) ?? [];
            if (nextNotes.length <= AIEngineBase.MAX_SPREAD_SPLICE_LENGTH) {
                agent.Notes.splice(0, agent.Notes.length, ...nextNotes);
            } else {
                agent.Notes.length = 0;
                for (const item of nextNotes) agent.Notes.push(item);
            }
        }
    }

    /**
     * Intercepts `MJ: AI Agents`, `MJ: AI Agent Personas`, and `MJ: AI Agent Permissions` events so
     * in-memory caches (`_agents`, `_agentsByID`, `_userRunnableAgentDirectoryCache`, and sibling
     * `IsPrimaryInstance` flags) update synchronously at `t = 0ms` without waiting for BaseEngine's
     * 1.5s debounced full reload — enabling immediate UI reflection of avatar (`LogoURL` / `IconClass`),
     * name, persona, and primary-instance edits without a browser refresh.
     */
    protected override async HandleIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
        let shouldEmitAgentsChange = false;
        const isSave = event.type === 'save';
        const isDelete = event.type === 'delete';
        const isRemoteInvalidate = event.type === 'remote-invalidate';
        const localEntityName = event.baseEntity?.EntityInfo?.Name?.trim().toLowerCase() ?? '';
        const remoteEntityName = event.entityName?.trim().toLowerCase() ?? '';

        if (isSave && localEntityName === 'mj: ai agents' && event.baseEntity) {
            const savedAgent = event.baseEntity as MJAIAgentEntityExtended;
            this.applyImmediateAgentUpsert(savedAgent);
            if (this.isActiveDerivedPrimaryAgent(savedAgent)) {
                this.demotePrimarySiblingsForAgent(savedAgent);
            }
            shouldEmitAgentsChange = true;
        } else if (isDelete && localEntityName === 'mj: ai agents' && event.baseEntity) {
            const deletedAgent = event.baseEntity as MJAIAgentEntityExtended;
            shouldEmitAgentsChange = this.applyImmediateAgentDelete(deletedAgent.ID);
        } else if (isRemoteInvalidate && remoteEntityName === 'mj: ai agents') {
            this.recordPreferredPrimaryFromRemotePayload(event.payload);
        } else if (
            (isSave || isDelete || isRemoteInvalidate) &&
            (localEntityName === 'mj: ai agent permissions' || remoteEntityName === 'mj: ai agent permissions')
        ) {
            this.invalidateUserRunnableAgentDirectoryCache();
        }

        const result = await super.HandleIndividualBaseEntityEvent(event);

        if (shouldEmitAgentsChange) {
            this.emitPropertyChange('_agents');
        }

        return result;
    }

    /**
     * Synchronously patches or inserts a just-saved `MJ: AI Agents` entity into `this._agents` and
     * invalidates derived agent indexes so `GetAgentByID` / `Agents` immediately reflect updated
     * `LogoURL`, `IconClass`, `Name`, `Description`, `AdditionalInstructions`, `Status`, and
     * `IsPrimaryInstance` before BaseEngine's background reload settles.
     */
    private applyImmediateAgentUpsert(savedAgent: MJAIAgentEntityExtended): void {
        if (!savedAgent?.ID) {
            return;
        }
        const existingIdx = this._agents.findIndex((a) => UUIDsEqual(a.ID, savedAgent.ID));
        if (existingIdx >= 0) {
            const existing = this._agents[existingIdx];
            if (existing !== savedAgent) {
                this.syncAgentScalarFieldsInPlace(existing, savedAgent);
                if (typeof (savedAgent as Partial<MJAIAgentEntityExtended>).Actions !== 'undefined') {
                    if (existing.Notes?.length && (!savedAgent.Notes || savedAgent.Notes.length === 0)) {
                        savedAgent.Notes.splice(0, savedAgent.Notes.length, ...existing.Notes);
                    }
                    this._agents[existingIdx] = savedAgent;
                }
            }
        } else {
            this._agents.push(savedAgent);
        }
        this.invalidateAgentLookupIndexes();
    }

    private applyImmediateAgentDelete(agentId: string | null | undefined): boolean {
        if (!agentId) {
            return false;
        }
        const existingIdx = this._agents.findIndex((a) => UUIDsEqual(a.ID, agentId));
        if (existingIdx < 0) {
            return false;
        }
        this._agents.splice(existingIdx, 1);
        this.invalidateAgentLookupIndexes();
        return true;
    }

    private syncAgentScalarFieldsInPlace(
        target: MJAIAgentEntityExtended,
        source: Partial<MJAIAgentEntityExtended>,
    ): void {
        const touchedFields: string[] = [];
        if (source.Name !== undefined) {
            target.Name = source.Name;
            touchedFields.push('Name');
        }
        if (source.Description !== undefined) {
            target.Description = source.Description;
            touchedFields.push('Description');
        }
        if (source.LogoURL !== undefined) {
            target.LogoURL = source.LogoURL;
            touchedFields.push('LogoURL');
        }
        if (source.IconClass !== undefined) {
            target.IconClass = source.IconClass;
            touchedFields.push('IconClass');
        }
        if (source.ParentID !== undefined) {
            target.ParentID = source.ParentID;
            touchedFields.push('ParentID');
        }
        if (source.BaseAgentID !== undefined) {
            target.BaseAgentID = source.BaseAgentID;
            touchedFields.push('BaseAgentID');
        }
        if (source.OwnerUserID !== undefined) {
            target.OwnerUserID = source.OwnerUserID;
            touchedFields.push('OwnerUserID');
        }
        if (source.InstantiationMode !== undefined) {
            target.InstantiationMode = source.InstantiationMode;
            touchedFields.push('InstantiationMode');
        }
        if (source.IsPrimaryInstance !== undefined) {
            target.IsPrimaryInstance = source.IsPrimaryInstance;
            touchedFields.push('IsPrimaryInstance');
        }
        if (source.AdditionalInstructions !== undefined) {
            target.AdditionalInstructions = source.AdditionalInstructions;
            touchedFields.push('AdditionalInstructions');
        }
        if (source.Status !== undefined) {
            target.Status = source.Status;
            touchedFields.push('Status');
        }
        if (source.TypeID !== undefined) {
            target.TypeID = source.TypeID;
            touchedFields.push('TypeID');
        }
        if (source.TypeConfiguration !== undefined) {
            target.TypeConfiguration = source.TypeConfiguration;
            touchedFields.push('TypeConfiguration');
        }
        if (source.InvocationMode !== undefined) {
            target.InvocationMode = source.InvocationMode;
            touchedFields.push('InvocationMode');
        }
        if (source.CategoryID !== undefined) {
            target.CategoryID = source.CategoryID;
            touchedFields.push('CategoryID');
        }
        if (source.IsRestricted !== undefined) {
            target.IsRestricted = source.IsRestricted;
            touchedFields.push('IsRestricted');
        }
        if (typeof target.GetFieldByName === 'function') {
            for (const fieldName of touchedFields) {
                target.GetFieldByName(fieldName)?.ResetOldValue();
            }
        }
    }

    private invalidateAgentLookupIndexes(): void {
        this._agentsByID = null;
        this._agentsByName = null;
        this._childAgentsByParentID = null;
        this._agentInheritanceChainCache.clear();
        this._agentsIndexedRef = null;
        this._agentsIndexedLen = -1;
        this.invalidateUserRunnableAgentDirectoryCache();
    }

    private invalidateUserRunnableAgentDirectoryCache(): void {
        this._userRunnableAgentDirectoryCache.clear();
        this._userRunnableAgentsRef = null;
        this._userRunnableAgentsLen = -1;
        this._userRunnablePermissionsRef = null;
        this._userRunnablePermissionsLen = -1;
    }

    protected override async AdditionalLoading(contextUser?: UserInfo): Promise<void> {
        // Ensure at most one active derived primary instance exists per (OwnerUserID, RootBaseAgentID)
        this.normalizeExclusivePrimaryInstances();
        this._preferredPrimaryByGroup.clear();

        // Clear the configuration chain cache and user runnable agent directory cache when data is reloaded
        this._configurationChainCache.clear();
        this._userRunnableAgentDirectoryCache.clear();
        this._userRunnableAgentsRef = null;
        this._userRunnableAgentsLen = -1;
        this._userRunnablePermissionsRef = null;
        this._userRunnablePermissionsLen = -1;

        // Invalidate memoized vendor-type IDs and lazily-built lookup indexes so they
        // rebuild against the freshly-loaded arrays. (See field declarations above.)
        this._inferenceProviderTypeID = undefined;
        this._modelDeveloperTypeID = undefined;
        this._modelsByID = null;
        this._vendorsByID = null;
        this._modelTypesByID = null;
        this._configurationsByID = null;
        this._modelVendorsByModelID = null;
        this._promptModelsByPromptID = null;
        this.invalidatePrivacyLookupIndexes();
        RegisterAIPrivacyViolationFactory((message) => new AIPrivacyViolationError(null, [], message));
        RegisterAIPrivacyDefaultRequirementsProvider(() => {
            if (
                this.IsPropertyPermissionConstrained('_privacyApplicationSettings') ||
                this.IsPropertyPermissionConstrained('_configurations')
            ) {
                throw new PermissionConstrainedError('AIEngineBase', this.PermissionConstrainedEntities);
            }
            const ids: string[] = [];
            const inst = this.selectInstanceDefaultPrivacyRequirementID(this._privacyApplicationSettings);
            if (inst) {
                ids.push(inst);
            }
            const defaultCfg = this._configurations.find(
                (c) => c.IsDefault === true && typeof c.Status === 'string' && c.Status.trim().toLowerCase() === 'active'
            );
            if (defaultCfg?.DefaultPrivacyRequirementID) {
                ids.push(defaultCfg.DefaultPrivacyRequirementID);
            }
            return ids;
        });
        this._agentsByID = null;
        this._agentsByName = null;
        this._childAgentsByParentID = null;
        this._agentInheritanceChainCache.clear();
        this._agentsIndexedRef = null;
        this._agentsIndexedLen = -1;
        this._agentRelationshipsByAgentID = null;
        this._agentRelationshipsIndexedRef = null;
        this._agentRelationshipsIndexedLen = -1;
        this._modelPriceUnitTypesByID = null;
        this._modelPriceUnitTypesIndexedRef = null;
        this._modelPriceUnitTypesIndexedLen = -1;
        this._agentConfigurationsByAgentID = null;
        this._agentConfigurationsIndexedRef = null;
        this._agentConfigurationsIndexedLen = -1;
        this._configurationParamsByConfigID = null;
        this._configurationParamsIndexedRef = null;
        this._configurationParamsIndexedLen = -1;
        this._modalitiesByID = null;
        this._modalitiesByName = null;
        this._modalitiesIndexedRef = null;
        this._modalitiesIndexedLen = -1;
        this._agentStepsByID = null;
        this._agentStepsByAgentID = null;
        this._agentStepsIndexedRef = null;
        this._agentStepsIndexedLen = -1;
        this._agentStepPathsByOriginStepID = null;
        this._agentStepPathsIndexedRef = null;
        this._agentStepPathsIndexedLen = -1;

        // Each grouping below buckets the children in one pass, then gives each parent a
        // finished array. Three properties follow from that shape:
        //
        //  1. Idempotent. This method runs after any reload of the underlying arrays, not
        //     only the initial load — cross-server cache events and remote record mutations
        //     both reach it with the existing parent objects still in place. Replacing each
        //     collection outright means repeated calls converge instead of accumulating
        //     duplicates the way appending into the previous contents would.
        //  2. Linear. Bucketing once is O(parents + children); filtering the child array
        //     separately for each parent is O(parents x children), which is significant for
        //     the model/model-vendor pairing on a large catalog.
        //  3. No partially-rebuilt parent is observable. Each collection goes from its old
        //     contents to its new contents in a single call, so a reader can never catch one
        //     emptied mid-rebuild — unlike clearing and then refilling.
        const groupBy = <TChild>(children: TChild[], keyOf: (c: TChild) => string | null | undefined): Map<string, TChild[]> => {
            const map = new Map<string, TChild[]>();
            for (const child of children) {
                const raw = keyOf(child);
                if (!raw) continue;
                const key = raw.toUpperCase();
                const bucket = map.get(key);
                if (bucket) bucket.push(child);
                else map.set(key, [child]);
            }
            return map;
        };
        const keyFor = (id: string | null | undefined): string => (id ? id.toUpperCase() : '');
        // These child collections are exposed as read-only getters over an internal array and
        // cannot be reassigned, so the contents are replaced in place. A single splice() swaps
        // them atomically with respect to any reader; the fallback path is for buckets large
        // enough to exceed the argument limit on a spread call.
        const replaceContents = <TChild>(target: TChild[], next: TChild[]): void => {
            if (next.length <= AIEngineBase.MAX_SPREAD_SPLICE_LENGTH) {
                target.splice(0, target.length, ...next);
                return;
            }
            target.length = 0;
            for (const item of next) target.push(item);
        };

        // handle associating prompts with prompt categories
        //here we're using the underlying data (i.e _promptCategories and _prompts)
        //rather than the getter methods because the engine's Loaded property is still false
        const promptsByCategory = groupBy(this._prompts, (p: MJAIPromptEntityExtended) => p.CategoryID);
        for (const PromptCategory of this._promptCategories) {
            if (!PromptCategory.Prompts) {
                // this is a duck typing check and means that at runtime
                // we didn't get MJAIPromptEntityExtended, but prob got the
                // MJAIPromptEntity class instead that doesn't have a Prompts property
                // in which case we need to emit a console error with clear information next
                console.error(`PromptCategory class does not have a Prompts property. This is indicative of
                            a failure to properly include the MJAIPromptEntityExtended class (or a subclass thereof) and often means tree-shaking or similar processes has resulted in the class
                            not being included in the runtime environment. Check to make sure the bootstrap package associated with your runtime has its dynamic class registrations properly being imported`);
                continue;
            }
            replaceContents(PromptCategory.Prompts, promptsByCategory.get(keyFor(PromptCategory.ID)) ?? []);
        }

        // Agent ACTIONS are no longer associated here. `agent.Actions` is a generated
        // related-record collection declared `Source: 'cache'` / `Load: 'lazy'`, so it filters this
        // same engine's cached AI Agent Actions by AgentID on first read — generically, and without
        // this loop having to know the shape. Notes have no collection declared, so they still are.
        const notesByAgent = groupBy(this._agentNotes, (n: MJAIAgentNoteEntity) => n.AgentID);
        for (const agent of this._agents) {
            if (agent.Notes) replaceContents(agent.Notes, notesByAgent.get(keyFor(agent.ID)) ?? []);
        }

        const vendorsByModel = groupBy(this._modelVendors, (mv: MJAIModelVendorEntity) => mv.ModelID);
        for (const model of this._models) {
            if (model.ModelVendors) replaceContents(model.ModelVendors, vendorsByModel.get(keyFor(model.ID)) ?? []);
        }
    }

    private isActiveDerivedPrimaryAgent(
        agent: Partial<Pick<MJAIAgentEntityExtended, 'Status' | 'BaseAgentID' | 'OwnerUserID' | 'IsPrimaryInstance' | 'InstantiationMode'>> | null | undefined
    ): boolean {
        return Boolean(
            agent &&
            agent.Status === 'Active' &&
            agent.BaseAgentID != null &&
            agent.BaseAgentID.length > 0 &&
            (agent.InstantiationMode ?? 'None') === 'None' &&
            agent.OwnerUserID != null &&
            agent.OwnerUserID.length > 0 &&
            agent.IsPrimaryInstance === true
        );
    }

    /**
     * Resolves the top-level root base agent ID for a derived agent by walking `BaseAgentID` links
     * through `agentsById` with cycle protection. When an ancestor row is not present in `agentsById`,
     * returns the highest referenced `BaseAgentID` so siblings pointing to the same template still match.
     */
    private resolveRootBaseAgentIdForSync(
        agent: Pick<MJAIAgentEntityExtended, 'ID' | 'BaseAgentID'>,
        agentsById: ReadonlyMap<string, MJAIAgentEntityExtended>
    ): string | null {
        let currentBaseId = agent.BaseAgentID;
        if (!currentBaseId) {
            return null;
        }
        const visited = new Set<string>([NormalizeUUID(agent.ID)]);
        let depth = 0;
        while (currentBaseId && depth < MAX_AGENT_INHERITANCE_DEPTH) {
            const normCurrent = NormalizeUUID(currentBaseId);
            if (visited.has(normCurrent)) {
                break;
            }
            visited.add(normCurrent);
            const parent = agentsById.get(normCurrent);
            if (!parent || !parent.BaseAgentID) {
                return currentBaseId;
            }
            currentBaseId = parent.BaseAgentID;
            depth++;
        }
        return currentBaseId;
    }

    private primaryGroupKey(ownerUserId: string, rootBaseAgentId: string): string {
        return `${NormalizeUUID(ownerUserId)}::${NormalizeUUID(rootBaseAgentId)}`;
    }

    /**
     * Sets `IsPrimaryInstance = false` on a cached agent without leaving a real `BaseEntity` marked dirty.
     */
    private setCachedAgentPrimaryFlag(agent: MJAIAgentEntityExtended, isPrimary: boolean): void {
        agent.IsPrimaryInstance = isPrimary;
        if (typeof agent.GetFieldByName === 'function') {
            agent.GetFieldByName('IsPrimaryInstance')?.ResetOldValue();
        }
    }

    /**
     * Records an incoming remote-invalidate save payload as the preferred primary winner for its
     * `(OwnerUserID, RootBaseAgentID)` group before `applyRemoteRecordData` invokes `AdditionalLoading`.
     */
    private recordPreferredPrimaryFromRemotePayload(payload: BaseEntityEvent['payload']): void {
        if (typeof payload !== 'object' || payload === null) {
            return;
        }
        const remote = payload as { action?: string; recordData?: string };
        if (remote.action !== 'save' || typeof remote.recordData !== 'string') {
            return;
        }
        try {
            const parsed = JSON.parse(remote.recordData) as Partial<
                Pick<MJAIAgentEntityExtended, 'ID' | 'Status' | 'BaseAgentID' | 'OwnerUserID' | 'IsPrimaryInstance' | 'InstantiationMode'>
            > | null;
            if (!parsed || !parsed.ID || !this.isActiveDerivedPrimaryAgent(parsed)) {
                return;
            }
            const agentsById = new Map<string, MJAIAgentEntityExtended>();
            for (const a of this._agents) {
                agentsById.set(NormalizeUUID(a.ID), a);
            }
            const rootId = this.resolveRootBaseAgentIdForSync(
                { ID: parsed.ID, BaseAgentID: parsed.BaseAgentID ?? null },
                agentsById
            );
            if (rootId && parsed.OwnerUserID) {
                this._preferredPrimaryByGroup.set(
                    this.primaryGroupKey(parsed.OwnerUserID, rootId),
                    NormalizeUUID(parsed.ID)
                );
            }
        } catch {
            // Ignore malformed remote payload JSON
        }
    }

    /**
     * Immediately demotes all active cached siblings sharing `(OwnerUserID, RootBaseAgentID)` with
     * `savedAgent` and records `savedAgent.ID` as the preferred primary winner for upcoming reloads.
     */
    private demotePrimarySiblingsForAgent(savedAgent: MJAIAgentEntityExtended): boolean {
        if (!this.isActiveDerivedPrimaryAgent(savedAgent) || !savedAgent.OwnerUserID) {
            return false;
        }

        const agentsById = new Map<string, MJAIAgentEntityExtended>();
        for (const a of this._agents) {
            agentsById.set(NormalizeUUID(a.ID), a);
        }
        agentsById.set(NormalizeUUID(savedAgent.ID), savedAgent);

        const targetRootId = this.resolveRootBaseAgentIdForSync(savedAgent, agentsById);
        if (!targetRootId) {
            return false;
        }

        const groupKey = this.primaryGroupKey(savedAgent.OwnerUserID, targetRootId);
        this._preferredPrimaryByGroup.set(groupKey, NormalizeUUID(savedAgent.ID));

        let mutated = false;
        for (const candidate of this._agents) {
            if (UUIDsEqual(candidate.ID, savedAgent.ID)) {
                if (candidate.IsPrimaryInstance !== true) {
                    this.setCachedAgentPrimaryFlag(candidate, true);
                    mutated = true;
                }
                continue;
            }
            if (!this.isActiveDerivedPrimaryAgent(candidate) || !candidate.OwnerUserID) {
                continue;
            }
            if (!UUIDsEqual(candidate.OwnerUserID, savedAgent.OwnerUserID)) {
                continue;
            }
            const candidateRootId = this.resolveRootBaseAgentIdForSync(candidate, agentsById);
            if (candidateRootId && UUIDsEqual(candidateRootId, targetRootId)) {
                this.setCachedAgentPrimaryFlag(candidate, false);
                mutated = true;
            }
        }
        return mutated;
    }

    /**
     * Ensures at most one active derived agent per `(OwnerUserID, RootBaseAgentID)` has
     * `IsPrimaryInstance === true` inside `this._agents`. Prefers any agent recorded via
     * `_preferredPrimaryByGroup` (from a just-saved or remote-invalidated row), otherwise keeps
     * the most recently updated row (`__mj_UpdatedAt`, falling back to `__mj_CreatedAt`).
     */
    private normalizeExclusivePrimaryInstances(): boolean {
        if (!this._agents || this._agents.length < 2) {
            return false;
        }

        const agentsById = new Map<string, MJAIAgentEntityExtended>();
        for (const agent of this._agents) {
            agentsById.set(NormalizeUUID(agent.ID), agent);
        }

        const primaryGroups = new Map<string, MJAIAgentEntityExtended[]>();
        for (const agent of this._agents) {
            if (!this.isActiveDerivedPrimaryAgent(agent) || !agent.OwnerUserID) {
                continue;
            }
            const rootId = this.resolveRootBaseAgentIdForSync(agent, agentsById);
            if (!rootId) {
                continue;
            }
            const key = this.primaryGroupKey(agent.OwnerUserID, rootId);
            const bucket = primaryGroups.get(key);
            if (bucket) {
                bucket.push(agent);
            } else {
                primaryGroups.set(key, [agent]);
            }
        }

        let mutated = false;
        for (const [groupKey, bucket] of primaryGroups.entries()) {
            if (bucket.length < 2) {
                continue;
            }

            const preferredId = this._preferredPrimaryByGroup.get(groupKey);
            let winner = preferredId
                ? IndexByUUID(bucket).Get(preferredId)
                : undefined;

            if (!winner) {
                const sorted = [...bucket].sort((a, b) => {
                    const updatedDiff =
                        this.agentTimestampMs(b.__mj_UpdatedAt) - this.agentTimestampMs(a.__mj_UpdatedAt);
                    if (updatedDiff !== 0) {
                        return updatedDiff;
                    }
                    const createdDiff =
                        this.agentTimestampMs(b.__mj_CreatedAt) - this.agentTimestampMs(a.__mj_CreatedAt);
                    if (createdDiff !== 0) {
                        return createdDiff;
                    }
                    return a.ID.localeCompare(b.ID);
                });
                winner = sorted[0];
            }

            for (const agent of bucket) {
                if (!UUIDsEqual(agent.ID, winner.ID)) {
                    this.setCachedAgentPrimaryFlag(agent, false);
                    mutated = true;
                }
            }
        }

        return mutated;
    }

    private agentTimestampMs(value: Date | string | null | undefined): number {
        if (!value) {
            return 0;
        }
        if (value instanceof Date) {
            const ms = value.getTime();
            return Number.isFinite(ms) ? ms : 0;
        }
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    /**
     * The collections {@link AdditionalLoading} attaches to parents. When these read zero while
     * the child arrays are full, the derived state has been lost — the failure that row counts
     * cannot show (model selection then finds no vendor candidates).
     */
    protected override GetDerivedStateCensus(): Record<string, number> {
        const count = <TParent>(parents: TParent[] | undefined, children: (p: TParent) => unknown[] | undefined) => {
            let withChildren = 0;
            let attached = 0;
            for (const parent of parents ?? []) {
                const n = children(parent)?.length ?? 0;
                if (n > 0) withChildren++;
                attached += n;
            }
            return { withChildren, attached };
        };
        const models = count(this._models, m => m.ModelVendors);
        const categories = count(this._promptCategories, c => c.Prompts);
        const agents = count(this._agents, a => a.Notes);
        return {
            ModelsWithVendors: models.withChildren,
            VendorsAttached: models.attached,
            CategoriesWithPrompts: categories.withChildren,
            PromptsAttached: categories.attached,
            AgentsWithNotes: agents.withChildren,
            NotesAttached: agents.attached,
        };
    }

    /**
     * Convenience method to returns the highest power model for a given vendor and model type. Loads the metadata if not already loaded.
     * @param vendorName - if set to null, undefined, or an empty string, then all models of the specified type are considered
     * @param modelType - the type of model to consider
     * @param contextUser required on the server side
     * @returns 
     */
    public async GetHighestPowerModel(vendorName: string, modelType: string, contextUser?: UserInfo): Promise<MJAIModelEntityExtended | undefined> {
        try {
            await AIEngineBase.Instance.Config(false, contextUser); // most of the time this is already loaded, but just in case it isn't we will load it here
            const models = AIEngineBase.Instance.Models.filter(m => {
                // Guard against AIModelType/Vendor being non-string (defensive coding for data issues)
                const mModelType = typeof m.AIModelType === 'string' ? m.AIModelType.trim().toLowerCase() : '';
                const mVendor = typeof m.Vendor === 'string' ? m.Vendor.trim().toLowerCase() : '';
                const targetType = modelType.trim().toLowerCase();
                const targetVendor = vendorName && vendorName.length > 0 ? vendorName.trim().toLowerCase() : '';

                return mModelType === targetType &&
                       (targetVendor === '' || mVendor === targetVendor);
            });
            if (models.length === 0) return undefined;
            // next, sort the models by the PowerRank field so that the highest power rank model is the first array element
            models.sort((a, b) => b.PowerRank - a.PowerRank); // highest power rank first
            return models[0];
        }
        catch (e) {
            LogError(e); // force logging to help debug scenario here
            throw e;
        }
    }

    /**
     * Convenience method to return the highest power LLM model for a given vendor. Loads the metadata if not already loaded.
     * @param vendorName - if provided, filters to only consider models from the specified vendor, otherwise considers all models
     * @param contextUser 
     * @returns 
     */
    public async GetHighestPowerLLM(vendorName?: string, contextUser?: UserInfo): Promise<MJAIModelEntityExtended | undefined> {
        return await this.GetHighestPowerModel(vendorName, 'LLM', contextUser);
    }

    /**
     * Case-insensitive (lowercased) fallback set of internal virtual/composite driver classes whose
     * billed cost rolls up from child prompt runs when the driver class itself is not yet loaded in
     * the current process to declare `static readonly RollsUpCostFromChildRuns = true`.
     */
    private static readonly VIRTUAL_COMPOSITE_DRIVER_CLASSES: ReadonlySet<string> = new Set([
        'llmdecision',
        'decisionreranker',
        'llmreranker',
    ]);

    /**
     * Returns `true` when the `(modelID, vendorID)` inference binding uses an internal virtual
     * composite driver (such as `LLMDecision`, `DecisionReranker`, or `LLMReranker`) whose actual
     * cost is recorded and rolled up from child prompt runs rather than priced on its own cost row.
     * Prefers the driver class's own `static readonly RollsUpCostFromChildRuns = true` flag when
     * loaded in `ClassFactory`, falling back to {@link VIRTUAL_COMPOSITE_DRIVER_CLASSES}.
     */
    public IsVirtualCompositeModelVendor(modelID: string, vendorID?: string | null): boolean {
        if (!modelID) {
            return false;
        }
        const rows = this.ModelVendorsByModelID.get(NormalizeUUID(modelID)) ?? [];
        const match = vendorID
            ? (rows.find(row => UUIDsEqual(row.VendorID, vendorID) && this.IsInferenceProvider(row))
                ?? rows.find(row => UUIDsEqual(row.VendorID, vendorID)))
            : (rows.find(row => this.IsInferenceProvider(row)) ?? rows[0]);
        const driverClass = match?.DriverClass;
        if (!driverClass) {
            return false;
        }
        const factory = MJGlobal.Instance.ClassFactory;
        const reg = factory.GetRegistration(BaseDecision, driverClass)
            ?? factory.GetRegistration(BaseReranker, driverClass);
        const flag = (reg?.SubClass as { RollsUpCostFromChildRuns?: boolean } | undefined)?.RollsUpCostFromChildRuns;
        if (typeof flag === 'boolean') {
            return flag;
        }
        return AIEngineBase.VIRTUAL_COMPOSITE_DRIVER_CLASSES.has(driverClass.trim().toLowerCase());
    }

    /**
     * Gets the active cost configuration for a specific model and vendor combination.
     *
     * ## Why `usageKind` matters
     * Without it the effective key is `(Model, Vendor, ProcessingType)`, which structurally cannot
     * represent a model that bills in two measures — per-image output alongside per-token prompt,
     * say. The most-recently-started row wins, so which measure you get is a sort-order coin flip,
     * and the mismatch is only noticed downstream where the run is refused rather than priced.
     * Passing the measure the run actually recorded makes the choice deterministic.
     *
     * The measure is resolved through the cost row's `UnitTypeID` into the cached
     * `ModelPriceUnitTypes`, whose `UsageType` is the denormalised name CodeGen puts on the view.
     * `AIModelCost` deliberately carries NO usage-type column of its own: it would be a second copy
     * of a derivable fact, and nothing would arbitrate a row claiming `Seconds` while its unit type
     * says `Tokens` — which is precisely the comparison this method exists to make trustworthy.
     * Both lookups are in-memory over already-loaded caches, so single-sourcing costs nothing.
     *
     * @param modelID - The ID of the AI model
     * @param vendorID - The ID of the vendor
     * @param processingType - 'Realtime' or 'Batch' (defaults to 'Realtime')
     * @param usageKind - The base measure the run recorded. When supplied, rows priced in any other
     *                    measure are excluded outright rather than deprioritised: picking a token
     *                    row for a run measured in seconds cannot produce an honest cost, so no row
     *                    (and a logged refusal) is the correct answer. Omit to keep the historical
     *                    measure-blind behaviour.
     * @returns The active MJAIModelCostEntity or null if none found
     */
    public GetActiveModelCost(
        modelID: string,
        vendorID: string,
        processingType: 'Realtime' | 'Batch' = 'Realtime',
        usageKind?: ModelUsageUnitKind
    ): MJAIModelCostEntity | null {
        const now = new Date();
        const activeCosts = this._modelCosts.filter(cost =>
            UUIDsEqual(cost.ModelID, modelID) &&
            UUIDsEqual(cost.VendorID, vendorID) &&
            cost.ProcessingType === processingType &&
            cost.Status === 'Active' &&
            (!cost.StartedAt || new Date(cost.StartedAt) <= now) &&
            (!cost.EndedAt || new Date(cost.EndedAt) > now) &&
            (usageKind === undefined || this.CostRowUsageKind(cost) === usageKind)
        );

        // If multiple active costs exist, return the most recently started one
        if (activeCosts.length > 0) {
            return activeCosts.sort((a, b) => {
                const aStart = a.StartedAt ? new Date(a.StartedAt).getTime() : 0;
                const bStart = b.StartedAt ? new Date(b.StartedAt).getTime() : 0;
                return bStart - aStart;
            })[0];
        }

        return null;
    }

    /**
     * Prices a model execution from its reported usage, whatever measure that usage is in.
     *
     * This is the costing surface for callers that hold a result but no `MJ: AI Prompt Runs` row —
     * transcription and image actions, downstream applications, anything invoking a provider
     * directly. Prompt runs get the same math automatically when they save.
     *
     * Returns null, having logged why, when the model has no active cost row, when its unit type
     * has no registered driver, or when the driver prices a different measure than the usage
     * reports. A null is "we do not know what this cost" — never treat it as zero, which would
     * quietly report paid work as free.
     *
     * @param modelID The model that ran
     * @param vendorID The vendor that served it — pricing is per model AND vendor
     * @param usage Usage as reported by the provider
     * @param processingType 'Realtime' or 'Batch' (defaults to 'Realtime')
     */
    public CalculateModelCost(
        modelID: string,
        vendorID: string,
        usage: ModelUsage,
        processingType: 'Realtime' | 'Batch' = 'Realtime'
    ): { cost: number; currency: string } | null {
        // The measure is established BEFORE a cost row is chosen, so the row can be selected by it.
        // Resolving in the other order lets a model with rows in two measures hand back whichever
        // sorted first and then refuse it downstream — a coin flip reported as a pricing gap.

        // Units without a kind name nothing to price them in. Falling through would treat them as
        // Tokens and price the (zero) token counts, returning a cost of 0 for work that was billed.
        if (usage.unitKind == null && ((usage.inputUnits ?? 0) > 0 || (usage.outputUnits ?? 0) > 0)) {
            LogError(
                `Model ${modelID} / Vendor ${vendorID} reported continuous units with no unitKind; refusing to price ` +
                `them. Build usage with ModelUsage.ForMedia(), which always sets it.`
            );
            return null;
        }

        const usageKind = usage.unitKind ?? 'Tokens';

        // Units declared against the Tokens measure are a contradiction: token counts live in the
        // token fields, so units here mean the caller measured something else and mislabelled it.
        // Pricing would select a token row, match measures, and cost the (zero) token buckets — a
        // confident $0 against billed work. Less reachable than the prompt-run path, which gets
        // 'Tokens' from a column default rather than from a hand-built ModelUsage, but the same
        // defect, so it refuses in the same way.
        if (usageKind === 'Tokens' && ((usage.inputUnits ?? 0) > 0 || (usage.outputUnits ?? 0) > 0)) {
            LogError(
                `Model ${modelID} / Vendor ${vendorID} reported ${usage.inputUnits ?? 0} input / ` +
                `${usage.outputUnits ?? 0} output units against the Tokens measure, which counts tokens; refusing ` +
                `to price it. Build usage with ModelUsage.ForMedia(kind, ...) so the measure matches the quantity.`
            );
            return null;
        }

        // The mirror of the check above, and the same defect through the other side: a kind with
        // no quantity. `ShouldCalculateCost` is satisfied by token counts alone, so a run that
        // names `Seconds` but reports zero seconds passes every check above, normalizes to
        // {input: 0, output: 0}, and persists Cost = 0 — writing "free" for work that was billed,
        // which is exactly what the units-without-a-kind guard exists to prevent.
        if (usageKind !== 'Tokens' && (usage.inputUnits ?? 0) === 0 && (usage.outputUnits ?? 0) === 0) {
            LogError(
                `Model ${modelID} / Vendor ${vendorID} reported usage in ${usageKind} but no unit quantity; refusing ` +
                `to price it rather than record a cost of 0. Set inputUnits/outputUnits, or leave unitKind unset.`
            );
            return null;
        }

        const activeCost = this.GetActiveModelCost(modelID, vendorID, processingType, usageKind);
        if (!activeCost) {
            if (!this.IsVirtualCompositeModelVendor(modelID, vendorID)) {
                LogError(
                    `No active ${processingType} cost configuration priced in ${usageKind} for Model: ${modelID}, ` +
                    `Vendor: ${vendorID}`
                );
            }
            return null;
        }

        const calculator = this.GetPriceCalculator(activeCost);
        if (!calculator) {
            return null;
        }

        // Belt-and-braces after a kind-filtered selection: the filter reads the cost row's usage
        // type, this compares the DRIVER's measure, so a unit type whose usage type and driver
        // disagree is caught here rather than mispriced.
        if (calculator.UnitKind !== usageKind) {
            LogError(
                `Cost row for Model ${modelID} / Vendor ${vendorID} is priced in ${calculator.UnitKind} but the run ` +
                `reported usage in ${usageKind}; refusing to price it. Correct the cost row's unit type.`
            );
            return null;
        }

        const normalized: NormalizedUsage = usageKind === 'Tokens'
            ? {
                input: usage.promptTokens ?? 0,
                output: usage.completionTokens ?? 0,
                cacheRead: usage.cacheReadTokens ?? 0,
                cacheWrite: usage.cacheWriteTokens ?? 0
              }
            : { input: usage.inputUnits ?? 0, output: usage.outputUnits ?? 0 };

        return { cost: calculator.CalculateCost(activeCost, normalized), currency: activeCost.Currency };
    }

    /**
     * The base measure a cost row prices in, resolved through its price unit type.
     *
     * Null when the row's `UnitTypeID` is not in the loaded catalog — a stale cache or a deleted row.
     * Callers must treat that as "unknown measure" and refuse, never as `Tokens`: a cost row whose
     * unit type cannot be resolved cannot be priced, and defaulting is how seconds get charged at a
     * per-million-tokens rate.
     */
    public CostRowUsageKind(cost: MJAIModelCostEntity): string | null {
        this.ensureModelPriceUnitTypesIndex();
        const priceUnitType = cost?.UnitTypeID ? this._modelPriceUnitTypesByID!.get(NormalizeUUID(cost.UnitTypeID)) : undefined;
        // `UsageType` is the denormalized name CodeGen adds to the view for the UsageTypeID foreign
        // key, so this needs no third lookup into the usage-type catalog.
        return priceUnitType?.UsageType ?? null;
    }

    /**
     * Resolves the price unit type driver a cost row is priced by, logging and returning null when
     * the row points at a unit type this deployment has no calculator for.
     */
    public GetPriceCalculator(activeCost: MJAIModelCostEntity): BasePriceUnitType | null {
        this.ensureModelPriceUnitTypesIndex();
        const priceUnitType = activeCost?.UnitTypeID ? this._modelPriceUnitTypesByID!.get(NormalizeUUID(activeCost.UnitTypeID)) : undefined;
        if (!priceUnitType) {
            LogError(`Price unit type not found: ${activeCost.UnitTypeID}`);
            return null;
        }

        // TryCreateInstance, never CreateInstance: the latter FALLS BACK to `new BasePriceUnitType()`
        // for an unregistered key, so `if (!calculator)` was a dead branch that installed a hollow
        // object whose CalculateNormalizedCost is `undefined` — a TypeError thrown later from inside
        // the cost math instead of an honest "no driver for this unit type" here. `BasePriceUnitType`
        // is additionally marked `@RequiresSubclass()`, so the fallback is refused at the factory;
        // this call site reports it rather than throwing, because a missing driver is a data problem
        // to be logged and skipped, not an invariant break.
        // The row is passed as a constructor argument so a driver CAN be configured by data rather
        // than by code — `LinearPriceUnitType` reads its measure and divisor straight off it, which
        // is what lets a new linear billing unit ship as one seeded row. Inert for every hardcoded
        // driver, and for any subclass outside this repo, since extra arguments are ignored.
        const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<BasePriceUnitType>(
            BasePriceUnitType,
            priceUnitType.DriverClass,
            priceUnitType
        );
        if (!resolution.Resolved || !resolution.Instance) {
            LogError(
                `Price unit type '${priceUnitType.Name}' names driver class '${priceUnitType.DriverClass}', which is ` +
                `not registered; runs priced by it cannot be costed. ${resolution.Reason ?? ''}`.trim()
            );
            return null;
        }
        return resolution.Instance;
    }


    public get Agents(): MJAIAgentEntityExtended[] {
        return this.GetConfigData<MJAIAgentEntityExtended>('_agents');
    }

    /**
     * The agents this user may read, or none: `Agents` throws {@link PermissionConstrainedError} when the engine could not
     * load them for the current user, which is right for code that needs them and wrong for a screen that must keep rendering
     * (a conversation, a mention picker, a task's agent name) for a user who holds no read on MJ: AI Agents. Such code reads
     * this instead and gets an empty list, the same way `IsPermissionConstrained` tells it to.
     */
    public get ReadableAgents(): MJAIAgentEntityExtended[] {
        try {
            return this.Agents;
        } catch (error) {
            if (error instanceof PermissionConstrainedError) return [];
            throw error;
        }
    }

    public get AgentRelationships(): MJAIAgentRelationshipEntity[] {
        return this.GetConfigData<MJAIAgentRelationshipEntity>('_agentRelationships');
    }

    /**
     * Returns the sub-agents for a given agent ID, optionally filtering by status.
     * Includes both child agents (ParentID relationship) and related agents (AgentRelationships).
     *
     * @param agentID - The ID of the parent agent to get sub-agents for
     * @param status - Optional status to filter sub-agents by (e.g., 'Active', 'Inactive'). If not provided, all sub-agents are returned.
     * @param relationshipStatus - Optional status to filter agent relationships by. Defaults to 'Active' if not provided.
     * @returns MJAIAgentEntityExtended[] - Array of sub-agent entities matching the criteria (deduplicated by ID).
     * @memberof
     */
    /**
     * Resolves effective `MJAIAgentRelationshipEntity` rows for `agentID` along its `BaseAgentID`
     * inheritance chain (root -> leaf, keyed by `SubAgentID`).
     *
     * - On derived hops without `allowWidenFromBase: true`, only vetoes (`Status !== relStatus`) or
     *   narrowing overrides on already-inherited `SubAgentID`s are applied (`MessageMode` via min rank,
     *   `MaxMessages` via `Math.min`, `SubAgentContextPaths` via glob intersection); net-new
     *   `SubAgentID` rows are ignored.
     * - On derived hops with `allowWidenFromBase: true`, active rows may add net-new `SubAgentID`s
     *   and rebase per-relationship bounds.
     */
    public GetEffectiveAgentRelationships(
        agentID: string,
        relationshipStatus?: MJAIAgentRelationshipEntity['Status']
    ): MJAIAgentRelationshipEntity[] {
        this.ensureAgentsIndex();
        this.ensureAgentRelationshipsIndex();

        const chain = this.GetAgentInheritanceChain(agentID);
        const relStatus = relationshipStatus ?? 'Active';
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: NormalizeUUID(a.ID),
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : [{ id: NormalizeUUID(agentID), canWiden: false }];

        const parsePaths = (raw: string | null | undefined): string[] | null => {
            if (!raw || raw.trim().length === 0) return null;
            try {
                const parsed: unknown = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string')) {
                    return parsed;
                }
            } catch {
                // Non-JSON legacy value treated as unset
            }
            return null;
        };

        const effectiveBySubId = new Map<string, MJAIAgentRelationshipEntity>();
        for (let idx = 0; idx < nodes.length; idx++) {
            const { id: normChainAgentId, canWiden } = nodes[idx];
            const isRoot = idx === 0;
            const rawRelationships = this._agentRelationshipsByAgentID!.get(normChainAgentId) ?? [];
            for (const ar of rawRelationships) {
                if (!ar.SubAgentID) continue;
                const normSubId = NormalizeUUID(ar.SubAgentID);
                if (ar.Status !== relStatus) {
                    effectiveBySubId.delete(normSubId);
                    continue;
                }
                const prev = effectiveBySubId.get(normSubId);
                if (!prev) {
                    if (isRoot || canWiden) {
                        effectiveBySubId.set(normSubId, ar);
                    }
                    continue;
                }
                if (canWiden) {
                    effectiveBySubId.set(normSubId, ar);
                    continue;
                }
                // Narrow per-relationship bounds without mutating cached entity instances
                const narrowedMsgMode: MJAIAgentRelationshipEntity['MessageMode'] =
                    AGENT_MESSAGE_MODE_RANK[ar.MessageMode] < AGENT_MESSAGE_MODE_RANK[prev.MessageMode]
                        ? ar.MessageMode
                        : prev.MessageMode;
                const narrowedMaxMessages: number | null =
                    typeof prev.MaxMessages === 'number' && typeof ar.MaxMessages === 'number'
                        ? Math.min(prev.MaxMessages, ar.MaxMessages)
                        : typeof ar.MaxMessages === 'number'
                          ? ar.MaxMessages
                          : prev.MaxMessages;
                const prevCtx = parsePaths(prev.SubAgentContextPaths);
                const nextCtx = parsePaths(ar.SubAgentContextPaths);
                const narrowedCtx = IntersectPayloadPathSets(prevCtx, nextCtx);
                const narrowed = Object.create(ar) as MJAIAgentRelationshipEntity;
                Object.defineProperty(narrowed, 'MessageMode', { value: narrowedMsgMode, enumerable: true, configurable: true });
                Object.defineProperty(narrowed, 'MaxMessages', { value: narrowedMaxMessages, enumerable: true, configurable: true });
                if (narrowedCtx !== null) {
                    Object.defineProperty(narrowed, 'SubAgentContextPaths', {
                        value: JSON.stringify(narrowedCtx),
                        enumerable: true,
                        configurable: true,
                    });
                }
                effectiveBySubId.set(normSubId, narrowed);
            }
        }

        return Array.from(effectiveBySubId.values());
    }

    public GetSubAgents(
        agentID: string,
        status?: MJAIAgentEntityExtended['Status'],
        relationshipStatus?: MJAIAgentRelationshipEntity['Status']
    ): MJAIAgentEntityExtended[] {
        this.ensureAgentsIndex();
        this.ensureAgentRelationshipsIndex();

        const chain = this.GetAgentInheritanceChain(agentID);
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: NormalizeUUID(a.ID),
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : [{ id: NormalizeUUID(agentID), canWiden: false }];
        const relStatus = relationshipStatus ?? 'Active';

        // Accumulate root -> leaf: derived hops without allowWidenFromBase can only subset/veto
        // inherited sub-agents; derived hops with allowWidenFromBase: true may add net-new sub-agents.
        const subAgentsById = new Map<string, MJAIAgentEntityExtended>();

        for (let idx = 0; idx < nodes.length; idx++) {
            const { id: normChainAgentId, canWiden } = nodes[idx];
            const isRoot = idx === 0;

            // 1. Structural child agents (ParentID relationship)
            if (isRoot || canWiden) {
                const rawChildAgents = this._childAgentsByParentID!.get(normChainAgentId) ?? [];
                const childAgents = status ? rawChildAgents.filter(a => a.Status === status) : rawChildAgents;
                for (const child of childAgents) {
                    const normChildId = NormalizeUUID(child.ID);
                    if (!subAgentsById.has(normChildId)) {
                        subAgentsById.set(normChildId, child);
                    }
                }
            }

            // 2. Explicit AIAgentRelationship rows (non-matching status vetoes; active adds only on root or allowWidenFromBase)
            const rawRelationships = this._agentRelationshipsByAgentID!.get(normChainAgentId) ?? [];
            for (const ar of rawRelationships) {
                if (!ar.SubAgentID) continue;
                const normSubId = NormalizeUUID(ar.SubAgentID);
                if (ar.Status !== relStatus) {
                    subAgentsById.delete(normSubId);
                    continue;
                }
                if (!isRoot && !canWiden && !subAgentsById.has(normSubId)) {
                    continue;
                }
                const subAgent = this._agentsByID!.get(normSubId);
                if (subAgent && (!status || subAgent.Status === status)) {
                    subAgentsById.set(normSubId, subAgent);
                }
            }
        }

        return Array.from(subAgentsById.values());
    }

    /**
     * Resolves the `BaseAgentID` prototype inheritance chain for `agentId`, ordered from
     * outermost prototype root down to the agent itself: `[rootAgent, ..., leafAgent]`.
     *
     * Cycle-safe and bounded to `MAX_AGENT_INHERITANCE_DEPTH` (5 hops, up to 6 nodes).
     * Memoized per loaded `_agents` snapshot.
     */
    public GetAgentInheritanceChain(agentId: string): MJAIAgentEntityExtended[] {
        if (!agentId) {
            return [];
        }
        this.ensureAgentsIndex();
        const normId = NormalizeUUID(agentId);
        const cached = this._agentInheritanceChainCache.get(normId);
        if (cached) {
            return cached.slice();
        }

        const leaf = this._agentsByID!.get(normId);
        if (!leaf) {
            return [];
        }

        const chainFromLeaf: MJAIAgentEntityExtended[] = [leaf];
        const visited = new UUIDSet([leaf.ID]);
        let currentBaseId = leaf.BaseAgentID;
        let hops = 0;

        while (currentBaseId && hops < MAX_AGENT_INHERITANCE_DEPTH) {
            if (visited.Has(currentBaseId)) {
                break;
            }
            visited.Add(currentBaseId);
            const baseAgent = this._agentsByID!.get(NormalizeUUID(currentBaseId));
            if (!baseAgent) {
                break;
            }
            chainFromLeaf.push(baseAgent);
            currentBaseId = baseAgent.BaseAgentID;
            hops++;
        }

        const ordered = chainFromLeaf.reverse();
        this._agentInheritanceChainCache.set(normId, ordered);
        return ordered.slice();
    }

    /**
     * Returns the top-level prototype root agent (`BaseAgentID == null`) for `agentId`,
     * or the agent itself if it is already a root agent.
     */
    public GetRootAgent(agentId: string): MJAIAgentEntityExtended | undefined {
        const chain = this.GetAgentInheritanceChain(agentId);
        return chain.length > 0 ? chain[0] : undefined;
    }

    /**
     * Resolves the effective `UserPolicySettingsSchema` declared in `AIAgent.Configuration`
     * for `agentId`, walking up its `BaseAgentID` prototype inheritance chain (`root -> leaf`)
     * so derived/instance agents inherit their base agent's schema unless overridden.
     *
     * If no node on the `BaseAgentID` chain declares a schema and the root has a `ParentID`,
     * walks up `ParentID` (cycle-safe, bounded by `MAX_AGENT_INHERITANCE_DEPTH`) as a fallback.
     */
    public GetEffectiveAgentUserPolicySettingsSchema(
        agentId: string | null | undefined
    ): AgentUserPolicySettingsSchema | null {
        if (!agentId) {
            return null;
        }
        const chain = this.GetAgentInheritanceChain(agentId);
        if (chain.length === 0) {
            return null;
        }
        const fromBaseChain = ResolveAgentUserPolicySettingsSchemaFromChain(chain);
        if (fromBaseChain) {
            return fromBaseChain;
        }
        const parentChain = this.resolveParentIdFallbackChain(chain[0]);
        if (parentChain.length === 0) {
            return null;
        }
        return ResolveAgentUserPolicySettingsSchemaFromChain(parentChain);
    }

    private resolveParentIdFallbackChain(rootAgent: MJAIAgentEntityExtended): MJAIAgentEntityExtended[] {
        if (!rootAgent.ParentID) {
            return [];
        }
        this.ensureAgentsIndex();
        const chainFromChild: MJAIAgentEntityExtended[] = [];
        const visited = new UUIDSet([rootAgent.ID]);
        let currentParentId: string | null = rootAgent.ParentID;
        let hops = 0;

        while (currentParentId && hops < MAX_AGENT_INHERITANCE_DEPTH) {
            if (visited.Has(currentParentId)) {
                break;
            }
            visited.Add(currentParentId);
            const parentAgent = this._agentsByID!.get(NormalizeUUID(currentParentId));
            if (!parentAgent) {
                break;
            }
            chainFromChild.push(parentAgent);
            currentParentId = parentAgent.ParentID;
            hops++;
        }
        return chainFromChild.reverse();
    }

    /**
     * Builds the root-to-leaf inheritance chain for an already-provided `MJAIAgentEntityExtended`
     * instance, keeping `agent` itself as the leaf so caller-supplied in-memory field overrides
     * (such as tests cloning a cached agent with different `AcceptsSkills` / `SkillActivationMode`)
     * are never shadowed by the cached copy in `_agents`.
     */
    private resolveInheritanceNodesForAgent(agent: MJAIAgentEntityExtended): MJAIAgentEntityExtended[] {
        if (!agent.BaseAgentID) {
            return [agent];
        }
        const ancestors = this.GetAgentInheritanceChain(agent.BaseAgentID).filter(
            (a) => !UUIDsEqual(a.ID, agent.ID)
        );
        return [...ancestors, agent];
    }

    /**
     * Walks up the `AIAgentCategory.ParentID` hierarchy cycle-safely and returns
     * `[rootCategory, ..., directCategory]` so defaults can merge root -> leaf.
     */
    private resolveCategoryChain(categoryId: string | null): MJAIAgentCategoryEntity[] {
        if (!categoryId) {
            return [];
        }
        const categoriesById = IndexByUUID(this.AgentCategories);
        const chain: MJAIAgentCategoryEntity[] = [];
        const visited = new UUIDSet();
        let currentId: string | null = categoryId;
        while (currentId && !visited.Has(currentId)) {
            visited.Add(currentId);
            const cat = categoriesById.Get(currentId);
            if (!cat) {
                break;
            }
            chain.push(cat);
            currentId = cat.ParentID ?? null;
        }
        return chain.reverse();
    }

    /**
     * Resolves effective scalar properties, 3-table `IAgentConfiguration` cascade
     * (`Instance -> BaseAgent Chain -> Category -> Parent Categories -> AgentType -> System Default`),
     * and deep-merged `TypeConfiguration` / `AgentTypePromptParams`.
     *
     * Dual-reads `Configuration` JSON with seamless fallback to deprecated legacy columns,
     * and enforces narrow-only security invariants monotonically down the chain.
     */
    public ResolveEffectiveAgentProperties(
        agentOrId: string | MJAIAgentEntityExtended
    ): EffectiveAgentProperties {
        const leaf = typeof agentOrId === 'string' ? this.GetAgentByID(agentOrId) : agentOrId;
        const nodes: MJAIAgentEntityExtended[] = leaf ? this.resolveInheritanceNodesForAgent(leaf) : [];
        const root = nodes[0];
        const nodeConfigs: Array<IAgentConfiguration | null> = nodes.map((n) =>
            ParseAgentConfiguration(n.Configuration)
        );

        const nearestNonNull = <T>(picker: (a: MJAIAgentEntityExtended, cfg: IAgentConfiguration | null) => T | null | undefined): T | null => {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const v = picker(nodes[i], nodeConfigs[i]);
                if (v !== null && v !== undefined && (typeof v !== 'string' || v.trim().length > 0)) {
                    return v;
                }
            }
            return null;
        };

        // 1. AgentType default layer (lowest metadata tier: legacy 7 columns merged under DefaultAgentConfiguration JSON)
        // Keep EVERY default tier individually in `orderedDefaultLayers` so narrow-only security
        // invariants and cumulative `helperPlugins` are folded monotonically across
        // AgentType -> rootCategory -> ... -> directCategory -> rootAgent -> ... -> leafAgent
        // (child categories or `{"execution": null}` can NEVER loosen an earlier tier!).
        const effectiveTypeId = nearestNonNull((a) => a.TypeID);
        const agentType = effectiveTypeId
            ? this.AgentTypes.find((at) => UUIDsEqual(at.ID, effectiveTypeId))
            : undefined;
        const orderedDefaultLayers: IAgentConfiguration[] = [];
        let defaultsLayer: IAgentConfiguration = {};
        if (agentType) {
            const typeLegacy = BuildAgentTypeConfigurationFromLegacyFields(agentType);
            const typeJson = ParseAgentConfiguration(agentType.DefaultAgentConfiguration);
            const typeLayer = DeepMergeAgentConfigurations(typeLegacy, typeJson);
            if (Object.keys(typeLayer).length > 0) {
                orderedDefaultLayers.push(typeLayer);
                defaultsLayer = DeepMergeAgentConfigurations(defaultsLayer, typeLayer);
            }
        }

        // 2. Category chain layers (rootAgent's categories -> ... -> leafAgent's categories).
        // Keep EVERY ancestor and leaf category in `orderedDefaultLayers` so narrow-only policies
        // from any ancestor's category can never be dropped, while deduplicating `defaultsLayer`
        // by keeping the LAST occurrence of each category ID so the leaf's own category chain
        // takes precedence for overridable keys (e.g., leaf in parent P under base in child C) (R3-8).
        const orderedCatEntries: Array<{ id: string; json: IAgentConfiguration }> = [];
        for (const node of nodes) {
            if (!node.CategoryID) {
                continue;
            }
            const nodeCategoryChain = this.resolveCategoryChain(node.CategoryID);
            for (const cat of nodeCategoryChain) {
                const catJson = ParseAgentConfiguration(cat.DefaultConfiguration);
                if (catJson) {
                    orderedCatEntries.push({ id: cat.ID, json: catJson });
                }
            }
        }
        const seenForNarrow = new UUIDSet();
        for (const entry of orderedCatEntries) {
            if (!seenForNarrow.Has(entry.id)) {
                seenForNarrow.Add(entry.id);
                orderedDefaultLayers.push(entry.json);
            }
        }
        const lastIndexByCatId = new Map<string, number>();
        for (let i = 0; i < orderedCatEntries.length; i++) {
            lastIndexByCatId.set(NormalizeUUID(orderedCatEntries[i].id), i);
        }
        for (let i = 0; i < orderedCatEntries.length; i++) {
            if (lastIndexByCatId.get(NormalizeUUID(orderedCatEntries[i].id)) === i) {
                defaultsLayer = DeepMergeAgentConfigurations(defaultsLayer, orderedCatEntries[i].json);
            }
        }

        // Helper for nearest non-null value across agent chain (JSON first, then legacy) falling back to defaultsLayer
        const nearestOrDefault = <T>(
            nodePicker: (a: MJAIAgentEntityExtended, cfg: IAgentConfiguration | null) => T | null | undefined,
            defaultValue: T | null | undefined
        ): T | null => {
            const fromNodes = nearestNonNull(nodePicker);
            if (fromNodes !== null) {
                return fromNodes;
            }
            if (defaultValue !== null && defaultValue !== undefined && (typeof defaultValue !== 'string' || defaultValue.trim().length > 0)) {
                return defaultValue;
            }
            return null;
        };

        // Strictest Isolation wins down the chain unconditionally (NEVER loosened even with allowWidenFromBase):
        // Container (3) > Process (2) > Worker (1) > InProcess (0)
        let effectiveIsolation: MJAIAgentEntity['Isolation'] = 'InProcess';
        for (const node of nodes) {
            const iso = node.Isolation ?? 'InProcess';
            if ((AGENT_ISOLATION_RANK[iso] ?? 0) > (AGENT_ISOLATION_RANK[effectiveIsolation] ?? 0)) {
                effectiveIsolation = iso;
            }
        }

        const canWidenAt = (index: number): boolean =>
            index > 0 && nodeConfigs[index]?.allowWidenFromBase === true;

        // AcceptsSkills: rebase-aware narrow-only fold (None: 0 < Limited: 1 < All: 2).
        const effectiveAcceptsSkills: MJAIAgentEntity['AcceptsSkills'] = FoldRebaseAwareChain({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: root?.AcceptsSkills ?? 'None',
            GetNodeValue: (node) => node.AcceptsSkills ?? undefined,
            Narrow: (acc, next) =>
                (AGENT_ACCEPTS_SKILLS_RANK[next] ?? 0) < (AGENT_ACCEPTS_SKILLS_RANK[acc] ?? 0) ? next : acc,
        });

        // SkillActivationMode: rebase-aware narrow-only fold across AgentType -> Categories -> BaseAgent Chain -> Agent
        // (RequestedOnly: 0 < Auto: 1). On derived rows, untouched SQL default 'RequestedOnly' (no JSON key) inherits.
        let seedSkillMode: MJAIAgentEntity['SkillActivationMode'] | null = null;
        const narrowSkillMode = (
            acc: MJAIAgentEntity['SkillActivationMode'] | null,
            val: MJAIAgentEntity['SkillActivationMode'] | null | undefined
        ): MJAIAgentEntity['SkillActivationMode'] | null => {
            if (val == null) return acc;
            if (acc === null || (AGENT_SKILL_ACTIVATION_RANK[val] ?? 0) < (AGENT_SKILL_ACTIVATION_RANK[acc] ?? 0)) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedSkillMode = narrowSkillMode(seedSkillMode, layer.skills?.activationMode);
        }
        if (nodes.length > 0) {
            seedSkillMode = narrowSkillMode(seedSkillMode, nodeConfigs[0]?.skills?.activationMode);
            seedSkillMode = narrowSkillMode(seedSkillMode, nodes[0].SkillActivationMode);
        }
        const resolvedSkillActivationMode: MJAIAgentEntity['SkillActivationMode'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['SkillActivationMode'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedSkillMode,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = cfg?.skills?.activationMode ?? null;
                    const legacy = node.SkillActivationMode ?? null;
                    if (canWidenAt(idx)) {
                        if (explicit != null) return explicit;
                        return legacy != null && legacy !== 'RequestedOnly' ? legacy : undefined;
                    }
                    if (explicit != null && legacy != null) {
                        return (AGENT_SKILL_ACTIVATION_RANK[legacy] ?? 0) < (AGENT_SKILL_ACTIVATION_RANK[explicit] ?? 0)
                            ? legacy
                            : explicit;
                    }
                    if (explicit != null) return explicit;
                    const isNonInstantiableDerived =
                        Boolean(node.BaseAgentID) && (node.InstantiationMode ?? 'None') === 'None';
                    if (legacy != null && (legacy !== 'RequestedOnly' || !isNonInstantiableDerived)) {
                        return legacy;
                    }
                    return undefined;
                },
                Narrow: (acc, next) => narrowSkillMode(acc, next),
            }) ?? 'RequestedOnly';

        // ModelSelectionMode: if leaf owns active prompts AND explicitly configured its mode (or is not a
        // non-instantiable derived instance carrying the untouched SQL default 'Agent Type'), use leaf's mode;
        // otherwise inherit from the nearest prompt-owning ancestor (or root), falling back to category/type default.
        const activePromptAgentIds = new UUIDSet(
            this._agentPrompts.filter(ap => ap.Status === 'Active').map(ap => ap.AgentID)
        );
        const leafHasOwnPrompts = leaf ? activePromptAgentIds.Has(leaf.ID) : false;
        const leafExplicitModelMode = nodes.length > 0 ? nodeConfigs[nodes.length - 1]?.execution?.modelSelectionMode : null;
        const leafIsNonInstantiableDerived =
            Boolean(leaf?.BaseAgentID) && (leaf?.InstantiationMode ?? 'None') === 'None';
        const leafHasUntouchedDefaultModelMode =
            leafExplicitModelMode == null && leafIsNonInstantiableDerived && leaf?.ModelSelectionMode === 'Agent Type';
        const leafModelMode = leafExplicitModelMode ?? leaf?.ModelSelectionMode;
        let effectiveModelSelectionMode: MJAIAgentEntity['ModelSelectionMode'] =
            leafModelMode ?? defaultsLayer.execution?.modelSelectionMode ?? 'Agent Type';
        if ((!leafHasOwnPrompts || leafHasUntouchedDefaultModelMode) && nodes.length > 1) {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const candidate = nodes[i];
                if (i === nodes.length - 1 && leafHasUntouchedDefaultModelMode) {
                    continue;
                }
                if (activePromptAgentIds.Has(candidate.ID)) {
                    effectiveModelSelectionMode =
                        nodeConfigs[i]?.execution?.modelSelectionMode ??
                        candidate.ModelSelectionMode ??
                        defaultsLayer.execution?.modelSelectionMode ??
                        'Agent Type';
                    break;
                }
            }
        }

        // Deep-merge TypeConfiguration root -> leaf; strip `instantiation` from non-instantiable leaves
        let mergedTypeConfig: AgentConfigJsonObject | null = null;
        for (const node of nodes) {
            const parsed = ParseAgentConfigJsonObject(node.TypeConfiguration);
            if (parsed) {
                mergedTypeConfig = mergedTypeConfig
                    ? DeepMergeAgentConfigObjects(mergedTypeConfig, parsed)
                    : { ...parsed };
            }
        }
        if (mergedTypeConfig && leaf && leaf.BaseAgentID && (leaf.InstantiationMode ?? 'None') === 'None') {
            delete mergedTypeConfig['instantiation'];
        }

        // Deep-merge AgentTypePromptParams (category/type promptDefaults beneath root -> leaf),
        // enforcing narrow-only gates (`enableHandoff: false`, `enableTaskGraphs: false`) unless `canWidenAt(i)`.
        let mergedPromptParams: AgentConfigJsonObject | null = null;
        const lockedPromptGates = new Map<string, boolean>();
        const trackPromptGates = (obj: AgentConfigJsonObject | null, allowRebase: boolean): void => {
            if (!obj) return;
            for (const gate of NARROW_ONLY_PROMPT_PARAM_GATES) {
                if (typeof obj[gate] === 'boolean') {
                    if (allowRebase) {
                        lockedPromptGates.set(gate, obj[gate] as boolean);
                    } else if (obj[gate] === false) {
                        lockedPromptGates.set(gate, false);
                    } else if (!lockedPromptGates.has(gate)) {
                        lockedPromptGates.set(gate, true);
                    }
                }
            }
        };
        if (defaultsLayer.promptDefaults && Object.keys(defaultsLayer.promptDefaults).length > 0) {
            mergedPromptParams = ParseAgentConfigJsonObject(JSON.stringify(defaultsLayer.promptDefaults));
            trackPromptGates(mergedPromptParams, false);
        }
        for (let i = 0; i < nodes.length; i++) {
            const parsed = ParseAgentConfigJsonObject(nodes[i].AgentTypePromptParams);
            if (parsed) {
                mergedPromptParams = mergedPromptParams
                    ? DeepMergeAgentConfigObjects(mergedPromptParams, parsed)
                    : { ...parsed };
                trackPromptGates(parsed, canWidenAt(i));
            }
        }
        if (mergedPromptParams) {
            for (const gate of NARROW_ONLY_PROMPT_PARAM_GATES) {
                if (lockedPromptGates.get(gate) === false) {
                    mergedPromptParams[gate] = false;
                }
            }
        }

        // RequirePlanMode: rebase-aware monotonic OR across default layers + root -> leaf
        const seedRequirePlanMode =
            orderedDefaultLayers.some((l) => l.execution?.requirePlanMode === true) ||
            (nodes.length > 0 &&
                (nodeConfigs[0]?.execution?.requirePlanMode === true || nodes[0].RequirePlanMode === true));
        const effectiveRequirePlanMode = FoldRebaseAwareChain<MJAIAgentEntityExtended, boolean>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedRequirePlanMode,
            GetNodeValue: (node, cfg, idx) => {
                const explicit = cfg?.execution?.requirePlanMode;
                const legacy = node.RequirePlanMode;
                if (canWidenAt(idx)) {
                    if (typeof explicit === 'boolean') return explicit;
                    return legacy === true ? true : undefined;
                }
                if (explicit === true || legacy === true) return true;
                if (typeof explicit === 'boolean') return explicit;
                return undefined;
            },
            Narrow: (acc, next) => acc || next,
        });

        // SupportsPlanMode: rebase-aware monotonic AND across default layers + root -> leaf
        const seedSupportsPlanMode =
            orderedDefaultLayers.some((l) => l.execution?.supportsPlanMode === false)
                ? false
                : nodes.length > 0
                    ? nodeConfigs[0]?.execution?.supportsPlanMode !== false && nodes[0].SupportsPlanMode !== false
                    : (defaultsLayer.execution?.supportsPlanMode ?? true);
        const effectiveSupportsPlanMode = FoldRebaseAwareChain<MJAIAgentEntityExtended, boolean>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedSupportsPlanMode,
            GetNodeValue: (node, cfg, idx) => {
                const explicit = cfg?.execution?.supportsPlanMode;
                const legacy = node.SupportsPlanMode;
                if (canWidenAt(idx)) {
                    if (typeof explicit === 'boolean') return explicit;
                    return legacy === false ? false : undefined;
                }
                if (explicit === false || legacy === false) return false;
                if (typeof explicit === 'boolean') return explicit;
                return undefined;
            },
            Narrow: (acc, next) => acc && next,
        });

        // SearchScopeAccess: rebase-aware narrow-only fold (`All: 2 > Assigned: 1 > None: 0`)
        let seedSearchAccess: MJAIAgentEntity['SearchScopeAccess'] | null = null;
        const narrowSearchAccess = (
            acc: MJAIAgentEntity['SearchScopeAccess'] | null,
            val: MJAIAgentEntity['SearchScopeAccess'] | null | undefined
        ): MJAIAgentEntity['SearchScopeAccess'] | null => {
            if (val == null) return acc;
            if (acc === null || AGENT_SEARCH_SCOPE_ACCESS_RANK[val] < AGENT_SEARCH_SCOPE_ACCESS_RANK[acc]) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedSearchAccess = narrowSearchAccess(seedSearchAccess, layer.scope?.searchScopeAccess);
        }
        if (nodes.length > 0) {
            const explicit0 = nodeConfigs[0]?.scope?.searchScopeAccess ?? null;
            const legacy0 = nodes[0].SearchScopeAccess ?? null;
            if (explicit0 != null && legacy0 != null) {
                const stricter =
                    AGENT_SEARCH_SCOPE_ACCESS_RANK[legacy0] < AGENT_SEARCH_SCOPE_ACCESS_RANK[explicit0]
                        ? legacy0
                        : explicit0;
                seedSearchAccess = narrowSearchAccess(seedSearchAccess, stricter);
            } else {
                const isNonInstantiableDerived0 =
                    Boolean(nodes[0].BaseAgentID) && (nodes[0].InstantiationMode ?? 'None') === 'None';
                const cand0 =
                    explicit0 ?? (legacy0 && (legacy0 !== 'None' || !isNonInstantiableDerived0) ? legacy0 : null);
                seedSearchAccess = narrowSearchAccess(seedSearchAccess, cand0);
            }
        }
        const effectiveSearchScopeAccess: MJAIAgentEntity['SearchScopeAccess'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['SearchScopeAccess'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedSearchAccess,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = cfg?.scope?.searchScopeAccess ?? null;
                    const legacy = node.SearchScopeAccess ?? null;
                    if (canWidenAt(idx)) {
                        if (explicit != null) return explicit;
                        return legacy != null && legacy !== 'None' ? legacy : undefined;
                    }
                    if (explicit != null && legacy != null) {
                        return AGENT_SEARCH_SCOPE_ACCESS_RANK[legacy] < AGENT_SEARCH_SCOPE_ACCESS_RANK[explicit]
                            ? legacy
                            : explicit;
                    }
                    if (explicit != null) return explicit;
                    const isNonInstantiableDerived =
                        Boolean(node.BaseAgentID) && (node.InstantiationMode ?? 'None') === 'None';
                    if (legacy != null && (legacy !== 'None' || !isNonInstantiableDerived)) {
                        return legacy;
                    }
                    return undefined;
                },
                Narrow: (acc, next) => narrowSearchAccess(acc, next),
            }) ?? 'None';

        // ArtifactCreationMode: rebase-aware narrow-only fold ('Never' < 'System Only' < 'Always').
        // Untouched SQL default 'Always' on derived rows (with no JSON override) inherits cleanly.
        let seedArtifactCreationMode: MJAIAgentEntity['ArtifactCreationMode'] | null = null;
        const narrowArtifactMode = (
            acc: MJAIAgentEntity['ArtifactCreationMode'] | null,
            val: MJAIAgentEntity['ArtifactCreationMode'] | null | undefined
        ): MJAIAgentEntity['ArtifactCreationMode'] | null => {
            if (val == null) return acc;
            if (acc === null || AGENT_ARTIFACT_CREATION_MODE_RANK[val] < AGENT_ARTIFACT_CREATION_MODE_RANK[acc]) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedArtifactCreationMode = narrowArtifactMode(seedArtifactCreationMode, layer.artifacts?.creationMode);
        }
        if (nodes.length > 0) {
            const exp0 = nodeConfigs[0]?.artifacts?.creationMode ?? null;
            const leg0 = nodes[0].ArtifactCreationMode ?? null;
            if (exp0 != null && leg0 != null) {
                seedArtifactCreationMode = narrowArtifactMode(
                    seedArtifactCreationMode,
                    AGENT_ARTIFACT_CREATION_MODE_RANK[leg0] < AGENT_ARTIFACT_CREATION_MODE_RANK[exp0] ? leg0 : exp0
                );
            } else if (exp0 != null) {
                seedArtifactCreationMode = narrowArtifactMode(seedArtifactCreationMode, exp0);
            } else if (leg0 != null && leg0 !== 'Always') {
                seedArtifactCreationMode = narrowArtifactMode(seedArtifactCreationMode, leg0);
            } else if (seedArtifactCreationMode === null && leg0 != null) {
                seedArtifactCreationMode = leg0;
            }
        }
        const effectiveArtifactCreationMode: MJAIAgentEntity['ArtifactCreationMode'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['ArtifactCreationMode'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedArtifactCreationMode,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = cfg?.artifacts?.creationMode ?? null;
                    const legacy = node.ArtifactCreationMode ?? null;
                    if (canWidenAt(idx)) {
                        if (explicit != null) return explicit;
                        return legacy != null && legacy !== 'Always' ? legacy : undefined;
                    }
                    if (explicit != null && legacy != null) {
                        return AGENT_ARTIFACT_CREATION_MODE_RANK[legacy] < AGENT_ARTIFACT_CREATION_MODE_RANK[explicit]
                            ? legacy
                            : explicit;
                    }
                    if (explicit != null) return explicit;
                    return legacy != null && legacy !== 'Always' ? legacy : undefined;
                },
                Narrow: (acc, next) => narrowArtifactMode(acc, next),
            }) ?? 'Always';

        // Narrow-only boolean capabilities: AllowEphemeralClientTools, AcceptUnregisteredFiles, AllowMemoryWrite
        // Rebase-aware monotonic AND across default layers + root -> leaf.
        const resolveRebaseNarrowBoolean = (
            jsonPicker: (cfg: IAgentConfiguration | null) => boolean | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => boolean | null | undefined,
            sqlDefault: boolean,
            fallback: boolean
        ): boolean => {
            let seed: boolean | null = null;
            const foldAnd = (acc: boolean | null, val: boolean | null | undefined): boolean | null => {
                if (typeof val !== 'boolean') return acc;
                return acc === null ? val : acc && val;
            };
            for (const layer of orderedDefaultLayers) {
                seed = foldAnd(seed, jsonPicker(layer));
            }
            if (nodes.length > 0) {
                const exp0 = jsonPicker(nodeConfigs[0]);
                const leg0 = legacyPicker(nodes[0]);
                if (typeof exp0 === 'boolean' && typeof leg0 === 'boolean') {
                    seed = foldAnd(seed, exp0 && leg0);
                } else {
                    seed = foldAnd(seed, exp0 ?? leg0);
                }
            }
            const resolved = FoldRebaseAwareChain<MJAIAgentEntityExtended, boolean | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seed,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = jsonPicker(cfg);
                    const legacy = legacyPicker(node);
                    if (canWidenAt(idx)) {
                        if (typeof explicit === 'boolean') return explicit;
                        return typeof legacy === 'boolean' && legacy !== sqlDefault ? legacy : undefined;
                    }
                    if (typeof explicit === 'boolean' && typeof legacy === 'boolean') {
                        return explicit && legacy;
                    }
                    if (typeof explicit === 'boolean') return explicit;
                    // For strict-default booleans (AcceptUnregisteredFiles=false), untouched SQL default
                    // on a non-instantiable derived row inherits unless explicitly persisted in JSON.
                    if (typeof legacy === 'boolean') {
                        if (sqlDefault === false && legacy === false) {
                            const isNonInstantiableDerived =
                                Boolean(node.BaseAgentID) && (node.InstantiationMode ?? 'None') === 'None';
                            return isNonInstantiableDerived ? undefined : false;
                        }
                        return legacy !== sqlDefault ? legacy : undefined;
                    }
                    return undefined;
                },
                Narrow: (acc, next) => foldAnd(acc, next),
            });
            return resolved ?? fallback;
        };

        const effectiveAllowEphemeralClientTools = resolveRebaseNarrowBoolean(
            (cfg) => cfg?.clientTools?.allowEphemeral,
            (a) => a.AllowEphemeralClientTools,
            true,
            false
        );
        const effectiveAcceptUnregisteredFiles = resolveRebaseNarrowBoolean(
            (cfg) => cfg?.attachments?.acceptUnregisteredFiles,
            (a) => a.AcceptUnregisteredFiles,
            false,
            false
        );

        // Rebase-aware numeric ceiling fold helper (`Math.min` when !canWidenAt, explicit value rebases when canWidenAt).
        // Treats untouched SQL defaults (when `sqlDefault !== null` and JSON key is `undefined`) on derived rows as unset.
        const resolveRebaseMinCeiling = (
            jsonPicker: (cfg: IAgentConfiguration | null) => number | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => number | null | undefined,
            sqlDefault: number | null,
            seedUsesLayerFallbackWhenRootAtSqlDefault: boolean = false
        ): number | null => {
            const minFinite = (a: number | null, b: number | null | undefined): number | null => {
                if (typeof b !== 'number' || !Number.isFinite(b)) return a;
                return a === null ? b : Math.min(a, b);
            };
            let seed: number | null = null;
            for (const layer of orderedDefaultLayers) {
                seed = minFinite(seed, jsonPicker(layer));
            }
            if (nodes.length > 0) {
                const exp0 = jsonPicker(nodeConfigs[0]);
                const leg0 = legacyPicker(nodes[0]);
                const leg0Effective =
                    seedUsesLayerFallbackWhenRootAtSqlDefault &&
                    exp0 === undefined &&
                    sqlDefault !== null &&
                    leg0 === sqlDefault &&
                    seed !== null
                        ? null
                        : leg0;
                seed = minFinite(seed, exp0);
                seed = minFinite(seed, leg0Effective);
            }
            return FoldRebaseAwareChain<MJAIAgentEntityExtended, number | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seed,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = jsonPicker(cfg);
                    const legacy = legacyPicker(node);
                    if (canWidenAt(idx)) {
                        if (explicit === null) return null; // explicit JSON null clears ceiling on rebase
                        if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
                        if (typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault) {
                            return legacy;
                        }
                        return undefined;
                    }
                    if (typeof explicit === 'number' && Number.isFinite(explicit)) {
                        if (typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault) {
                            return Math.min(explicit, legacy);
                        }
                        return explicit;
                    }
                    if (typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault) {
                        return legacy;
                    }
                    return undefined;
                },
                Narrow: (acc, next) => minFinite(acc, next),
            });
        };

        const effectiveMaxExecutionsPerRun = resolveRebaseMinCeiling(
            (cfg) => cfg?.subAgentExecution?.maxExecutionsPerRun,
            (a) => a.MaxExecutionsPerRun,
            null
        );
        const effectiveMaxSubAgentConsultRounds = resolveRebaseMinCeiling(
            (cfg) => cfg?.subAgentExecution?.maxConsultRounds,
            (a) => a.MaxSubAgentConsultRounds,
            null
        );
        const effectiveContextWindowMaxTokens = resolveRebaseMinCeiling(
            (cfg) => cfg?.contextWindow?.maxTokens,
            (a) => a.ContextWindowMaxTokens,
            null
        );
        const effectiveMaxNotesToInject = resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.maxNotesToInject,
            (a) => a.MaxNotesToInject,
            5, // SQL schema default DF_AIAgent_MaxNotesToInject
            true
        );
        const effectiveMaxExamplesToInject = resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.maxExamplesToInject,
            (a) => a.MaxExamplesToInject,
            3, // SQL schema default DF_AIAgent_MaxExamplesToInject
            true
        );
        const effectiveNoteRetentionDays = resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.noteRetentionDays,
            (a) => a.NoteRetentionDays,
            90, // SQL schema default DF_AIAgent_NoteRetentionDays
            true
        );
        const effectiveExampleRetentionDays = resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.exampleRetentionDays,
            (a) => a.ExampleRetentionDays,
            180, // SQL schema default DF_AIAgent_ExampleRetentionDays
            true
        );
        const effectiveMaxMessages = resolveRebaseMinCeiling(
            (cfg) => cfg?.attachments?.maxMessages,
            (a) => a.MaxMessages,
            null
        );
        const effectiveInlineStorageThresholdBytes = resolveRebaseMinCeiling(
            (cfg) => cfg?.attachments?.inlineStorageThresholdBytes,
            (a) => a.InlineStorageThresholdBytes,
            null
        );
        const effectiveFinalValidationMaxRetries: number =
            resolveRebaseMinCeiling(
                (cfg) => cfg?.payload?.finalValidationMaxRetries,
                (a) => a.FinalPayloadValidationMaxRetries,
                3, // SQL schema default DF_AIAgent_FinalPayloadValidationMaxRetries
                true
            ) ?? 3; // SQL schema default DF_AIAgent_FinalPayloadValidationMaxRetries

        // Merge full IAgentConfiguration bag: AgentType -> Categories -> rootAgent..leafAgent
        let mergedConfiguration: IAgentConfiguration = DeepMergeAgentConfigurations({}, defaultsLayer);
        for (const cfg of nodeConfigs) {
            if (cfg) {
                mergedConfiguration = DeepMergeAgentConfigurations(mergedConfiguration, cfg);
            }
        }
        // Rebase-aware clamp on instantiation.maxInstancesPerUser across AgentType, Categories, and
        // the full BaseAgent chain (both Configuration and legacy TypeConfiguration) (R5-7).
        const sanitizePositiveInt = (v: number | null | undefined): number | null =>
            typeof v === 'number' && Number.isFinite(v) && Math.floor(v) >= 1 ? Math.floor(v) : null;
        let seedMaxInstances: number | null = null;
        const minInst = (a: number | null, b: number | null): number | null =>
            b === null ? a : a === null ? b : Math.min(a, b);
        for (const layer of orderedDefaultLayers) {
            seedMaxInstances = minInst(seedMaxInstances, sanitizePositiveInt(layer.instantiation?.maxInstancesPerUser));
        }
        if (nodes.length > 0) {
            seedMaxInstances = minInst(seedMaxInstances, sanitizePositiveInt(nodeConfigs[0]?.instantiation?.maxInstancesPerUser));
            seedMaxInstances = minInst(
                seedMaxInstances,
                sanitizePositiveInt(ParseAgentInstantiationConfig(nodes[0].TypeConfiguration)?.maxInstancesPerUser)
            );
        }
        const effectiveMaxInstancesPerUser = FoldRebaseAwareChain<MJAIAgentEntityExtended, number | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedMaxInstances,
            GetNodeValue: (node, cfg, idx) => {
                const fromJson = sanitizePositiveInt(cfg?.instantiation?.maxInstancesPerUser);
                const fromTypeCfg = sanitizePositiveInt(
                    ParseAgentInstantiationConfig(node.TypeConfiguration)?.maxInstancesPerUser
                );
                if (canWidenAt(idx)) {
                    if (fromJson !== null) return fromJson;
                    return fromTypeCfg !== null ? fromTypeCfg : undefined;
                }
                const combined = minInst(fromJson, fromTypeCfg);
                return combined !== null ? combined : undefined;
            },
            Narrow: (acc, next) => minInst(acc, next),
        });
        if (effectiveMaxInstancesPerUser !== null && effectiveMaxInstancesPerUser >= 1) {
            mergedConfiguration = {
                ...mergedConfiguration,
                instantiation: {
                    ...(mergedConfiguration.instantiation ?? {}),
                    maxInstancesPerUser: effectiveMaxInstancesPerUser,
                },
            };
        }
        if (leaf && leaf.BaseAgentID && (leaf.InstantiationMode ?? 'None') === 'None' && mergedConfiguration.instantiation) {
            delete mergedConfiguration.instantiation;
        }

        // Collect admin-configured helperPlugins cumulatively across EVERY individual layer
        // (`AgentType -> rootCategory -> ... -> directCategory -> BaseAgent chain -> Agent`)
        // so a child category setting `{"helperPlugins": []}` can NEVER strip a parent-category or
        // agent-type plugin binding!
        const helperPlugins: AgentHelperPluginEntry[] = [];
        for (const layer of orderedDefaultLayers) {
            if (Array.isArray(layer.helperPlugins) && layer.helperPlugins.length > 0) {
                helperPlugins.push(...ParseAgentHelperPlugins(JSON.stringify({ helperPlugins: layer.helperPlugins })));
            }
        }
        for (const node of nodes) {
            helperPlugins.push(...ParseAgentHelperPlugins(node.Configuration));
            helperPlugins.push(...ParseAgentHelperPlugins(node.TypeConfiguration));
        }

        const effectiveReranker = nearestOrDefault(
            (a, cfg) => (cfg?.memory?.reranker ? JSON.stringify(cfg.memory.reranker) : a.RerankerConfiguration),
            defaultsLayer.memory?.reranker ? JSON.stringify(defaultsLayer.memory.reranker) : null
        );

        // ScopeConfig (`scope.secondaryScopeConfig`): rebase-aware per-key intersection
        const parsePlainScopeObj = (raw: string | null | undefined): Record<string, unknown> | null => {
            if (!raw || raw.trim().length === 0) return null;
            const parsed = ParseAgentConfigJsonObject(raw);
            return parsed ? { ...parsed } : null;
        };
        let seedScopeObj: Record<string, unknown> | null = null;
        for (const layer of orderedDefaultLayers) {
            if (layer.scope?.secondaryScopeConfig) {
                seedScopeObj = NarrowScopeConfigObjects(seedScopeObj, layer.scope.secondaryScopeConfig);
            }
        }
        if (nodes.length > 0) {
            const rootScope = nodeConfigs[0]?.scope?.secondaryScopeConfig ?? parsePlainScopeObj(nodes[0].ScopeConfig);
            if (rootScope) {
                seedScopeObj = NarrowScopeConfigObjects(seedScopeObj, rootScope);
            }
        }
        const effectiveScopeObj = FoldRebaseAwareChain<MJAIAgentEntityExtended, Record<string, unknown> | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedScopeObj,
            GetNodeValue: (node, cfg, idx) => {
                if (canWidenAt(idx) && cfg?.scope?.secondaryScopeConfig === null) {
                    return null;
                }
                const fromJson = cfg?.scope?.secondaryScopeConfig;
                if (fromJson && typeof fromJson === 'object' && !Array.isArray(fromJson)) {
                    return fromJson;
                }
                const fromLegacy = parsePlainScopeObj(node.ScopeConfig);
                return fromLegacy ?? undefined;
            },
            Narrow: (acc, next) => NarrowScopeConfigObjects(acc, next),
            Rebase: (_acc, next) => (next ? { ...next } : null),
        });
        const effectiveScopeConfig =
            effectiveScopeObj && Object.keys(effectiveScopeObj).length > 0 ? JSON.stringify(effectiveScopeObj) : null;

        // Overridable booleans: nearest explicit agent-chain Configuration override wins (so an agent
        // setting `false` overrides a Category/AgentType default of `true`), falling back to defaultsLayer
        // when no node explicitly overrode via Configuration JSON, then legacy columns.
        const resolveOverridableBoolean = (
            jsonPicker: (cfg: IAgentConfiguration | null) => boolean | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => boolean | null | undefined,
            dbDefault: boolean
        ): boolean => {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const explicit = jsonPicker(nodeConfigs[i]);
                if (typeof explicit === 'boolean') {
                    return explicit;
                }
                const legacy = legacyPicker(nodes[i]);
                if (typeof legacy === 'boolean' && legacy !== dbDefault) {
                    return legacy;
                }
            }
            const layerVal = jsonPicker(defaultsLayer);
            if (typeof layerVal === 'boolean') {
                return layerVal;
            }
            return dbDefault;
        };

        const resolveOverridableWithDbDefault = <T>(
            jsonPicker: (cfg: IAgentConfiguration | null) => T | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => T | null | undefined,
            layerDefault: T | null | undefined,
            dbDefault: T
        ): T | null => {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const explicit = jsonPicker(nodeConfigs[i]);
                if (explicit !== null && explicit !== undefined && (typeof explicit !== 'string' || explicit.trim().length > 0)) {
                    return explicit;
                }
                const legacy = legacyPicker(nodes[i]);
                if (
                    legacy !== null &&
                    legacy !== undefined &&
                    (typeof legacy !== 'string' || legacy.trim().length > 0) &&
                    legacy !== dbDefault
                ) {
                    return legacy;
                }
            }
            if (layerDefault !== null && layerDefault !== undefined && (typeof layerDefault !== 'string' || layerDefault.trim().length > 0)) {
                return layerDefault;
            }
            return nearestNonNull((a) => legacyPicker(a));
        };

        const effectiveEnableCompression = resolveOverridableBoolean(
            (cfg) => cfg?.contextWindow?.enableCompression,
            (a) => a.EnableContextCompression,
            false
        );
        const effectiveDeclareNativeTools = resolveOverridableBoolean(
            (cfg) => cfg?.execution?.declareActionsAsNativeTools,
            (a) => a.DeclareActionsAsNativeTools,
            true
        );
        const effectiveAllowMemoryWrite = resolveRebaseNarrowBoolean(
            (cfg) => cfg?.memory?.allowMemoryWrite,
            (a) => a.AllowMemoryWrite,
            true,
            true
        );
        const effectiveInjectNotes = resolveOverridableBoolean(
            (cfg) => cfg?.memory?.injectNotes,
            (a) => a.InjectNotes,
            true
        );
        const effectiveInjectExamples = resolveOverridableBoolean(
            (cfg) => cfg?.memory?.injectExamples,
            (a) => a.InjectExamples,
            false
        );

        // AutoArchiveEnabled: cannot flip true -> false when ancestor enforces finite retention unless canWidenAt(i)
        const seedAutoArchive: boolean = (() => {
            if (nodes.length > 0) {
                const exp0 = nodeConfigs[0]?.memory?.autoArchiveEnabled;
                if (typeof exp0 === 'boolean') return exp0;
                const leg0 = nodes[0].AutoArchiveEnabled;
                if (typeof leg0 === 'boolean' && leg0 !== true) return leg0;
            }
            if (typeof defaultsLayer.memory?.autoArchiveEnabled === 'boolean') {
                return defaultsLayer.memory.autoArchiveEnabled;
            }
            return true;
        })();
        const hasFiniteRetention =
            effectiveNoteRetentionDays !== null || effectiveExampleRetentionDays !== null;
        const effectiveAutoArchive = FoldRebaseAwareChain<MJAIAgentEntityExtended, boolean>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedAutoArchive,
            GetNodeValue: (node, cfg) => {
                const explicit = cfg?.memory?.autoArchiveEnabled;
                if (typeof explicit === 'boolean') return explicit;
                const legacy = node.AutoArchiveEnabled;
                return typeof legacy === 'boolean' && legacy !== true ? legacy : undefined;
            },
            Narrow: (acc, next) => (acc === true && hasFiniteRetention && next === false ? true : next),
        });

        const parseStringArrayColumn = (raw: string | null | undefined): string[] | null => {
            if (!raw || raw.trim().length === 0) {
                return null;
            }
            try {
                const parsed: unknown = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string')) {
                    return parsed;
                }
            } catch {
                // Invalid legacy JSON string; treat as unset so single-node fail-open (PG9) is preserved
            }
            return null;
        };

        // Rebase-aware glob-set intersection for all 4 payload path lists.
        // Preserves `[]` (bottom / deny-all) and treats untouched legacy '["*"]' on derived rows as inheritable.
        const resolveRebasePayloadPaths = (
            jsonPicker: (cfg: IAgentConfiguration | null) => string[] | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => string | null | undefined,
            treatWildcardAsDbDefault: boolean
        ): string[] | null => {
            let seed: string[] | null = null;
            for (const layer of orderedDefaultLayers) {
                const layerPaths = jsonPicker(layer);
                if (Array.isArray(layerPaths)) {
                    seed = IntersectPayloadPathSets(seed, layerPaths);
                }
            }
            if (nodes.length > 0) {
                const exp0 = jsonPicker(nodeConfigs[0]);
                if (Array.isArray(exp0)) {
                    seed = IntersectPayloadPathSets(seed, exp0);
                } else {
                    const leg0 = parseStringArrayColumn(legacyPicker(nodes[0]));
                    if (leg0 !== null) {
                        const isDbWildcard = treatWildcardAsDbDefault && leg0.length === 1 && leg0[0] === '*';
                        if (!isDbWildcard) {
                            seed = IntersectPayloadPathSets(seed, leg0);
                        } else if (seed === null) {
                            seed = leg0;
                        }
                    }
                }
            }
            return FoldRebaseAwareChain<MJAIAgentEntityExtended, string[] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seed,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = jsonPicker(cfg);
                    if (canWidenAt(idx) && explicit === null) {
                        return null;
                    }
                    if (Array.isArray(explicit)) {
                        return [...explicit];
                    }
                    const legacy = parseStringArrayColumn(legacyPicker(node));
                    if (legacy !== null) {
                        const isDbWildcard = treatWildcardAsDbDefault && legacy.length === 1 && legacy[0] === '*';
                        if (!isDbWildcard) {
                            return legacy;
                        }
                    }
                    return undefined;
                },
                Narrow: (acc, next) => IntersectPayloadPathSets(acc, next),
                Rebase: (_acc, next) => (next === null ? null : [...next]),
            });
        };

        const effectivePayloadDownstreamPaths: string[] =
            resolveRebasePayloadPaths(
                (cfg) => cfg?.payload?.downstreamPaths,
                (a) => a.PayloadDownstreamPaths,
                true
            ) ?? ['*'];
        const effectivePayloadUpstreamPaths: string[] =
            resolveRebasePayloadPaths(
                (cfg) => cfg?.payload?.upstreamPaths,
                (a) => a.PayloadUpstreamPaths,
                true
            ) ?? ['*'];
        const effectivePayloadSelfReadPaths = resolveRebasePayloadPaths(
            (cfg) => cfg?.payload?.selfReadPaths,
            (a) => a.PayloadSelfReadPaths,
            false
        );
        const effectivePayloadSelfWritePaths = resolveRebasePayloadPaths(
            (cfg) => cfg?.payload?.selfWritePaths,
            (a) => a.PayloadSelfWritePaths,
            false
        );

        // PayloadScope: rebase-aware subtree prefix lock (rejects `..` traversal, clearing to null, or unrelated subtrees)
        let seedPayloadScope: string | null = null;
        for (const layer of orderedDefaultLayers) {
            if (typeof layer.payload?.scope === 'string' && layer.payload.scope.trim().length > 0) {
                seedPayloadScope = NarrowPayloadScope(seedPayloadScope, layer.payload.scope);
            }
        }
        if (nodes.length > 0) {
            const rootScope = nodeConfigs[0]?.payload?.scope ?? nodes[0].PayloadScope ?? null;
            if (typeof rootScope === 'string' && rootScope.trim().length > 0) {
                seedPayloadScope = NarrowPayloadScope(seedPayloadScope, rootScope);
            }
        }
        const effectivePayloadScope = FoldRebaseAwareChain<MJAIAgentEntityExtended, string | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedPayloadScope,
            GetNodeValue: (node, cfg, idx) => {
                const explicit = cfg?.payload?.scope;
                if (canWidenAt(idx) && explicit === null) {
                    return null;
                }
                if (typeof explicit === 'string' && explicit.trim().length > 0) {
                    return explicit.trim();
                }
                const legacy = node.PayloadScope?.trim();
                return legacy && legacy.length > 0 ? legacy : undefined;
            },
            Narrow: (acc, next) => NarrowPayloadScope(acc, next),
            Rebase: (acc, next) => (next === null ? null : HasPathTraversalSegment(next) ? acc : next),
        });

        // Additive validation schema chains (StartingPayloadValidationSchemas / FinalPayloadValidationSchemas)
        // Ancestor + child schemas accumulate root -> leaf; `canWidenAt(i)` resets if explicitly overridden.
        const resolveValidationSchemas = (
            jsonPicker: (cfg: IAgentConfiguration | null) => string | null | undefined,
            legacyPicker: (a: MJAIAgentEntityExtended) => string | null | undefined
        ): string[] => {
            const seedSchemas: string[] = [];
            const pushUnique = (list: string[], schema: string | null | undefined): void => {
                if (typeof schema === 'string' && schema.trim().length > 0 && !list.includes(schema)) {
                    list.push(schema);
                }
            };
            for (const layer of orderedDefaultLayers) {
                pushUnique(seedSchemas, jsonPicker(layer));
            }
            if (nodes.length > 0) {
                pushUnique(seedSchemas, jsonPicker(nodeConfigs[0]) ?? legacyPicker(nodes[0]));
            }
            return FoldRebaseAwareChain<MJAIAgentEntityExtended, string[]>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedSchemas,
                GetNodeValue: (node, cfg, idx) => {
                    const explicit = jsonPicker(cfg);
                    if (canWidenAt(idx) && explicit === null) {
                        return [];
                    }
                    if (typeof explicit === 'string' && explicit.trim().length > 0) {
                        return [explicit];
                    }
                    const legacy = legacyPicker(node);
                    if (typeof legacy === 'string' && legacy.trim().length > 0) {
                        return [legacy];
                    }
                    return undefined;
                },
                Narrow: (acc, next) => {
                    const out = [...acc];
                    for (const s of next) {
                        pushUnique(out, s);
                    }
                    return out;
                },
                Rebase: (_acc, next) => [...next],
            });
        };

        const effectiveStartingValidationSchemas = resolveValidationSchemas(
            (cfg) => cfg?.payload?.startingValidationSchema,
            (a) => a.StartingPayloadValidation
        );
        const effectiveFinalValidationSchemas = resolveValidationSchemas(
            (cfg) => cfg?.payload?.finalValidationSchema,
            (a) => a.FinalPayloadValidation
        );

        // StartingPayloadValidationMode ('Fail' < 'Warn') & FinalPayloadValidationMode ('Fail' < 'Retry' < 'Warn')
        let seedStartingValMode: MJAIAgentEntity['StartingPayloadValidationMode'] | null = null;
        const narrowStartingValMode = (
            acc: MJAIAgentEntity['StartingPayloadValidationMode'] | null,
            val: MJAIAgentEntity['StartingPayloadValidationMode'] | null | undefined
        ): MJAIAgentEntity['StartingPayloadValidationMode'] | null => {
            if (val == null) return acc;
            if (acc === null || AGENT_STARTING_VALIDATION_MODE_RANK[val] < AGENT_STARTING_VALIDATION_MODE_RANK[acc]) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedStartingValMode = narrowStartingValMode(seedStartingValMode, layer.payload?.startingValidationMode);
        }
        if (nodes.length > 0) {
            const exp0 = nodeConfigs[0]?.payload?.startingValidationMode ?? null;
            const leg0 = nodes[0].StartingPayloadValidationMode ?? null;
            if (exp0 != null) {
                seedStartingValMode = narrowStartingValMode(seedStartingValMode, exp0);
            } else if (leg0 != null && leg0 !== 'Fail') {
                seedStartingValMode = narrowStartingValMode(seedStartingValMode, leg0);
            } else if (seedStartingValMode === null && leg0 != null) {
                seedStartingValMode = leg0;
            }
        }
        const effectiveStartingValidationMode: MJAIAgentEntity['StartingPayloadValidationMode'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['StartingPayloadValidationMode'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedStartingValMode,
                GetNodeValue: (node, cfg) => {
                    const explicit = cfg?.payload?.startingValidationMode ?? null;
                    if (explicit != null) return explicit;
                    const legacy = node.StartingPayloadValidationMode ?? null;
                    return legacy != null && legacy !== 'Fail' ? legacy : undefined;
                },
                Narrow: (acc, next) => narrowStartingValMode(acc, next),
            }) ?? 'Fail';

        let seedFinalValMode: MJAIAgentEntity['FinalPayloadValidationMode'] | null = null;
        const narrowFinalValMode = (
            acc: MJAIAgentEntity['FinalPayloadValidationMode'] | null,
            val: MJAIAgentEntity['FinalPayloadValidationMode'] | null | undefined
        ): MJAIAgentEntity['FinalPayloadValidationMode'] | null => {
            if (val == null) return acc;
            if (acc === null || AGENT_FINAL_VALIDATION_MODE_RANK[val] < AGENT_FINAL_VALIDATION_MODE_RANK[acc]) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedFinalValMode = narrowFinalValMode(seedFinalValMode, layer.payload?.finalValidationMode);
        }
        if (nodes.length > 0) {
            const exp0 = nodeConfigs[0]?.payload?.finalValidationMode ?? null;
            const leg0 = nodes[0].FinalPayloadValidationMode ?? null;
            if (exp0 != null) {
                seedFinalValMode = narrowFinalValMode(seedFinalValMode, exp0);
            } else if (leg0 != null && leg0 !== 'Retry') {
                seedFinalValMode = narrowFinalValMode(seedFinalValMode, leg0);
            } else if (seedFinalValMode === null && leg0 != null) {
                seedFinalValMode = leg0;
            }
        }
        const effectiveFinalValidationMode: MJAIAgentEntity['FinalPayloadValidationMode'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['FinalPayloadValidationMode'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedFinalValMode,
                GetNodeValue: (node, cfg) => {
                    const explicit = cfg?.payload?.finalValidationMode ?? null;
                    if (explicit != null) return explicit;
                    const legacy = node.FinalPayloadValidationMode ?? null;
                    return legacy != null && legacy !== 'Retry' ? legacy : undefined;
                },
                Narrow: (acc, next) => narrowFinalValMode(acc, next),
            }) ?? 'Retry';

        // MessageMode: rebase-aware narrow-only fold ('None' < 'Latest' < 'Bookend' < 'All')
        let seedMessageMode: MJAIAgentEntity['MessageMode'] | null = null;
        const narrowMessageMode = (
            acc: MJAIAgentEntity['MessageMode'] | null,
            val: MJAIAgentEntity['MessageMode'] | null | undefined
        ): MJAIAgentEntity['MessageMode'] | null => {
            if (val == null) return acc;
            if (acc === null || AGENT_MESSAGE_MODE_RANK[val] < AGENT_MESSAGE_MODE_RANK[acc]) {
                return val;
            }
            return acc;
        };
        for (const layer of orderedDefaultLayers) {
            seedMessageMode = narrowMessageMode(seedMessageMode, layer.attachments?.messageMode);
        }
        if (nodes.length > 0) {
            const exp0 = nodeConfigs[0]?.attachments?.messageMode ?? null;
            const leg0 = nodes[0].MessageMode ?? null;
            if (exp0 != null) {
                seedMessageMode = narrowMessageMode(seedMessageMode, exp0);
            } else if (leg0 != null && leg0 !== 'None') {
                seedMessageMode = narrowMessageMode(seedMessageMode, leg0);
            } else if (seedMessageMode === null && leg0 != null) {
                seedMessageMode = leg0;
            }
        }
        const effectiveMessageMode: MJAIAgentEntity['MessageMode'] =
            FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['MessageMode'] | null>({
                Nodes: nodes,
                NodeConfigs: nodeConfigs,
                Seed: seedMessageMode,
                GetNodeValue: (node, cfg) => {
                    const explicit = cfg?.attachments?.messageMode ?? null;
                    if (explicit != null) return explicit;
                    const legacy = node.MessageMode ?? null;
                    return legacy != null && legacy !== 'None' ? legacy : undefined;
                },
                Narrow: (acc, next) => narrowMessageMode(acc, next),
            }) ?? 'All';

        // AttachmentRootPath: rebase-aware subtree prefix lock (keeps ancestor prefix or appends clean relative sub-prefix, no `..`)
        let seedAttachmentRootPath: string | null = null;
        for (const layer of orderedDefaultLayers) {
            if (typeof layer.attachments?.rootPath === 'string' && layer.attachments.rootPath.trim().length > 0) {
                seedAttachmentRootPath = NarrowAttachmentRootPath(seedAttachmentRootPath, layer.attachments.rootPath);
            }
        }
        if (nodes.length > 0) {
            const rootPath0 = nodeConfigs[0]?.attachments?.rootPath ?? nodes[0].AttachmentRootPath ?? null;
            if (typeof rootPath0 === 'string' && rootPath0.trim().length > 0) {
                seedAttachmentRootPath = NarrowAttachmentRootPath(seedAttachmentRootPath, rootPath0);
            }
        }
        const effectiveAttachmentRootPath = FoldRebaseAwareChain<MJAIAgentEntityExtended, string | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedAttachmentRootPath,
            GetNodeValue: (node, cfg, idx) => {
                const explicit = cfg?.attachments?.rootPath;
                if (canWidenAt(idx) && explicit === null) {
                    return null;
                }
                if (typeof explicit === 'string' && explicit.trim().length > 0) {
                    return explicit.trim();
                }
                const legacy = node.AttachmentRootPath?.trim();
                return legacy && legacy.length > 0 ? legacy : undefined;
            },
            Narrow: (acc, next) => NarrowAttachmentRootPath(acc, next),
            Rebase: (acc, next) => (next === null ? null : HasPathTraversalSegment(next) ? acc : next),
        });

        return {
            TypeID: effectiveTypeId,
            DriverClass: nearestNonNull((a) => a.DriverClass),
            ModelSelectionMode: effectiveModelSelectionMode,
            Isolation: effectiveIsolation,
            ContextWindowMaxTokens: effectiveContextWindowMaxTokens,
            CompactionTriggerPercent: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.compactionTriggerPercent ?? a.CompactionTriggerPercent,
                defaultsLayer.contextWindow?.compactionTriggerPercent
            ),
            CompactionTargetPercent: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.compactionTargetPercent ?? a.CompactionTargetPercent,
                defaultsLayer.contextWindow?.compactionTargetPercent
            ),
            ConversationSummaryPromptID: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.summaryPromptID ?? a.ConversationSummaryPromptID,
                defaultsLayer.contextWindow?.summaryPromptID
            ),
            EnableContextCompression: effectiveEnableCompression,
            ContextCompressionMessageThreshold: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.compressionMessageThreshold ?? a.ContextCompressionMessageThreshold,
                defaultsLayer.contextWindow?.compressionMessageThreshold
            ),
            ContextCompressionPromptID: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.compressionPromptID ?? a.ContextCompressionPromptID,
                defaultsLayer.contextWindow?.compressionPromptID
            ),
            ContextCompressionMessageRetentionCount: nearestOrDefault(
                (a, cfg) => cfg?.contextWindow?.compressionMessageRetentionCount ?? a.ContextCompressionMessageRetentionCount,
                defaultsLayer.contextWindow?.compressionMessageRetentionCount
            ),
            RerankerConfiguration: effectiveReranker,
            ScopeConfig: effectiveScopeConfig,
            DefaultPromptEffortLevel: nearestOrDefault(
                (a, cfg) => cfg?.execution?.defaultPromptEffortLevel ?? a.DefaultPromptEffortLevel,
                defaultsLayer.execution?.defaultPromptEffortLevel
            ),
            ChatHandlingOption: nearestOrDefault(
                (a, cfg) => cfg?.execution?.chatHandlingOption ?? a.ChatHandlingOption,
                defaultsLayer.execution?.chatHandlingOption
            ),
            DefaultArtifactTypeID: nearestOrDefault(
                (a, cfg) => cfg?.artifacts?.defaultArtifactTypeID ?? a.DefaultArtifactTypeID,
                defaultsLayer.artifacts?.defaultArtifactTypeID
            ),
            ArtifactCreationMode: effectiveArtifactCreationMode,
            DeclareActionsAsNativeTools: effectiveDeclareNativeTools,
            SupportsPlanMode: effectiveSupportsPlanMode,
            RequirePlanMode: effectiveRequirePlanMode,
            AcceptsSkills: effectiveAcceptsSkills,
            SkillActivationMode: resolvedSkillActivationMode,
            SearchScopeAccess: effectiveSearchScopeAccess,
            AllowMemoryWrite: effectiveAllowMemoryWrite,
            InjectNotes: effectiveInjectNotes,
            MaxNotesToInject: effectiveMaxNotesToInject,
            NoteInjectionStrategy:
                resolveOverridableWithDbDefault(
                    (cfg) => cfg?.memory?.noteInjectionStrategy,
                    (a) => a.NoteInjectionStrategy,
                    defaultsLayer.memory?.noteInjectionStrategy,
                    'Relevant'
                ) ?? 'Relevant',
            InjectExamples: effectiveInjectExamples,
            MaxExamplesToInject: effectiveMaxExamplesToInject,
            ExampleInjectionStrategy:
                resolveOverridableWithDbDefault(
                    (cfg) => cfg?.memory?.exampleInjectionStrategy,
                    (a) => a.ExampleInjectionStrategy,
                    defaultsLayer.memory?.exampleInjectionStrategy,
                    'Semantic'
                ) ?? 'Semantic',
            NoteRetentionDays: effectiveNoteRetentionDays,
            ExampleRetentionDays: effectiveExampleRetentionDays,
            AutoArchiveEnabled: effectiveAutoArchive,
            PayloadDownstreamPaths: effectivePayloadDownstreamPaths,
            PayloadUpstreamPaths: effectivePayloadUpstreamPaths,
            PayloadSelfReadPaths: effectivePayloadSelfReadPaths,
            PayloadSelfWritePaths: effectivePayloadSelfWritePaths,
            PayloadScope: effectivePayloadScope,
            StartingPayloadValidation:
                effectiveStartingValidationSchemas.length > 0
                    ? effectiveStartingValidationSchemas[effectiveStartingValidationSchemas.length - 1]
                    : null,
            StartingPayloadValidationSchemas: effectiveStartingValidationSchemas,
            StartingPayloadValidationMode: effectiveStartingValidationMode,
            FinalPayloadValidation:
                effectiveFinalValidationSchemas.length > 0
                    ? effectiveFinalValidationSchemas[effectiveFinalValidationSchemas.length - 1]
                    : null,
            FinalPayloadValidationSchemas: effectiveFinalValidationSchemas,
            FinalPayloadValidationMode: effectiveFinalValidationMode,
            FinalPayloadValidationMaxRetries: effectiveFinalValidationMaxRetries,
            ExecutionMode:
                resolveOverridableWithDbDefault(
                    (cfg) => cfg?.subAgentExecution?.mode,
                    (a) => a.ExecutionMode,
                    defaultsLayer.subAgentExecution?.mode,
                    'Sequential'
                ) ?? 'Sequential',
            MinExecutionsPerRun: nearestOrDefault(
                (a, cfg) => cfg?.subAgentExecution?.minExecutionsPerRun ?? a.MinExecutionsPerRun,
                defaultsLayer.subAgentExecution?.minExecutionsPerRun
            ),
            MaxExecutionsPerRun: effectiveMaxExecutionsPerRun,
            MaxSubAgentConsultRounds: effectiveMaxSubAgentConsultRounds,
            MessageMode: effectiveMessageMode,
            MaxMessages: effectiveMaxMessages,
            AttachmentRootPath: effectiveAttachmentRootPath,
            InlineStorageThresholdBytes: effectiveInlineStorageThresholdBytes,
            AcceptUnregisteredFiles: effectiveAcceptUnregisteredFiles,
            AllowEphemeralClientTools: effectiveAllowEphemeralClientTools,
            RecordingDefault: nearestOrDefault(
                (a, cfg) => cfg?.recording?.defaultMode ?? a.RecordingDefault,
                defaultsLayer.recording?.defaultMode
            ),
            LogoURL: nearestNonNull((a) => a.LogoURL),
            IconClass: nearestNonNull((a) => a.IconClass),
            TypeConfiguration: mergedTypeConfig && Object.keys(mergedTypeConfig).length > 0
                ? JSON.stringify(mergedTypeConfig)
                : null,
            AgentTypePromptParams: mergedPromptParams && Object.keys(mergedPromptParams).length > 0
                ? JSON.stringify(mergedPromptParams)
                : null,
            Configuration: mergedConfiguration,
            HelperPlugins: helperPlugins,
            PrivacyRequirementIDs: nodes
                .map((n) => ReadPrivacyRequirementID(n))
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
        };
    }

    /**
     * Resolves effective `AIAgentPrompt` rows for `agentId` along its `BaseAgentID` chain:
     * if the agent defines its own matching prompts, those are returned; otherwise walks up
     * `BaseAgentID` to the nearest ancestor with matching prompts.
     */
    public GetEffectiveAgentPrompts(
        agentId: string,
        status: MJAIAgentPromptEntity['Status'] = 'Active'
    ): MJAIAgentPromptEntity[] {
        const chain = this.GetAgentInheritanceChain(agentId);
        const idsLeafToRoot = chain.length > 0
            ? chain.map(a => a.ID).reverse()
            : agentId ? [agentId] : [];
        const chainIdSet = new UUIDSet(idsLeafToRoot);
        const promptsByAgentId = new Map<string, MJAIAgentPromptEntity[]>();
        for (const ap of this._agentPrompts) {
            if (ap.Status === status && chainIdSet.Has(ap.AgentID)) {
                const key = NormalizeUUID(ap.AgentID);
                const list = promptsByAgentId.get(key) ?? [];
                list.push(ap);
                promptsByAgentId.set(key, list);
            }
        }

        for (const id of idsLeafToRoot) {
            const matches = promptsByAgentId.get(NormalizeUUID(id));
            if (matches && matches.length > 0) {
                return matches.sort((a, b) => a.ExecutionOrder - b.ExecutionOrder);
            }
        }
        return [];
    }

    /**
     * Resolves effective `AIAgentAction` rows for `agentId` across its `BaseAgentID` chain
     * (root -> leaf, keyed by `ActionID`).
     * - A descendant row with `Status !== 'Active'` (e.g. `'Disabled'` or `'Revoked'`) vetoes an
     *   inherited action.
     * - On derived hops without `allowWidenFromBase: true`, active rows can only narrow per-item
     *   bounds (`MaxExecutionsPerRun` via `Math.min`, `ResultExpirationTurns` via `Math.min`,
     *   `MinExecutionsPerRun` via `Math.max`) on already-inherited `ActionID`s; net-new `ActionID`s
     *   are ignored.
     * - On derived hops with `allowWidenFromBase: true`, active rows may add net-new `ActionID`s
     *   and rebase per-item bounds.
     */
    public GetEffectiveAgentActions(agentId: string): MJAIAgentActionEntity[] {
        const chain = this.GetAgentInheritanceChain(agentId);
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: a.ID,
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : agentId
                  ? [{ id: agentId, canWiden: false }]
                  : [];
        const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
        const actionsByAgentId = new Map<string, MJAIAgentActionEntity[]>();
        for (const aa of this._agentActions) {
            if (chainIdSet.Has(aa.AgentID)) {
                const key = NormalizeUUID(aa.AgentID);
                const list = actionsByAgentId.get(key) ?? [];
                list.push(aa);
                actionsByAgentId.set(key, list);
            }
        }

        const minNullable = (a: number | null | undefined, b: number | null | undefined): number | null => {
            if (typeof a === 'number' && typeof b === 'number') return Math.min(a, b);
            if (typeof b === 'number') return b;
            return typeof a === 'number' ? a : null;
        };
        const maxNullable = (a: number | null | undefined, b: number | null | undefined): number | null => {
            if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b);
            if (typeof b === 'number') return b;
            return typeof a === 'number' ? a : null;
        };

        const effectiveByActionId = new Map<string, MJAIAgentActionEntity>();
        for (let idx = 0; idx < nodes.length; idx++) {
            const { id, canWiden } = nodes[idx];
            const isRoot = idx === 0;
            const rows = actionsByAgentId.get(NormalizeUUID(id)) ?? [];
            for (const row of rows) {
                if (!row.ActionID) continue;
                const normActionId = NormalizeUUID(row.ActionID);
                if (row.Status !== 'Active') {
                    // Explicit veto on descendant disables the inherited action
                    effectiveByActionId.delete(normActionId);
                    continue;
                }
                const prev = effectiveByActionId.get(normActionId);
                if (!prev) {
                    if (isRoot || canWiden) {
                        effectiveByActionId.set(normActionId, row);
                    }
                    continue;
                }
                if (canWiden) {
                    effectiveByActionId.set(normActionId, row);
                    continue;
                }
                // Narrow per-action bounds without mutating cached entity instances
                const narrowedMaxExec = minNullable(prev.MaxExecutionsPerRun, row.MaxExecutionsPerRun);
                const narrowedExpTurns = minNullable(prev.ResultExpirationTurns, row.ResultExpirationTurns);
                const narrowedMinExec = maxNullable(prev.MinExecutionsPerRun, row.MinExecutionsPerRun);
                const narrowed = Object.create(row) as MJAIAgentActionEntity;
                Object.defineProperty(narrowed, 'MaxExecutionsPerRun', {
                    value: narrowedMaxExec,
                    enumerable: true,
                    configurable: true,
                });
                Object.defineProperty(narrowed, 'ResultExpirationTurns', {
                    value: narrowedExpTurns,
                    enumerable: true,
                    configurable: true,
                });
                Object.defineProperty(narrowed, 'MinExecutionsPerRun', {
                    value: narrowedMinExec,
                    enumerable: true,
                    configurable: true,
                });
                effectiveByActionId.set(normActionId, narrowed);
            }
        }
        return Array.from(effectiveByActionId.values());
    }

    /**
     * Collects non-empty `AdditionalInstructions` stacked down the `BaseAgentID` chain from
     * root template to leaf instance.
     */
    public GetStackedAdditionalInstructions(agentId: string): StackedAdditionalInstruction[] {
        const chain = this.GetAgentInheritanceChain(agentId);
        const stacked: StackedAdditionalInstruction[] = [];
        for (const node of chain) {
            const text = node.AdditionalInstructions?.trim();
            if (text && text.length > 0) {
                stacked.push({
                    AgentID: node.ID,
                    AgentName: node.Name ?? node.ID,
                    IsRootOrTemplate: !node.BaseAgentID || node.InstantiationMode !== 'None',
                    Instructions: text,
                });
            }
        }
        return stacked;
    }

    public get AgentTypes(): MJAIAgentTypeEntity[] {
        return this.GetConfigData<MJAIAgentTypeEntity>('_agentTypes');
    }

    /**
     * Built-in and OpenApp-registered AI agent step types (`MJ: AI Agent Step Types`),
     * cached conditionally during Config() and consumed by `AgentStepTypeRegistry`.
     */
    public get AgentStepTypes(): MJAIAgentStepTypeEntity[] {
        return this.GetConfigData<MJAIAgentStepTypeEntity>('_agentStepTypes');
    }

    /**
     * Finds a registered AI agent step type by its canonical `Name` (trimmed, case-insensitive).
     */
    public GetAgentStepTypeByName(name: string): MJAIAgentStepTypeEntity | undefined {
        const normalized = name?.trim().toLowerCase();
        if (!normalized) {
            return undefined;
        }
        return this.AgentStepTypes.find(t => t.Name.trim().toLowerCase() === normalized);
    }

    /**
     * The `MJ: AI Agent Request Types` rows (Approval, Information, ...), cached during Config().
     * Resolve a type with {@link GetAgentRequestTypeByName} instead of hardcoding its ID.
     */
    public get AgentRequestTypes(): MJAIAgentRequestTypeEntity[] {
        return this.GetConfigData<MJAIAgentRequestTypeEntity>('_agentRequestTypes');
    }

    /**
     * Finds an agent request type by name (trimmed, case-insensitive), or `undefined` when no
     * row matches. The small seeded table is scanned directly; no index is kept.
     */
    public GetAgentRequestTypeByName(name: string): MJAIAgentRequestTypeEntity | undefined {
        const normalized = name?.trim().toLowerCase();
        if (!normalized) {
            return undefined;
        }
        return this.AgentRequestTypes.find(t => t.Name.trim().toLowerCase() === normalized);
    }

    /**
     * Resolves the ID of an agent request type by name, loading the engine first if it has not
     * been configured yet. Returns `null` when no row matches, so a caller can surface that as a
     * result code instead of saving a request with an unknown type.
     */
    public async ResolveAgentRequestTypeID(typeName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<string | null> {
        await this.EnsureLoaded(contextUser, provider);
        return this.GetAgentRequestTypeByName(typeName)?.ID ?? null;
    }

    /** All agent categories, cached during Config(). Used for hierarchical resolution of
     *  assignment strategies and default storage accounts (category → parent → root). */
    public get AgentCategories(): MJAIAgentCategoryEntity[] {
        return this.GetConfigData<MJAIAgentCategoryEntity>('_agentCategories');
    }

    /** Agents already warned this process about an ambiguous storage-account fallback (keyed by agent ID, else name). */
    private _storageFallbackWarnedAgents = new Set<string>();

    /**
     * Resolves the file storage account an agent's files should go to, along with the tier that
     * supplied it (`Override`, `Agent`, `Category`, `AgentType`, `Fallback`, or `None`) and whether
     * a system fallback had to choose among multiple active accounts (`Ambiguous`).
     *
     * Resolution chain (first non-null wins):
     * 1. `overrideStorageAccountId` — a runtime override (`Source: 'Override'`)
     * 2. Agent-level `DefaultStorageAccountID` (`Source: 'Agent'`)
     * 3. Category hierarchy — walks up the agent's category tree via `ParentID` (`Source: 'Category'`)
     * 4. Agent Type-level `DefaultStorageAccountID` (`Source: 'AgentType'`)
     * 5. System fallback — {@link FileStorageEngineBase.ResolveDefaultAccount} over the active accounts
     *    (`Source: 'Fallback'`, `Ambiguous: resolution.Ambiguous`), or `Source: 'None'` when none is active.
     *
     * @param agent - The agent being resolved for
     * @param overrideStorageAccountId - Optional runtime override; wins outright when set
     * @returns The storage account ID, source tier, and ambiguity flag
     */
    public ResolveAgentStorageAccount(
        agent: Pick<MJAIAgentEntity, 'ID' | 'Name' | 'CategoryID' | 'TypeID' | 'DefaultStorageAccountID'>,
        overrideStorageAccountId?: string | null
    ): AgentStorageAccountResolution {
        if (overrideStorageAccountId) {
            return { AccountID: overrideStorageAccountId, Source: 'Override', Ambiguous: false };
        }
        if (agent.DefaultStorageAccountID) {
            return { AccountID: agent.DefaultStorageAccountID, Source: 'Agent', Ambiguous: false };
        }

        const categoryAccountId = this.resolveCategoryStorageAccountID(agent.CategoryID);
        if (categoryAccountId) {
            return { AccountID: categoryAccountId, Source: 'Category', Ambiguous: false };
        }

        const agentType = agent.TypeID ? this.AgentTypes.find(at => UUIDsEqual(at.ID, agent.TypeID)) : undefined;
        if (agentType?.DefaultStorageAccountID) {
            return { AccountID: agentType.DefaultStorageAccountID, Source: 'AgentType', Ambiguous: false };
        }

        const resolution = FileStorageEngineBase.Instance.ResolveDefaultAccount();
        if (resolution.Ambiguous && resolution.Chosen) {
            this.warnAmbiguousStorageFallback(agent, agentType?.Name, resolution.Candidates.map(c => `'${c.account.Name}' (${c.provider.Name})`), resolution.Chosen.account.Name);
        }
        if (resolution.Chosen) {
            return {
                AccountID: resolution.Chosen.account.ID,
                Source: 'Fallback',
                Ambiguous: resolution.Ambiguous,
            };
        }
        return { AccountID: null, Source: 'None', Ambiguous: false };
    }

    /**
     * Resolves the file storage account an agent's files should go to. This is the golden path for
     * agent storage routing, so agents, actions and UI that need "where would this agent store a file?"
     * all get the same answer. It reads only cached metadata (this engine plus `FileStorageEngineBase`,
     * which the caller is expected to have configured), so it is safe on client and server.
     *
     * Resolution chain (first non-null wins):
     * 1. `overrideStorageAccountId` — a runtime override
     * 2. Agent-level `DefaultStorageAccountID`
     * 3. Category hierarchy — walks up the agent's category tree via `ParentID` (cycle-safe)
     * 4. Agent Type-level `DefaultStorageAccountID`
     * 5. System fallback — {@link FileStorageEngineBase.ResolveDefaultAccount} over the active accounts:
     *    the single active account, or when several are active the most recently updated one (ties
     *    broken by ID). An ambiguous fallback logs a warning once per agent per process.
     *
     * @param agent - The agent being resolved for
     * @param overrideStorageAccountId - Optional runtime override; wins outright when set
     * @returns The storage account ID, or `null` when no account is configured or active
     */
    public ResolveAgentStorageAccountID(
        agent: Pick<MJAIAgentEntity, 'ID' | 'Name' | 'CategoryID' | 'TypeID' | 'DefaultStorageAccountID'>,
        overrideStorageAccountId?: string | null
    ): string | null {
        return this.ResolveAgentStorageAccount(agent, overrideStorageAccountId).AccountID;
    }

    /** Walks up the category tree from `categoryId` and returns the first `DefaultStorageAccountID` found. */
    private resolveCategoryStorageAccountID(categoryId: string | null): string | null {
        const categoriesById = IndexByUUID(this.AgentCategories);
        const visited = new UUIDSet();
        let currentId = categoryId;
        while (currentId && !visited.Has(currentId)) {
            visited.Add(currentId);
            const category = categoriesById.Get(currentId);
            if (!category) return null;
            if (category.DefaultStorageAccountID) return category.DefaultStorageAccountID;
            currentId = category.ParentID;
        }
        return null;
    }

    /** Logs, once per agent per process, which storage account an ambiguous fallback chose and how to pin one. */
    private warnAmbiguousStorageFallback(
        agent: Pick<MJAIAgentEntity, 'ID' | 'Name' | 'CategoryID'>,
        agentTypeName: string | undefined,
        candidateLabels: string[],
        chosenName: string
    ): void {
        const agentName = agent.Name || agent.ID;
        const key = agent.ID || agentName;
        if (this._storageFallbackWarnedAgents.has(key)) return;
        this._storageFallbackWarnedAgents.add(key);

        const categoryName = agent.CategoryID
            ? this.AgentCategories.find(c => UUIDsEqual(c.ID, agent.CategoryID))?.Name || agent.CategoryID
            : 'none';
        LogStatus(
            `⚠️ Multiple active file storage accounts (${candidateLabels.join(', ')}) and no DefaultStorageAccountID is configured ` +
            `for agent '${agentName}', category '${categoryName}', or agent type '${agentTypeName ?? 'unknown'}'. ` +
            `Using '${chosenName}' (most recently updated). To choose explicitly, set DefaultStorageAccountID on ` +
            `the agent, its category, or its agent type.`
        );
    }

    public GetAgentByName(agentName: string): MJAIAgentEntityExtended {
        if (!agentName) return undefined!;
        this.ensureAgentsIndex();
        return this._agentsByName!.get(agentName.trim().toLowerCase())!;
    }

    public GetAgentByID(agentId: string): MJAIAgentEntityExtended {
        if (!agentId) return undefined!;
        this.ensureAgentsIndex();
        return this._agentsByID!.get(NormalizeUUID(agentId))!;
    }

    /**
     * Returns the cached, permission-filtered list of directly discoverable, active agents
     * that `user` is permitted to run, sorted alphabetically by name with compact 1-line descriptions.
     *
     * Computed once per user and cached in memory on `AIEngineBase` until agents or agent permissions change.
     */
    public GetUserRunnableAgentDirectory(user: UserInfo | undefined): UserRunnableAgentSummary[] {
        if (!user) {
            return [];
        }

        const agents = this._agents;
        const permissions = this._agentPermissions;
        if (
            agents !== this._userRunnableAgentsRef ||
            agents.length !== this._userRunnableAgentsLen ||
            permissions !== this._userRunnablePermissionsRef ||
            permissions.length !== this._userRunnablePermissionsLen
        ) {
            this._userRunnableAgentDirectoryCache.clear();
            this._userRunnableAgentsRef = agents;
            this._userRunnableAgentsLen = agents.length;
            this._userRunnablePermissionsRef = permissions;
            this._userRunnablePermissionsLen = permissions.length;
        }

        const cacheKey = user.ID ? NormalizeUUID(user.ID) : '__anonymous__';
        const cached = this._userRunnableAgentDirectoryCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        // A set, built once: each agent's permission rows are checked against the user's roles.
        const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);
        const summaries: UserRunnableAgentSummary[] = [];

        for (const agent of agents) {
            if (agent.Status !== 'Active') {
                continue;
            }
            if (!AIAgentPermissionHelper.IsDirectlyDiscoverable(agent)) {
                continue;
            }
            if (!this.canUserRunAgentSync(agent, permissions, user, userRoleIds)) {
                continue;
            }
            summaries.push({
                ID: agent.ID,
                Name: (agent.Name ?? '').trim(),
                Description: this.summarizeAgentDescription(agent.Description),
            });
        }

        summaries.sort((a, b) => a.Name.localeCompare(b.Name));
        this._userRunnableAgentDirectoryCache.set(cacheKey, summaries);
        return summaries;
    }

    /**
     * Clears the cached per-user runnable agent directory (for a specific user ID or all users).
     */
    public ClearUserRunnableAgentDirectoryCache(userId?: string): void {
        if (userId) {
            this._userRunnableAgentDirectoryCache.delete(NormalizeUUID(userId));
        } else {
            this._userRunnableAgentDirectoryCache.clear();
        }
    }

    /**
     * Synchronous check for whether `user` has `CanView` permission on `agent` under the
     * 2x2 RBAC matrix.
     */
    public CanUserViewAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        if (!agent || !user) {
            return false;
        }
        return AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
            agent,
            this._agents,
            this._agentPermissions,
            user
        ).canView;
    }

    /**
     * Synchronous check for whether `user` has `CanRun` permission on `agent` under the
     * 2x2 RBAC matrix AND the Ancestor `CanRun` Invariant across `BaseAgentID`.
     */
    public CanUserRunAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        if (!agent || !user) {
            return false;
        }
        return AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
            agent,
            this._agents,
            this._agentPermissions,
            user
        ).canRun;
    }

    /**
     * Synchronous check for whether `user` has `CanInstantiate` (and effective `CanRun` across
     * ancestors) permission to derive a child instance from `agent`.
     */
    public CanUserInstantiateAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        if (!agent || !user) {
            return false;
        }
        const perms = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
            agent,
            this._agents,
            this._agentPermissions,
            user
        );
        return perms.canRun && perms.canInstantiate;
    }

    /**
     * Returns active agents that can be instantiated as templates (`InstantiationMode` is
     * `'Required'` or `'Optional'`) and that `user` is permitted to instantiate (`CanInstantiate`
     * + effective `CanRun` across ancestors).
     */
    public GetInstantiableAgents(user: UserInfo | undefined): MJAIAgentEntityExtended[] {
        if (!user) {
            return [];
        }
        const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);
        return this._agents
            .filter(a =>
                a.Status === 'Active' &&
                (a.InstantiationMode === 'Required' || a.InstantiationMode === 'Optional') &&
                this.canUserInstantiateAgentSync(a, this._agentPermissions, user, userRoleIds)
            )
            .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
    }

    /**
     * Returns active derived agents (`BaseAgentID != null`) owned by or shared with `user`.
     * By default excludes instantiable templates (`(InstantiationMode ?? 'None') !== 'None'`)
     * unless `options.includeTemplates` is explicitly `true`.
     * Optionally filters to instances descending from `rootOrBaseAgentId` at any depth along
     * `GetAgentInheritanceChain(a.ID)`.
     *
     * Ordered: owned instances first, `IsPrimaryInstance` first, then alphabetically by `Name`.
     */
    public GetUserDerivedAgents(
        user: UserInfo | undefined,
        rootOrBaseAgentId?: string,
        options?: { includeTemplates?: boolean }
    ): MJAIAgentEntityExtended[] {
        if (!user) {
            return [];
        }
        const includeTemplates = options?.includeTemplates === true;
        const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);
        const filtered = this._agents.filter(a => {
            if (a.Status !== 'Active' || !a.BaseAgentID) {
                return false;
            }
            if (!includeTemplates && (a.InstantiationMode ?? 'None') !== 'None') {
                return false;
            }
            const perms = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                a,
                this._agents,
                this._agentPermissions,
                user,
                userRoleIds
            );
            if (!perms.canView) {
                return false;
            }
            if (rootOrBaseAgentId) {
                const matchesAncestor =
                    UUIDsEqual(a.BaseAgentID, rootOrBaseAgentId) ||
                    this.hasAncestorInChain(a.ID, rootOrBaseAgentId);
                if (!matchesAncestor) {
                    return false;
                }
            }
            return true;
        });

        return filtered.sort((a, b) => {
            const aOwned = UUIDsEqual(a.OwnerUserID, user.ID) ? 1 : 0;
            const bOwned = UUIDsEqual(b.OwnerUserID, user.ID) ? 1 : 0;
            if (aOwned !== bOwned) return bOwned - aOwned;
            const aPrimary = a.IsPrimaryInstance ? 1 : 0;
            const bPrimary = b.IsPrimaryInstance ? 1 : 0;
            if (aPrimary !== bPrimary) return bPrimary - aPrimary;
            return (a.Name ?? '').localeCompare(b.Name ?? '');
        });
    }

    /**
     * User-scoped agent resolution by UUID or display name so multiple users naming their
     * personal bots `"Pepper"`, `"Jarvis"`, or `"Sage"` never collide or shadow system agents.
     *
     * Resolution precedence:
     * 1. Exact UUID match (visible to `user`, or any agent if `user` is omitted)
     * 2. User's owned active derived agents (`BaseAgentID != null && OwnerUserID === user.ID`)
     * 3. Shared active derived agents visible to `user`
     * 4. Root catalog agents (`BaseAgentID == null`) visible to `user`
     */
    public ResolveAgentForUser(
        nameOrId: string,
        user: UserInfo | undefined
    ): MJAIAgentEntityExtended | undefined {
        const trimmed = nameOrId?.trim();
        if (!trimmed) {
            return undefined;
        }
        this.ensureAgentsIndex();

        // 1. Exact UUID match
        const byId = this._agentsByID!.get(NormalizeUUID(trimmed));
        if (byId) {
            if (!user || this.CanUserViewAgentSync(byId, user)) {
                return byId;
            }
            return undefined;
        }

        const normName = trimmed.toLowerCase();
        if (!user) {
            return this._agentsByName!.get(normName);
        }

        const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);

        // 2. Owned derived active agents
        const ownedDerived = this._agents.find(
            a =>
                a.Status === 'Active' &&
                a.BaseAgentID != null &&
                UUIDsEqual(a.OwnerUserID, user.ID) &&
                (a.Name ?? '').trim().toLowerCase() === normName
        );
        if (ownedDerived) {
            return ownedDerived;
        }

        // 3. Shared derived active agents visible to user
        const sharedDerived = this._agents.find(
            a =>
                a.Status === 'Active' &&
                a.BaseAgentID != null &&
                (a.Name ?? '').trim().toLowerCase() === normName &&
                AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                    a,
                    this._agents,
                    this._agentPermissions,
                    user,
                    userRoleIds
                ).canView
        );
        if (sharedDerived) {
            return sharedDerived;
        }

        // 4. Root catalog agents
        const rootMatch = this._agents.find(
            a =>
                !a.BaseAgentID &&
                (a.Name ?? '').trim().toLowerCase() === normName &&
                AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                    a,
                    this._agents,
                    this._agentPermissions,
                    user,
                    userRoleIds
                ).canView
        );
        return rootMatch;
    }

    /**
     * Deterministically resolves a user's primary active personal derived instance
     * (`(InstantiationMode ?? 'None') === 'None'`) descending from `rootAgentIdOrName`
     * at any depth along `BaseAgentID` (for example, resolving *"Alice's Chief of Staff"*
     * or an intermediate L2 org template to Alice's `IsPrimaryInstance = true` *Pepper*
     * agent for inbound email wakes, inter-agent requests, and Agent Channels).
     *
     * Templates (`InstantiationMode !== 'None'`) are strictly excluded so a template author's
     * owned L2 template is never returned as their personal primary instance.
     *
     * Preference order among `userId`'s active owned personal instances under the target:
     * 1. Instance with `IsPrimaryInstance === true`
     * 2. Alphabetically first active instance (fallback when no primary flag is set)
     * 3. `undefined` when the user has not instantiated a personal instance under that target yet.
     */
    public ResolvePrimaryUserAgentInstance(
        rootAgentIdOrName: string,
        userId: string
    ): MJAIAgentEntityExtended | undefined {
        if (!rootAgentIdOrName || !userId) {
            return undefined;
        }
        this.ensureAgentsIndex();
        const rootAgent =
            this._agentsByID!.get(NormalizeUUID(rootAgentIdOrName)) ??
            this._agentsByName!.get(rootAgentIdOrName.trim().toLowerCase());
        const targetRootId = rootAgent?.ID ?? rootAgentIdOrName;

        const candidates = this._agents.filter(a => {
            if (
                a.Status !== 'Active' ||
                !a.BaseAgentID ||
                (a.InstantiationMode ?? 'None') !== 'None' ||
                !UUIDsEqual(a.OwnerUserID, userId)
            ) {
                return false;
            }
            if (UUIDsEqual(a.BaseAgentID, targetRootId)) {
                return true;
            }
            return this.hasAncestorInChain(a.ID, targetRootId);
        });

        if (candidates.length === 0) {
            return undefined;
        }
        const explicitPrimary = candidates.find(a => a.IsPrimaryInstance === true);
        if (explicitPrimary) {
            return explicitPrimary;
        }
        return candidates.sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''))[0];
    }

    /**
     * Resolves the most specific active, runnable descendant template (`InstantiationMode` is
     * `'Required'` or `'Optional'`) under `targetAgentIdOrName` when a user has no personal
     * derived instance yet (e.g., resolving an organization's L2 template when targeting an L1
     * core root so callers never bypass L2 to execute raw L1).
     *
     * Returns `undefined` if `targetAgentIdOrName` cannot be resolved, is already a concrete
     * personal derived instance, or has no active runnable descendant templates.
     */
    public ResolveNearestTemplateFallback(
        targetAgentIdOrName: string,
        user: UserInfo | undefined
    ): MJAIAgentEntityExtended | undefined {
        // Fail closed when user context is unavailable so private/unpermitted templates are never surfaced.
        if (!targetAgentIdOrName || !user) {
            return undefined;
        }
        this.ensureAgentsIndex();
        const targetAgent =
            this._agentsByID!.get(NormalizeUUID(targetAgentIdOrName)) ??
            this._agentsByName!.get(targetAgentIdOrName.trim().toLowerCase());
        if (!targetAgent || targetAgent.Status !== 'Active') {
            return undefined;
        }
        if (targetAgent.BaseAgentID && (targetAgent.InstantiationMode ?? 'None') === 'None') {
            return undefined;
        }

        const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);
        const candidates: Array<{ agent: MJAIAgentEntityExtended; depth: number }> = [];

        for (const a of this._agents) {
            if (
                a.Status !== 'Active' ||
                !a.BaseAgentID ||
                UUIDsEqual(a.ID, targetAgent.ID) ||
                (a.InstantiationMode !== 'Required' && a.InstantiationMode !== 'Optional')
            ) {
                continue;
            }
            const chain = this.GetAgentInheritanceChain(a.ID);
            if (!this.hasAncestorInChain(a.ID, targetAgent.ID)) {
                continue;
            }
            if (!this.canUserRunAgentSync(a, this._agentPermissions, user, userRoleIds)) {
                continue;
            }
            candidates.push({ agent: a, depth: chain.length });
        }

        if (candidates.length === 0) {
            return undefined;
        }
        candidates.sort((a, b) => {
            if (a.depth !== b.depth) {
                return b.depth - a.depth;
            }
            const aReq = a.agent.InstantiationMode === 'Required' ? 1 : 0;
            const bReq = b.agent.InstantiationMode === 'Required' ? 1 : 0;
            if (aReq !== bReq) {
                return bReq - aReq;
            }
            return (a.agent.Name ?? '').localeCompare(b.agent.Name ?? '');
        });
        return candidates[0].agent;
    }

    /**
     * Returns true when `targetAncestorId` appears strictly above `agentId` in its `BaseAgentID`
     * inheritance chain (excluding `agentId` itself).
     */
    private hasAncestorInChain(agentId: string, targetAncestorId: string): boolean {
        const chain = this.GetAgentInheritanceChain(agentId);
        if (chain.length < 2) {
            return false;
        }
        const ancestorIds = new UUIDSet(chain.slice(0, -1).map(node => node.ID));
        return ancestorIds.Has(targetAncestorId);
    }

    /**
     * Synchronous permission check using already-loaded `_agentPermissions` metadata.
     * Delegates to {@link AIAgentPermissionHelper.ComputeEffectivePermissionsSync} so
     * 2x2 RBAC and Ancestor `CanRun` semantics stay 100% consistent everywhere.
     */
    private canUserRunAgentSync(
        agent: MJAIAgentEntityExtended,
        allPermissions: MJAIAgentPermissionEntity[],
        user: UserInfo,
        userRoleIds: UUIDSet
    ): boolean {
        return AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
            agent,
            this._agents,
            allPermissions,
            user,
            userRoleIds
        ).canRun;
    }

    private canUserInstantiateAgentSync(
        agent: MJAIAgentEntityExtended,
        allPermissions: MJAIAgentPermissionEntity[],
        user: UserInfo,
        userRoleIds: UUIDSet
    ): boolean {
        const perms = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
            agent,
            this._agents,
            allPermissions,
            user,
            userRoleIds
        );
        return perms.canRun && perms.canInstantiate;
    }

    private summarizeAgentDescription(rawDescription: string | null | undefined): string {
        if (!rawDescription) {
            return 'No description available';
        }
        const firstLine = rawDescription.split(/\r?\n/).find(l => l.trim().length > 0) ?? '';
        const singleLine = firstLine.replace(/\s+/g, ' ').trim();
        if (!singleLine) {
            return 'No description available';
        }
        const maxLen = 140;
        if (singleLine.length <= maxLen) {
            return singleLine;
        }
        return `${singleLine.slice(0, maxLen - 3).trimEnd()}...`;
    }

    public get AgentActions(): MJAIAgentActionEntity[] {
        return this.GetConfigData<MJAIAgentActionEntity>('_agentActions');
    }

    /** All AI Skills (capability bundles), cached during Config(). Filter by Status yourself
     *  or use {@link GetSkillsForAgent} for the full agent-gating resolution. */
    public get Skills(): MJAISkillEntity[] {
        return this._skills;
    }

    /** Skill → Action bundling rows ("MJ: AI Skill Actions"), cached during Config(). */
    public get SkillActions(): MJAISkillActionEntity[] {
        return this._skillActions;
    }

    /** Skill → sub-agent bundling rows ("MJ: AI Skill Sub Agents"), cached during Config(). */
    public get SkillSubAgents(): MJAISkillSubAgentEntity[] {
        return this._skillSubAgents;
    }

    /** Agent ↔ Skill grant rows ("MJ: AI Agent Skills"), used when an agent's AcceptsSkills is 'Limited'. */
    public get AgentSkills(): MJAIAgentSkillEntity[] {
        return this._agentSkills;
    }

    /** Per-user / per-role skill permission grants ("MJ: AI Skill Permissions"), cached during Config().
     *  Consumed by {@link AISkillPermissionHelper} (the runtime gate). */
    public get SkillPermissions(): MJAISkillPermissionEntity[] {
        return this._skillPermissions;
    }

    /**
     * Resolves the set of skills a given agent may activate, honoring the three-layer
     * gate: {@link MJAIAgentEntityExtended.AcceptsSkills} on the agent, {@link MJAISkillEntity.Status}
     * on the catalog entry, and (when AcceptsSkills is 'Limited') {@link MJAIAgentSkillEntity.Status}
     * on the grant.
     *
     * - `AcceptsSkills = 'None'` (default) → no skills, regardless of catalog or grants.
     * - `AcceptsSkills = 'All'` → every `Active` skill in the catalog.
     * - `AcceptsSkills = 'Limited'` → only `Active` skills with an `Active` `MJ: AI Agent Skills` grant for this agent.
     *
     * When `user` is supplied, the agent-allowed set is additionally **intersected with the user's
     * run-permission** (via {@link AISkillPermissionHelper}) — i.e. only skills the
     * user is permitted to request survive. This is the single call the `/skill` picker and the
     * server-side RequestedSkills intersection guard use. Omit `user` for pure agent-gating (e.g.
     * resolving the full activatable catalog independent of who is asking).
     *
     * @param agent - The agent to resolve available skills for.
     * @param user - Optional user; when present, filters to skills the user can Run.
     * @returns MJAISkillEntity[] - Active skills the agent may activate (empty if AcceptsSkills is 'None').
     */
    /**
     * Resolves the effective narrowed `AcceptsSkills` value down the agent's `BaseAgentID`
     * chain (`All` -> `Limited` -> `None`) without reading unrelated scalar columns.
     */
    private resolveEffectiveAcceptsSkills(agent: MJAIAgentEntityExtended): MJAIAgentEntity['AcceptsSkills'] {
        const nodes = this.resolveInheritanceNodesForAgent(agent);
        const acceptsRank: Record<MJAIAgentEntity['AcceptsSkills'], number> = {
            None: 0,
            Limited: 1,
            All: 2,
        };
        let effective: MJAIAgentEntity['AcceptsSkills'] = nodes[0]?.AcceptsSkills ?? 'None';
        for (let i = 1; i < nodes.length; i++) {
            const nodeAccepts = nodes[i].AcceptsSkills;
            if (nodeAccepts != null && (acceptsRank[nodeAccepts] ?? 0) < (acceptsRank[effective] ?? 0)) {
                effective = nodeAccepts;
            }
        }
        return effective;
    }

    /**
     * Resolves the effective narrowed `SkillActivationMode` across all configuration tiers
     * (`AIAgentType` -> `AIAgentCategory` chain -> `BaseAgentID` chain -> leaf `AIAgent`,
     * `Auto` -> `RequestedOnly`) by delegating to {@link ResolveEffectiveAgentProperties} (R3-9).
     */
    private resolveEffectiveSkillActivationMode(agent: MJAIAgentEntityExtended): MJAIAgentEntity['SkillActivationMode'] {
        return this.ResolveEffectiveAgentProperties(agent).SkillActivationMode;
    }

    public GetSkillsForAgent(agent: MJAIAgentEntityExtended, user?: UserInfo): MJAISkillEntity[] {
        if (!agent) {
            return [];
        }

        const effectiveAcceptsSkills = this.resolveEffectiveAcceptsSkills(agent);
        if (effectiveAcceptsSkills === 'None') {
            return [];
        }

        const activeSkills = this._skills.filter(s => s.Status === 'Active');

        let agentSkills: MJAISkillEntity[];
        if (effectiveAcceptsSkills === 'All') {
            agentSkills = activeSkills;
        } else {
            // 'Limited' — walk BaseAgentID inheritance chain root -> leaf;
            // non-Active rows always veto; net-new Active grants on derived hops require allowWidenFromBase: true.
            const nodes = this.resolveInheritanceNodesForAgent(agent);
            const chainIds = nodes.map(a => a.ID);
            const chainIdSet = new UUIDSet(chainIds);
            const grantsByAgentId = new Map<string, MJAIAgentSkillEntity[]>();
            for (const gs of this._agentSkills) {
                if (chainIdSet.Has(gs.AgentID)) {
                    const key = NormalizeUUID(gs.AgentID);
                    const list = grantsByAgentId.get(key) ?? [];
                    list.push(gs);
                    grantsByAgentId.set(key, list);
                }
            }
            const grantedSkillIDs = new Set<string>();
            for (let idx = 0; idx < nodes.length; idx++) {
                const isRoot = idx === 0;
                const canWiden = idx > 0 && DoesAgentAllowWidenFromBase(nodes[idx].Configuration);
                const grants = grantsByAgentId.get(NormalizeUUID(nodes[idx].ID)) ?? [];
                for (const grant of grants) {
                    const normSkillId = NormalizeUUID(grant.SkillID);
                    if (grant.Status !== 'Active') {
                        grantedSkillIDs.delete(normSkillId);
                    } else if (isRoot || canWiden) {
                        grantedSkillIDs.add(normSkillId);
                    }
                }
            }
            agentSkills = activeSkills.filter(s => grantedSkillIDs.has(NormalizeUUID(s.ID)));
        }

        if (!user) {
            return agentSkills;
        }

        // Intersect with the user's run-permission (synchronous — cache already loaded).
        return agentSkills.filter(s =>
            AISkillPermissionHelper.ComputeEffectivePermissions(s, this._skillPermissions, user).canRun
        );
    }

    /**
     * Resolves the subset of {@link GetSkillsForAgent} that the agent may **self-activate** —
     * i.e. the skills eligible to appear in the agent's prompt catalog and to be activated by an
     * agent-initiated `Skill` step, without an explicit user request.
     *
     * Self-activation is governed by the **double activation gate** (added in v5.45), on top of
     * all availability gates enforced by {@link GetSkillsForAgent}:
     *
     * - **`agent.SkillActivationMode === 'Auto'`** — the agent side of the gate. The default is
     *   `'RequestedOnly'`, meaning the agent's prompt catalog is empty and skills only enter its
     *   runs via explicit user requests (`/skill` mentions → `ExecuteAgentParams.requestedSkillIDs`).
     * - **`skill.ActivationMode === 'Auto'`** — the skill side. The default is `'RequestedOnly'`,
     *   meaning the skill never appears in ANY agent's catalog regardless of agent posture.
     *
     * Auto × Auto is the deliberately-configured "super agent" posture — an agent that may expand
     * its own tool surface at runtime. Because both defaults are `'RequestedOnly'`, that posture
     * always requires two explicit opt-ins and can never arise accidentally ("skill leakage").
     *
     * The **requested path is NOT gated by ActivationMode** — a user's explicit `/skill` request
     * for a `RequestedOnly` skill is honored (subject to the availability gates); use
     * {@link GetSkillsForAgent} for that path.
     *
     * @param agent - The agent to resolve the self-activatable catalog for.
     * @param user - Optional user; when present, additionally filters to skills the user can Run
     *               (same semantics as {@link GetSkillsForAgent}).
     * @returns Active skills the agent may self-activate (empty when either side of the double
     *          gate is 'RequestedOnly', or when no availability gate passes).
     */
    public GetAutoActivatableSkillsForAgent(agent: MJAIAgentEntityExtended, user?: UserInfo): MJAISkillEntity[] {
        if (!agent) {
            return [];
        }
        if (this.resolveEffectiveSkillActivationMode(agent) !== 'Auto') {
            return [];
        }
        return this.GetSkillsForAgent(agent, user).filter(s => s.ActivationMode === 'Auto');
    }

    /**
     * Returns the ActionIDs bundled into a skill (via "MJ: AI Skill Actions"). Callers resolve
     * the full `MJActionEntity` objects from their own Action cache (e.g. `ActionEngineServer`)
     * to avoid a cross-package dependency here.
     */
    public GetSkillActionIDs(skillID: string): string[] {
        return this._skillActions
            .filter(sa => UUIDsEqual(sa.SkillID, skillID))
            .map(sa => sa.ActionID);
    }

    /**
     * The subset of {@link GetSkillActionIDs} that joins the activating agent's run: rows with
     * `ExposeToModel` set. A bundled action with the flag off stays associated with the skill (SKILL.md
     * export, tooling) but is left out of the run — not described to the model and not executable by
     * the agent; application code invokes it through the Actions API. An action a person triggers
     * through the UI on a later turn (a menu button in the skill's reply) is the case. This is what
     * `BaseAgent.enableSkillCapabilities` pushes onto the run; {@link GetSkillActionIDs} (every bundled
     * row) is unchanged for export and the integration checks.
     */
    public GetSkillExposedActionIDs(skillID: string): string[] {
        return this._skillActions
            .filter(sa => UUIDsEqual(sa.SkillID, skillID) && sa.ExposeToModel !== false)
            .map(sa => sa.ActionID);
    }

    /**
     * The subset of {@link GetSkillActionIDs} marked as briefing contributors (`Role = 'Briefing' | 'Both'`).
     * Invoked in parallel by `Assemble My Briefing` so a Loop agent (such as Chief of Staff) collects
     * deterministic per-app briefing sections without relying on prompt memory or cluttering its tool list.
     */
    public GetSkillBriefingActionIDs(skillID: string): string[] {
        return this._skillActions
            .filter(sa => UUIDsEqual(sa.SkillID, skillID) && (sa.Role === 'Briefing' || sa.Role === 'Both'))
            .map(sa => sa.ActionID);
    }

    /**
     * Returns every briefing contributor (`Role = 'Briefing' | 'Both'`) across all skills granted
     * to `agent` that `user` is permitted to use (via {@link GetSkillsForAgent}). Deduplicates by `ActionID`.
     */
    public GetBriefingActionsForAgent(
        agent: MJAIAgentEntityExtended,
        user?: UserInfo
    ): Array<{ skill: MJAISkillEntity; actionID: string }> {
        const skills = this.GetSkillsForAgent(agent, user);
        const seen = new Set<string>();
        const entries: Array<{ skill: MJAISkillEntity; actionID: string }> = [];
        for (const skill of skills) {
            for (const actionID of this.GetSkillBriefingActionIDs(skill.ID)) {
                const key = actionID.trim().toLowerCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    entries.push({ skill, actionID });
                }
            }
        }
        return entries;
    }

    /**
     * Returns the sub-agent IDs bundled into a skill (via "MJ: AI Skill Sub Agents"). Callers
     * resolve the full `MJAIAgentEntityExtended` objects via `this.Agents` / `GetAgentByID`.
     */
    public GetSkillSubAgentIDs(skillID: string): string[] {
        return this._skillSubAgents
            .filter(sa => UUIDsEqual(sa.SkillID, skillID))
            .map(sa => sa.SubAgentID);
    }

    public get AgentPrompts(): MJAIAgentPromptEntity[] {
        return this.GetConfigData<MJAIAgentPromptEntity>('_agentPrompts');
    }

    /**
     * Cached array of AI Agent Configurations loaded from the database.
     * These define semantic presets for agents (e.g., "Fast", "High Quality").
     */
    public get AgentConfigurations(): MJAIAgentConfigurationEntity[] {
        return this.GetConfigData<MJAIAgentConfigurationEntity>('_agentConfigurations');
    }

    /**
     * Gets all configuration presets for a specific agent
     * @param agentId The agent ID
     * @param activeOnly If true, only returns Active status presets (default: true)
     * @returns Array of configuration presets sorted by Priority
     */
    public GetAgentConfigurationPresets(agentId: string, activeOnly: boolean = true): MJAIAgentConfigurationEntity[] {
        this.ensureAgentConfigurationsIndex();
        const chain = this.GetAgentInheritanceChain(agentId);
        const idsRootToLeaf = chain.length > 0 ? chain.map(a => NormalizeUUID(a.ID)) : [NormalizeUUID(agentId)];

        const byPresetName = new Map<string, MJAIAgentConfigurationEntity>();
        for (const id of idsRootToLeaf) {
            const raw = this._agentConfigurationsByAgentID!.get(id) ?? [];
            for (const preset of raw) {
                const key = (preset.Name ?? preset.ID).trim().toLowerCase();
                if (activeOnly && preset.Status !== 'Active') {
                    byPresetName.delete(key);
                } else {
                    byPresetName.set(key, preset);
                }
            }
        }
        return Array.from(byPresetName.values()).sort((a, b) => a.Priority - b.Priority);
    }

    /**
     * Gets the default configuration preset for an agent
     * @param agentId The agent ID
     * @returns The default preset, or undefined if none exists
     */
    public GetDefaultAgentConfigurationPreset(agentId: string): MJAIAgentConfigurationEntity | undefined {
        const presets = this.GetAgentConfigurationPresets(agentId, true);
        return presets.find(ac => ac.IsDefault);
    }

    /**
     * Gets a specific configuration preset by agent ID and preset name
     * @param agentId The agent ID
     * @param presetName The preset name (e.g., "Fast", "HighQuality")
     * @returns The configuration preset, or undefined if not found
     */
    public GetAgentConfigurationPresetByName(agentId: string, presetName: string): MJAIAgentConfigurationEntity | undefined {
        const presets = this.GetAgentConfigurationPresets(agentId, true);
        return presets.find(ac => ac.Name === presetName);
    }

    public get AgentNoteTypes(): MJAIAgentNoteTypeEntity[] {
        return this.GetConfigData<MJAIAgentNoteTypeEntity>('_agentNoteTypes');
    }

    /**
     * All `MJ: AI Agent Co Agents` affinity rows, cached during Config(). Each row relates an
     * owning agent (`CoAgentID` — for Type='CoAgent', a Realtime-type co-agent) to EITHER a
     * specific paired agent (`TargetAgentID`) or a whole agent type (`TargetAgentTypeID`),
     * with `Type` naming the relationship nature (only 'CoAgent' is implemented today; the
     * other values are reserved). Ordered for pickers via `Sequence`; `IsDefault` marks the
     * co-agent's default target (agent rows) or the type's default co-agent (type rows);
     * `Status='Disabled'` rows are kept for audit but must be ignored by resolution. A
     * co-agent with ZERO Active 'CoAgent' rows is universal (it can front any target).
     * Small metadata table — filter client-side (e.g. `UUIDsEqual(row.CoAgentID, ...)`)
     * rather than issuing RunViews. NOTE: the dataset is registered conditionally (see
     * Config()); on a clean-install CodeGen bootstrap this is [] until the entity exists.
     */
    public get AgentCoAgents(): MJAIAgentCoAgentEntity[] {
        return this.GetConfigData<MJAIAgentCoAgentEntity>('_agentCoAgents');
    }

    /**
     * All `MJ: AI Agent Channels` interactive-channel registry rows, cached during Config().
     * Each row declares a realtime channel surface (e.g. Whiteboard) with its server/client
     * plugin class keys and transport type; only rows with `IsActive` may be attached to a
     * session. Small metadata table — filter client-side (e.g. `c => c.IsActive`) rather than
     * issuing RunViews.
     */
    public get AgentChannels(): MJAIAgentChannelEntity[] {
        return this.GetConfigData<MJAIAgentChannelEntity>('_agentChannels');
    }

    public get AgentPermissions(): MJAIAgentPermissionEntity[] {
        return this.GetConfigData<MJAIAgentPermissionEntity>('_agentPermissions');
    }

    public AgenteNoteTypeIDByName(agentNoteTypeName: string): string {
        return this._agentNoteTypes.find(a => a.Name.trim().toLowerCase() === agentNoteTypeName.trim().toLowerCase())?.ID;
    }

    public get AgentNotes(): MJAIAgentNoteEntity[] {
        return this.GetConfigData<MJAIAgentNoteEntity>('_agentNotes');
    }

    /**
     * All scoped prompt parts (MJ: Scoped Prompt Parts). Cached like AgentNotes;
     * resolved by scope + assembled into role-faithful messages by the
     * ScopedPromptPartInjector. See plans/scoped-prompt-components.
     */
    public get ScopedPromptParts(): MJScopedPromptPartEntity[] {
        return this._scopedPromptParts;
    }

    /**
     * All scoped prompt configs (MJ: Scoped Prompt Configs). Cached like ScopedPromptParts;
     * the run-settings sibling of parts — resolved by scope + overlaid onto AIPromptParams by
     * the ScopedPromptConfigResolver. See plans/scoped-prompt-components.
     */
    public get ScopedPromptConfigs(): MJScopedPromptConfigEntity[] {
        return this._scopedPromptConfigs;
    }

    public get AgentExamples(): MJAIAgentExampleEntity[] {
        return this.GetConfigData<MJAIAgentExampleEntity>('_agentExamples');
    }

    public get VendorTypeDefinitions(): MJAIVendorTypeDefinitionEntity[] {
        return this.GetConfigData<MJAIVendorTypeDefinitionEntity>('_vendorTypeDefinitions');
    }

    /**
     * The ID of the "Inference Provider" vendor-type definition, or `undefined` if no such
     * definition is loaded. Memoized — the underlying lookup is a linear scan of
     * {@link VendorTypeDefinitions}, but this getter caches the result for the lifetime of a
     * loaded engine (reset on reload). Prefer {@link IsInferenceProvider} for the common
     * "is this model-vendor an inference provider?" check.
     */
    public get InferenceProviderTypeID(): string | undefined {
        if (this._inferenceProviderTypeID === undefined) {
            this._inferenceProviderTypeID =
                this._vendorTypeDefinitions.find(vt => vt.Name === 'Inference Provider')?.ID ?? null;
        }
        return this._inferenceProviderTypeID ?? undefined;
    }

    /** Memoized ID of the "Model Developer" vendor-type definition. */
    public get ModelDeveloperTypeID(): string | undefined {
        if (this._modelDeveloperTypeID === undefined) {
            this._modelDeveloperTypeID =
                this._vendorTypeDefinitions.find(vt => vt.Name === 'Model Developer')?.ID ?? null;
        }
        return this._modelDeveloperTypeID ?? undefined;
    }

    /**
     * Returns true when the given model-vendor record represents a *model developer*
     * (the organization that trained/released the model).
     */
    public IsModelDeveloper(modelVendor: MJAIModelVendorEntity): boolean {
        const devTypeID = this.ModelDeveloperTypeID;
        if (!devTypeID) {
            return false;
        }
        return UUIDsEqual(modelVendor.TypeID, devTypeID);
    }

    /**
     * Returns true when the given model-vendor record represents an *inference provider*
     * (a service that runs the model) rather than a *model developer* (the company that
     * trained it). This is the canonical check — use it instead of re-scanning
     * {@link VendorTypeDefinitions} at each call site.
     *
     * Resolution: compares `modelVendor.TypeID` against the memoized "Inference Provider"
     * type ID. If that type isn't loaded (should be rare), falls back to "anything that is
     * not explicitly a Model Developer is treated as an inference provider".
     */
    public IsInferenceProvider(modelVendor: MJAIModelVendorEntity): boolean {
        const inferenceTypeID = this.InferenceProviderTypeID;
        if (!inferenceTypeID) {
            // Fallback: no Inference Provider type loaded — treat non-developers as inference providers.
            return !UUIDsEqual(modelVendor.TypeID, this.ModelDeveloperTypeID);
        }
        return UUIDsEqual(modelVendor.TypeID, inferenceTypeID);
    }

    /**
     * O(1) lookup of a model by ID. Lazily built from {@link Models}; reset on reload.
     * Use instead of `Models.find(m => UUIDsEqual(m.ID, id))` in hot paths.
     */
    public get ModelsByID(): Map<string, MJAIModelEntityExtended> {
        if (!this._modelsByID) {
            this._modelsByID = new Map(this._models.map(m => [NormalizeUUID(m.ID), m]));
        }
        return this._modelsByID;
    }

    /** O(1) lookup of a vendor by ID. Lazily built from {@link Vendors}; reset on reload. */
    public get VendorsByID(): Map<string, MJAIVendorEntity> {
        if (!this._vendorsByID) {
            this._vendorsByID = new Map(this._vendors.map(v => [NormalizeUUID(v.ID), v]));
        }
        return this._vendorsByID;
    }

    /** O(1) lookup of a model type by ID. Lazily built from {@link ModelTypes}; reset on reload. */
    public get ModelTypesByID(): Map<string, MJAIModelTypeEntity> {
        if (!this._modelTypesByID) {
            this._modelTypesByID = new Map(this._modelTypes.map(mt => [NormalizeUUID(mt.ID), mt]));
        }
        return this._modelTypesByID;
    }

    /** O(1) lookup of a configuration by ID. Lazily built from {@link Configurations}; reset on reload. */
    public get ConfigurationsByID(): Map<string, MJAIConfigurationEntity> {
        if (!this._configurationsByID) {
            this._configurationsByID = new Map(this._configurations.map(c => [NormalizeUUID(c.ID), c]));
        }
        return this._configurationsByID;
    }

    /**
     * Model-vendor records grouped by ModelID. Lazily built from {@link ModelVendors}; reset on reload.
     * Use instead of `ModelVendors.filter(mv => UUIDsEqual(mv.ModelID, id))` in hot paths.
     * NOTE: the per-model `MJAIModelEntityExtended.ModelVendors` property is the preferred
     * accessor when you already hold the model entity; this index serves callers that only
     * have a ModelID.
     */
    public get ModelVendorsByModelID(): Map<string, MJAIModelVendorEntity[]> {
        if (!this._modelVendorsByModelID) {
            const map = new Map<string, MJAIModelVendorEntity[]>();
            for (const mv of this._modelVendors) {
                const key = NormalizeUUID(mv.ModelID);
                const list = map.get(key);
                if (list) {
                    list.push(mv);
                } else {
                    map.set(key, [mv]);
                }
            }
            this._modelVendorsByModelID = map;
        }
        return this._modelVendorsByModelID;
    }

    /**
     * Prompt-model associations grouped by PromptID. Lazily built from {@link PromptModels}; reset on reload.
     * Use instead of `PromptModels.filter(pm => UUIDsEqual(pm.PromptID, id))` in hot paths.
     */
    public get PromptModelsByPromptID(): Map<string, MJAIPromptModelEntity[]> {
        // Through the getter, not `_promptModels`: a user who cannot read prompt models must get the same
        // PermissionConstrainedError, not an empty index that reads as "this prompt has no model bindings".
        const promptModels = this.PromptModels;
        if (!this._promptModelsByPromptID) {
            const map = new Map<string, MJAIPromptModelEntity[]>();
            for (const pm of promptModels) {
                const key = NormalizeUUID(pm.PromptID);
                const list = map.get(key);
                if (list) {
                    list.push(pm);
                } else {
                    map.set(key, [pm]);
                }
            }
            this._promptModelsByPromptID = map;
        }
        return this._promptModelsByPromptID;
    }

    private ensureAgentsIndex(): void {
        if (!this._agentsByID || this._agentsIndexedRef !== this._agents || this._agentsIndexedLen !== this._agents.length) {
            const byId = new Map<string, MJAIAgentEntityExtended>();
            const byName = new Map<string, MJAIAgentEntityExtended>();
            const byParentId = new Map<string, MJAIAgentEntityExtended[]>();
            // Pass 1: Index all agents by ID & ParentID, and register ROOT catalog agents
            // (BaseAgentID == null) into _agentsByName first so personal derived instances
            // named "Pepper", "Jarvis", or "Sage" can never shadow system catalog agents.
            for (const a of this._agents) {
                if (a.ID) {
                    byId.set(NormalizeUUID(a.ID), a);
                }
                if (a.Name && !a.BaseAgentID) {
                    const normName = a.Name.trim().toLowerCase();
                    if (!byName.has(normName)) {
                        byName.set(normName, a);
                    }
                }
                if (a.ParentID) {
                    const normParent = NormalizeUUID(a.ParentID);
                    let list = byParentId.get(normParent);
                    if (!list) {
                        list = [];
                        byParentId.set(normParent, list);
                    }
                    list.push(a);
                }
            }
            // Pass 2: Register derived agents by name only if no root catalog agent claims that name.
            for (const a of this._agents) {
                if (a.Name && a.BaseAgentID) {
                    const normName = a.Name.trim().toLowerCase();
                    if (!byName.has(normName)) {
                        byName.set(normName, a);
                    }
                }
            }
            this._agentsByID = byId;
            this._agentsByName = byName;
            this._childAgentsByParentID = byParentId;
            this._agentInheritanceChainCache.clear();
            this._agentsIndexedRef = this._agents;
            this._agentsIndexedLen = this._agents.length;
        }
    }

    private ensureAgentRelationshipsIndex(): void {
        if (!this._agentRelationshipsByAgentID || this._agentRelationshipsIndexedRef !== this._agentRelationships || this._agentRelationshipsIndexedLen !== this._agentRelationships.length) {
            const byAgentId = new Map<string, MJAIAgentRelationshipEntity[]>();
            for (const ar of this._agentRelationships) {
                if (!ar.AgentID) continue;
                const key = NormalizeUUID(ar.AgentID);
                let list = byAgentId.get(key);
                if (!list) {
                    list = [];
                    byAgentId.set(key, list);
                }
                list.push(ar);
            }
            this._agentRelationshipsByAgentID = byAgentId;
            this._agentRelationshipsIndexedRef = this._agentRelationships;
            this._agentRelationshipsIndexedLen = this._agentRelationships.length;
        }
    }

    private ensureModelPriceUnitTypesIndex(): void {
        const arr = this.ModelPriceUnitTypes;
        if (!this._modelPriceUnitTypesByID || this._modelPriceUnitTypesIndexedRef !== arr || this._modelPriceUnitTypesIndexedLen !== arr.length) {
            const byId = new Map<string, MJAIModelPriceUnitTypeEntity>();
            for (const put of arr) {
                if (put.ID) {
                    byId.set(NormalizeUUID(put.ID), put);
                }
            }
            this._modelPriceUnitTypesByID = byId;
            this._modelPriceUnitTypesIndexedRef = arr;
            this._modelPriceUnitTypesIndexedLen = arr.length;
        }
    }

    private ensureAgentConfigurationsIndex(): void {
        if (!this._agentConfigurationsByAgentID || this._agentConfigurationsIndexedRef !== this._agentConfigurations || this._agentConfigurationsIndexedLen !== this._agentConfigurations.length) {
            const byAgentId = new Map<string, MJAIAgentConfigurationEntity[]>();
            for (const ac of this._agentConfigurations) {
                if (!ac.AgentID) continue;
                const key = NormalizeUUID(ac.AgentID);
                let list = byAgentId.get(key);
                if (!list) {
                    list = [];
                    byAgentId.set(key, list);
                }
                list.push(ac);
            }
            this._agentConfigurationsByAgentID = byAgentId;
            this._agentConfigurationsIndexedRef = this._agentConfigurations;
            this._agentConfigurationsIndexedLen = this._agentConfigurations.length;
        }
    }

    private ensureConfigurationParamsIndex(): void {
        if (!this._configurationParamsByConfigID || this._configurationParamsIndexedRef !== this._configurationParams || this._configurationParamsIndexedLen !== this._configurationParams.length) {
            const byConfigId = new Map<string, MJAIConfigurationParamEntity[]>();
            for (const p of this._configurationParams) {
                if (!p.ConfigurationID) continue;
                const key = NormalizeUUID(p.ConfigurationID);
                let list = byConfigId.get(key);
                if (!list) {
                    list = [];
                    byConfigId.set(key, list);
                }
                list.push(p);
            }
            this._configurationParamsByConfigID = byConfigId;
            this._configurationParamsIndexedRef = this._configurationParams;
            this._configurationParamsIndexedLen = this._configurationParams.length;
        }
    }

    private ensureModalitiesIndex(): void {
        if (!this._modalitiesByID || this._modalitiesIndexedRef !== this._modalities || this._modalitiesIndexedLen !== this._modalities.length) {
            const byId = new Map<string, MJAIModalityEntity>();
            const byName = new Map<string, MJAIModalityEntity>();
            for (const m of this._modalities) {
                if (m.ID) {
                    byId.set(NormalizeUUID(m.ID), m);
                }
                if (m.Name) {
                    const normName = m.Name.toLowerCase();
                    if (!byName.has(normName)) {
                        byName.set(normName, m);
                    }
                }
            }
            this._modalitiesByID = byId;
            this._modalitiesByName = byName;
            this._modalitiesIndexedRef = this._modalities;
            this._modalitiesIndexedLen = this._modalities.length;
        }
    }

    private ensureAgentStepsIndex(): void {
        if (!this._agentStepsByID || this._agentStepsIndexedRef !== this._agentSteps || this._agentStepsIndexedLen !== this._agentSteps.length) {
            const byId = new Map<string, MJAIAgentStepEntity>();
            const byAgentId = new Map<string, MJAIAgentStepEntity[]>();
            for (const step of this._agentSteps) {
                if (step.ID) {
                    byId.set(NormalizeUUID(step.ID), step);
                }
                if (step.AgentID) {
                    const key = NormalizeUUID(step.AgentID);
                    let list = byAgentId.get(key);
                    if (!list) {
                        list = [];
                        byAgentId.set(key, list);
                    }
                    list.push(step);
                }
            }
            this._agentStepsByID = byId;
            this._agentStepsByAgentID = byAgentId;
            this._agentStepsIndexedRef = this._agentSteps;
            this._agentStepsIndexedLen = this._agentSteps.length;
        }
    }

    private ensureAgentStepPathsIndex(): void {
        if (!this._agentStepPathsByOriginStepID || this._agentStepPathsIndexedRef !== this._agentStepPaths || this._agentStepPathsIndexedLen !== this._agentStepPaths.length) {
            const byOriginId = new Map<string, MJAIAgentStepPathEntity[]>();
            for (const path of this._agentStepPaths) {
                if (!path.OriginStepID) continue;
                const key = NormalizeUUID(path.OriginStepID);
                let list = byOriginId.get(key);
                if (!list) {
                    list = [];
                    byOriginId.set(key, list);
                }
                list.push(path);
            }
            this._agentStepPathsByOriginStepID = byOriginId;
            this._agentStepPathsIndexedRef = this._agentStepPaths;
            this._agentStepPathsIndexedLen = this._agentStepPaths.length;
        }
    }

    public get Vendors(): MJAIVendorEntity[] {
        return this.GetConfigData<MJAIVendorEntity>('_vendors');
    }

    public get ModelVendors(): MJAIModelVendorEntity[] {
        return this.GetConfigData<MJAIModelVendorEntity>('_modelVendors');
    }

    public get CredentialBindings(): MJAICredentialBindingEntity[] {
        return this.GetConfigData<MJAICredentialBindingEntity>('_credentialBindings');
    }

    public get VendorAgreements(): MJAIVendorAgreementEntity[] {
        return this.GetConfigData<MJAIVendorAgreementEntity>('_vendorAgreements');
    }

    public get VendorAgreementTerms(): MJAIVendorAgreementTermEntity[] {
        return this.GetConfigData<MJAIVendorAgreementTermEntity>('_vendorAgreementTerms');
    }

    public get VendorAgreementCredentials(): MJAIVendorAgreementCredentialEntity[] {
        return this.GetConfigData<MJAIVendorAgreementCredentialEntity>('_vendorAgreementCredentials');
    }

    public get PrivacyRequirements(): MJAIPrivacyRequirementEntity[] {
        return this.GetConfigData<MJAIPrivacyRequirementEntity>('_privacyRequirements');
    }

    public get PrivacyRequirementsByID(): Map<string, MJAIPrivacyRequirementEntity> {
        if (!this._privacyRequirementsByID) {
            this._privacyRequirementsByID = new Map(this._privacyRequirements.map(r => [NormalizeUUID(r.ID), r]));
        }
        return this._privacyRequirementsByID;
    }

    public get VendorAgreementsByID(): Map<string, MJAIVendorAgreementEntity> {
        if (!this._vendorAgreementsByID) {
            this._vendorAgreementsByID = new Map(this._vendorAgreements.map(a => [NormalizeUUID(a.ID), a]));
        }
        return this._vendorAgreementsByID;
    }

    public get ActiveStandardAgreementByVendorID(): Map<string, MJAIVendorAgreementEntity> {
        if (!this._activeStandardAgreementByVendorID) {
            const map = new Map<string, MJAIVendorAgreementEntity>();
            for (const agreement of this._vendorAgreements) {
                if (agreement.AgreementType === 'Standard' && agreement.Status === 'Active') {
                    map.set(NormalizeUUID(agreement.VendorID), agreement);
                }
            }
            this._activeStandardAgreementByVendorID = map;
        }
        return this._activeStandardAgreementByVendorID;
    }

    public get ActiveAgreementCredentialByCredentialID(): Map<string, MJAIVendorAgreementCredentialEntity> {
        if (!this._activeAgreementCredentialByCredentialID) {
            const map = new Map<string, MJAIVendorAgreementCredentialEntity>();
            for (const link of this._vendorAgreementCredentials) {
                if (link.Status === 'Active') {
                    map.set(NormalizeUUID(link.CredentialID), link);
                }
            }
            this._activeAgreementCredentialByCredentialID = map;
        }
        return this._activeAgreementCredentialByCredentialID;
    }

    public get TermsByAgreementID(): Map<string, MJAIVendorAgreementTermEntity[]> {
        if (!this._termsByAgreementID) {
            const map = new Map<string, MJAIVendorAgreementTermEntity[]>();
            for (const term of this._vendorAgreementTerms) {
                const key = NormalizeUUID(term.AgreementID);
                const bucket = map.get(key);
                if (bucket) {
                    bucket.push(term);
                } else {
                    map.set(key, [term]);
                }
            }
            this._termsByAgreementID = map;
        }
        return this._termsByAgreementID;
    }

    public get ModelDevelopersByModelID(): Map<string, MJAIModelVendorEntity[]> {
        if (!this._modelDevelopersByModelID) {
            const map = new Map<string, MJAIModelVendorEntity[]>();
            for (const mv of this._modelVendors) {
                if (this.IsModelDeveloper(mv)) {
                    const key = NormalizeUUID(mv.ModelID);
                    const bucket = map.get(key);
                    if (bucket) {
                        bucket.push(mv);
                    } else {
                        map.set(key, [mv]);
                    }
                }
            }
            this._modelDevelopersByModelID = map;
        }
        return this._modelDevelopersByModelID;
    }

    private selectInstanceDefaultPrivacyRequirementID(settings: ReadonlyArray<MJApplicationSettingEntity>): string | null {
        const isPrivacyDefaultSetting = (s: MJApplicationSettingEntity): boolean =>
            typeof s.Name === 'string' && s.Name.trim().toLowerCase() === 'ai.defaultprivacyrequirementid';
        const globalRow = settings.find((s) => isPrivacyDefaultSetting(s) && !s.ApplicationID);
        const row = globalRow ?? settings.find(isPrivacyDefaultSetting);
        const val = row?.Value?.trim();
        return val && val.length > 0 ? val : null;
    }

    /**
     * Global instance-wide default `AIPrivacyRequirement.ID` configured via `MJ: Application Settings`
     * (`Name = 'AI.DefaultPrivacyRequirementID'`), preferring a global (`ApplicationID IS NULL`) row.
     */
    public get InstanceDefaultPrivacyRequirementID(): string | null {
        const settings = this.GetConfigData<MJApplicationSettingEntity>('_privacyApplicationSettings');
        return this.selectInstanceDefaultPrivacyRequirementID(settings);
    }

    /**
     * Returns all non-null `PrivacyRequirementID` entries along an agent's `BaseAgentID` inheritance
     * chain (`root -> ... -> leaf`), preserving monotonic ordering without exposing restricted fields.
     */
    public GetAgentPrivacyRequirementChain(agentId: string): ReadonlyArray<{ ID: string; Tier: 'BaseAgent' | 'Agent' }> {
        const chain = this.GetAgentInheritanceChain(agentId);
        const result: Array<{ ID: string; Tier: 'BaseAgent' | 'Agent' }> = [];
        for (let i = 0; i < chain.length; i++) {
            const reqId = ReadPrivacyRequirementID(chain[i]);
            if (reqId) {
                result.push({ ID: reqId, Tier: i === chain.length - 1 ? 'Agent' : 'BaseAgent' });
            }
        }
        return result;
    }

    /** O(1)/cached lookup for a prompt by ID. */
    public GetPromptByID(promptId: string): MJAIPromptEntityExtended | undefined {
        return this._prompts.find(p => UUIDsEqual(p.ID, promptId));
    }

    /** Shared {@link AIPrivacyPolicyEvaluator} backed by this engine's live cached catalog. */
    public get PrivacyEvaluator(): AIPrivacyPolicyEvaluator {
        if (!this._privacyEvaluator) {
            this._privacyEvaluator = new AIPrivacyPolicyEvaluator(this);
        }
        return this._privacyEvaluator;
    }

    /**
     * Gets credential bindings for a specific target, filtered by binding type and sorted by priority.
     * Only returns active bindings.
     * @param bindingType - The type of binding: 'Vendor', 'ModelVendor', or 'PromptModel'
     * @param targetId - The ID of the target entity (AIVendorID, AIModelVendorID, or AIPromptModelID)
     * @returns Array of active credential bindings sorted by Priority (lower = higher priority)
     */
    public GetCredentialBindingsForTarget(
        bindingType: 'Vendor' | 'ModelVendor' | 'PromptModel',
        targetId: string
    ): MJAICredentialBindingEntity[] {
        return this._credentialBindings
            .filter(b => {
                if (!b.IsActive) return false;
                if (b.BindingType !== bindingType) return false;

                switch (bindingType) {
                    case 'Vendor':
                        return UUIDsEqual(b.AIVendorID, targetId);
                    case 'ModelVendor':
                        return UUIDsEqual(b.AIModelVendorID, targetId);
                    case 'PromptModel':
                        return UUIDsEqual(b.AIPromptModelID, targetId);
                    default:
                        return false;
                }
            })
            .sort((a, b) => a.Priority - b.Priority);
    }

    /**
     * Checks if any credential bindings exist for a specific target.
     * @param bindingType - The type of binding: 'Vendor', 'ModelVendor', or 'PromptModel'
     * @param targetId - The ID of the target entity
     * @returns True if at least one active binding exists
     */
    public HasCredentialBindings(
        bindingType: 'Vendor' | 'ModelVendor' | 'PromptModel',
        targetId: string
    ): boolean {
        return this.GetCredentialBindingsForTarget(bindingType, targetId).length > 0;
    }

    public get ModelTypes(): MJAIModelTypeEntity[] {
        return this.GetConfigData<MJAIModelTypeEntity>('_modelTypes');
    }

    /**
     * Resolves the EFFECTIVE {@link AIModelConfiguration} for a model (optionally scoped to one of
     * its vendor rows) by walking the catalog cascade base-first:
     *
     * `AIModelType.ModelConfiguration` < `AIModel.ModelConfiguration` < `AIVendor.Configuration.ModelDefaults` < `AIModelVendor.ModelConfiguration`
     *
     * The vendor layer (`ModelDefaults` inside the vendor's own `Configuration` bag) is the host-wide
     * default for every model that vendor serves. It sits ABOVE the model's own bag: a host's
     * statement about how it serves models beats the model's generic description, and the
     * model-vendor row is the tie-breaker where a host diverges for one model. Merged per key, so a
     * vendor default only touches the keys it sets. The vendor layer only contributes when a
     * model-vendor row is supplied, because that row's `VendorID` is what names the vendor.
     *
     * Each layer's JSON column is parsed TOLERANTLY (a malformed/absent layer contributes nothing)
     * and the layers deep-merge per key, so a vendor row overriding one knob inherits everything
     * else from its model and type. This is the ONE canonical read path for model-catalog
     * configuration — realtime session builders, prompt runners, and any future modality consumer
     * call this rather than re-implementing the cascade.
     *
     * @param modelID The `MJ: AI Models` ID.
     * @param vendorModelVendorID Optional `MJ: AI Model Vendors` ID (the model-vendor ROW id, not
     *   the vendor id) — supplies the most-specific layer when the caller has resolved a vendor.
     * @returns The merged configuration, or `null` when no layer contributes anything.
     */
    public GetEffectiveModelConfiguration(modelID: string, vendorModelVendorID?: string): AIModelConfiguration | null {
        const model = this.ModelsByID.get(NormalizeUUID(modelID));
        if (!model) {
            return null;
        }
        const modelType = model.AIModelTypeID ? this.ModelTypesByID.get(NormalizeUUID(model.AIModelTypeID)) : undefined;
        const modelVendor = vendorModelVendorID
            ? (this.ModelVendorsByModelID.get(NormalizeUUID(model.ID)) ?? []).find(mv => UUIDsEqual(mv.ID, vendorModelVendorID))
            : undefined;
        const vendor = modelVendor?.VendorID ? this.VendorsByID.get(NormalizeUUID(modelVendor.VendorID)) : undefined;
        return ResolveEffectiveModelConfiguration(
            ParseModelConfiguration(modelType?.ModelConfiguration),
            ParseModelConfiguration(model.ModelConfiguration),
            ParseVendorConfiguration(vendor?.Configuration)?.ModelDefaults,
            ParseModelConfiguration(modelVendor?.ModelConfiguration),
        );
    }

    /**
     * Every Platt calibration declared for a decision model: its effective
     * `ModelConfiguration.Decision.Calibrations` at the model layer (the model type's bag, then the
     * model's own), or an empty list when the model is unknown or declares none (before the engine
     * loads, every model is unknown).
     * Consumers look a fit up with {@link FindDecisionCalibration}, which matches the use, the
     * question and the exact resolved model.
     *
     * @param modelName The MJ decision model's name (`Jev`, `LLM Decision`), as the decision run
     *   reports it. Matched case-insensitively, ignoring surrounding spaces.
     */
    public GetDecisionCalibrations(modelName: string): readonly DecisionCalibrationEntry[] {
        const target = modelName?.trim().toLowerCase();
        if (!target) {
            return [];
        }
        let models: MJAIModelEntityExtended[];
        try {
            models = this.Models;
        } catch (err: unknown) {
            // A user who may not read AI Models gets no calibration, so every consumer treats the
            // answer as unsure: the documented fail-safe, never a guess.
            if (err instanceof PermissionConstrainedError) {
                return [];
            }
            throw err;
        }
        const model = models.find(m => m.Name?.trim().toLowerCase() === target);
        const calibrations = model ? this.GetEffectiveModelConfiguration(model.ID)?.Decision?.Calibrations : undefined;
        return Array.isArray(calibrations) ? calibrations : [];
    }

    /**
     * The calibration fitted for this use and question on the exact model that answered, or null when
     * there is none, so the consumer treats the answer as unsure. The model's name selects its declared
     * calibrations ({@link GetDecisionCalibrations}); the use, the question and the resolved model must
     * then match one entry exactly, after trimming. A missing name or resolved model, or an entry whose
     * `A` or `B` is not a finite number, matches nothing.
     *
     * @param key The decision use and the question within it.
     * @param answeredBy The MJ decision model that answered and the exact model behind it.
     */
    public FindDecisionCalibration(key: DecisionCalibrationKey, answeredBy: DecisionAnsweringModel): PlattCalibration | null {
        const modelName = answeredBy.ModelName?.trim();
        const resolvedModel = answeredBy.ResolvedModel?.trim();
        if (!modelName || !resolvedModel) {
            return null;
        }
        const entry = this.GetDecisionCalibrations(modelName).find(c =>
            c.Use?.trim() === key.Use &&
            c.Question?.trim() === key.Question &&
            c.ResolvedModel?.trim() === resolvedModel &&
            Number.isFinite(c.A) &&
            Number.isFinite(c.B)
        );
        return entry ? { A: entry.A, B: entry.B } : null;
    }

    /**
     * A raw probability (a Likelihood, or a Choice's confidence) calibrated for the model that
     * answered, or null when it has no calibration for this use and question.
     *
     * @param key The decision use and the question within it.
     * @param probability The raw probability.
     * @param answeredBy The MJ decision model that answered and the exact model behind it.
     */
    public CalibrateDecisionProbability(key: DecisionCalibrationKey, probability: number, answeredBy: DecisionAnsweringModel): number | null {
        const calibration = this.FindDecisionCalibration(key, answeredBy);
        return calibration ? ApplyPlattCalibration(probability, calibration) : null;
    }

    public get Prompts(): MJAIPromptEntityExtended[] {
        return this.GetConfigData<MJAIPromptEntityExtended>('_prompts');
    }

    public get PromptModels(): MJAIPromptModelEntity[] {
        return this.GetConfigData<MJAIPromptModelEntity>('_promptModels');
    }

    public get PromptTypes(): MJAIPromptTypeEntity[] {
        return this.GetConfigData<MJAIPromptTypeEntity>('_promptTypes');
    }

    public get PromptCategories(): MJAIPromptCategoryEntityExtended[] {
        return this.GetConfigData<MJAIPromptCategoryEntityExtended>('_promptCategories');
    }

    public get Models(): MJAIModelEntityExtended[] {
        return this.GetConfigData<MJAIModelEntityExtended>('_models');
    }

    public get ArtifactTypes(): MJArtifactTypeEntity[] {
        return ArtifactMetadataEngine.Instance.ArtifactTypes;
    }

    /**
     * Convenience method to return only the Language Models. Loads the metadata if not already loaded.
     */
    public get LanguageModels(): MJAIModelEntityExtended[] {  
        return this._models.filter(m => m.AIModelType.trim().toLowerCase() === 'llm');
    }

    public get VectorDatabases(): MJVectorDatabaseEntity[] {
        return this.GetConfigData<MJVectorDatabaseEntity>('_vectorDatabases');
    }

    /** All Vector Indexes. This is the single cache of `MJ: Vector Indexes`; other engines proxy it. */
    public get VectorIndexes(): MJVectorIndexEntity[] {
        return this.GetConfigData<MJVectorIndexEntity>('_vectorIndexes');
    }

    /** Find a vector index by ID (case-insensitive UUID comparison). */
    public GetVectorIndexByID(id: string): MJVectorIndexEntity | undefined {
        if (!id) return undefined;
        return this.VectorIndexes.find(v => UUIDsEqual(v.ID, id));
    }

    /**
     * Returns the name the vector database itself knows this index by — the single source of truth
     * for addressing an index on its provider.
     *
     * A Vector Index row carries two names: `Name` is the MJ display label and `ExternalID` is the
     * index's name on the provider. They often differ (Pinecone index names cannot contain spaces or
     * parentheses), so every call that reaches the provider must use this rather than `Name`.
     * Falls back to `Name` for rows that have no `ExternalID` (indexes not provisioned through MJ).
     */
    public GetProviderIndexName(vectorIndex: MJVectorIndexEntity): string {
        return vectorIndex.ExternalID?.trim() || vectorIndex.Name;
    }

    public get ModelCosts(): MJAIModelCostEntity[] {
        return this.GetConfigData<MJAIModelCostEntity>('_modelCosts');
    }

    public get ModelPriceTypes(): MJAIModelPriceTypeEntity[] {
        return this.GetConfigData<MJAIModelPriceTypeEntity>('_modelPriceTypes');
    }

    public get ModelPriceUnitTypes(): MJAIModelPriceUnitTypeEntity[] {
        return this.GetConfigData<MJAIModelPriceUnitTypeEntity>('_modelPriceUnitTypes');
    }

    /**
     * The base-measure catalog: Tokens, Seconds, Characters, Images.
     *
     * Distinct from {@link ModelPriceUnitTypes}, which is the BILLING measure and owns the pricing
     * driver. A usage type says what a quantity counts; a price unit type says how it is charged
     * for. Audio is recorded in Seconds and billed by TimePerHour.
     */
    public get UsageTypes(): MJAIUsageTypeEntity[] {
        return this.GetConfigData<MJAIUsageTypeEntity>('_usageTypes');
    }

    /**
     * The name of a usage type, or null when the id is absent or unknown.
     *
     * Returns the NAME rather than the row because every consumer wants the measure, and the
     * pricing drivers are keyed on the measure name — `ModelUsageUnitKind` — not on a foreign key.
     * Keeping the id at the storage boundary is what lets the driver layer stay ignorant of how
     * the catalog happens to be persisted.
     *
     * A null for an id that IS set means the catalog does not contain it — a cache that predates the
     * row, or a row that was deleted. Callers must treat that as "unknown measure" and refuse to
     * price, never as "Tokens": silently defaulting is what turns a misconfiguration into a
     * confidently-wrong cost of zero.
     */
    public UsageTypeName(usageTypeID: string | null | undefined): string | null {
        if (!usageTypeID) {
            return null;
        }
        return this.UsageTypes.find((ut) => UUIDsEqual(ut.ID, usageTypeID))?.Name ?? null;
    }

    public get Configurations(): MJAIConfigurationEntity[] {
        return this.GetConfigData<MJAIConfigurationEntity>('_configurations');
    }

    public get ConfigurationParams(): MJAIConfigurationParamEntity[] {
        return this.GetConfigData<MJAIConfigurationParamEntity>('_configurationParams');
    }

    /**
     * Gets configuration parameters for a specific configuration
     * @param configurationId - The ID of the configuration
     * @returns Array of configuration parameters for the specified configuration
     */
    public GetConfigurationParams(configurationId: string): MJAIConfigurationParamEntity[] {
        this.ensureConfigurationParamsIndex();
        const raw = this._configurationParamsByConfigID!.get(NormalizeUUID(configurationId));
        return raw ? raw.slice() : [];
    }

    /**
     * Gets a specific configuration parameter value
     * @param configurationId - The ID of the configuration
     * @param paramName - The name of the parameter
     * @returns The parameter entity or null if not found
     */
    public GetConfigurationParam(configurationId: string, paramName: string): MJAIConfigurationParamEntity | null {
        this.ensureConfigurationParamsIndex();
        const raw = this._configurationParamsByConfigID!.get(NormalizeUUID(configurationId));
        if (!raw) return null;
        const lowerName = paramName.toLowerCase();
        return raw.find(p => p.Name.toLowerCase() === lowerName) || null;
    }

    /**
     * Returns the inheritance chain for a configuration, starting with the specified
     * configuration and walking up through parent configurations to the root.
     *
     * The chain is ordered from most-specific (the requested configuration) to
     * least-specific (the root parent with no ParentID).
     *
     * Results are cached for performance. Cache is invalidated when configurations
     * are reloaded via Config().
     *
     * @param configurationId - The ID of the configuration to get the chain for
     * @returns Array of MJAIConfigurationEntity objects representing the inheritance chain,
     *          or empty array if the configuration is not found
     * @throws Error if a circular reference is detected in the configuration hierarchy
     *
     * @example
     * // Single configuration with no parent
     * const chain = AIEngine.Instance.GetConfigurationChain('config-a');
     * // Returns: [ConfigA]
     *
     * @example
     * // Child -> Parent -> Grandparent chain
     * const chain = AIEngine.Instance.GetConfigurationChain('child-config');
     * // Returns: [ChildConfig, ParentConfig, GrandparentConfig]
     *
     * @example
     * // Usage in model selection - first config in chain with a match wins
     * const chain = AIEngine.Instance.GetConfigurationChain(configId);
     * for (const config of chain) {
     *   const models = promptModels.filter(pm => pm.ConfigurationID === config.ID);
     *   if (models.length > 0) return models;
     * }
     * // Fall back to null-config models if no match in chain
     */
    public GetConfigurationChain(configurationId: string): MJAIConfigurationEntity[] {
        const cacheKey = NormalizeUUID(configurationId);
        // Check cache first
        if (this._configurationChainCache.has(cacheKey)) {
            return this._configurationChainCache.get(cacheKey)!;
        }

        const chain: MJAIConfigurationEntity[] = [];
        const visitedIds = new UUIDSet();
        let currentId: string | null = configurationId;

        while (currentId) {
            // Cycle detection
            if (visitedIds.Has(currentId)) {
                const chainNames = chain.map(c => c.Name).join(' -> ');
                throw new Error(
                    `Circular reference detected in AI Configuration hierarchy. ` +
                    `Configuration ID "${currentId}" appears multiple times in the chain: ` +
                    `${chainNames} -> [CYCLE]`
                );
            }

            const config = this._configurations.find(c => UUIDsEqual(c.ID, currentId));
            if (!config) break;

            visitedIds.Add(currentId);
            chain.push(config);
            currentId = config.ParentID; // Will be null for root configs
        }

        // Cache the result
        this._configurationChainCache.set(cacheKey, chain);

        return chain;
    }

    /**
     * Returns all configuration parameters for a configuration, including inherited
     * parameters from parent configurations. Child parameters override parent parameters
     * with the same name (case-insensitive match).
     *
     * The inheritance chain is walked from root to child, so child values take precedence
     * over parent values for parameters with the same name.
     *
     * @param configurationId - The ID of the configuration to get parameters for
     * @returns Array of MJAIConfigurationParamEntity objects, with child overrides applied.
     *          Returns empty array if configuration is not found.
     *
     * @example
     * // Parent has: temperature=0.7, maxTokens=4000
     * // Child has: temperature=0.9
     * // Result: temperature=0.9 (child), maxTokens=4000 (inherited from parent)
     * const params = AIEngine.Instance.GetConfigurationParamsWithInheritance('child-config-id');
     */
    public GetConfigurationParamsWithInheritance(configurationId: string): MJAIConfigurationParamEntity[] {
        const chain = this.GetConfigurationChain(configurationId);

        if (chain.length === 0) {
            return [];
        }

        this.ensureConfigurationParamsIndex();

        // Use a map to track params by name (lowercase for case-insensitive matching)
        // Walk chain in reverse (root first, child last) so child overwrites parent
        const paramMap = new Map<string, MJAIConfigurationParamEntity>();

        for (let i = chain.length - 1; i >= 0; i--) {
            const configParams = this._configurationParamsByConfigID!.get(NormalizeUUID(chain[i].ID));
            if (!configParams) continue;
            for (const param of configParams) {
                paramMap.set(param.Name.toLowerCase(), param);
            }
        }

        return Array.from(paramMap.values());
    }

    /**
     * Resolves the effective ranked vendor preference configuration for `configurationId` by
     * walking {@link GetConfigurationChain} (child -> parent -> grandparent). Each of the three
     * parameters (`VendorPreferenceOrder`, `VendorPreferenceMode`, `OverridePinnedVendors`) is
     * resolved independently from the nearest configuration in the chain that defines it.
     *
     * Returns `null` when `configurationId` is omitted or no configuration in the chain defines a
     * non-empty `VendorPreferenceOrder` (preserving backward-compatible default vendor selection).
     */
    public GetVendorPreferenceConfig(configurationId?: string): ResolvedVendorPreferenceConfig | null {
        if (!configurationId) {
            return null;
        }
        const chain = this.GetConfigurationChain(configurationId);
        return ResolveVendorPreferenceFromChain(chain, (configId, paramName) =>
            this.GetConfigurationParam(configId, paramName)
        );
    }

    public get AgentDataSources(): MJAIAgentDataSourceEntity[] {
        return this.GetConfigData<MJAIAgentDataSourceEntity>('_agentDataSources');
    }

    public get AgentSteps(): MJAIAgentStepEntity[] {
        return this.GetConfigData<MJAIAgentStepEntity>('_agentSteps');
    }

    public get AgentStepPaths(): MJAIAgentStepPathEntity[] {
        return this.GetConfigData<MJAIAgentStepPathEntity>('_agentStepPaths');
    }

    // ==========================================
    // Modality Accessors and Helper Methods
    // ==========================================

    /**
     * Gets all AI modalities (Text, Image, Audio, Video, File, Embedding, etc.)
     */
    public get Modalities(): MJAIModalityEntity[] {
        return this.GetConfigData<MJAIModalityEntity>('_modalities');
    }

    /**
     * Gets all agent-modality mappings
     */
    public get AgentModalities(): MJAIAgentModalityEntity[] {
        return this.GetConfigData<MJAIAgentModalityEntity>('_agentModalities');
    }

    /**
     * Gets all model-modality mappings
     */
    public get ModelModalities(): MJAIModelModalityEntity[] {
        return this.GetConfigData<MJAIModelModalityEntity>('_modelModalities');
    }

    /**
     * Gets all AI personas (abstract presentational identities).
     */
    public get Personas(): MJAIPersonaEntity[] {
        return this.GetConfigData<MJAIPersonaEntity>('_personas');
    }

    /**
     * Gets all AI persona vendor bindings (concrete vendor and modality mappings).
     */
    public get PersonaVendors(): MJAIPersonaVendorEntity[] {
        return this.GetConfigData<MJAIPersonaVendorEntity>('_personaVendors');
    }

    /**
     * Gets all AI model persona override records.
     */
    public get ModelPersonas(): MJAIModelPersonaEntity[] {
        return this.GetConfigData<MJAIModelPersonaEntity>('_modelPersonas');
    }

    /**
     * Gets all AI agent persona assignment records.
     */
    public get AgentPersonas(): MJAIAgentPersonaEntity[] {
        return this.GetConfigData<MJAIAgentPersonaEntity>('_agentPersonas');
    }

    /**
     * Gets all client tool definitions (the catalog of reusable tools).
     */
    public get ClientToolDefinitions(): MJAIClientToolDefinitionEntity[] {
        return this.GetConfigData<MJAIClientToolDefinitionEntity>('_clientToolDefinitions');
    }

    /**
     * Gets all agent-to-client-tool junction records.
     */
    public get AgentClientTools(): MJAIAgentClientToolEntity[] {
        return this.GetConfigData<MJAIAgentClientToolEntity>('_agentClientTools');
    }

    /**
     * Gets the client tool definitions linked to a specific agent, sorted by priority.
     * Joins through the junction table to return full tool definition entities.
     */
    public GetClientToolsForAgent(agentId: string): MJAIClientToolDefinitionEntity[] {
        const chain = this.GetAgentInheritanceChain(agentId);
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: a.ID,
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : [{ id: agentId, canWiden: false }];
        const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
        const toolsByAgentId = new Map<string, MJAIAgentClientToolEntity[]>();
        for (const j of this._agentClientTools) {
            if (chainIdSet.Has(j.AgentID)) {
                const key = NormalizeUUID(j.AgentID);
                const list = toolsByAgentId.get(key) ?? [];
                list.push(j);
                toolsByAgentId.set(key, list);
            }
        }

        const mergedByToolId = new Map<string, MJAIAgentClientToolEntity>();
        for (let idx = 0; idx < nodes.length; idx++) {
            const { id, canWiden } = nodes[idx];
            const isRoot = idx === 0;
            const rows = toolsByAgentId.get(NormalizeUUID(id)) ?? [];
            for (const row of rows) {
                if (!row.ClientToolDefinitionID) continue;
                const normToolId = NormalizeUUID(row.ClientToolDefinitionID);
                if (isRoot || canWiden || mergedByToolId.has(normToolId)) {
                    mergedByToolId.set(normToolId, row);
                }
            }
        }

        const junctions = Array.from(mergedByToolId.values()).sort((a, b) => a.Priority - b.Priority);
        const tools: MJAIClientToolDefinitionEntity[] = [];
        for (const junction of junctions) {
            const tool = this._clientToolDefinitions.find(t => UUIDsEqual(t.ID, junction.ClientToolDefinitionID));
            if (tool) {
                tools.push(tool);
            }
        }
        return tools;
    }

    /**
     * Gets a modality by name (case-insensitive)
     * @param name - The modality name (e.g., 'Text', 'Image', 'Audio', 'Video', 'File')
     * @returns The modality entity or undefined if not found
     */
    public GetModalityByName(name: string): MJAIModalityEntity | undefined {
        if (!name) return undefined;
        this.ensureModalitiesIndex();
        return this._modalitiesByName!.get(name.toLowerCase());
    }

    /**
     * Helper to resolve the model ID for an agent using precedence:
     * 1. Explicit modelId override if provided
     * 2. Agent-specific prompt model if ModelSelectionMode is 'Agent'
     * 3. Agent type system prompt model
     * 4. Agent-specific prompt model fallback
     */
    private resolveAgentModelId(agentId: string, modelId?: string): string | undefined {
        if (modelId) {
            return modelId;
        }
        this.ensureAgentsIndex();
        const agent = this._agentsByID!.get(NormalizeUUID(agentId));
        if (!agent) {
            return undefined;
        }

        const effectiveProps = this.ResolveEffectiveAgentProperties(agent);
        const effectivePrompts = this.GetEffectiveAgentPrompts(agent.ID, 'Active');

        // 1. If agent selects model via its own (or inherited) prompt
        if (effectiveProps.ModelSelectionMode === 'Agent') {
            const agentPrompt = effectivePrompts[0];
            if (agentPrompt) {
                const promptModels = this.PromptModelsByPromptID.get(NormalizeUUID(agentPrompt.PromptID));
                if (promptModels && promptModels.length > 0) {
                    return promptModels[0].ModelID;
                }
            }
        }

        // 2. Default: check agent type's system prompt
        if (effectiveProps.TypeID) {
            const agentType = this._agentTypes.find(at => UUIDsEqual(at.ID, effectiveProps.TypeID));
            if (agentType?.SystemPromptID) {
                const promptModels = this.PromptModelsByPromptID.get(NormalizeUUID(agentType.SystemPromptID));
                if (promptModels && promptModels.length > 0) {
                    return promptModels[0].ModelID;
                }
            }
        }

        // 3. Fallback: check agent prompt if not checked in step 1
        if (effectiveProps.ModelSelectionMode !== 'Agent') {
            const agentPrompt = effectivePrompts[0];
            if (agentPrompt) {
                const promptModels = this.PromptModelsByPromptID.get(NormalizeUUID(agentPrompt.PromptID));
                if (promptModels && promptModels.length > 0) {
                    return promptModels[0].ModelID;
                }
            }
        }

        return undefined;
    }

    /**
     * Gets all modalities supported by an agent for a given direction.
     * Follows precedence chain: Agent (walked BaseAgentID root -> leaf) → Model → System → Default.
     * If no explicit agent modality records exist, falls through to the agent's model's effective modalities.
     * Any explicit AIAgentModality records override: IsAllowed = 1 adds/retains, IsAllowed = 0 acts as a hard veto.
     */
    public GetAgentModalities(agentId: string, direction: 'Input' | 'Output', modelId?: string): MJAIModalityEntity[] {
        this.ensureModalitiesIndex();
        const resolvedModelId = this.resolveAgentModelId(agentId, modelId);
        const baseModalities = resolvedModelId
            ? this.GetModelModalities(resolvedModelId, direction)
            : this._modalities.filter(m => m.Name.toLowerCase() === 'text');

        const resultMap = new Map<string, MJAIModalityEntity>();
        for (const m of baseModalities) {
            resultMap.set(NormalizeUUID(m.ID), m);
        }

        // Apply agent-level explicit overrides/vetoes root -> leaf along BaseAgentID chain.
        // Derived hops without allowWidenFromBase: true may veto (IsAllowed=false) but cannot add net-new modalities.
        const chain = this.GetAgentInheritanceChain(agentId);
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: a.ID,
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : [{ id: agentId, canWiden: false }];
        const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
        const modalitiesByAgentId = new Map<string, MJAIAgentModalityEntity[]>();
        for (const am of this._agentModalities) {
            if (am.Direction === direction && chainIdSet.Has(am.AgentID)) {
                const key = NormalizeUUID(am.AgentID);
                const list = modalitiesByAgentId.get(key) ?? [];
                list.push(am);
                modalitiesByAgentId.set(key, list);
            }
        }

        for (let idx = 0; idx < nodes.length; idx++) {
            const { id, canWiden } = nodes[idx];
            const isRoot = idx === 0;
            const agentRecords = modalitiesByAgentId.get(NormalizeUUID(id)) ?? [];
            for (const am of agentRecords) {
                const normId = NormalizeUUID(am.ModalityID);
                const isAllowed = am.IsAllowed !== false;
                if (isAllowed) {
                    if (isRoot || canWiden || resultMap.has(normId)) {
                        const modality = this._modalitiesByID!.get(normId);
                        if (modality) {
                            resultMap.set(normId, modality);
                        }
                    }
                } else {
                    // Hard veto at agent layer
                    resultMap.delete(normId);
                }
            }
        }

        return Array.from(resultMap.values());
    }

    /**
     * Gets all modalities supported by a model for a given direction.
     * Evaluates effective modalities according to the inheritance formula:
     * InheritTypeModalities ? (type default for direction) ∪ junction(IsSupported = 1) \ junction(IsSupported = 0)
     *                      : junction(IsSupported = 1)
     * @param modelId - The model ID
     * @param direction - 'Input' or 'Output'
     * @returns Array of modality entities the model supports
     */
    public GetModelModalities(modelId: string, direction: 'Input' | 'Output'): MJAIModalityEntity[] {
        this.ensureModalitiesIndex();
        const model = this.ModelsByID.get(NormalizeUUID(modelId));
        const modelModalityRecords = this._modelModalities.filter(
            mm => UUIDsEqual(mm.ModelID, modelId) && mm.Direction === direction
        );

        const resultMap = new Map<string, MJAIModalityEntity>();

        // If InheritTypeModalities is true (default in DB when model exists), seed with model type default
        const shouldInherit = model ? model.InheritTypeModalities !== false : false;
        if (shouldInherit && model?.AIModelTypeID) {
            const modelType = this.ModelTypesByID.get(NormalizeUUID(model.AIModelTypeID));
            if (modelType) {
                const defaultModalityId = direction === 'Input'
                    ? modelType.DefaultInputModalityID
                    : modelType.DefaultOutputModalityID;
                if (defaultModalityId) {
                    const defaultModality = this._modalitiesByID!.get(NormalizeUUID(defaultModalityId));
                    if (defaultModality) {
                        resultMap.set(NormalizeUUID(defaultModality.ID), defaultModality);
                    }
                }
            }
        }

        // Process junction records
        for (const mm of modelModalityRecords) {
            const normModalityId = NormalizeUUID(mm.ModalityID);
            const isExplicitlyDisabled = mm.IsSupported === false;
            if (!isExplicitlyDisabled) {
                const modality = this._modalitiesByID!.get(normModalityId);
                if (modality) {
                    resultMap.set(normModalityId, modality);
                }
            } else {
                // Explicit veto / disable
                resultMap.delete(normModalityId);
            }
        }

        return Array.from(resultMap.values());
    }

    /**
     * Checks if an agent supports a specific modality for a given direction.
     * Follows precedence chain: Agent → Model → System → Default.
     * 1. Explicit agent modality record (IsAllowed = 0 is a hard veto, IsAllowed = 1 is allowed)
     * 2. If no explicit agent record for this modality, falls through to the agent's model's effective modalities
     * 3. If no model resolvable, defaults to text-only
     * @param agentId - The agent ID
     * @param modalityName - The modality name (e.g., 'Image', 'Audio', 'Text')
     * @param direction - 'Input' or 'Output'
     * @param modelId - Optional model ID override
     * @returns True if the agent supports this modality
     */
    public AgentSupportsModality(agentId: string, modalityName: string, direction: 'Input' | 'Output', modelId?: string): boolean {
        this.ensureModalitiesIndex();
        const targetModality = this._modalitiesByName!.get(modalityName.toLowerCase());
        const resolvedModelId = this.resolveAgentModelId(agentId, modelId);
        let supported = resolvedModelId
            ? this.ModelSupportsModality(resolvedModelId, modalityName, direction)
            : modalityName.toLowerCase() === 'text';

        // Fold agent-level explicit records root -> leaf along BaseAgentID chain.
        // Derived hops without allowWidenFromBase: true may veto (IsAllowed=false) but cannot re-enable or add.
        if (targetModality) {
            const chain = this.GetAgentInheritanceChain(agentId);
            const nodes: Array<{ id: string; canWiden: boolean }> =
                chain.length > 0
                    ? chain.map((a, idx) => ({
                          id: a.ID,
                          canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                      }))
                    : [{ id: agentId, canWiden: false }];
            const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
            const recordByAgentId = new Map<string, MJAIAgentModalityEntity>();
            for (const am of this._agentModalities) {
                if (
                    am.Direction === direction &&
                    UUIDsEqual(am.ModalityID, targetModality.ID) &&
                    chainIdSet.Has(am.AgentID)
                ) {
                    const key = NormalizeUUID(am.AgentID);
                    if (!recordByAgentId.has(key)) {
                        recordByAgentId.set(key, am);
                    }
                }
            }
            for (let idx = 0; idx < nodes.length; idx++) {
                const { id, canWiden } = nodes[idx];
                const isRoot = idx === 0;
                const agentRecord = recordByAgentId.get(NormalizeUUID(id));
                if (!agentRecord) {
                    continue;
                }
                if (agentRecord.IsAllowed === false) {
                    supported = false;
                } else if (isRoot || canWiden) {
                    supported = true;
                }
            }
        }

        return supported;
    }

    /**
     * Checks if a model supports a specific modality for a given direction.
     * Consults the model's effective modalities without an arbitrary hardcoded fallback.
     * @param modelId - The model ID
     * @param modalityName - The modality name (e.g., 'Image', 'Audio', 'Text')
     * @param direction - 'Input' or 'Output'
     * @returns True if the model supports this modality
     */
    public ModelSupportsModality(modelId: string, modalityName: string, direction: 'Input' | 'Output'): boolean {
        const modelModalities = this.GetModelModalities(modelId, direction);
        return modelModalities.some(m => m.Name.toLowerCase() === modalityName.toLowerCase());
    }

    /**
     * Checks if an agent supports any non-text input modalities (images, audio, video, files).
     * This is used to determine if attachment upload should be enabled in the UI.
     * @param agentId - The agent ID
     * @param modelId - Optional model ID override
     * @returns True if the agent supports at least one non-text input modality
     */
    public AgentSupportsAttachments(agentId: string, modelId?: string): boolean {
        const nonTextModalities = ['image', 'audio', 'video', 'file'];
        return nonTextModalities.some(modalityName =>
            this.AgentSupportsModality(agentId, modalityName, 'Input', modelId)
        );
    }

    /**
     * Gets all input modality names supported by an agent (for UI display/filtering)
     * @param agentId - The agent ID
     * @param modelId - Optional model ID override
     * @returns Array of modality names the agent accepts as input
     */
    public GetAgentSupportedInputModalities(agentId: string, modelId?: string): string[] {
        const agentModalities = this.GetAgentModalities(agentId, 'Input', modelId);
        if (agentModalities.length > 0) {
            return agentModalities.map(m => m.Name);
        }
        return ['Text'];
    }

    // ==========================================
    // Modality Limit Resolution Methods
    // ==========================================

    /**
     * Resolves the effective limits for a specific modality for an agent.
     * Uses precedence chain: Agent → Model → System → Defaults.
     *
     * @param agentId - The ID of the agent
     * @param modalityName - The modality name (e.g., 'Image', 'Audio', 'Video', 'File')
     * @param modelId - Optional model ID to check model-specific limits (falls back to system defaults if not provided)
     * @returns The resolved modality limits with source information
     */
    public GetAgentModalityLimits(agentId: string, modalityName: string, modelId?: string): ModalityLimits {
        // Get the base modality record
        const modality = this.GetModalityByName(modalityName);
        if (!modality) {
            // Modality doesn't exist - return defaults indicating not allowed
            return {
                maxSizeBytes: null,
                maxCountPerMessage: null,
                maxDimension: null,
                supportedFormats: null,
                isAllowed: false,
                source: 'Default'
            };
        }

        // Fold agent-specific modality limits root -> leaf along BaseAgentID chain.
        // Derived hops without allowWidenFromBase: true narrow IsAllowed / MaxSizeBytes / MaxCountPerMessage.
        const chain = this.GetAgentInheritanceChain(agentId);
        const nodes: Array<{ id: string; canWiden: boolean }> =
            chain.length > 0
                ? chain.map((a, idx) => ({
                      id: a.ID,
                      canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
                  }))
                : [{ id: agentId, canWiden: false }];
        const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
        const modalityByAgentId = new Map<string, MJAIAgentModalityEntity>();
        for (const am of this._agentModalities) {
            if (
                am.Direction === 'Input' &&
                UUIDsEqual(am.ModalityID, modality.ID) &&
                chainIdSet.Has(am.AgentID)
            ) {
                const key = NormalizeUUID(am.AgentID);
                if (!modalityByAgentId.has(key)) {
                    modalityByAgentId.set(key, am);
                }
            }
        }

        const minNullable = (a: number | null, b: number | null | undefined): number | null => {
            if (typeof b !== 'number' || !Number.isFinite(b)) return a;
            return a === null ? b : Math.min(a, b);
        };

        let matchedAnyAgentRow = false;
        let resolvedMaxSizeBytes: number | null = null;
        let resolvedMaxCount: number | null = null;
        let resolvedIsAllowed = true;
        for (let idx = 0; idx < nodes.length; idx++) {
            const { id, canWiden } = nodes[idx];
            const found = modalityByAgentId.get(NormalizeUUID(id));
            if (!found) continue;
            if (!matchedAnyAgentRow) {
                matchedAnyAgentRow = true;
                resolvedMaxSizeBytes = found.MaxSizeBytes ?? null;
                resolvedMaxCount = found.MaxCountPerMessage ?? null;
                resolvedIsAllowed = found.IsAllowed !== false;
                continue;
            }
            if (canWiden) {
                resolvedIsAllowed = found.IsAllowed !== false;
                if (found.MaxSizeBytes != null) resolvedMaxSizeBytes = found.MaxSizeBytes;
                if (found.MaxCountPerMessage != null) resolvedMaxCount = found.MaxCountPerMessage;
            } else {
                if (found.IsAllowed === false) resolvedIsAllowed = false;
                resolvedMaxSizeBytes = minNullable(resolvedMaxSizeBytes, found.MaxSizeBytes);
                resolvedMaxCount = minNullable(resolvedMaxCount, found.MaxCountPerMessage);
            }
        }

        if (matchedAnyAgentRow) {
            return {
                maxSizeBytes: resolvedMaxSizeBytes,
                maxCountPerMessage: resolvedMaxCount,
                maxDimension: null, // Agent modality doesn't have MaxDimension
                supportedFormats: null, // Agent modality doesn't have SupportedFormats
                isAllowed: resolvedIsAllowed,
                source: 'Agent'
            };
        }

        // Check model-specific modality settings (second priority)
        if (modelId) {
            const modelLimits = this.GetModelModalityLimits(modelId, modalityName);
            if (modelLimits.source === 'Model') {
                return modelLimits;
            }
        }

        // Fall back to system-wide modality defaults
        return {
            maxSizeBytes: modality.DefaultMaxSizeBytes,
            maxCountPerMessage: modality.DefaultMaxCountPerMessage,
            maxDimension: null, // System modality doesn't have MaxDimension
            supportedFormats: null, // System modality doesn't have SupportedFormats by default
            isAllowed: true, // If modality exists at system level, it's generally allowed
            source: 'System'
        };
    }

    /**
     * Resolves the effective limits for a specific modality for a model.
     * Uses precedence chain: Model → System → Defaults.
     *
     * @param modelId - The ID of the model
     * @param modalityName - The modality name (e.g., 'Image', 'Audio', 'Video', 'File')
     * @returns The resolved modality limits with source information
     */
    public GetModelModalityLimits(modelId: string, modalityName: string): ModalityLimits {
        // Get the base modality record
        const modality = this.GetModalityByName(modalityName);
        if (!modality) {
            return {
                maxSizeBytes: null,
                maxCountPerMessage: null,
                maxDimension: null,
                supportedFormats: null,
                isAllowed: false,
                source: 'Default'
            };
        }

        // Check model-specific modality settings
        const modelModality = this._modelModalities.find(
            mm => UUIDsEqual(mm.ModelID, modelId) && UUIDsEqual(mm.ModalityID, modality.ID) && mm.Direction === 'Input'
        );

        if (modelModality && modelModality.IsSupported) {
            return {
                maxSizeBytes: modelModality.MaxSizeBytes,
                maxCountPerMessage: modelModality.MaxCountPerMessage,
                maxDimension: modelModality.MaxDimension,
                supportedFormats: modelModality.SupportedFormats,
                isAllowed: modelModality.IsSupported,
                source: 'Model'
            };
        }

        // Fall back to system-wide modality defaults
        return {
            maxSizeBytes: modality.DefaultMaxSizeBytes,
            maxCountPerMessage: modality.DefaultMaxCountPerMessage,
            maxDimension: null,
            supportedFormats: null,
            isAllowed: true,
            source: 'System'
        };
    }

    /**
     * Gets aggregated attachment limits for an agent, suitable for passing to UI components.
     * Combines limits from all supported input modalities (Image, Audio, Video, File).
     * Uses the most restrictive limits across all modalities for the aggregate values.
     *
     * @param agentId - The ID of the agent
     * @param modelId - Optional model ID to include model-specific limits in the resolution
     * @returns Aggregated attachment limits ready for UI component configuration
     */
    public GetAgentAttachmentLimits(agentId: string, modelId?: string): AgentAttachmentLimits {
        const attachmentModalityNames = ['Image', 'Audio', 'Video', 'File'];
        const modalityLimitsMap = new Map<string, ModalityLimits>();

        let hasAnyAllowed = false;
        let minMaxSize = DEFAULT_MAX_SIZE_BYTES;
        let minMaxCount = DEFAULT_MAX_COUNT_PER_MESSAGE;
        const acceptedTypes: string[] = [];

        for (const modalityName of attachmentModalityNames) {
            const limits = this.GetAgentModalityLimits(agentId, modalityName, modelId);
            modalityLimitsMap.set(modalityName, limits);

            if (limits.isAllowed) {
                hasAnyAllowed = true;

                // Track the most restrictive size limit
                if (limits.maxSizeBytes != null && limits.maxSizeBytes < minMaxSize) {
                    minMaxSize = limits.maxSizeBytes;
                }

                // Track the most restrictive count limit
                if (limits.maxCountPerMessage != null && limits.maxCountPerMessage < minMaxCount) {
                    minMaxCount = limits.maxCountPerMessage;
                }

                // Build accepted file types based on allowed modalities
                const mimePattern = this.getModalityMimePattern(modalityName, limits.supportedFormats);
                if (mimePattern) {
                    acceptedTypes.push(mimePattern);
                }
            }
        }

        return {
            enabled: hasAnyAllowed,
            maxAttachments: minMaxCount,
            maxAttachmentSizeBytes: minMaxSize,
            acceptedFileTypes: acceptedTypes.length > 0 ? acceptedTypes.join(',') : 'image/*',
            modalities: modalityLimitsMap
        };
    }

    /**
     * Helper to get MIME type pattern for a modality
     */
    private getModalityMimePattern(modalityName: string, supportedFormats: string | null): string | null {
        // If specific formats are provided, use them
        if (supportedFormats) {
            return supportedFormats;
        }

        // Default MIME patterns by modality
        switch (modalityName.toLowerCase()) {
            case 'image':
                return 'image/*';
            case 'audio':
                return 'audio/*';
            case 'video':
                return 'video/*';
            case 'file':
                return '*/*'; // Accept all file types
            default:
                return null;
        }
    }

    // ==========================================
    // Persona Accessors and Helper Methods
    // ==========================================

    /**
     * Resolves the personas supported by a model for a specific modality (default: 'Audio').
     *
     * Precedence & Inheritance:
     * - If explicit AIModelPersona records exist for the model:
     *   - Only personas with IsSupported === true are included (IsSupported === false acts as an explicit disable).
     *   - Ordered by AIModelPersona.Sequence.
     * - If NO AIModelPersona records exist for the model:
     *   - Inherits all active personas that have an active AIPersonaVendor binding for the model's vendor.
     * In all cases, personas must have IsActive === true and an active AIPersonaVendor binding for the target vendor and modality.
     *
     * @param modelId - The model ID
     * @param modalityName - The modality name (default 'Audio')
     * @param vendorId - Optional vendor ID override. If not specified, resolved from the model's active inference provider vendors.
     */
    public GetModelPersonas(modelId: string, modalityName = 'Audio', vendorId?: string): ResolvedModelPersona[] {
        const model = this._models.find(m => UUIDsEqual(m.ID, modelId));
        if (!model) {
            return [];
        }

        const modality = this.GetModalityByName(modalityName);
        if (!modality) {
            return [];
        }

        const candidateVendorIds: string[] = [];
        if (vendorId) {
            candidateVendorIds.push(NormalizeUUID(vendorId));
        } else {
            const activeVendors = this._modelVendors
                .filter(mv => UUIDsEqual(mv.ModelID, modelId) && mv.Status === 'Active')
                .sort((a, b) => {
                    const aInf = this.IsInferenceProvider(a) ? 1 : 0;
                    const bInf = this.IsInferenceProvider(b) ? 1 : 0;
                    if (aInf !== bInf) return bInf - aInf;
                    return (b.Priority ?? 0) - (a.Priority ?? 0);
                });
            for (const mv of activeVendors) {
                if (mv.VendorID) {
                    const norm = NormalizeUUID(mv.VendorID);
                    if (!candidateVendorIds.includes(norm)) {
                        candidateVendorIds.push(norm);
                    }
                }
            }
        }

        if (candidateVendorIds.length === 0) {
            return [];
        }

        const findPersonaVendor = (personaId: string): MJAIPersonaVendorEntity | undefined => {
            const matches = this._personaVendors
                .filter(pv =>
                    UUIDsEqual(pv.PersonaID, personaId) &&
                    UUIDsEqual(pv.ModalityID, modality.ID) &&
                    pv.Status === 'Active' &&
                    candidateVendorIds.some(vid => UUIDsEqual(vid, pv.VendorID))
                )
                .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
            return matches[0];
        };

        const explicitModelPersonas = this._modelPersonas.filter(mp => UUIDsEqual(mp.ModelID, modelId));
        const excludedPersonaIds = new Set(
            explicitModelPersonas.filter(mp => mp.IsSupported === false).map(mp => NormalizeUUID(mp.PersonaID))
        );

        if (explicitModelPersonas.length > 0) {
            const supported = explicitModelPersonas
                .filter(mp => mp.IsSupported)
                .sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0));

            const explicitResult: ResolvedModelPersona[] = [];
            for (const mp of supported) {
                const persona = this._personas.find(p => UUIDsEqual(p.ID, mp.PersonaID) && p.IsActive);
                if (!persona) continue;
                const pv = findPersonaVendor(persona.ID);
                if (pv) {
                    explicitResult.push({
                        Persona: persona,
                        PersonaVendor: pv,
                        ModelPersona: mp,
                    });
                }
            }
            if (explicitResult.length > 0) {
                return explicitResult;
            }
        }

        // Inherit all active personas bound to the vendor & modality, minus explicitly excluded personas
        const result: ResolvedModelPersona[] = [];
        for (const persona of this._personas) {
            if (!persona.IsActive || excludedPersonaIds.has(NormalizeUUID(persona.ID))) continue;
            const pv = findPersonaVendor(persona.ID);
            if (pv) {
                result.push({
                    Persona: persona,
                    PersonaVendor: pv,
                });
            }
        }
        return result;
    }

    /**
     * Gets provider API names for personas explicitly excluded (IsSupported = false)
     * on the specified model for the requested modality and vendor.
     *
     * @param modelId - The model ID
     * @param modalityName - The modality name (default 'Audio')
     * @param vendorId - Optional vendor ID filter
     * @returns Array of provider voice API names (e.g. ['fable', 'nova', 'onyx'])
     */
    public GetModelPersonaExclusions(modelId: string, modalityName = 'Audio', vendorId?: string): string[] {
        const modality = this.GetModalityByName(modalityName);
        if (!modality) return [];

        const candidateVendorIds: string[] = [];
        if (vendorId) {
            candidateVendorIds.push(NormalizeUUID(vendorId));
        } else {
            const activeVendors = this._modelVendors
                .filter(mv => UUIDsEqual(mv.ModelID, modelId) && mv.Status === 'Active')
                .sort((a, b) => {
                    const aInf = this.IsInferenceProvider(a) ? 1 : 0;
                    const bInf = this.IsInferenceProvider(b) ? 1 : 0;
                    if (aInf !== bInf) return bInf - aInf;
                    return (b.Priority ?? 0) - (a.Priority ?? 0);
                });
            for (const mv of activeVendors) {
                if (mv.VendorID) {
                    const norm = NormalizeUUID(mv.VendorID);
                    if (!candidateVendorIds.includes(norm)) {
                        candidateVendorIds.push(norm);
                    }
                }
            }
        }
        if (candidateVendorIds.length === 0) return [];

        const excludedModelPersonas = this._modelPersonas.filter(
            mp => UUIDsEqual(mp.ModelID, modelId) && mp.IsSupported === false
        );
        if (excludedModelPersonas.length === 0) return [];

        const excludedPersonaIds = new Set(excludedModelPersonas.map(mp => NormalizeUUID(mp.PersonaID)));
        const excludedApiNames: string[] = [];

        for (const pv of this._personaVendors) {
            if (
                excludedPersonaIds.has(NormalizeUUID(pv.PersonaID)) &&
                UUIDsEqual(pv.ModalityID, modality.ID) &&
                pv.Status === 'Active' &&
                candidateVendorIds.some(vid => UUIDsEqual(vid, pv.VendorID))
            ) {
                if (pv.APIName && !excludedApiNames.includes(pv.APIName)) {
                    excludedApiNames.push(pv.APIName);
                }
            }
        }

        return excludedApiNames;
    }

    /**
     * Gets all personas configured for an agent across its `BaseAgentID` inheritance chain
     * (root -> leaf), ordered by `Sequence`. Descendant rows override ancestor rows for the
     * same `PersonaID`, and descendant `IsAllowed === false` vetoes an inherited persona.
     *
     * @param agentId - The agent ID
     * @returns Array of resolved agent personas
     */
    public GetAgentPersonas(agentId: string): ResolvedAgentPersona[] {
        const chain = this.GetAgentInheritanceChain(agentId);
        const idsRootToLeaf = chain.length > 0 ? chain.map(a => a.ID) : [agentId];
        const chainIdSet = new UUIDSet(idsRootToLeaf);
        const personasByAgentId = new Map<string, MJAIAgentPersonaEntity[]>();
        for (const ap of this._agentPersonas) {
            if (chainIdSet.Has(ap.AgentID)) {
                const key = NormalizeUUID(ap.AgentID);
                const list = personasByAgentId.get(key) ?? [];
                list.push(ap);
                personasByAgentId.set(key, list);
            }
        }

        const mergedByPersonaId = new Map<string, MJAIAgentPersonaEntity>();
        const depthByPersonaId = new Map<string, number>();

        idsRootToLeaf.forEach((id, depth) => {
            const rows = personasByAgentId.get(NormalizeUUID(id)) ?? [];
            for (const ap of rows) {
                if (!ap.PersonaID) continue;
                const normPersonaId = NormalizeUUID(ap.PersonaID);
                if (ap.IsAllowed === false) {
                    mergedByPersonaId.delete(normPersonaId);
                    depthByPersonaId.delete(normPersonaId);
                } else {
                    mergedByPersonaId.set(normPersonaId, ap);
                    depthByPersonaId.set(normPersonaId, depth);
                }
            }
        });

        const sortedRecords = Array.from(mergedByPersonaId.entries())
            .sort(([idA, a], [idB, b]) => {
                // Descendant IsDefault wins over ancestor IsDefault
                const aDef = a.IsDefault ? 1 : 0;
                const bDef = b.IsDefault ? 1 : 0;
                if (aDef !== bDef) return bDef - aDef;
                const depthA = depthByPersonaId.get(idA) ?? 0;
                const depthB = depthByPersonaId.get(idB) ?? 0;
                if (aDef === 1 && depthA !== depthB) return depthB - depthA;
                return (a.Sequence ?? 0) - (b.Sequence ?? 0);
            })
            .map(([, ap]) => ap);

        const result: ResolvedAgentPersona[] = [];
        for (const ap of sortedRecords) {
            const persona = this._personas.find(p => UUIDsEqual(p.ID, ap.PersonaID) && p.IsActive);
            if (persona) {
                result.push({
                    AgentPersona: ap,
                    Persona: persona,
                });
            }
        }
        return result;
    }

    /**
     * Resolves the effective persona for an agent using the precedence chain:
     * 1. Explicit `options.preferredPersonaId` (e.g. from `AIAgentUserPolicy.PreferredPersonaID`)
     * 2. Agent's default persona across its `BaseAgentID` chain (`AIAgentPersona` where `IsDefault = 1`, leaf wins)
     * 3. First allowed agent persona (by Sequence)
     * 4. Model/vendor default persona (from GetModelPersonas)
     *
     * In all cases, merges agent-level StyleOverride (Tone, SpeakingStyle) over the persona's defaults.
     *
     * @param agentId - The agent ID
     * @param options - Optional overrides for modelId, vendorId, modalityName, preferredPersonaId, and allowModelFallback (defaults to true)
     */
    public ResolveAgentPersona(
        agentId: string,
        options?: { modelId?: string; vendorId?: string; modalityName?: string; preferredPersonaId?: string | null; allowModelFallback?: boolean }
    ): EffectiveAgentPersona | null {
        const modalityName = options?.modalityName ?? 'Audio';
        const agentPersonas = this.GetAgentPersonas(agentId);

        let chosenPersona: MJAIPersonaEntity | null = null;
        let chosenAgentPersona: MJAIAgentPersonaEntity | undefined = undefined;

        // 1. Honor explicit preferredPersonaId (e.g., user policy override) if active
        if (options?.preferredPersonaId) {
            const matchedAgentPersona = agentPersonas.find(ap =>
                UUIDsEqual(ap.Persona.ID, options.preferredPersonaId)
            );
            if (matchedAgentPersona) {
                chosenPersona = matchedAgentPersona.Persona;
                chosenAgentPersona = matchedAgentPersona.AgentPersona;
            } else {
                const catalogPersona = this._personas.find(
                    p => UUIDsEqual(p.ID, options.preferredPersonaId) && p.IsActive
                );
                if (catalogPersona) {
                    chosenPersona = catalogPersona;
                    // Still preserve the agent's default StyleOverride if one exists on this agent
                    chosenAgentPersona = agentPersonas.find(ap => ap.AgentPersona.IsDefault)?.AgentPersona ?? agentPersonas[0]?.AgentPersona;
                }
            }
        }

        // 2. Agent's (or inherited ancestor's) default / first allowed persona
        if (!chosenPersona && agentPersonas.length > 0) {
            const defaultAP = agentPersonas.find(ap => ap.AgentPersona.IsDefault);
            const selected = defaultAP ?? agentPersonas[0];
            chosenPersona = selected.Persona;
            chosenAgentPersona = selected.AgentPersona;
        }

        const resolvedModelId = this.resolveAgentModelId(agentId, options?.modelId);

        if (!chosenPersona && resolvedModelId && options?.allowModelFallback !== false) {
            const modelPersonas = this.GetModelPersonas(resolvedModelId, modalityName, options?.vendorId);
            if (modelPersonas.length > 0) {
                chosenPersona = modelPersonas[0].Persona;
            }
        }

        if (!chosenPersona) {
            return null;
        }

        // Find vendor binding for this persona if we have a model/vendor
        let personaVendor: MJAIPersonaVendorEntity | undefined = undefined;
        if (resolvedModelId) {
            const modelPersonas = this.GetModelPersonas(resolvedModelId, modalityName, options?.vendorId);
            const match = modelPersonas.find(mp => UUIDsEqual(mp.Persona.ID, chosenPersona!.ID));
            personaVendor = match?.PersonaVendor;
        }

        // Parse style override if present
        let overrideTone: string | null = null;
        let overrideSpeakingStyle: string | null = null;
        if (chosenAgentPersona?.StyleOverrideObject) {
            overrideTone = chosenAgentPersona.StyleOverrideObject.Tone ?? null;
            overrideSpeakingStyle = chosenAgentPersona.StyleOverrideObject.SpeakingStyle ?? null;
        }

        return {
            Persona: chosenPersona,
            PersonaVendor: personaVendor,
            AgentPersona: chosenAgentPersona,
            Tone: overrideTone ?? chosenPersona.Tone ?? null,
            SpeakingStyle: overrideSpeakingStyle ?? chosenPersona.SpeakingStyle ?? null,
        };
    }


    /**
     * Gets agent steps for a specific agent, optionally filtered by status
     * @param agentId - The ID of the agent
     * @param status - Optional status filter ('Active', 'Pending', 'Disabled')
     * @returns Array of agent steps
     */
    public GetAgentSteps(agentId: string, status?: string): MJAIAgentStepEntity[] {
        if (!agentId) return [];
        this.ensureAgentStepsIndex();
        const raw = this._agentStepsByAgentID!.get(NormalizeUUID(agentId));
        if (!raw) return [];
        return status ? raw.filter(step => step.Status === status) : raw.slice();
    }

    /**
     * Gets a specific agent step by ID
     * @param stepId - The ID of the step
     * @returns The step or null if not found
     */
    public GetAgentStepByID(stepId: string): MJAIAgentStepEntity | null {
        if (!stepId) return null;
        this.ensureAgentStepsIndex();
        return this._agentStepsByID!.get(NormalizeUUID(stepId)) || null;
    }

    /**
     * Gets paths originating from a specific step
     * @param stepId - The ID of the origin step
     * @returns Array of paths from the step
     */
    public GetPathsFromStep(stepId: string): MJAIAgentStepPathEntity[] {
        if (!stepId) return [];
        this.ensureAgentStepPathsIndex();
        const raw = this._agentStepPathsByOriginStepID!.get(NormalizeUUID(stepId));
        return raw ? raw.slice() : [];
    }

    /**
     * @deprecated AI Model Actions are deprecated. Returns an empty array.
     */
    public get ModelActions(): MJAIModelActionEntity[] {
        return [];
    }

    /**
     * @deprecated AI Actions are deprecated. Returns an empty array.
     */
    public get Actions(): MJAIActionEntity[] {
        return [];
    }

    /**
     * @deprecated Entity AI Actions are deprecated. Returns an empty array.
     */
    public get EntityAIActions(): MJEntityAIActionEntity[] {
        return [];
    }

    public static get Instance(): AIEngineBase {
        return super.getInstance<AIEngineBase>();
    }

    protected static checkMetadataLoaded(): void {
        if (!AIEngineBase.Instance.Loaded)
            throw new Error("AI Metadata not loaded, call AIEngineBase.Config() first.");
    }
 

    /**
     * This method will check the result cache for the given params and return the result if it exists, otherwise it will return null if the request is not cached.
     * @param prompt - the fully populated prompt to check the cache for
     */
    public async CheckResultCache(prompt: string): Promise<MJAIResultCacheEntity | null> {
        try {
            const rv = new RunView();
            const escapedPrompt = prompt.replace(/'/g, "''");
            const result = await rv.RunView({
                EntityName: 'MJ: AI Result Cache',
                ExtraFilter: `PromptText = '${escapedPrompt}' AND Status='Active'`,
                OrderBy: 'RunAt DESC',
                MaxRows: 1, // get only the latest one
                SkipTotalRowCount: true,
                ResultType: 'entity_object'
            }, this.ContextUser);
            if (result && result.Success && result.Results && result.Results.length > 0) {
                return result.Results[0];
            }
            else
                return null;
        }
        catch (err) {
            LogError(err);
            return null;
        }
    }

    /**
     * Utility method that will cache the result of a prompt in the AI Result Cache entity.
     * Uses this engine's bound provider (`this.ProviderToUse`) so the cache record is written
     * to the same connection the engine was configured against — multi-tenant correct in
     * server contexts where each request's engine is bound to a per-request provider.
     */
    public async CacheResult(model: MJAIModelEntityExtended, prompt: MJAIPromptEntityExtended, promptText: string, resultText: string): Promise<boolean> {
        const md = this.ProviderToUse;
        const cacheItem = await md.GetEntityObject<MJAIResultCacheEntity>('MJ: AI Result Cache', this.ContextUser);
        cacheItem.AIModelID = model.ID;
        cacheItem.AIPromptID = prompt.ID;
        cacheItem.PromptText = promptText;
        cacheItem.ResultText = resultText;
        cacheItem.Status = 'Active';
        cacheItem.RunAt = new Date();
        return await cacheItem.Save();
    }

    // ==========================================
    // AI Agent Permission Helper Methods
    // ==========================================

    /**
     * Checks if a user has permission to view an agent.
     * @param agentId - The ID of the agent to check
     * @param user - The user to check permissions for
     * @returns True if the user can view the agent
     */
    public async CanUserViewAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return await AIAgentPermissionHelper.HasPermission(agentId, user, 'view');
    }

    /**
     * Checks if a user has permission to run an agent.
     * @param agentId - The ID of the agent to check
     * @param user - The user to check permissions for
     * @returns True if the user can run the agent
     */
    public async CanUserRunAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return await AIAgentPermissionHelper.HasPermission(agentId, user, 'run');
    }

    /**
     * Checks if a user has permission to instantiate derived agents from an agent.
     * @param agentId - The ID of the agent to check
     * @param user - The user to check permissions for
     * @returns True if the user can instantiate from the agent
     */
    public async CanUserInstantiateAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return await AIAgentPermissionHelper.HasPermission(agentId, user, 'instantiate');
    }

    /**
     * Checks if a user has permission to edit an agent.
     * @param agentId - The ID of the agent to check
     * @param user - The user to check permissions for
     * @returns True if the user can edit the agent
     */
    public async CanUserEditAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return await AIAgentPermissionHelper.HasPermission(agentId, user, 'edit');
    }

    /**
     * Checks if a user has permission to delete an agent.
     * @param agentId - The ID of the agent to check
     * @param user - The user to check permissions for
     * @returns True if the user can delete the agent
     */
    public async CanUserDeleteAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return await AIAgentPermissionHelper.HasPermission(agentId, user, 'delete');
    }

    /**
     * Gets all effective permissions a user has for a specific agent.
     * @param agentId - The ID of the agent
     * @param user - The user to check permissions for
     * @returns Object containing all permission flags and ownership status
     */
    public async GetUserAgentPermissions(agentId: string, user: UserInfo): Promise<EffectiveAgentPermissions> {
        return await AIAgentPermissionHelper.GetEffectivePermissions(agentId, user);
    }

    /**
     * Gets all agents a user has access to with a specific permission level.
     * @param user - The user to check permissions for
     * @param permission - The minimum permission level required ('view', 'run', 'edit', 'delete', or 'instantiate')
     * @returns Array of agents the user can access
     */
    public async GetAccessibleAgents(user: UserInfo, permission: 'view' | 'run' | 'edit' | 'delete' | 'instantiate'): Promise<MJAIAgentEntityExtended[]> {
        return await AIAgentPermissionHelper.GetAccessibleAgents(user, permission) as MJAIAgentEntityExtended[];
    }

    /**
     * Clears the agent permissions cache. Call this after modifying permissions.
     */
    public ClearAgentPermissionsCache(): void {
        AIAgentPermissionHelper.ClearCache();
    }

    /**
     * Refreshes the permissions cache for a specific agent.
     * @param agentId - The ID of the agent to refresh
     * @param user - The user context for server-side operations
     */
    public async RefreshAgentPermissionsCache(agentId: string, user: UserInfo): Promise<void> {
        await AIAgentPermissionHelper.RefreshCache(user);
    }

    // ==========================================
    // AI Skill Permission Helper Methods
    // ==========================================

    /** Checks if a user can view a skill (creator, Everyone, User or Role grant). */
    public async CanUserViewSkill(skillId: string, user: UserInfo): Promise<boolean> {
        return await AISkillPermissionHelper.HasPermission(skillId, user, 'view');
    }

    /** Checks if a user can run (request/activate) a skill (creator, Everyone, User or Role grant). */
    public async CanUserRunSkill(skillId: string, user: UserInfo): Promise<boolean> {
        return await AISkillPermissionHelper.HasPermission(skillId, user, 'run');
    }

    /** Checks if a user can edit a skill (owner or explicit grant). */
    public async CanUserEditSkill(skillId: string, user: UserInfo): Promise<boolean> {
        return await AISkillPermissionHelper.HasPermission(skillId, user, 'edit');
    }

    /** Checks if a user can delete a skill (owner or explicit grant). */
    public async CanUserDeleteSkill(skillId: string, user: UserInfo): Promise<boolean> {
        return await AISkillPermissionHelper.HasPermission(skillId, user, 'delete');
    }

    /** Gets all effective permissions a user has for a specific skill. */
    public async GetUserSkillPermissions(skillId: string, user: UserInfo): Promise<EffectiveSkillPermissions> {
        return await AISkillPermissionHelper.GetEffectivePermissions(skillId, user);
    }

    /** Gets all skills a user can access with a specific permission level. */
    public async GetAccessibleSkills(user: UserInfo, permission: 'view' | 'run' | 'edit' | 'delete'): Promise<MJAISkillEntity[]> {
        return await AISkillPermissionHelper.GetAccessibleSkills(user, permission);
    }

    /** Refreshes the skill permissions cache. Call after modifying permissions. */
    public async RefreshSkillPermissionsCache(user: UserInfo): Promise<void> {
        await AISkillPermissionHelper.RefreshCache(user);
    }
}